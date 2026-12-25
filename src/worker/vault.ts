/**
 * The self-hosted server's state, in Durable Objects (vault-do.ts). Each person
 * has their own vault: the owner's is named "owner", a household member's
 * "member:<id>". A person's vault holds their Garmin tokens and account,
 * name, settings, time zone, the in-app login key and MFA state.
 * The owner's vault also keeps what the whole server shares: sign-ins in
 * progress, one-time sign-in links, invites, the member list, owner-page
 * sessions, passphrase lockout and rate limits.
 * Everything secret is sealed with AES-GCM (TOKEN_ENCRYPTION_KEY, else the
 * generated key) before it is stored. A plain class over a storage interface,
 * so it's testable in Node.
 */
import {
  GarminClient,
  type MfaState,
  type OAuth1Token,
  type OAuth2Token,
  type TokenStorage,
} from "garmin-connect";
import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import type { Settings } from "../deps.js";
import { SIGN_IN_LIMITS } from "../signin-forms.js";
import { Sealer, UnsealError, constantTimeEqual, randomId } from "./crypto.js";
import type { SignedIn } from "./signin.js";

/** The subset of DurableObjectStorage the vault uses. */
export interface VaultStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  list<T = unknown>(options: { prefix: string }): Promise<Map<string, T>>;
}

export interface Tokens {
  oauth1: OAuth1Token;
  oauth2: OAuth2Token;
}

/** A sign-in in progress on the authorize page or a one-time sign-in page. */
export interface SignInTransaction {
  kind: "authorize" | "signin";
  /**
   * authorize: who is connecting. "owner" gave the passphrase; "member" signs
   * in to Garmin (with an invite code the first time).
   */
  role?: "owner" | "member";
  /** member: a checked invite code, used up when the Garmin sign-in succeeds */
  invite?: string;
  /** signin: whose sign-in the one-time link renews ("owner" or a member id) */
  person?: string;
  /** authorize: the parsed OAuth request to complete */
  authRequest?: AuthRequest;
  /**
   * authorize: who's asking, which is whoever owns the return address, not the
   * name an app gives itself. `app`: the chat app whose callback it is, when we
   * know it; `local`: an app on the person's own computer, called `name`.
   */
  client?: { host: string; app?: string; local?: boolean; name?: string };
  /** SHA-256 of the cookie that binds the sign-in to one browser */
  browser: string;
  /** Steps saved so far (updateSignIn) */
  rev?: number;
  /**
   * authorize starts at "who" (the owner or a member), or at "only-owner" (the
   * passphrase, on the page that asks for access) while nobody else can
   * connect; signin at "garmin"
   */
  stage: "who" | "only-owner" | "passphrase" | "invite" | "garmin" | "mfa" | "switch";
  mfaState?: MfaState;
  /** signin: the one-time link's nonce, used up when the sign-in succeeds */
  linkNonce?: string;
  /** authorize: the time zone of the browser, kept once the passphrase is right */
  timeZone?: string;
  /** authorize, stage "switch": another Garmin account signed in, waiting for confirmation */
  switchTo?: { garminId: string; tokens: Tokens; name?: string };
}

export const LIMITS = {
  ...SIGN_IN_LIMITS,
  /** Wrong passphrases from one client (IP) before it's locked out */
  maxFailures: 5,
  lockoutMs: 15 * 60_000,
  /**
   * Wrong passphrases from everyone in any 24 hours before none is accepted:
   * guesses from many addresses run out too. Assistants stay connected, and a
   * new passphrase starts over.
   */
  maxFailuresPerDay: 50,
  dayMs: 86_400_000,
  loginKeyMs: 5 * 60_000,
  /** Expired records are cleaned up at most this often per prefix */
  sweepEveryMs: 10 * 60_000,
  /** Invites are good for a week, and used once */
  inviteMs: 7 * 86_400_000,
  /** Household members besides the owner (each a Durable Object and Garmin's requests) */
  maxMembers: 8,
  /** Open invites at a time */
  maxInvites: 5,
  /** Owner page: signed in for 30 minutes */
  sessionMs: 30 * 60_000,
  /** GitHub is asked for the latest release at most this often */
  latestMs: 6 * 3_600_000,
} as const;

/** A household member: one Garmin account with its own vault. */
export interface Member {
  id: string;
  garminId: string;
  /** From the Garmin profile, shown on the owner page */
  name?: string;
  joinedAt: number;
}

