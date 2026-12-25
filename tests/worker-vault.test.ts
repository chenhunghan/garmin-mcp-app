/**
 * The self-hosted server's vault and crypto, in Node with a Map standing in
 * for Durable Object storage.
 */
import { constants, publicEncrypt } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GarminAuthError } from "garmin-connect";
import {
  Sealer,
  UnsealError,
  constantTimeEqual,
  ipNetwork,
  keyBytes,
} from "../src/worker/crypto.ts";
import { signedIn } from "../src/tools/data.ts";
import { remoteDeps } from "../src/worker/deps.ts";
import { encryptionKey, type Env } from "../src/worker/env.ts";
import { handleOwner } from "../src/worker/owner.ts";
import { LIMITS, Vault, type Tokens, type VaultStorage } from "../src/worker/vault.ts";

// It loads only in workerd; the settings page needs none of it here
vi.mock("@cloudflare/workers-oauth-provider", () => ({ AuthorizationError: Error }));

const KEY = "a".repeat(64);
const OWN = "correct horse battery staple";

function mapStorage(): VaultStorage & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>();
  return {
    map,
    get: async <T>(k: string) => map.get(k) as T | undefined,
    put: async (k, v) => {
      map.set(k, structuredClone(v));
    },
    delete: async (k) => map.delete(k),
    list: async <T>({ prefix }: { prefix: string }) =>
      new Map([...map].filter(([k]) => k.startsWith(prefix))) as Map<string, T>,
  };
}

function setup(
  opts: {
    refresh?: (t: Tokens) => Promise<Tokens>;
    key?: string;
    storage?: ReturnType<typeof mapStorage>;
    passphrase?: string;
    now?: number;
  } = {},
) {
  let now = opts.now ?? 1_700_000_000_000;
  const storage = opts.storage ?? mapStorage();
  const vault = new Vault(
    storage,
    { passphrase: opts.passphrase ?? OWN, encryptionKey: opts.key ?? KEY },
    () => now,
    opts.refresh,
  );
  return { vault, storage, advance: (ms: number) => (now += ms), now: () => now };
}

const tokens = (expiresAt: number): Tokens => ({
  oauth1: { oauth_token: "t1", oauth_token_secret: "s1", domain: "garmin.com" },
  oauth2: {
    access_token: "access",
    token_type: "Bearer",
    refresh_token: "refresh",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token_expires_in: 7200,
    refresh_token_expires_at: expiresAt + 3600,
  },
});

/** Another Garmin account's tokens */
const accountB: Tokens = {
  ...tokens(2e9),
  oauth1: { oauth_token: "t2", oauth_token_secret: "s2", domain: "garmin.com" },
};

describe("crypto", () => {
  it("seals and opens a value; tampering or another name fails", async () => {
    const s = new Sealer(KEY);
    const sealed = await s.seal("tokens", { a: 1 });
    expect(await s.open("tokens", sealed)).toEqual({ a: 1 });
    await expect(s.open("other", sealed)).rejects.toThrow();
    const [iv, ct] = sealed.split(".");
    const flipped = `${iv}.${ct!.startsWith("A") ? "B" : "A"}${ct!.slice(1)}`;
    await expect(s.open("tokens", flipped)).rejects.toThrow();
    // A fresh IV each time
    expect(await s.seal("tokens", { a: 1 })).not.toBe(sealed);
  });

  it("can't open values sealed under another key", async () => {
    const sealed = await new Sealer(KEY).seal("tokens", 1);
    await expect(new Sealer("b".repeat(64)).open("tokens", sealed)).rejects.toThrow();
  });

  it("signs and verifies; a changed payload or signature fails", async () => {
    const s = new Sealer(KEY);
    const signed = await s.sign("hello");
    expect(await s.verify(signed)).toBe("hello");
    const [, sig] = signed.split(".");
    expect(await s.verify(`${Buffer.from("hellp").toString("base64url")}.${sig}`)).toBeNull();
    expect(await new Sealer("b".repeat(64)).verify(signed)).toBeNull();
    expect(await s.verify("garbage")).toBeNull();
  });

  it("rejects a short encryption key when it's first used", async () => {
    await expect(keyBytes("too short")).rejects.toThrow(/openssl rand -hex 32/);
    // Nothing is derived (or rejected unhandled) until a call needs the key
    const s = new Sealer("too short");
    await expect(s.seal("x", 1)).rejects.toThrow(/at least 32 characters/);
    await expect(s.open("x", "a.b")).rejects.not.toBeInstanceOf(UnsealError);
    expect(await keyBytes("f".repeat(64))).toHaveLength(32);
    expect(await keyBytes("x".repeat(40))).toHaveLength(32);
  });

  it("compares strings", async () => {
    expect(await constantTimeEqual("abc", "abc")).toBe(true);
    expect(await constantTimeEqual("abc", "abd")).toBe(false);
    expect(await constantTimeEqual("abc", "abcd")).toBe(false);
    expect(await constantTimeEqual("", "")).toBe(true);
  });
});

