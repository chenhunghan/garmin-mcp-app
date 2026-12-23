/**
 * Every assistant on a computer starts its own process with the same token
 * files. Each GarminClient here is one of those processes: they share the
 * folder and nothing else.
 */
import { chmodSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GarminAuthError, GarminClient } from "../src/index.ts";
import { FileTokenStorage } from "../src/file-storage.ts";
import type { OAuth1Token, OAuth2Token } from "../src/types.ts";

const now = () => Math.floor(Date.now() / 1000);
const oauth1 = (account: string): OAuth1Token => ({
  oauth_token: `token-${account}`,
  oauth_token_secret: "secret",
  domain: "garmin.com",
});
/** Valid for an hour from when it was issued. */
const oauth2 = (access: string, issued = now()): OAuth2Token => ({
  access_token: access,
  token_type: "Bearer",
  refresh_token: "refresh",
  expires_in: 3600,
  expires_at: issued + 3600,
  refresh_token_expires_in: 7200,
  refresh_token_expires_at: issued + 7200,
});
const EXPIRED = now() - 4000;

let dir: string;
let files: FileTokenStorage;
/** Access tokens Garmin no longer accepts */
let rejected: Set<string>;
/** Access tokens that data requests were made with */
let used: string[];
/** Their addresses, without the host */
let paths: string[];
let refreshes: number;
/** Runs while Garmin prepares its answer to a refresh */
let duringRefresh: () => Promise<unknown>;
/** Runs while Garmin prepares its answer to who the user is */
let duringProfile: () => Promise<unknown>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "garmin-shared-"));
  files = new FileTokenStorage(dir);
  rejected = new Set();
  used = [];
  paths = [];
  refreshes = 0;
  duringRefresh = duringProfile = async () => undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const auth = new Headers(init.headers).get("Authorization") ?? "";
    if (url.includes("/oauth/exchange/user/2.0")) {
      const account = /oauth_token="token-(\w+)"/.exec(auth)?.[1];
      const access = `${account}-refreshed-${++refreshes}`;
      await duringRefresh();
      return Response.json({ access_token: access, expires_in: 3600 });
    }
    if (!url.startsWith("https://connectapi.garmin.com/")) throw new Error(`unexpected ${url}`);
    const token = auth.replace("Bearer ", "");
    used.push(token);
    paths.push(new URL(url).pathname);
    if (url.endsWith("/socialProfile")) {
      await duringProfile();
      return Response.json({ displayName: `name-of-${token}`, profileId: 1 });
    }
    return rejected.has(token) ? new Response("", { status: 401 }) : Response.json({ token });
  });
});
afterEach(() => vi.unstubAllGlobals());

const process = () =>
  new GarminClient({
    storagePath: dir,
    oauthConsumer: { consumer_key: "k", consumer_secret: "s" },
  });
const savedAccess = async () => (await files.load())?.oauth2?.access_token;

describe("while one process refreshes the token", () => {
  it("a logout in another one stays", async () => {
    await files.save(oauth1("A"), oauth2("A-old", EXPIRED));
    const one = process();
    duringRefresh = () => process().logout();
    await expect(one.resume()).rejects.toThrow(GarminAuthError);
    expect(readdirSync(dir)).toEqual([]);
    expect(one.isAuthenticated).toBe(false);
  });

  it("a sign-in to another account stays, and is used from the next call on", async () => {
    await files.save(oauth1("A"), oauth2("A-old", EXPIRED));
    const one = process();
    // Older than the refreshed token: whose it is counts first
    duringRefresh = () => files.save(oauth1("B"), oauth2("B", now() - 60));
    await one.resume();
    expect(await files.load()).toMatchObject({
      oauth1: { oauth_token: "token-B" },
      oauth2: { access_token: "B" },
    });
    expect(await one.connectapi("/x")).toEqual({ token: "B" });
  });

  it("the newer of two refreshed tokens stays", async () => {
    await files.save(oauth1("A"), oauth2("A-old", EXPIRED));
    const one = process();
    duringRefresh = () => files.save(oauth1("A"), oauth2("A-newer", now() + 60));
    await one.resume();
    expect(await savedAccess()).toBe("A-newer");
    expect(await one.connectapi("/x")).toEqual({ token: "A-newer" });
  });
});