export interface Latest {
  version: string;
  recent: boolean;
}

export interface Invite {
  /** Short id for the owner page's buttons (not the code) */
  id: string;
  code: string;
  exp: number;
  createdAt: number;
}

/** Invite codes: 8 letters/digits without look-alikes, shown as XXXX-XXXX (40 bits). */
const INVITE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export function normalizeInviteCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatInviteCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

function newInviteCode(): string {
  // 256 % 31 isn't 0: rejection sampling keeps every letter equally likely
  let code = "";
  while (code.length < 8) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && code.length < 8) code += INVITE_ALPHABET[b % 31];
    }
  }
  return code;
}

const DEFAULT_SETTINGS: Settings = { realMap: false };

type Expiring = { exp: number; sealed: string };

/** `forAll`: refused whoever asks, until then or until the passphrase is changed */
export type PassphraseResult = { ok: true } | { ok: false; retryAfterMs?: number; forAll?: true };

/** The bucket of everyone's wrong passphrases */
const WRONG = "wrong-passphrases";

export type RateResult = { ok: true } | { ok: false; retryAfterMs: number };

export type LoginTurn =
  | { ok: true }
  | { ok: false; scope: "signin" | "server"; retryAfterMs: number };

export class Vault {
  private sealer: Sealer;
  private refreshing: Promise<Tokens | null> | undefined;
  /** Bumped when tokens are stored or cleared, so a slow refresh can't overwrite that */
  private tokenGeneration = 0;
  /** Counters change one at a time: parallel guesses must each count */
  private queue: Promise<unknown> = Promise.resolve();
  private lastSweep = new Map<string, number>();

  constructor(
    private storage: VaultStorage,
    private secrets: {
      passphrase?: string;
      /** The key, or a loader for the generated one */
      encryptionKey?: string | (() => Promise<string | undefined>);
    },
    private now: () => number = Date.now,
    /** Refreshes the OAuth2 token when it's about to expire (GarminClient.resume) */
    private refresh: (tokens: Tokens) => Promise<Tokens> = refreshWithClient,
  ) {
    this.sealer = new Sealer(secrets.encryptionKey);
  }

  // ── Owner passphrase ──────────────────────────────

  /**
   * Constant-time check; 5 failures lock that client (a hash of the IP) out for
   * 15 minutes, 50 from everyone in 24 hours lock everyone out. A stranger can
   * cause that, so a new passphrase ends it: only the owner can set one.
   */
  checkPassphrase(input: string, client = ""): Promise<PassphraseResult> {
    return this.serial(async () => {
      const passphrase = this.secrets.passphrase ?? "";
      await this.noticeNewPassphrase(passphrase);
      const full = async (): Promise<PassphraseResult | null> => {
        const times = await this.recent(WRONG, LIMITS.dayMs);
        const retryAfterMs = this.wait(times, LIMITS.maxFailuresPerDay, LIMITS.dayMs);
        return retryAfterMs ? { ok: false, retryAfterMs, forAll: true } : null;
      };
      const refused = await full();
      if (refused) return refused;
      const result = await this.guardedNow(
        client,
        async () => {
          if (passphrase && (await constantTimeEqual(input, passphrase))) return true;
          await this.record(WRONG, await this.recent(WRONG, LIMITS.dayMs), LIMITS.dayMs);
          return false;
        },
        true,
      );
      // The last one that fits says that it was
      return result.ok ? result : ((await full()) ?? result);
    });
  }

  /** Every lockout ends with the passphrase it was for. Kept as an HMAC, never as itself. */
  private async noticeNewPassphrase(passphrase: string): Promise<void> {
    const mark = (await this.sealer.sign(`owner-passphrase:${passphrase}`)).split(".")[1]!;
    const before = await this.storage.get<string>("passphrase-mark");
    if (before === mark) return;
    // Nothing to compare with after an update from 0.18 and before: the lockouts stay
    if (before !== undefined) {
      await this.storage.delete(`rate:${WRONG}`);
      for (const key of (await this.storage.list({ prefix: "passphrase:" })).keys()) {
        await this.storage.delete(key);
      }
    }
    await this.storage.put("passphrase-mark", mark);
  }

  /**
   * Whether `code` is an open invite. Wrong codes count toward the same
   * lockout of a client as wrong passphrases, so guesses can't alternate
   * between them; a right one doesn't reset it, or an invited person could
   * guess on. The lockout of everyone is for the passphrase only: a code is too
   * long to guess, and strangers can't keep invited people out.
   */
  checkInvite(code: string, client = ""): Promise<PassphraseResult> {
    return this.serial(() =>
      this.guardedNow(client, async () => (await this.findInvite(code)) !== null, false),
    );
  }

