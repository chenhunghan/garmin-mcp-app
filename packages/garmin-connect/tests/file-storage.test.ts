/**
 * The token files, in temporary folders only: `~` is a made-up home here, so
 * no test can reach the real ~/.garminconnect.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GarminClient, GarminStorageError } from "../src/index.ts";
import { FileTokenStorage } from "../src/file-storage.ts";
import type { OAuth1Token, OAuth2Token } from "../src/types.ts";

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => home.dir,
}));

/** Run before each of these; throwing there is a process that ends at that point. */
const before = vi.hoisted(() => ({
  rename: (): unknown => undefined,
  rm: (_path: string): unknown => undefined,
}));
/** Runs after each read */
const afterRead = vi.hoisted(() => ({ run: (_path: string): unknown => undefined }));
/** How long a new lock is empty before its ID is in it */
const emptyFor = vi.hoisted(() => ({ ms: 0 }));
vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    rename: async (from: string, to: string) => {
      await before.rename();
      return fs.rename(from, to);
    },
    rm: async (path: string, options: object) => {
      await before.rm(path);
      return fs.rm(path, options);
    },
    readFile: async (path: string, encoding: "utf-8") => {
      const content = await fs.readFile(path, encoding).catch((err: Error) => err);
      await afterRead.run(path);
      if (content instanceof Error) throw content;
      return content;
    },
    writeFile: async (path: string, data: string, options: { flag?: string }) => {
      if (emptyFor.ms && path.endsWith(".lock")) {
        await fs.writeFile(path, "", options);
        await sleep(emptyFor.ms);
        return fs.writeFile(path, data);
      }
      return fs.writeFile(path, data, options);
    },
  };
});

/** The tokens of one sign-in; both name it, so a mismatched pair shows. */
const oauth1 = (signIn: string): OAuth1Token => ({
  oauth_token: signIn,
  oauth_token_secret: `secret-${signIn}`,
  domain: "garmin.com",
});
const oauth2 = (signIn: string, issuedAt = 1_800_000_000): OAuth2Token => ({
  access_token: `${signIn}@${issuedAt}`,
  token_type: "Bearer",
  refresh_token: "refresh",
  expires_in: 3600,
  expires_at: issuedAt + 3600,
  refresh_token_expires_in: 7200,
  refresh_token_expires_at: issuedAt + 7200,
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "garmin-files-"));
  home.dir = mkdtempSync(join(tmpdir(), "garmin-home-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  before.rename = before.rm = afterRead.run = () => undefined;
  emptyFor.ms = 0;
});

const file1 = () => join(dir, "oauth1_token.json");
const file2 = () => join(dir, "oauth2_token.json");

