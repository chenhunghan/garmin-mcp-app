/**
 * The token files, in temporary folders only: `~` is a made-up home here, so
 * no test can reach the real ~/.garminconnect.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileTokenStorage } from "../src/file-storage.ts";
import type { OAuth1Token, OAuth2Token } from "../src/types.ts";

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => home.dir,
}));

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
afterEach(() => vi.unstubAllEnvs());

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

  it("keeps the format other tools read (garth, python-garminconnect), for this user only", async () => {
    await new FileTokenStorage(dir).save(oauth1("A"), oauth2("A"));
    const file = join(dir, "oauth2_token.json");
    expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual(oauth2("A"));
    expect(existsSync(join(dir, "oauth1_token.json"))).toBe(true);
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