  /**
   * One at a time: a check awaits WebCrypto, which lets other requests in
   * between reading a count and writing it back.
   */
  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** Runs `test` under the per-client failure count and lockout. */
  private async guardedNow(
    client: string,
    test: () => Promise<boolean>,
    resets: boolean,
  ): Promise<PassphraseResult> {
    const key = `passphrase:${client}`;
    const now = this.now();
    const saved = await this.storage.get<{ failures: number; lockedUntil?: number; exp: number }>(
      key,
    );
    // Failures older than the lockout window don't count any more
    const state = saved && saved.exp > now ? saved : { failures: 0, lockedUntil: undefined };
    if (state.lockedUntil && state.lockedUntil > now) {
      return { ok: false, retryAfterMs: state.lockedUntil - now };
    }
    if (await test()) {
      if (resets) await this.storage.delete(key);
      return { ok: true };
    }
    const failures = (state.lockedUntil ? 0 : state.failures) + 1;
    await this.sweep("passphrase:");
    if (failures >= LIMITS.maxFailures) {
      const lockedUntil = now + LIMITS.lockoutMs;
      await this.storage.put(key, { failures: 0, lockedUntil, exp: lockedUntil });
      return { ok: false, retryAfterMs: LIMITS.lockoutMs };
    }
    await this.storage.put(key, { failures, exp: now + LIMITS.lockoutMs });
    return { ok: false };
  }

  // ── Rate limits ───────────────────────────────────

  /** Counts one event in `bucket`; refused when the last `windowMs` had `limit` of them. */
  rateLimit(bucket: string, limit: number, windowMs: number): Promise<RateResult> {
    return this.serial(async () => {
      const times = await this.recent(bucket, windowMs);
      const retryAfterMs = this.wait(times, limit, windowMs);
      if (retryAfterMs) return { ok: false, retryAfterMs };
      await this.sweep("rate:");
      await this.record(bucket, times, windowMs);
      return { ok: true };
    });
  }

  /**
   * Reserves one Garmin login from a sign-in page before it's made, so guesses
   * sent together can't pass the limits: 5 per sign-in, 5 per one-time link
   * (across the sign-ins it opens), 20 in any 15 minutes in all. `from`: "known"
   * gave the password, an invite or a link; "open" is anyone (a returning
   * member too, until Garmin answers), counted apart so a stranger can't use up
   * the logins of the others.
   */
  reserveGarminLogin(
    signIn: string,
    from: "known" | "open",
    linkNonce?: string,
  ): Promise<LoginTurn> {
    return this.serial(async () => {
      const own = {
        limit: LIMITS.maxAttempts,
        windowMs: LIMITS.signInMs,
        scope: "signin" as const,
      };
      const buckets = [
        { name: `login:tx:${signIn}`, ...own },
        ...(linkNonce ? [{ name: `login:link:${linkNonce}`, ...own }] : []),
        {
          name: `login:${from}`,
          limit: LIMITS.maxLoginsPerWindow,
          windowMs: LIMITS.loginWindowMs,
          scope: "server" as const,
        },
      ];
      const reserved: { name: string; times: number[]; windowMs: number }[] = [];
      for (const { name, limit, windowMs, scope } of buckets) {
        const times = await this.recent(name, windowMs);
        const retryAfterMs = this.wait(times, limit, windowMs);
        if (retryAfterMs) return { ok: false, scope, retryAfterMs };
        reserved.push({ name, times, windowMs });
      }
      await this.sweep("rate:");
      for (const { name, times, windowMs } of reserved) await this.record(name, times, windowMs);
      return { ok: true };
    });
  }

  /** When a bucket's events in the last `windowMs` were, oldest first. */
  private async recent(name: string, windowMs: number): Promise<number[]> {
    const rec = await this.storage.get<{ times?: number[]; count: number; exp: number }>(
      `rate:${name}`,
    );
    if (!rec) return [];
    // 0.17 and before kept how many there were since the window began
    const times = rec.times ?? Array<number>(rec.count).fill(rec.exp - windowMs);
    return times.filter((at) => at > this.now() - windowMs);
  }