describe("where the token files are", () => {
  it("is the user's home folder, also without HOME (Windows)", async () => {
    vi.stubEnv("HOME", undefined);
    await new FileTokenStorage("~/.garminconnect").save(oauth1("A"), oauth2("A"));
    expect(readdirSync(join(home.dir, ".garminconnect")).toSorted()).toEqual([
      "oauth1_token.json",
      "oauth2_token.json",
    ]);
  });

  it("keeps someone signed in whose files are at the root of the drive, and moves them", async () => {
    vi.stubEnv("HOME", undefined);
    // "~/x" without HOME used to be "/x"
    await new FileTokenStorage(dir).save(oauth1("A"), oauth2("A"));
    const storage = new FileTokenStorage(`~${dir}`);
    expect((await storage.load())?.oauth1.oauth_token).toBe("A");
    expect(readdirSync(dir)).toEqual([]);
    expect((await storage.load())?.oauth2?.access_token).toBe(oauth2("A").access_token);
  });

  it("signs out of the files at the root of the drive too", async () => {
    vi.stubEnv("HOME", undefined);
    await new FileTokenStorage(dir).save(oauth1("A"), oauth2("A"));
    const storage = new FileTokenStorage(`~${dir}`);
    await storage.clear();
    expect(await storage.load()).toBeNull();
    expect(readdirSync(dir)).toEqual([]);
  });

  // The move reads the old files several times: something else happens at each of those moments
  it.each([1, 2, 3, 4, 5, 6])(
    "what another process does while they move stays (read %i)",
    async (moment) => {
      vi.stubEnv("HOME", undefined);
      const old = new FileTokenStorage(dir);
      const elsewhere = new FileTokenStorage(`~${dir}`);
      for (const [does, account] of [
        [() => elsewhere.save(oauth1("B"), oauth2("B")), "B"],
        [() => elsewhere.clear(), undefined],
      ] as const) {
        rmSync(join(home.dir, dir), { recursive: true, force: true });
        await old.save(oauth1("A"), oauth2("A"));
        let reads = 0;
        let done: Promise<void> | undefined;
        afterRead.run = async (path) => {
          if (!path.startsWith(join(dir, "oauth")) || ++reads !== moment) return;
          done = does();
          // It may have to wait for its turn
          await Promise.race([done, sleep(100)]);
        };
        await new FileTokenStorage(`~${dir}`).load();
        await done;
        afterRead.run = () => undefined;
        expect((await elsewhere.load())?.oauth1.oauth_token).toBe(account);
        expect((await elsewhere.load())?.oauth2?.access_token).toBe(
          account && oauth2(account).access_token,
        );
      }
    },
  );

  it("keeps the format other tools read (garth, python-garminconnect), for this user only", async () => {
    await new FileTokenStorage(dir).save(oauth1("A"), oauth2("A"));
    const file = join(dir, "oauth2_token.json");
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual(oauth2("A"));
    expect(existsSync(join(dir, "oauth1_token.json"))).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("reading while something else writes", () => {
  it("always finds a whole pair of one sign-in", async () => {
    const writer = new FileTokenStorage(dir);
    await writer.save(oauth1("0"), oauth2("0"));
    let writing = true;
    const writes = (async () => {
      for (let i = 1; i <= 60; i++) await writer.save(oauth1(`${i}`), oauth2(`${i}`));
      writing = false;
    })();
    const reader = new FileTokenStorage(dir);
    const seen = new Set<string>();
    while (writing) {
      const tokens = await reader.load();
      expect(tokens).not.toBeNull();
      const signIn = tokens!.oauth1.oauth_token;
      // Null (get a new one) is fine; another sign-in's token isn't
      if (tokens!.oauth2) expect(tokens!.oauth2.access_token).toBe(oauth2(signIn).access_token);
      seen.add(signIn);
    }
    await writes;
    expect(seen.size).toBeGreaterThan(1);
  });

  it("waits for a program that writes the files in place", async () => {
    writeFileSync(file1(), '{ "oauth_to');
    writeFileSync(file2(), "");
    const loading = new FileTokenStorage(dir).load();
    setTimeout(() => {
      writeFileSync(file1(), JSON.stringify(oauth1("A")));
      writeFileSync(file2(), JSON.stringify(oauth2("A")));
    }, 150);
    expect(await loading).toEqual({ oauth1: oauth1("A"), oauth2: oauth2("A") });
  });
});

describe("files that aren't all there", () => {
  it("no OAuth1 file is signed out", async () => {
    expect(await new FileTokenStorage(dir).load()).toBeNull();
    writeFileSync(file2(), JSON.stringify(oauth2("A")));
    expect(await new FileTokenStorage(dir).load()).toBeNull();
  });

  it("a file that can't be read isn't signed out", async () => {
    mkdirSync(file1());
    await expect(new FileTokenStorage(dir).load()).rejects.toThrow(GarminStorageError);
    await expect(new FileTokenStorage(dir).load()).rejects.toThrow(/EISDIR/);
  });

  it("a damaged file isn't signed out, and its content isn't in the message", async () => {
    writeFileSync(file1(), '{"oauth_token":"private');
    const error = await new FileTokenStorage(dir).load().catch((e: Error) => e);
    expect(error).toBeInstanceOf(GarminStorageError);
    expect((error as Error).message).toContain("oauth1_token.json is damaged");
    expect((error as Error).message).not.toContain("private");
  });

  it("a missing or damaged OAuth2 file is replaced, without signing in again", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (!url.includes("/oauth/exchange/user/2.0")) throw new Error(`unexpected ${url}`);
      return Response.json({ access_token: "new", expires_in: 3600 });
    });
    for (const broken of [() => rmSync(file2()), () => writeFileSync(file2(), '{"access')]) {
      const storage = new FileTokenStorage(dir);
      const oauthConsumer = { consumer_key: "k", consumer_secret: "s" };
      const running = new GarminClient({ storage, oauthConsumer });
      for (const client of [new GarminClient({ storage, oauthConsumer }), running]) {
        await storage.save(oauth1("A"), oauth2("A"));
        await running.resume();
        broken();
        await client.resume();
        expect((await storage.load())?.oauth2?.access_token).toBe("new");
      }
    }
  });

  it.each([
    [1, "A"],
    [2, "B"],
  ])("a sign-in cut off at step %i never pairs up two accounts", async (step, account) => {
    const storage = new FileTokenStorage(dir);
    await storage.save(oauth1("A"), oauth2("A"));
    let steps = 0;
    before.rename = () => {
      if (++steps === step) throw Object.assign(new Error("cut off"), { code: "ECUT" });
    };
    await expect(storage.save(oauth1("B"), oauth2("B"))).rejects.toThrow(/ECUT/);
    expect(await storage.load()).toEqual({ oauth1: oauth1(account), oauth2: null });
  });

  it("signing out leaves no token behind, not even from a write that was cut off", async () => {
    const storage = new FileTokenStorage(dir);
    await storage.save(oauth1("A"), oauth2("A"));
    writeFileSync(`${file2()}.0b1c.tmp`, JSON.stringify(oauth2("A")));
    await storage.clear();
    expect(readdirSync(dir)).toEqual([]);
  });
});

it("a sign-in counts unless someone logged out since it started, whatever others do meanwhile", async () => {
  const [here, elsewhere] = [new FileTokenStorage(dir), new FileTokenStorage(dir)];
  const canceled = await here.startSignIn();
  await elsewhere.clear();
  const later = await elsewhere.startSignIn();
  expect(await canceled.save(oauth1("A"), oauth2("A"))).toBe(false);
  const last = await here.startSignIn();
  expect(await later.save(oauth1("B"), oauth2("B"))).toBe(true);
  expect(await canceled.save(oauth1("A"), oauth2("A"))).toBe(false);
  expect(await here.load()).toEqual({ oauth1: oauth1("B"), oauth2: oauth2("B") });
  expect(await last.save(oauth1("C"), oauth2("C"))).toBe(true);
  expect(await here.load()).toEqual({ oauth1: oauth1("C"), oauth2: oauth2("C") });

  await Promise.all([canceled, later, last].map((signIn) => signIn.end()));
  expect(readdirSync(dir).sort()).toEqual(["oauth1_token.json", "oauth2_token.json"]);
});

describe("several waiting for a process that ended during its turn", () => {
  const lock = () => join(dir, "garmin-mcp-app.lock");
  beforeEach(() => {
    // The five seconds they wait pass in one
    const real = performance.now.bind(performance);
    vi.spyOn(performance, "now").mockImplementation(() => real() * 5);
  });

  // It may have ended before its ID was in the file, and the next one's isn't at once either
  it.each(["its ID", ""])("take turns, also when one of them is slow (%j)", async (left) => {
    writeFileSync(lock(), left);
    emptyFor.ms = 150;
    let slow = true;
    before.rm = async (path) => {
      if (path !== lock() || !slow) return;
      slow = false;
      await sleep(150);
    };
    let [now, most] = [0, 0];
    const turn = async () => {
      most = Math.max(most, ++now);
      await sleep(200);
      now--;
    };
    await Promise.all([1, 2, 3].map(() => new FileTokenStorage(dir)["changing"](turn)));
    expect(most).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("go on when that happened to one of them too", async () => {
    writeFileSync(lock(), "one");
    writeFileSync(`${lock()}.old`, "two");
    await new FileTokenStorage(dir).save(oauth1("A"), oauth2("A"));
    expect(readdirSync(dir).toSorted()).toEqual(["oauth1_token.json", "oauth2_token.json"]);
  });
});