describe("what another process did is picked up", () => {
  it("a logout, also while this one's token still works", async () => {
    await files.save(oauth1("A"), oauth2("A"));
    const one = process();
    await one.resume();
    await process().logout();
    await expect(one.resume()).rejects.toThrow(GarminAuthError);
    await expect(one.connectapi("/x")).rejects.toThrow("Not authenticated");
  });

  it("another account", async () => {
    await files.save(oauth1("A"), oauth2("A"));
    const one = process();
    await one.resume();
    await files.save(oauth1("B"), oauth2("B"));
    await one.resume();
    expect(await one.connectapi("/x")).toEqual({ token: "B" });
  });

  it("its refreshed token, instead of one more refresh", async () => {
    await files.save(oauth1("A"), oauth2("A-old", now() - 60));
    const [one, other] = [process(), process()];
    await one.resume();
    await other.resume();
    rejected.add("A-old");
    await other.connectapi("/x");
    expect(refreshes).toBe(1);
    expect(await one.connectapi("/x")).toEqual({ token: "A-refreshed-1" });
    expect(refreshes).toBe(1);
  });

  it("but a request that's running doesn't go on with another account", async () => {
    await files.save(oauth1("A"), oauth2("A"));
    const one = process();
    await one.resume();
    rejected.add("A");
    await files.save(oauth1("B"), oauth2("B"));
    await expect(one.connectapi("/x", "POST", {})).rejects.toThrow(GarminAuthError);
    expect(used).toEqual(["A"]);
    // The next one does
    expect(await one.connectapi("/x")).toEqual({ token: "B" });
  });
});

describe("a piece of work with several requests", () => {
  it("is refused the rest when another account is picked up meanwhile", async () => {
    await files.save(oauth1("A"), oauth2("A"));
    const one = process();
    await one.resume();
    const work = one.pinned();
    expect(await work.connectapi("/x")).toEqual({ token: "A" });
    await files.save(oauth1("B"), oauth2("B"));
    // Another piece of work of this process starts
    await one.resume();
    await expect(work.scheduleWorkout(1, "2026-10-05")).rejects.toThrow(GarminAuthError);
    await expect(work.getPersonalRecords()).rejects.toThrow(GarminAuthError);
    expect(paths).not.toContain("/workout-service/schedule/1");
    expect(work.tokens.oauth1?.oauth_token).toBe("token-A");
    expect(await one.pinned().connectapi("/x")).toEqual({ token: "B" });
  });

  it("goes on with a refreshed token, and asks who the user is only once", async () => {
    await files.save(oauth1("A"), oauth2("A", now() - 60));
    const one = process();
    await one.resume();
    await one.pinned().getPersonalRecords();
    const work = one.pinned();
    rejected.add("A");
    expect(await work.connectapi("/x")).toEqual({ token: "A-refreshed-1" });
    await work.getPersonalRecords();
    expect(paths.filter((p) => p.endsWith("/socialProfile"))).toHaveLength(1);
  });

  it("another account isn't asked for with the name of the one before", async () => {
    await files.save(oauth1("A"), oauth2("A"));
    const one = process();
    await one.resume();
    duringProfile = async () => {
      await files.save(oauth1("B"), oauth2("B"));
      await one.resume();
    };
    await expect(one.pinned().getPersonalRecords()).rejects.toThrow(GarminAuthError);
    duringProfile = async () => undefined;
    await one.pinned().getPersonalRecords();
    expect(paths.at(-1)).toBe("/personalrecord-service/personalrecord/prs/name-of-B");
  });
});

describe("a token that can't be saved", () => {
  // Root may write everywhere; Windows has no such permission
  it.skipIf(globalThis.process.platform === "win32" || globalThis.process.getuid?.() === 0)(
    "still serves this process, and isn't replaced by the older saved one",
    async () => {
      await files.save(oauth1("A"), oauth2("A-old", EXPIRED));
      chmodSync(dir, 0o500);
      try {
        const one = process();
        await one.resume();
        await one.resume();
        expect(await one.connectapi("/x")).toEqual({ token: "A-refreshed-1" });
        expect(refreshes).toBe(1);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );
});

describe("changing the files", () => {
  it("takes turns: a logout and a save at the same moment leave nothing behind", async () => {
    for (let i = 0; i < 25; i++) {
      await files.save(oauth1("A"), oauth2("A", now() - 60));
      await Promise.all([
        ...[1, 2, 3].map((n) =>
          new FileTokenStorage(dir).saveRefreshed(oauth1("A"), oauth2(`A${n}`), oauth2("A")),
        ),
        new FileTokenStorage(dir).clear(),
      ]);
      expect(readdirSync(dir)).toEqual([]);
    }
  });

  it("goes on when a process ended without giving its turn back", async () => {
    writeFileSync(join(dir, "garmin-mcp-app.lock"), "gone");
    const real = performance.now.bind(performance);
    const clock = vi.spyOn(performance, "now").mockImplementation(() => real() * 100);
    try {
      await files.save(oauth1("A"), oauth2("A"));
    } finally {
      clock.mockRestore();
    }
    expect(await savedAccess()).toBe("A");
    expect(readdirSync(dir)).not.toContain("garmin-mcp-app.lock");
  });
});