  /** How long until another event fits; 0 when it does now. */
  private wait(times: number[], limit: number, windowMs: number): number {
    return times.length < limit ? 0 : times.at(-limit)! + windowMs - this.now();
  }

  private async record(name: string, times: number[], windowMs: number): Promise<void> {
    const now = this.now();
    // `count` is what a server set back to an older version reads
    const rec = { times: [...times, now], count: times.length + 1, exp: now + windowMs };
    await this.storage.put(`rate:${name}`, rec);
  }

  // ── Garmin tokens and owner ───────────────────────

  /** The tokens; null when there are none or they can't be opened (the key changed). */
  async loadTokens(): Promise<Tokens | null> {
    return (await this.currentTokens()).tokens;
  }

  /**
   * The tokens and the generation they belong to. Opening them awaits
   * WebCrypto, which lets other requests in: if tokens were saved or cleared
   * meanwhile, they're read again.
   */
  private async currentTokens(): Promise<{ tokens: Tokens | null; generation: number }> {
    for (;;) {
      const generation = this.tokenGeneration;
      const sealed = await this.storage.get<string>("tokens");
      if (!sealed) return { tokens: null, generation };
      try {
        const tokens = await this.sealer.open<Tokens>("tokens", sealed);
        if (generation === this.tokenGeneration) return { tokens, generation };
      } catch (err) {
        if (!(err instanceof UnsealError)) throw err;
        if (generation === this.tokenGeneration) {
          // Sealed under another key: useless now, sign in again
          this.tokenGeneration++;
          await this.storage.delete("tokens");
          return { tokens: null, generation: this.tokenGeneration };
        }
      }
    }
  }

  /** Stores the tokens; false when this vault's member was removed. */
  async saveTokens(tokens: Tokens): Promise<boolean> {
    const sealed = await this.sealer.seal("tokens", tokens);
    // Only storage calls from here to the put, so no other request runs in
    // between: a removal can't slip past the check
    if (await this.isRemoved()) return false;
    // Bumped at the put, not before sealing: a refresh that read the old tokens
    // while these were being sealed must see the change
    this.tokenGeneration++;
    await this.storage.put("tokens", sealed);
    return true;
  }

  async clearTokens(): Promise<void> {
    this.tokenGeneration++;
    await this.storage.delete("tokens");
    // Ends a login that's still at Garmin too (keepAccount)
    if (!(await this.isRemoved())) await this.storage.put("signed-out", this.now());
  }

  /**
   * Tokens a request's client refreshed itself (after a 401): kept only while
   * the tokens it started from are still the stored ones, so a refresh can't
   * undo a logout or replace another account that signed in meanwhile. False
   * when that account was signed out or replaced: the request must stop using it.
   */
  async saveRefreshedTokens(tokens: Tokens): Promise<boolean> {
    const sameAccount = (stored: Tokens | null) =>
      stored?.oauth1.oauth_token === tokens.oauth1.oauth_token;
    const { tokens: stored, generation } = await this.currentTokens();
    if (!sameAccount(stored)) return false;
    if (await this.saveTokensIfCurrent(tokens, generation)) return true;
    // Saved over meanwhile: still fine if it's the same account (another request's refresh)
    return sameAccount(await this.loadTokens());
  }

  /** Saves tokens unless others were saved or cleared since `generation`. */
  private async saveTokensIfCurrent(tokens: Tokens, generation: number): Promise<boolean> {
    // Sealing awaits WebCrypto, which lets other requests in: check after it,
    // with nothing awaited between the check and the put
    const sealed = await this.sealer.seal("tokens", tokens);
    if (generation !== this.tokenGeneration) return false;
    this.tokenGeneration++;
    await this.storage.put("tokens", sealed);
    return true;
  }