describe("Vault", () => {
  it("accepts the passphrase and locks out after 5 failures for 15 minutes", async () => {
    const { vault, advance } = setup();
    expect(await vault.checkPassphrase("correct horse battery staple")).toEqual({ ok: true });
    for (let i = 1; i < LIMITS.maxFailures; i++) {
      expect(await vault.checkPassphrase("wrong")).toEqual({ ok: false });
    }
    expect(await vault.checkPassphrase("wrong")).toEqual({
      ok: false,
      retryAfterMs: LIMITS.lockoutMs,
    });
    // Even the right passphrase is refused while locked
    advance(60_000);
    expect(await vault.checkPassphrase("correct horse battery staple")).toEqual({
      ok: false,
      retryAfterMs: LIMITS.lockoutMs - 60_000,
    });
    advance(LIMITS.lockoutMs);
    expect(await vault.checkPassphrase("correct horse battery staple")).toEqual({ ok: true });
  });

  it("counts wrong passphrases sent at the same time", async () => {
    const { vault } = setup();
    const results = await Promise.all(
      Array.from({ length: 12 }, () => vault.checkPassphrase("wrong", "attacker")),
    );
    // 4 plain refusals, then the lockout and refusals while locked
    expect(results.filter((r) => !r.ok && r.retryAfterMs === undefined)).toHaveLength(
      LIMITS.maxFailures - 1,
    );
    expect((await vault.checkPassphrase("correct horse battery staple", "attacker")).ok).toBe(
      false,
    );
  });

  it("forgets wrong passphrases older than the lockout window", async () => {
    const { vault, advance } = setup();
    for (let i = 1; i < LIMITS.maxFailures; i++) await vault.checkPassphrase("wrong");
    advance(LIMITS.lockoutMs + 1);
    expect(await vault.checkPassphrase("wrong")).toEqual({ ok: false });
  });

  it("counts an IPv6 connection's /64 as one client", () => {
    expect(ipNetwork("203.0.113.7")).toBe("203.0.113.7");
    expect(ipNetwork("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipNetwork("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe("2001:db8:1:2");
    expect(ipNetwork("2001:0db8:0001:0002::1")).toBe("2001:db8:1:2");
    expect(ipNetwork("2001:db8::1")).toBe("2001:db8:0:0");
    expect(ipNetwork("::1")).toBe("0:0:0:0");
  });

  it("locks out only the client that failed", async () => {
    const { vault } = setup();
    for (let i = 0; i < LIMITS.maxFailures; i++) await vault.checkPassphrase("wrong", "attacker");
    expect((await vault.checkPassphrase("correct horse battery staple", "attacker")).ok).toBe(
      false,
    );
    expect(await vault.checkPassphrase("correct horse battery staple", "owner")).toEqual({
      ok: true,
    });
  });

  describe("wrong passwords from everyone", () => {
    const HOUR = 3_600_000;
    /** Wrong passwords, each from an address of its own, so that none is locked out */
    const guess = async (vault: Vault, count: number, from = "guess") => {
      for (let i = 0; i < count; i++) await vault.checkPassphrase("wrong", `${from}-${i}`);
    };

    it("50 in 24 hours stop the password for everyone, and it says for how long", async () => {
      const { vault, advance } = setup();
      await guess(vault, 49);
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
      advance(HOUR);
      // The right one doesn't start the count anew; the 50th wrong one says it's over
      const full = { ok: false, retryAfterMs: 23 * HOUR, forAll: true };
      expect(await vault.checkPassphrase("wrong", "last")).toEqual(full);
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual(full);
    });

    it("counts any 24 hours, not a day that starts anew", async () => {
      const { vault, advance } = setup();
      await guess(vault, 1);
      advance(23 * HOUR);
      await guess(vault, 48);
      advance(HOUR);
      // The first is a day old: two more, not another 50
      expect(await vault.checkPassphrase("wrong", "a")).toEqual({ ok: false });
      const full = { ok: false, retryAfterMs: 23 * HOUR, forAll: true };
      expect(await vault.checkPassphrase("wrong", "b")).toEqual(full);
    });

    it("tries while it's full don't make it longer", async () => {
      const { vault, advance } = setup();
      await guess(vault, 50);
      advance(23 * HOUR);
      await guess(vault, 50, "more");
      expect(await vault.checkPassphrase(OWN, "owner")).toMatchObject({ retryAfterMs: HOUR });
      advance(HOUR + 1);
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
    });

    it("lets no more than 50 through when they're sent at the same time", async () => {
      const { vault } = setup();
      const results = await Promise.all(
        Array.from({ length: 80 }, (_, i) => vault.checkPassphrase("wrong", `at-once-${i}`)),
      );
      expect(results.filter((r) => !r.ok && !r.forAll)).toHaveLength(49);
    });

    it("tries of an address that's locked out don't count", async () => {
      const { vault } = setup();
      for (let i = 0; i < 200; i++) await vault.checkPassphrase("wrong", "one");
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
    });

    it("goes on after a restart, until the owner sets another password", async () => {
      const { vault, storage, now } = setup();
      await guess(vault, 45);
      for (let i = 0; i < 5; i++) await vault.checkPassphrase("wrong", "owner");
      const again = setup({ storage, now: now() }).vault;
      expect(await again.checkPassphrase(OWN, "owner")).toMatchObject({ ok: false, forAll: true });

      const changed = setup({ storage, now: now(), passphrase: "another one" }).vault;
      expect(await changed.checkPassphrase(OWN, "other")).toEqual({ ok: false });
      // The owner's own address was locked out too
      expect(await changed.checkPassphrase("another one", "owner")).toEqual({ ok: true });
      // Once: the new one has the same limit
      await guess(changed, 50, "new");
      expect(await changed.checkPassphrase("another one", "x")).toMatchObject({ forAll: true });
      // Neither is stored, as it is or encoded
      const text = JSON.stringify([...storage.map]);
      const parts = text.match(/[\w-]+/g)!.map((p) => Buffer.from(p, "base64url").toString());
      for (const secret of [OWN, "another one"]) {
        expect([text, ...parts].filter((t) => t.includes(secret))).toEqual([]);
      }
    });

    it("a server that had no password yet starts over with its first one", async () => {
      const { vault, storage, now } = setup({ passphrase: "" });
      await guess(vault, 60);
      const { vault: ready } = setup({ storage, now: now() });
      expect(await ready.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
    });

    it("invitations work while it's full, and wrong codes don't fill it", async () => {
      const { vault } = setup();
      const invite = (await vault.createInvite())!;
      for (let i = 0; i < 60; i++) await vault.checkInvite("AAAA-AAAA", `code-${i}`);
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
      await guess(vault, 50);
      expect(await vault.checkInvite(invite.code, "friend")).toEqual({ ok: true });
    });

    it("keeps what 0.18.2 had stored: who is locked out, and who has tried", async () => {
      const storage = mapStorage();
      const { now } = setup();
      // As that version wrote them
      const until = now() + LIMITS.lockoutMs;
      await storage.put("passphrase:locked", { failures: 0, lockedUntil: until, exp: until });
      await storage.put("passphrase:tried", { failures: 4, exp: until });
      const { vault } = setup({ storage });
      expect(await vault.checkPassphrase(OWN, "owner")).toEqual({ ok: true });
      const locked = { ok: false, retryAfterMs: LIMITS.lockoutMs };
      expect(await vault.checkPassphrase(OWN, "locked")).toEqual(locked);
      expect(await vault.checkPassphrase("wrong", "tried")).toEqual(locked);
    });

    it("refuses no password for being short", async () => {
      const { vault } = setup({ passphrase: "abc" });
      expect(await vault.checkPassphrase("abc", "owner")).toEqual({ ok: true });
    });
  });

  it("rate-limits per bucket within a window", async () => {
    const { vault, advance } = setup();
    expect(await vault.rateLimit("a", 2, 60_000)).toEqual({ ok: true });
    expect(await vault.rateLimit("a", 2, 60_000)).toEqual({ ok: true });
    advance(10_000);
    expect(await vault.rateLimit("a", 2, 60_000)).toEqual({ ok: false, retryAfterMs: 50_000 });
    expect(await vault.rateLimit("b", 2, 60_000)).toEqual({ ok: true });
    advance(50_000);
    expect(await vault.rateLimit("a", 2, 60_000)).toEqual({ ok: true });
  });

  it("reserves Garmin logins one at a time: 5 per sign-in, 5 per link, 20 for the server", async () => {
    const { vault, advance } = setup();
    const made = async (calls: Promise<{ ok: boolean }>[]) =>
      (await Promise.all(calls)).filter((r) => r.ok).length;
    const times = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));

    expect(await made(times(12, () => vault.reserveGarminLogin("one", "known")))).toBe(5);
    // A link's logins count together, whichever sign-in they come from
    expect(
      await made(times(12, (i) => vault.reserveGarminLogin(`tab-${i}`, "known", "link"))),
    ).toBe(5);
    expect(await made(times(30, (i) => vault.reserveGarminLogin(`s-${i}`, "known")))).toBe(10);
    expect(await vault.reserveGarminLogin("late", "known")).toEqual({
      ok: false,
      scope: "server",
      retryAfterMs: LIMITS.loginWindowMs,
    });
    // Strangers have their own count, so they can't use up the household's
    expect(await made(times(30, (i) => vault.reserveGarminLogin(`o-${i}`, "open")))).toBe(20);
    advance(LIMITS.loginWindowMs);
    expect(await vault.reserveGarminLogin("late", "known")).toEqual({ ok: true });
  });

  it("allows 20 Garmin logins in any 15 minutes, also across the end of the first ones", async () => {
    const { vault, advance } = setup();
    let page = 0;
    const logIn = () => vault.reserveGarminLogin(`page-${page++}`, "known");
    expect(await logIn()).toEqual({ ok: true });
    advance(LIMITS.loginWindowMs - 1000);
    for (let i = 1; i < 20; i++) expect(await logIn()).toEqual({ ok: true });
    advance(1000);
    // The first one is 15 minutes old: one more, then the wait is for the other 19
    expect(await logIn()).toEqual({ ok: true });
    expect(await logIn()).toEqual({
      ok: false,
      scope: "server",
      retryAfterMs: LIMITS.loginWindowMs - 1000,
    });
  });

  it("still counts the logins that 0.17 stored as a number", async () => {
    const { vault, storage, advance, now } = setup();
    storage.map.set("rate:login:known", { count: 20, exp: now() + 60_000 });
    expect(await vault.reserveGarminLogin("a", "known")).toEqual({
      ok: false,
      scope: "server",
      retryAfterMs: 60_000,
    });
    advance(60_000);
    expect(await vault.reserveGarminLogin("a", "known")).toEqual({ ok: true });
  });

  it("a sign-in that ended isn't brought back by a step still running", async () => {
    const { vault } = setup();
    const tx = { kind: "signin", browser: "h", stage: "garmin" } as const;
    await vault.putSignIn("t", tx);
    expect(await vault.updateSignIn("t", { ...tx, stage: "mfa" })).toBe(true);
    const [, kept] = await Promise.all([
      vault.deleteSignIn("t"),
      vault.updateSignIn("t", tx),
    ]);
    expect(kept).toBe(false);
    expect(await vault.getSignIn("t")).toBeNull();
  });

  it("of two steps from the same page, the first saved counts", async () => {
    const { vault } = setup();
    const tx = { kind: "signin", browser: "h", stage: "garmin" } as const;
    const mfa = (csrfToken: string) =>
      ({ ...tx, stage: "mfa", mfaState: { signinParams: {}, cookies: "{}", csrfToken } }) as const;
    await vault.putSignIn("t", tx);
    expect(
      await Promise.all([
        vault.updateSignIn("t", mfa("first")),
        vault.updateSignIn("t", mfa("second")),
      ]),
    ).toEqual([true, false]);
    expect((await vault.getSignIn("t"))?.mfaState?.csrfToken).toBe("first");
  });

  it("a slow step doesn't save over a sign-in that moved on and back", async () => {
    const { vault } = setup();
    await vault.putSignIn("t", { kind: "authorize", browser: "h", stage: "garmin" });
    const slow = (await vault.getSignIn("t"))!;
    for (const stage of ["switch", "garmin"] as const) {
      expect(await vault.updateSignIn("t", { ...(await vault.getSignIn("t"))!, stage })).toBe(true);
    }
    expect(await vault.updateSignIn("t", { ...slow, stage: "mfa" })).toBe(false);
    expect((await vault.getSignIn("t"))?.stage).toBe("garmin");
  });

  it("a later step doesn't extend a sign-in, nor revive an expired one", async () => {
    const { vault, advance } = setup();
    const tx = { kind: "signin", browser: "h", stage: "garmin" } as const;
    await vault.putSignIn("t", tx);
    advance(LIMITS.signInMs - 1);
    expect(await vault.updateSignIn("t", { ...tx, stage: "mfa" })).toBe(true);
    advance(1);
    expect(await vault.updateSignIn("t", tx)).toBe(false);
    expect(await vault.getSignIn("t")).toBeNull();
  });

  it("looks through all counters at most every 10 minutes", async () => {
    const { vault, storage, advance } = setup();
    const list = vi.spyOn(storage, "list");
    for (let i = 0; i < 20; i++) await vault.rateLimit(`start:${i}`, 5, 60_000);
    expect(list).toHaveBeenCalledTimes(1);
    advance(LIMITS.sweepEveryMs);
    await vault.rateLimit("start:late", 5, 60_000);
    expect([...storage.map.keys()]).toEqual(["rate:start:late"]);
  });

  it("doesn't list an invite that expired since the last cleanup", async () => {
    const { vault, advance } = setup();
    await vault.createInvite();
    advance(LIMITS.inviteMs - 1);
    expect(await vault.listInvites()).toHaveLength(1);
    advance(1);
    expect(await vault.listInvites()).toHaveLength(0);
  });

  it("a success resets the failure count", async () => {
    const { vault } = setup();
    for (let i = 1; i < LIMITS.maxFailures; i++) await vault.checkPassphrase("wrong");
    await vault.checkPassphrase("correct horse battery staple");
    expect(await vault.checkPassphrase("wrong")).toEqual({ ok: false });
  });

  it("refuses every passphrase when none is configured", async () => {
    const vault = new Vault(mapStorage(), { encryptionKey: KEY });
    expect(await vault.checkPassphrase("")).toEqual({ ok: false });
  });

  it("stores tokens sealed, never in plain text", async () => {
    const { vault, storage } = setup();
    await vault.saveTokens(tokens(2e9));
    expect(JSON.stringify([...storage.map])).not.toContain("access");
    expect(await vault.loadTokens()).toEqual(tokens(2e9));
    await vault.clearTokens();
    expect(await vault.loadTokens()).toBeNull();
  });

  it("drops tokens sealed under a previous key instead of failing", async () => {
    const { vault, storage } = setup();
    await vault.saveTokens(tokens(2e9));
    const rotated = setup({ storage, key: "b".repeat(64) }).vault;
    expect(await rotated.loadTokens()).toBeNull();
    expect(storage.map.has("tokens")).toBe(false);
  });

  it("dropping unreadable tokens doesn't delete tokens saved while they were decrypted", async () => {
    const { vault, storage } = setup();
    await vault.saveTokens(tokens(2e9));
    const rotated = setup({ storage, key: "b".repeat(64) }).vault;
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let signInDuringDecrypt = true;
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      if (signInDuringDecrypt) {
        signInDuringDecrypt = false;
        await rotated.saveTokens(accountB);
      }
      return decrypt(...args);
    });

    expect((await rotated.loadTokens())?.oauth1.oauth_token).toBe("t2");
    expect(storage.map.has("tokens")).toBe(true);
    vi.restoreAllMocks();
  });

  it("keeps tokens when the key is missing (a configuration error, not a rotation)", async () => {
    const { vault, storage } = setup();
    await vault.saveTokens(tokens(2e9));
    const unset = new Vault(storage, { passphrase: "p" });
    await expect(unset.loadTokens()).rejects.toThrow(/TOKEN_ENCRYPTION_KEY/);
    expect(storage.map.has("tokens")).toBe(true);
  });

  it("binds the first Garmin account and rejects others until the owner switches", async () => {
    const { vault } = setup();
    expect(await vault.bindOwner("123")).toBe(true);
    expect(await vault.bindOwner("123")).toBe(true);
    expect(await vault.bindOwner("456")).toBe(false);
    await vault.setName("First");
    await vault.moveTo({ garminId: "456", tokens: tokens(2e9), name: "Second" });
    expect(await vault.getName()).toBe("Second");
    expect(await vault.bindOwner("456")).toBe(true);
    expect(await vault.bindOwner("123")).toBe(false);
  });

  it("refreshes expiring tokens once for concurrent requests", async () => {
    let calls = 0;
    const { vault, now } = setup({
      refresh: async (t) => {
        calls++;
        await new Promise((r) => setTimeout(r, 5));
        return { ...t, oauth2: { ...t.oauth2, access_token: "new", expires_at: 2e9 } };
      },
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const [a, b] = await Promise.all([vault.freshTokens(), vault.freshTokens()]);
    expect(calls).toBe(1);
    expect(a?.oauth2.access_token).toBe("new");
    expect(b?.oauth2.access_token).toBe("new");
    expect((await vault.loadTokens())?.oauth2.access_token).toBe("new");
    // Fresh tokens aren't refreshed again
    await vault.freshTokens();
    expect(calls).toBe(1);
  });

  it("a refresh finishing after a logout doesn't sign back in", async () => {
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    const { vault, now } = setup({
      refresh: async (t) => {
        await new Promise<void>((r) => {
          release = r;
          markStarted();
        });
        return { ...t, oauth2: { ...t.oauth2, access_token: "new", expires_at: 2e9 } };
      },
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const refreshing = vault.freshTokens();
    // Unsealing the tokens takes WebCrypto a while: wait until the refresh is running
    await started;
    await vault.clearTokens();
    release();
    expect(await refreshing).toBeNull();
    expect(await vault.loadTokens()).toBeNull();
  });

  it("keeps sign-ins for 10 minutes, sealed", async () => {
    const { vault, storage, advance } = setup();
    const mfaState = { signinParams: {}, cookies: "SESSION=secret-cookie", csrfToken: "c" };
    await vault.putSignIn("t1", {
      kind: "signin",
      browser: "h",
      stage: "mfa",
      mfaState,
    });
    expect(JSON.stringify([...storage.map])).not.toContain("secret-cookie");
    expect((await vault.getSignIn("t1"))?.mfaState).toEqual(mfaState);
    advance(LIMITS.signInMs);
    expect(await vault.getSignIn("t1")).toBeNull();
  });

  it("sweeps expired sign-ins", async () => {
    const { vault, storage, advance } = setup();
    await vault.putSignIn("old", { kind: "signin", browser: "h", stage: "garmin" });
    advance(LIMITS.signInMs + 1);
    await vault.putSignIn("new", { kind: "signin", browser: "h", stage: "garmin" });
    expect([...storage.map.keys()].filter((k) => k.startsWith("tx:"))).toEqual(["tx:new"]);
  });

  it("keeps the in-app MFA state until it's cleared or expires", async () => {
    const { vault, advance } = setup();
    const state = { signinParams: {}, cookies: "{}", csrfToken: "c" };
    await vault.putAppMfa(state);
    expect(await vault.getAppMfa()).toEqual(state);
    expect(await vault.getAppMfa()).toEqual(state);
    await vault.clearAppMfa();
    expect(await vault.getAppMfa()).toBeNull();
    await vault.putAppMfa(state);
    advance(LIMITS.signInMs);
    expect(await vault.getAppMfa()).toBeNull();
  });

  it("link nonces work once and expire after 10 minutes; looking doesn't use them", async () => {
    const { vault, advance } = setup();
    const a = await vault.issueLinkNonce();
    expect(await vault.peekLinkNonce(a.nonce)).toBe(true);
    expect(await vault.peekLinkNonce(a.nonce)).toBe(true);
    expect(await vault.consumeLinkNonce(a.nonce)).toBe(true);
    expect(await vault.peekLinkNonce(a.nonce)).toBe(false);
    expect(await vault.consumeLinkNonce(a.nonce)).toBe(false);
    const b = await vault.issueLinkNonce();
    advance(LIMITS.signInMs);
    expect(await vault.consumeLinkNonce(b.nonce)).toBe(false);
    expect(await vault.consumeLinkNonce("made-up")).toBe(false);
  });

  it("decrypts the app's RSA-OAEP ciphertext once, within 5 minutes", async () => {
    const { vault, advance } = setup();
    const encrypt = (pub: string, text: string) =>
      publicEncrypt(
        {
          key: Buffer.from(pub, "base64"),
          format: "der",
          type: "spki",
          padding: constants.RSA_PKCS1_OAEP_PADDING,
          oaepHash: "sha256",
        },
        Buffer.from(text),
      ).toString("base64");
    const ct = encrypt(await vault.issueLoginKey(), "hunter2");
    expect(await vault.decryptWithLoginKey(ct)).toBe("hunter2");
    await expect(vault.decryptWithLoginKey(ct)).rejects.toThrow(/expired/);

    const late = encrypt(await vault.issueLoginKey(), "hunter2");
    advance(LIMITS.loginKeyMs);
    await expect(vault.decryptWithLoginKey(late)).rejects.toThrow(/expired/);
  });
});

describe("today", () => {
  it("is the calendar day in the given time zone", async () => {
    const { today } = await import("../src/today.ts");
    const now = new Date("2026-10-27T23:30:00Z");
    expect(today("Asia/Taipei", now)).toBe("2026-10-28");
    expect(today("America/Los_Angeles", now)).toBe("2026-10-27");
    // Unknown zones fall back to the server's own
    expect(today("Not/AZone", now)).toBe(today(undefined, now));
  });
});

describe("household", () => {
  it("invite codes are readable, work once and expire after a week", async () => {
    const { vault, advance } = setup();
    const invite = (await vault.createInvite())!;
    expect(invite.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect(await vault.listInvites()).toEqual([invite]);
    // Typed in lower case, with or without the dash
    const typed = `${invite.code.slice(0, 4).toLowerCase()}-${invite.code.slice(4)}`;
    expect((await vault.findInvite(typed))?.id).toBe(invite.id);
    expect(await vault.consumeInvite(typed)).toBe(true);
    expect(await vault.consumeInvite(typed)).toBe(false);

    const later = (await vault.createInvite())!;
    advance(LIMITS.inviteMs + 1);
    expect(await vault.findInvite(later.code)).toBeNull();
    expect(await vault.listInvites()).toEqual([]);
  });

  it("only the owner can connect until someone is invited or has joined", async () => {
    const { vault, advance } = setup();
    expect(await vault.onlyOwner()).toBe(true);
    const invite = (await vault.createInvite())!;
    expect(await vault.onlyOwner()).toBe(false);
    await vault.cancelInvite(invite.id);
    expect(await vault.onlyOwner()).toBe(true);

    // One that expired doesn't count, though nothing cleaned it up yet
    await vault.createInvite();
    advance(LIMITS.inviteMs - 1);
    expect(await vault.onlyOwner()).toBe(false);
    advance(1);
    expect(await vault.onlyOwner()).toBe(true);

    const used = (await vault.createInvite())!;
    const member = await vault.joinWithInvite(used.code, "g1", "Alex");
    expect(await vault.onlyOwner()).toBe(false);
    await vault.removeMember((member as { id: string }).id);
    expect(await vault.onlyOwner()).toBe(true);
  });

  it("caps open invites, and the owner can cancel one", async () => {
    const { vault } = setup();
    const invites = [];
    for (let i = 0; i < LIMITS.maxInvites; i++) invites.push(await vault.createInvite());
    expect(await vault.createInvite()).toBeNull();
    await vault.cancelInvite(invites[0]!.id);
    expect(await vault.findInvite(invites[0]!.code)).toBeNull();
    expect(await vault.createInvite()).not.toBeNull();
  });

  it("keeps invite codes sealed at rest", async () => {
    const { vault, storage } = setup();
    const invite = (await vault.createInvite())!;
    expect(JSON.stringify([...storage.map])).not.toContain(invite.code);
  });

  it("wrong invite codes count toward the passphrase lockout", async () => {
    const { vault } = setup();
    const invite = (await vault.createInvite())!;
    for (let i = 0; i < LIMITS.maxFailures - 1; i++) {
      expect((await vault.checkInvite("AAAA-AAAA", "ip")).ok).toBe(false);
    }
    expect((await vault.checkPassphrase("wrong", "ip")).ok).toBe(false);
    // Locked out now, even with the right code
    const locked = await vault.checkInvite(invite.code, "ip");
    expect(locked.ok).toBe(false);
    expect(locked.ok === false && locked.retryAfterMs).toBeGreaterThan(0);
    expect((await vault.checkInvite(invite.code, "other-ip")).ok).toBe(true);
  });

  it("a right invite code doesn't give more tries at the password", async () => {
    const { vault } = setup();
    const invite = (await vault.createInvite())!;
    for (let i = 1; i < LIMITS.maxFailures; i++) await vault.checkPassphrase("wrong", "ip");
    expect(await vault.checkInvite(invite.code, "ip")).toEqual({ ok: true });
    expect(await vault.checkPassphrase("wrong", "ip")).toEqual({
      ok: false,
      retryAfterMs: LIMITS.lockoutMs,
    });
  });

  it("adds members once per Garmin account, up to the limit", async () => {
    const { vault } = setup();
    const a = (await vault.addMember("g1", "Alex"))!;
    expect(await vault.addMember("g1")).toEqual(a);
    expect(await vault.findMemberByGarmin("g1")).toEqual(a);
    for (let i = 2; i <= LIMITS.maxMembers; i++) await vault.addMember(`g${i}`);
    expect(await vault.addMember("one-too-many")).toBeNull();
    await vault.removeMember(a.id);
    expect(await vault.getMember(a.id)).toBeNull();
    expect(await vault.addMember("one-too-many")).not.toBeNull();
  });

  it("owner-page sessions last 30 minutes and can end early", async () => {
    const { vault, advance } = setup();
    const s = await vault.createSession();
    expect(await vault.checkSession(s)).toBe(true);
    expect(await vault.checkSession("guess")).toBe(false);
    expect(await vault.checkSession("")).toBe(false);
    await vault.endSession(s);
    expect(await vault.checkSession(s)).toBe(false);
    const t = await vault.createSession();
    advance(LIMITS.sessionMs + 1);
    expect(await vault.checkSession(t)).toBe(false);
  });

  it("wipe deletes everything in a member's vault, and nothing can be stored in it again", async () => {
    const { vault, storage } = setup();
    await vault.saveTokens(tokens(2_000_000_000));
    await vault.bindOwner("g1");
    await vault.setName("Alex");
    await vault.wipe();
    expect([...storage.map.keys()]).toEqual(["removed"]);
    expect(await vault.loadTokens()).toBeNull();

    // A sign-in that was still running when the member was removed
    expect(await vault.saveTokens(tokens(2_000_000_000))).toBe(false);
    await vault.setName("Alex");
    await vault.setTimeZone("Europe/Helsinki");
    expect([...storage.map.keys()]).toEqual(["removed"]);
  });

  describe("while a sign-in's tokens are sealed, other requests come in", () => {
    afterEach(() => vi.restoreAllMocks());
    /** Runs once, during the next seal */
    function duringSeal(run: () => Promise<unknown>) {
      const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
      vi.spyOn(crypto.subtle, "encrypt").mockImplementationOnce(async (...args) => {
        await run();
        return encrypt(...args);
      });
    }
    const [mine, theirs] = [
      { garminId: "g1", tokens: tokens(2e9), name: "Alex", startedAt: 0 },
      { garminId: "g2", tokens: accountB, startedAt: 0 },
    ];

    it("a removal: nothing is kept", async () => {
      const { vault, storage } = setup();
      duringSeal(() => vault.wipe());
      expect(await vault.keepAccount(mine)).toBe("removed");
      expect([...storage.map.keys()]).toEqual(["removed"]);
      // Nor what a sign-in in the assistant needs until its code is entered
      for (const step of [
        () => vault.putAppMfa({ signinParams: {}, cookies: "{}", csrfToken: "c" }),
        () => vault.issueLoginKey(),
      ]) {
        storage.map.clear();
        duringSeal(() => vault.wipe());
        await step();
        expect([...storage.map.keys()]).toEqual(["removed"]);
      }
    });

    it("a move to another account: that one stays", async () => {
      const { vault } = setup();
      await vault.keepAccount(mine);
      duringSeal(() => vault.moveTo(theirs));
      expect(await vault.keepAccount(mine)).toBe("other");
      expect(await vault.getOwner()).toBe("g2");
      expect((await vault.loadTokens())?.oauth1.oauth_token).toBe("t2");
      expect(await vault.getName()).toBeUndefined();
    });

    it("someone joins: their account doesn't become the owner's", async () => {
      const { vault } = setup();
      const invite = (await vault.createInvite())!;
      duringSeal(() => vault.joinWithInvite(invite.code, "g2"));
      expect(await vault.keepAccount(theirs)).toBe("other");
      expect(await vault.getOwner()).toBeUndefined();
      await vault.keepAccount(mine);
      expect(await vault.moveTo(theirs)).toMatchObject({ garminId: "g2" });
      expect(await vault.getOwner()).toBe("g1");
      expect((await vault.loadTokens())?.oauth1.oauth_token).toBe("t1");
    });
  });

  it("joining with an invite adds the member and uses the invite up", async () => {
    const { vault } = setup();
    const invite = (await vault.createInvite())!;
    expect(await vault.joinWithInvite(invite.code, "g1", "Alex")).toMatchObject({
      garminId: "g1",
      name: "Alex",
    });
    expect(await vault.joinWithInvite(invite.code, "g2")).toBe("invite");
    expect(await vault.listMembers()).toHaveLength(1);
    expect(await vault.listInvites()).toEqual([]);
  });

  it("a full household leaves the invite open", async () => {
    const { vault } = setup();
    for (let i = 0; i < LIMITS.maxMembers; i++) await vault.addMember(`g${i}`);
    const invite = (await vault.createInvite())!;
    expect(await vault.joinWithInvite(invite.code, "new")).toBe("full");
    expect(await vault.findInvite(invite.code)).not.toBeNull();
  });

  it("a sign-in link is held by one sign-in until it finishes or fails", async () => {
    const { vault } = setup();
    const { nonce } = await vault.issueLinkNonce();
    expect(await vault.claimLinkNonce(nonce, "tab-1")).toBe(true);
    // The same form sent twice shares its sign-in id: still one sign-in
    expect(await vault.claimLinkNonce(nonce, "tab-1")).toBe(false);
    expect(await vault.claimLinkNonce(nonce, "tab-2")).toBe(false);
    await vault.releaseLinkNonce(nonce, "tab-2");
    expect(await vault.claimLinkNonce(nonce, "tab-2")).toBe(false);
    await vault.releaseLinkNonce(nonce, "tab-1");
    expect(await vault.claimLinkNonce(nonce, "tab-2")).toBe(true);
    expect(await vault.consumeLinkNonce(nonce)).toBe(true);
    expect(await vault.claimLinkNonce(nonce, "tab-1")).toBe(false);
  });

  it("seals with a key loaded on first use (the generated key)", async () => {
    let loads = 0;
    const loader = async () => {
      loads++;
      return KEY;
    };
    const storage = mapStorage();
    const lazy = new Vault(storage, { encryptionKey: loader });
    await lazy.saveTokens(tokens(2_000_000_000));
    // Same key as a string: the records open
    const { vault } = setup({ storage });
    expect(await vault.loadTokens()).not.toBeNull();
    expect(loads).toBe(1);
    expect(await new Sealer(loader).open("x", await new Sealer(KEY).seal("x", 1))).toBe(1);
  });
});

it("loads the key again after the first try failed", async () => {
  const load = vi.fn(async () => KEY).mockRejectedValueOnce(new Error("Network connection lost"));
  const vault = new Vault(mapStorage(), { encryptionKey: load });
  await expect(vault.saveTokens(tokens(2e9))).rejects.toThrow("Network connection lost");
  expect(await vault.saveTokens(tokens(2e9))).toBe(true);
  expect(await vault.loadTokens()).not.toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
});

describe("token refreshes racing a logout or an account switch", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  /** The owner's vault behind remoteDeps(), as the Worker wires a tool call's client. */
  function ownerDeps(vault: Vault) {
    const env = {
      TOKEN_ENCRYPTION_KEY: KEY,
      VAULT: { idFromName: (name: string) => name, get: () => vault },
    } as unknown as Env;
    return remoteDeps(env, "https://example.test");
  }

  /** Garmin answers the first data request with 401; the OAuth2 exchange waits for `release()`. */
  function garminHoldingRefresh() {
    let release!: () => void;
    let markStarted!: () => void;
    const started = new Promise<void>((r) => (markStarted = r));
    let answered401 = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.includes("/oauth/exchange/user/2.0")) {
          markStarted();
          await new Promise<void>((r) => (release = r));
          return Response.json({ access_token: "refreshed", expires_in: 3600 });
        }
        if (url.startsWith("https://connectapi.garmin.com/")) {
          if (answered401) return Response.json({});
          answered401 = true;
          return new Response("", { status: 401 });
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    return { started, release: () => release() };
  }

  it("a tool call's own refresh doesn't sign back in after a logout", async () => {
    const { vault } = setup();
    const garmin = garminHoldingRefresh();
    await vault.saveTokens(tokens(Date.now() / 1000 + 3600));
    const client = (await ownerDeps(vault)).getClient();
    await client.resume();

    const call = client.connectapi("/usersummary-service/x");
    await garmin.started;
    await vault.clearTokens();
    garmin.release();

    await expect(call).rejects.toThrow(GarminAuthError);
    expect(client.isAuthenticated).toBe(false);
    expect(await vault.loadTokens()).toBeNull();
  });

  it("a tool call's own refresh doesn't replace the account the owner switched to", async () => {
    const { vault } = setup();
    const garmin = garminHoldingRefresh();
    await vault.saveTokens(tokens(Date.now() / 1000 + 3600));
    const client = (await ownerDeps(vault)).getClient();
    await client.resume();

    const call = client.connectapi("/usersummary-service/x");
    await garmin.started;
    await vault.moveTo({ garminId: "account-b", tokens: accountB });
    garmin.release();

    // The request doesn't go on reading the previous account's data
    await expect(call).rejects.toThrow(GarminAuthError);
    expect(client.isAuthenticated).toBe(false);
    expect((await vault.loadTokens())?.oauth1.oauth_token).toBe("t2");
  });

  it("a tool call's own refresh is kept when nothing happened meanwhile", async () => {
    const { vault } = setup();
    const garmin = garminHoldingRefresh();
    await vault.saveTokens(tokens(Date.now() / 1000 + 3600));
    const client = (await ownerDeps(vault)).getClient();
    await client.resume();

    const call = client.connectapi("/usersummary-service/x");
    await garmin.started;
    garmin.release();
    await call;

    expect((await vault.loadTokens())?.oauth2.access_token).toBe("refreshed");
  });

  it("a tool call's own refresh goes on when another request refreshed the same account meanwhile", async () => {
    const { vault } = setup();
    const garmin = garminHoldingRefresh();
    const start = tokens(Date.now() / 1000 + 3600);
    await vault.saveTokens(start);
    const client = (await ownerDeps(vault)).getClient();
    await client.resume();

    const call = client.connectapi("/usersummary-service/x");
    await garmin.started;
    await vault.saveTokens({
      ...start,
      oauth2: { ...start.oauth2, access_token: "other-request" },
    });
    garmin.release();

    await expect(call).resolves.toBeDefined();
    expect(client.isAuthenticated).toBe(true);
  });

  it("a refresh that loaded the tokens while a sign-in sealed its own doesn't save over them", async () => {
    let finishRefresh!: () => void;
    const { vault, now } = setup({
      refresh: async (t) => {
        await new Promise<void>((r) => (finishRefresh = r));
        return { ...t, oauth2: { ...t.oauth2, access_token: "new", expires_at: 2e9 } };
      },
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let finishSeal!: () => void;
    const sealHeld = new Promise<void>((r) => (finishSeal = r));
    let holdSeal = true;
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      if (holdSeal) {
        holdSeal = false;
        await sealHeld;
      }
      return encrypt(...args);
    });

    // The owner switches to account B; its tokens are being sealed
    const switching = vault.saveTokens(accountB);
    const refreshing = vault.freshTokens();
    await vi.waitFor(() => expect(finishRefresh).toBeTypeOf("function"));
    finishSeal();
    await switching;
    finishRefresh();

    expect((await refreshing)?.oauth1.oauth_token).toBe("t2");
    expect((await vault.loadTokens())?.oauth1.oauth_token).toBe("t2");
  });

  it("a refresh doesn't restore tokens a logout deleted while they were decrypted", async () => {
    let refreshed = 0;
    const { vault, now } = setup({
      refresh: async (t) => {
        refreshed++;
        return { ...t, oauth2: { ...t.oauth2, access_token: "new", expires_at: 2e9 } };
      },
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let logoutDuringDecrypt = true;
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      const plain = await decrypt(...args);
      if (logoutDuringDecrypt) {
        logoutDuringDecrypt = false;
        await vault.clearTokens();
      }
      return plain;
    });

    expect(await vault.freshTokens()).toBeNull();
    expect(await vault.loadTokens()).toBeNull();
    expect(refreshed).toBe(0);
  });

  it("a refresh can't save over a logout that lands while it seals the new tokens", async () => {
    const { vault, now } = setup({
      refresh: async (t) => ({
        ...t,
        oauth2: { ...t.oauth2, access_token: "new", expires_at: 2e9 },
      }),
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    // WebCrypto lets other requests into the Durable Object: log out during the seal
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    let logoutDuringSeal = true;
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      const sealed = await encrypt(...args);
      if (logoutDuringSeal) {
        logoutDuringSeal = false;
        await vault.clearTokens();
      }
      return sealed;
    });

    expect(await vault.freshTokens()).toBeNull();
    expect(await vault.loadTokens()).toBeNull();
  });

  it("a refresh that fails after the owner switched accounts hands out the new account's tokens", async () => {
    let failRefresh!: () => void;
    const { vault, now } = setup({
      refresh: () =>
        new Promise<Tokens>((_, reject) => (failRefresh = () => reject(new Error("Garmin down")))),
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const refreshing = vault.freshTokens();
    await vi.waitFor(() => expect(failRefresh).toBeTypeOf("function"));
    await vault.saveTokens(accountB);
    failRefresh();

    expect((await refreshing)?.oauth1.oauth_token).toBe("t2");
  });

  it("a reload after an account switch doesn't hand out tokens a logout deleted while it decrypted", async () => {
    const { vault, now } = setup({ refresh: async () => accountB });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let decrypts = 0;
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      const plain = await decrypt(...args);
      decrypts++;
      // The owner switches to B while A's tokens are decrypted, then logs out while B's are
      if (decrypts === 1) await vault.saveTokens(accountB);
      if (decrypts === 2) await vault.clearTokens();
      return plain;
    });

    expect(await vault.freshTokens()).toBeNull();
  });

  it("a tool call's refresh isn't accepted when a logout lands while the vault rereads the tokens", async () => {
    const { vault } = setup();
    const start = tokens(Date.now() / 1000 + 3600);
    await vault.saveTokens(start);
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
    let otherRefreshDuringSeal = true;
    let decrypts = 0;
    vi.spyOn(crypto.subtle, "encrypt").mockImplementation(async (...args) => {
      if (otherRefreshDuringSeal) {
        otherRefreshDuringSeal = false;
        // Another request saves its own refresh of the same account meanwhile
        await vault.saveTokens({ ...start, oauth2: { ...start.oauth2, access_token: "other" } });
      }
      return encrypt(...args);
    });
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
      const plain = await decrypt(...args);
      // The reread after that save: the owner logs out while it decrypts
      if (++decrypts === 2) await vault.clearTokens();
      return plain;
    });

    const refreshed = { ...start, oauth2: { ...start.oauth2, access_token: "mine" } };
    expect(await vault.saveRefreshedTokens(refreshed)).toBe(false);
    expect(await vault.loadTokens()).toBeNull();
  });

  it("a refresh that fails after a logout hands out no tokens", async () => {
    let failRefresh!: () => void;
    const { vault, now } = setup({
      refresh: () =>
        new Promise<Tokens>((_, reject) => (failRefresh = () => reject(new Error("Garmin down")))),
    });
    await vault.saveTokens(tokens(now() / 1000 + 30));
    const refreshing = vault.freshTokens();
    await vi.waitFor(() => expect(failRefresh).toBeTypeOf("function"));
    await vault.clearTokens();
    failRefresh();

    expect(await refreshing).toBeNull();
  });
});

describe("Garmin never answers a renewal", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Garmin, where a renewal gets no answer while `silent`. */
  function garmin() {
    const sent: string[] = [];
    const fake = { silent: true, sent, arrived: () => {} };
    vi.stubGlobal("fetch", async (url: string, { signal }: RequestInit = {}) => {
      if (url.includes("oauth_consumer")) {
        return Response.json({ consumer_key: "k", consumer_secret: "s" });
      }
      sent.push(new URL(url).pathname);
      if (!url.includes("/oauth/exchange/")) return Response.json({ from: "Garmin" });
      if (!fake.silent) return Response.json({ access_token: "renewed", expires_in: 3600 });
      fake.arrived();
      return new Promise((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason)),
      );
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    return fake;
  }
  const next = (fake: { arrived: () => void }) => new Promise<void>((r) => (fake.arrived = r));

  function owner() {
    const { vault } = setup();
    const env = {
      TOKEN_ENCRYPTION_KEY: KEY,
      VAULT: { idFromName: (name: string) => name, get: () => vault },
    } as unknown as Env;
    return { vault, ask: async () => signedIn(await remoteDeps(env, "https://x.test"), getSteps) };
  }
  const getSteps = (client: Parameters<Parameters<typeof signedIn>[1]>[0]) =>
    client.getSteps("2026-10-05");

  it("the question ends and says to try again, the sign-in stays, and the next question works", async () => {
    const { vault, ask } = owner();
    await vault.saveTokens(tokens(1));
    const fake = garmin();

    let arrived = next(fake);
    const answer = ask().catch((err: unknown) => err);
    // The vault renews first, then the question's own client tries once more
    for (let tries = 0; tries < 2; tries++) {
      await arrived;
      arrived = next(fake);
      await vi.advanceTimersByTimeAsync(15_000);
    }
    expect(String(await answer)).toBe(
      "Error: Garmin isn't answering right now (Network request to connectapi.garmin.com failed: no answer in 15 seconds). You're still signed in: try again in a few minutes.",
    );
    expect(await vault.loadTokens()).toEqual(tokens(1));

    fake.silent = false;
    expect(await ask()).toEqual({ from: "Garmin" });
    expect((await vault.loadTokens())?.oauth1).toEqual(tokens(1).oauth1);
    // The server never signed in by itself
    expect(fake.sent.filter((path) => !path.includes("/oauth/exchange/"))).toHaveLength(1);
  });

  it("someone who signs in again isn't kept waiting by the old renewal", async () => {
    const { vault, ask } = owner();
    await vault.saveTokens(tokens(1));
    const fake = garmin();
    const arrived = next(fake);
    const waiting = vault.freshTokens();
    await arrived;
    await vault.saveTokens(accountB);
    const answer = ask();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await answer).toEqual({ from: "Garmin" });
    expect(await waiting).toEqual(accountB);
    expect(await vault.loadTokens()).toEqual(accountB);
  });
});

// Cloudflare never settles what a request waited for once that request has ended
describe("the request that asked first is gone before the answer came", () => {
  const gone = () => new Promise<never>(() => {});

  it("the next one still gets the encryption key", async () => {
    const generatedKey = vi.fn(async () => KEY).mockImplementationOnce(gone);
    const env = {
      VAULT: { idFromName: (name: string) => name, get: () => ({ generatedKey }) },
    } as unknown as Env;
    void encryptionKey(env);
    expect(await encryptionKey(env)).toBe(KEY);
    // Once it's there, it's kept
    expect(await encryptionKey(env)).toBe(KEY);
    expect(generatedKey).toHaveBeenCalledTimes(2);
  });

  it("the next one still gets the app", async () => {
    const { vault } = setup();
    const fetch = vi.fn(async () => new Response("the app")).mockImplementationOnce(gone);
    const env = {
      ASSETS: { fetch },
      VAULT: { idFromName: (name: string) => name, get: () => vault },
    } as unknown as Env;
    const deps = await remoteDeps(env, "https://example.test");
    void deps.loadAppHtml();
    expect(await deps.loadAppHtml()).toBe("the app");
    expect(await deps.loadAppHtml()).toBe("the app");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("the latest release in settings", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Settings on version 1.2.0, and GitHub's answer to whoever asks in the background */
  async function settings(github: () => Promise<Response>) {
    const { vault, advance } = setup();
    const env = {
      VAULT: { idFromName: (name: string) => name, get: () => vault },
    } as unknown as Env;
    const ask = vi.fn(github);
    vi.stubGlobal("fetch", ask);
    const work: Promise<unknown>[] = [];
    const open = async (page = "") => {
      const cookie = `__Host-rc-owner=${await vault.createSession()}`;
      const request = new Request(`https://garmin.example/owner${page}`, { headers: { cookie } });
      return (await handleOwner(request, env, "1.2.0", (w) => void work.push(w))).text();
    };
    return { vault, advance, ask, open, done: () => Promise.all(work) };
  }
  const answers = (version: string) => async () => Response.json({ version });

  it("comes with the next page, and is asked for once in 6 hours", async () => {
    const { advance, ask, open, done } = await settings(answers("1.2.0"));
    expect(await open()).toContain("<small>Version 1.2.0</small>");
    await done();
    expect(await open()).toContain("<small>Up to date</small>");
    advance(LIMITS.latestMs - 1);
    expect(await open("?see=updates")).toContain("You&#39;re up to date");
    expect(ask).toHaveBeenCalledTimes(1);
    // An older answer can't say so any more
    advance(1);
    expect(await open()).toContain("<small>Version 1.2.0</small>");
    await done();
    expect(await open()).toContain("<small>Up to date</small>");
    advance(LIMITS.latestMs);
    expect(await open("?see=updates")).toContain("<h1>You have version 1.2.0</h1>");
  });

  it("still tells about a newer version when the answer is old and GitHub can't be reached", async () => {
    const { vault, advance, ask, open, done } = await settings(async () => {
      throw new Error("offline");
    });
    await vault.setLatest("1.3.0");
    advance(90 * 86_400_000);
    expect(await open()).toContain("Version 1.3.0 is out");
    await done();
    expect(await open("?see=updates")).toContain("Version 1.3.0 is out");
    await done();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps what it knew when GitHub answers with something else", async () => {
    for (const answer of [
      async () => new Response("busy", { status: 503 }),
      async () => new Response("<html>"),
      answers("<b>9</b>"),
    ]) {
      const { vault, advance, open, done } = await settings(answer);
      await vault.setLatest("1.3.0");
      advance(LIMITS.latestMs);
      await open();
      await done();
      expect(await vault.getLatest()).toEqual({ version: "1.3.0", recent: false });
    }
  });
});