  /**
   * The tokens, refreshed first when the OAuth2 token is about to expire.
   * Requests running at the same time share one refresh.
   */
  freshTokens(): Promise<Tokens | null> {
    this.refreshing ??= (async () => {
      const { tokens, generation } = await this.currentTokens();
      if (!tokens || tokens.oauth2.expires_at - 60 > this.now() / 1000) return tokens;
      try {
        const fresh = await this.refresh(tokens);
        // Signed out or in again meanwhile: that wins over this refresh
        return (await this.saveTokensIfCurrent(fresh, generation)) ? fresh : this.loadTokens();
      } catch {
        // The request's own client retries, and its tool says why if that fails too;
        // after a sign-out or another sign-in meanwhile, only what's stored now counts
        return generation === this.tokenGeneration ? tokens : this.loadTokens();
      }
    })().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  /**
   * Keeps a sign-in: account, tokens and name in one step, so neither a move to
   * another account nor a removal can come in between. A logout since it started
   * wins over it.
   */
  async keepAccount({
    garminId,
    tokens,
    name,
    startedAt,
  }: SignedIn): Promise<"kept" | "other" | "removed" | "signed-out"> {
    const sealed = await this.sealer.seal("tokens", tokens);
    // Only storage calls from here on, so no other request runs in between
    if (await this.isRemoved()) return "removed";
    const signedOut = await this.storage.get<number>("signed-out");
    if (signedOut !== undefined && signedOut > startedAt) return "signed-out";
    if (!(await this.bindOwner(garminId))) return "other";
    this.tokenGeneration++;
    await this.storage.put("tokens", sealed);
    if (name) await this.storage.put("name", name);
    return "kept";
  }

  /**
   * Records the Garmin account on the first sign-in; afterwards only that
   * account may sign in. False when `garminId` is another account, or a member's.
   */
  async bindOwner(garminId: string): Promise<boolean> {
    const owner = await this.getOwner();
    if (owner !== undefined || (await this.findMemberByGarmin(garminId))) return owner === garminId;
    await this.storage.put("owner", garminId);
    return true;
  }

  /** The Garmin account this vault belongs to, once someone signed in. */
  async getOwner(): Promise<string | undefined> {
    return this.storage.get<string>("owner");
  }

  /**
   * Moves this server to another Garmin account (the owner confirmed it with the
   * passphrase), under its own name: the old account's is forgotten. All in one
   * step, so the server never has one account's name and another's data. When a
   * member has this account by now, nothing changes and the member is returned.
   */
  async moveTo({
    garminId,
    tokens,
    name,
  }: NonNullable<SignInTransaction["switchTo"]>): Promise<Member | null> {
    const sealed = await this.sealer.seal("tokens", tokens);
    // Only storage calls from here on, so no other request runs in between
    const member = await this.findMemberByGarmin(garminId);
    if (member) return member;
    this.tokenGeneration++;
    await this.storage.put("owner", garminId);
    await this.endOldGrants();
    await this.storage.put("tokens", sealed);
    if (name) await this.storage.put("name", name);
    else await this.storage.delete("name");
    return null;
  }

  /**
   * Whether an assistant connected as the owner without the password still is:
   * `by` is the Garmin account it was done with, which has to be the owner's
   * now. Without `by` it's from 0.17 or before, which didn't say how: those
   * count until the server moves to another account, or endOldGrants().
   */
  async ownerGrantStands(by?: string): Promise<boolean> {
    if (by === undefined) return !(await this.storage.get<boolean>("old-grants-ended"));
    return (await this.getOwner()) === by;
  }

  async endOldGrants(): Promise<void> {
    await this.storage.put("old-grants-ended", true);
  }

  // ── Settings ──────────────────────────────────────

  async getSettings(): Promise<Settings> {
    return { ...DEFAULT_SETTINGS, ...(await this.storage.get<Partial<Settings>>("settings")) };
  }

  async updateSettings(patch: Partial<Settings>): Promise<Settings> {
    const next = { ...(await this.getSettings()), ...patch };
    await this.storage.put("settings", next);
    return next;
  }

  /** The owner's time zone, from where their browser last signed in. */
  async getTimeZone(): Promise<string | undefined> {
    return this.storage.get<string>("time-zone");
  }

  async setTimeZone(timeZone: string): Promise<void> {
    if (await this.isRemoved()) return;
    await this.storage.put("time-zone", timeZone);
  }

  /** The latest release GitHub told about, and whether that's recent. Null before the first answer. */
  async getLatest(): Promise<Latest | null> {
    const latest = await this.storage.get<{ version: string; at: number }>("latest");
    if (!latest) return null;
    return { version: latest.version, recent: this.now() - latest.at < LIMITS.latestMs };
  }

  async setLatest(version: string): Promise<void> {
    await this.storage.put("latest", { version, at: this.now() });
  }

  /** The account's name from its Garmin profile, for the owner page. */
  async getName(): Promise<string | undefined> {
    return this.storage.get<string>("name");
  }

  async setName(name: string): Promise<void> {
    if (await this.isRemoved()) return;
    await this.storage.put("name", name);
  }

  /**
   * Deletes everything in this vault (a member who was removed) and marks it
   * removed, so a sign-in still in progress can't store anything in it again.
   */
  async wipe(): Promise<void> {
    this.tokenGeneration++;
    for (const key of (await this.storage.list({ prefix: "" })).keys()) {
      await this.storage.delete(key);
    }
    await this.storage.put("removed", true);
  }

  private async isRemoved(): Promise<boolean> {
    return (await this.storage.get<boolean>("removed")) === true;
  }

  // ── Household (owner's vault) ─────────────────────

  /** A new invite code, good for a week and used once. Null when too many are open. */
  async createInvite(): Promise<Invite | null> {
    const open = await this.listInvites();
    if (open.length >= LIMITS.maxInvites) return null;
    const code = newInviteCode();
    const id = (await sha256Hex(code)).slice(0, 16);
    const createdAt = this.now();
    const exp = createdAt + LIMITS.inviteMs;
    await this.storage.put(`invite:${id}`, {
      exp,
      createdAt,
      sealed: await this.sealer.seal(`invite:${id}`, code),
    });
    return { id, code, exp, createdAt };
  }

  /** Open invites, newest first. */
  async listInvites(): Promise<Invite[]> {
    await this.sweep("invite:");
    const invites: Invite[] = [];
    const recs = await this.storage.list<{ exp: number; createdAt: number; sealed: string }>({
      prefix: "invite:",
    });
    for (const [key, rec] of recs) {
      if (rec.exp <= this.now()) continue;
      const id = key.slice("invite:".length);
      try {
        const code = await this.sealer.open<string>(key, rec.sealed);
        invites.push({ id, code, exp: rec.exp, createdAt: rec.createdAt });
      } catch (err) {
        if (!(err instanceof UnsealError)) throw err;
        await this.storage.delete(key);
      }
    }
    return invites.sort((a, b) => b.createdAt - a.createdAt);
  }

  async cancelInvite(id: string): Promise<void> {
    await this.storage.delete(`invite:${id}`);
  }

  /** The open invite with this code, else null. */
  async findInvite(input: string): Promise<Invite | null> {
    const code = normalizeInviteCode(input);
    if (code.length !== 8) return null;
    const id = (await sha256Hex(code)).slice(0, 16);
    const rec = await this.storage.get<{ exp: number; createdAt: number }>(`invite:${id}`);
    if (!rec || rec.exp <= this.now()) return null;
    return { id, code, exp: rec.exp, createdAt: rec.createdAt };
  }

  /**
   * Adds a member for a Garmin account with an open invite and uses the
   * invite up, in one request: two people can't both join with one invite.
   * "invite" when it isn't open; "owner" when the account is the owner's, and
   * "full" when the household is (the invite stays open).
   */
  async joinWithInvite(
    input: string,
    garminId: string,
    name?: string,
  ): Promise<Member | "invite" | "owner" | "full"> {
    const code = normalizeInviteCode(input);
    if (code.length !== 8) return "invite";
    const id = (await sha256Hex(code)).slice(0, 16);
    // Only storage calls from here on, so no other request runs in between
    const rec = await this.storage.get<{ exp: number }>(`invite:${id}`);
    if (!rec || rec.exp <= this.now()) return "invite";
    if ((await this.getOwner()) === garminId) return "owner";
    const member = await this.addMember(garminId, name);
    if (!member) return "full";
    await this.storage.delete(`invite:${id}`);
    return member;
  }

  /** True once per open invite. */
  async consumeInvite(input: string): Promise<boolean> {
    const invite = await this.findInvite(input);
    if (!invite) return false;
    await this.storage.delete(`invite:${invite.id}`);
    return true;
  }

  /** Nobody has joined and no invite is open: whoever connects is the owner. */
  async onlyOwner(): Promise<boolean> {
    // Both at once: someone joining in between would be in neither
    const [members, invites] = await Promise.all([
      this.storage.list({ prefix: "member:" }),
      this.storage.list<{ exp: number }>({ prefix: "invite:" }),
    ]);
    return members.size === 0 && [...invites.values()].every((i) => i.exp <= this.now());
  }

  async listMembers(): Promise<Member[]> {
    const recs = await this.storage.list<Member>({ prefix: "member:" });
    return [...recs.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }

  async getMember(id: string): Promise<Member | null> {
    return (await this.storage.get<Member>(`member:${id}`)) ?? null;
  }

  async findMemberByGarmin(garminId: string): Promise<Member | null> {
    return (await this.listMembers()).find((m) => m.garminId === garminId) ?? null;
  }

  /** Adds a member for a Garmin account; null when the household is full. */
  async addMember(garminId: string, name?: string): Promise<Member | null> {
    const existing = await this.findMemberByGarmin(garminId);
    if (existing) return existing;
    if ((await this.listMembers()).length >= LIMITS.maxMembers) return null;
    const member: Member = {
      id: randomId(),
      garminId,
      joinedAt: this.now(),
      ...(name && { name }),
    };
    await this.storage.put(`member:${member.id}`, member);
    return member;
  }

  async renameMember(id: string, name: string): Promise<void> {
    const member = await this.getMember(id);
    if (member) await this.storage.put(`member:${id}`, { ...member, name });
  }

  async removeMember(id: string): Promise<void> {
    await this.storage.delete(`member:${id}`);
  }

  // ── Owner page sessions ───────────────────────────

  /** A new owner-page session; the browser keeps the returned secret in a cookie. */
  async createSession(): Promise<string> {
    const secret = randomId();
    await this.sweep("session:");
    await this.storage.put(`session:${await sha256Hex(secret)}`, {
      exp: this.now() + LIMITS.sessionMs,
    });
    return secret;
  }

  async checkSession(secret: string): Promise<boolean> {
    if (!secret) return false;
    const rec = await this.storage.get<{ exp: number }>(`session:${await sha256Hex(secret)}`);
    return !!rec && rec.exp > this.now();
  }

  async endSession(secret: string): Promise<void> {
    await this.storage.delete(`session:${await sha256Hex(secret)}`);
  }

  // ── Sign-ins in progress ──────────────────────────

  /** A new sign-in; its later steps go through updateSignIn. */
  async putSignIn(id: string, tx: SignInTransaction): Promise<void> {
    await this.putExpiring(`tx:${id}`, tx, LIMITS.signInMs);
  }

  getSignIn(id: string): Promise<SignInTransaction | null> {
    return this.getExpiring<SignInTransaction>(`tx:${id}`);
  }

  /**
   * A later step of a sign-in, saved only if no other was since the request
   * loaded it: a slow request must not bring an ended sign-in back, nor undo a
   * step made meanwhile. Its end stays the same.
   */
  updateSignIn(id: string, tx: SignInTransaction): Promise<boolean> {
    const key = `tx:${id}`;
    return this.serial(async () => {
      const saved = await this.storage.get<Expiring>(key);
      const current = await this.getSignIn(id);
      if (!saved || !current || current.rev !== tx.rev) return false;
      const next = { ...tx, rev: (tx.rev ?? 0) + 1 };
      await this.storage.put(key, { exp: saved.exp, sealed: await this.sealer.seal(key, next) });
      return true;
    });
  }

  /** Ends a sign-in; with `loaded`, only if no step was saved since that was read. */
  deleteSignIn(id: string, loaded?: SignInTransaction): Promise<boolean> {
    return this.serial(async () => {
      if (loaded) {
        const current = await this.getSignIn(id);
        if (current && current.rev !== loaded.rev) return false;
      }
      await this.storage.delete(`tx:${id}`);
      return true;
    });
  }

  /** The in-app sign-in's MFA state (one at a time), until a code is accepted. */
  async putAppMfa(state: MfaState): Promise<void> {
    await this.putExpiring("app-mfa", state, LIMITS.signInMs);
  }

  getAppMfa(): Promise<MfaState | null> {
    return this.getExpiring<MfaState>("app-mfa");
  }

  async clearAppMfa(): Promise<void> {
    await this.storage.delete("app-mfa");
  }

  // ── One-time sign-in links ────────────────────────

  /** A single-use nonce for a sign-in link, valid for 10 minutes. */
  async issueLinkNonce(): Promise<{ nonce: string; exp: number }> {
    const nonce = randomId();
    const exp = this.now() + LIMITS.signInMs;
    await this.sweep("link:");
    await this.storage.put(`link:${nonce}`, { exp });
    return { nonce, exp };
  }

  /** True while the nonce is unexpired and unused. */
  async peekLinkNonce(nonce: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number }>(`link:${nonce}`);
    return !!rec && rec.exp > this.now();
  }

  /**
   * Reserves the link for the sign-in `by` while it keeps the account, so two
   * tabs, or one form sent twice, can't both finish with one link. False when
   * the link is used, expired, or reserved already.
   */
  async claimLinkNonce(nonce: string, by: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number; claimedBy?: string }>(`link:${nonce}`);
    if (!rec || rec.exp <= this.now() || rec.claimedBy) return false;
    await this.storage.put(`link:${nonce}`, { ...rec, claimedBy: by });
    return true;
  }

  /** Frees the link for other sign-ins after the sign-in `by` failed. */
  async releaseLinkNonce(nonce: string, by: string): Promise<void> {
    const rec = await this.storage.get<{ exp: number; claimedBy?: string }>(`link:${nonce}`);
    if (rec?.claimedBy === by) await this.storage.put(`link:${nonce}`, { exp: rec.exp });
  }

  /** True once per unexpired nonce. */
  async consumeLinkNonce(nonce: string): Promise<boolean> {
    const rec = await this.storage.get<{ exp: number }>(`link:${nonce}`);
    if (!rec) return false;
    await this.storage.delete(`link:${nonce}`);
    return rec.exp > this.now();
  }

  // ── In-app login key ──────────────────────────────

  /**
   * A fresh RSA-OAEP (SHA-256) key pair; returns the public key as base64
   * SPKI DER. The private key is kept sealed for 5 minutes and used once.
   */
  async issueLoginKey(): Promise<string> {
    const pair = (await crypto.subtle.generateKey(
      {
        name: "RSA-OAEP",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["encrypt", "decrypt"],
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
      (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
    );
    await this.putExpiring("login-key", toBase64(pkcs8), LIMITS.loginKeyMs);
    const spki = (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer;
    return toBase64(new Uint8Array(spki));
  }

  /** Decrypt a base64 RSA-OAEP ciphertext with the login key, which is then gone. */
  async decryptWithLoginKey(ciphertext: string): Promise<string> {
    const pkcs8 = await this.getExpiring<string>("login-key");
    await this.storage.delete("login-key");
    if (!pkcs8) throw new Error("Login key expired, please try again");
    const key = await crypto.subtle.importKey(
      "pkcs8",
      fromBase64(pkcs8),
      { name: "RSA-OAEP", hash: "SHA-256" },
      false,
      ["decrypt"],
    );
    const pt = await crypto.subtle.decrypt({ name: "RSA-OAEP" }, key, fromBase64(ciphertext));
    return new TextDecoder().decode(pt);
  }

  // ── Expiring sealed records ───────────────────────

  private async putExpiring(key: string, value: unknown, ttlMs: number): Promise<void> {
    await this.sweep(key.startsWith("tx:") ? "tx:" : key);
    const rec: Expiring = { exp: this.now() + ttlMs, sealed: await this.sealer.seal(key, value) };
    if (await this.isRemoved()) return;
    await this.storage.put(key, rec);
  }

  private async getExpiring<T>(key: string): Promise<T | null> {
    const rec = await this.storage.get<Expiring>(key);
    if (!rec) return null;
    if (rec.exp <= this.now()) {
      await this.storage.delete(key);
      return null;
    }
    try {
      return await this.sealer.open<T>(key, rec.sealed);
    } catch (err) {
      if (!(err instanceof UnsealError)) throw err;
      await this.storage.delete(key);
      return null;
    }
  }

  /**
   * Deletes expired records under a prefix, so abandoned sign-ins don't pile
   * up. It reads every record there, so at most every 10 minutes; readers
   * check the expiry themselves.
   */
  private async sweep(prefix: string): Promise<void> {
    const now = this.now();
    if (now - (this.lastSweep.get(prefix) ?? -Infinity) < LIMITS.sweepEveryMs) return;
    this.lastSweep.set(prefix, now);
    for (const [key, rec] of await this.storage.list<{ exp?: number }>({ prefix })) {
      if (typeof rec?.exp === "number" && rec.exp <= now) await this.storage.delete(key);
    }
  }
}

/** Token storage held in memory: sign-ins happen here before the vault keeps them. */
export function memoryTokenStorage(initial?: Tokens): TokenStorage & { current(): Tokens | null } {
  let tokens: Tokens | null = initial ?? null;
  return {
    save: async (oauth1, oauth2) => {
      tokens = { oauth1, oauth2 };
    },
    load: async () => tokens,
    clear: async () => {
      tokens = null;
    },
    current: () => tokens,
  };
}

async function refreshWithClient(tokens: Tokens): Promise<Tokens> {
  const storage = memoryTokenStorage(tokens);
  await new GarminClient({ storage }).resume();
  return storage.current() ?? tokens;
}

async function sha256Hex(s: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...d].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
