/** The stdio build's own parts: saved tokens and signing in, in a temporary folder. */
import { constants, createPublicKey, publicEncrypt } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { FileTokenStorage } from "garmin-connect/node";
import {
  fakeTokenStorage,
  garminMockServer,
} from "../packages/garmin-connect/tests/helpers/msw.ts";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";
import { FakeGarmin } from "./support/garmin.ts";

const dir = mkdtempSync(join(tmpdir(), "garmin-local-"));
process.env.GARMIN_TOKEN_PATH = dir;
const garmin = garminMockServer();
let client: Client;

beforeAll(async () => {
  garmin.listen({ onUnhandledRequest: "error" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
});
afterAll(() => garmin.close());

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const { content, isError } = result as { content: { text: string }[]; isError?: boolean };
  return { text: content[0]!.text, isError: isError === true };
}

describe("a saved sign-in that can't be read", () => {
  beforeEach(() => writeFileSync(join(dir, "oauth1_token.json"), "{"));
  afterAll(() => rmSync(join(dir, "oauth1_token.json")));

  // One tool of each kind: with a view, data only, workouts
  it.each([
    ["get-steps", { date: "2026-10-01" }],
    ["get-devices", {}],
    ["list-workouts", {}],
  ])("%s says so instead of asking for a sign-in", async (name, args) => {
    const { text, isError } = await call(name, args);
    expect(isError).toBe(true);
    expect(text).toContain("oauth1_token.json is damaged");
    expect(text).not.toMatch(/not.?(signed|authenticated)/i);
  });

  it("garmin-check-auth gives the reason, and the app still shows its form", async () => {
    const answer = JSON.parse((await call("garmin-check-auth")).text);
    expect(answer).toEqual({
      authenticated: false,
      error: expect.stringContaining("is damaged"),
    });
  });
});

describe("another assistant's process with the same saved sign-in", () => {
  const elsewhere = new FileTokenStorage(dir);
  const signIn = async () => {
    const tokens = (await fakeTokenStorage().load())!;
    await elsewhere.save(tokens.oauth1, tokens.oauth2!);
  };

  it("leaves files this one can't read: that's said, instead of going on with the old sign-in", async () => {
    await signIn();
    expect((await call("get-devices")).isError).toBe(false);
    writeFileSync(join(dir, "oauth1_token.json"), "{");
    expect((await call("get-devices")).text).toContain("oauth1_token.json is damaged");
    expect(JSON.parse((await call("garmin-check-auth")).text)).toEqual({
      authenticated: false,
      error: expect.stringContaining("is damaged"),
    });
    await signIn();
    expect((await call("get-devices")).isError).toBe(false);
  });

  it("signs this one in and out too", async () => {
    await signIn();
    expect((await call("get-devices")).isError).toBe(false);
    await elsewhere.clear();
    const { text, isError } = await call("get-devices");
    expect(isError).toBe(true);
    expect(text).toContain("Not signed in to Garmin Connect.");
    await signIn();
    expect((await call("get-devices")).isError).toBe(false);
    await elsewhere.clear();
  });
});

describe("nobody is signed in", () => {
  // One tool of each kind: with a view, data only, workouts, a write
  it.each([
    ["get-steps", { date: "2026-10-01" }],
    ["get-devices", {}],
    ["list-workouts", {}],
    ["delete-workout", { workoutId: 1 }],
  ])("%s answers at once with a link to a page on this computer", async (name, args) => {
    const { text, isError } = await call(name, args);
    expect(isError).toBe(true);
    const link = /open (\S+) \(valid/.exec(text)?.[1];
    expect(link).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/signin\?t=[\w-]{22}$/);
    expect(text).toContain(
      `Not signed in to Garmin Connect. Sign in with the form in the app, or open ${link} (valid for 10 minutes), then try again.`,
    );
  });
});

describe("the app's form", () => {
  const formLogin = async (email: string, password: string) => {
    const { publicKey } = JSON.parse((await call("garmin-get-login-key")).text);
    const key = createPublicKey({
      key: Buffer.from(publicKey, "base64"),
      format: "der",
      type: "spki",
    });
    const encryptedPassword = publicEncrypt(
      { key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" },
      Buffer.from(password),
    ).toString("base64");
    return call("garmin-login", { email, encryptedPassword });
  };
  const garminSso = new FakeGarmin();
  beforeEach(() =>
    vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
      garminSso.answer(new Request(url, init)),
    ),
  );
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("doesn't keep a login that was still at Garmin when someone logged out", async () => {
    let logOut: (() => Promise<unknown>) | undefined;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.includes("/oauth/exchange/")) await logOut?.();
      return garminSso.answer(new Request(url, init));
    });
    const isSignedIn = async () =>
      JSON.parse((await call("garmin-check-auth")).text).authenticated as boolean;
    for (logOut of [
      () => call("garmin-logout"),
      // From another assistant
      () => new FileTokenStorage(dir).clear(),
      // And then started another login, which waits for its code
      async () => {
        await call("garmin-logout");
        await formLogin("mfa@example.com", "pw");
      },
    ]) {
      const login = await formLogin("runner@example.com", "pw");
      expect(login.isError).toBe(true);
      expect(login.text).toContain("You logged out while this login was running");
      expect(await isSignedIn()).toBe(false);

      await formLogin("mfa@example.com", "pw");
      expect((await call("garmin-submit-mfa", { code: "123456" })).isError).toBe(true);
      expect(await isSignedIn()).toBe(false);
    }
    logOut = undefined;
    await formLogin("runner@example.com", "pw");
    expect(await isSignedIn()).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(["oauth1_token.json", "oauth2_token.json"]);
    await call("garmin-logout");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("signs in with Garmin's code, again after a mistyped one, and the tools then work", async () => {
    expect((await formLogin("mfa@example.com", "pw")).text).toBe('{"status":"needs_mfa"}');
    const mistyped = await call("garmin-submit-mfa", { code: "000000" });
    expect(mistyped.isError).toBe(true);
    expect((await call("get-devices")).text).toContain("Not signed in");
    expect((await call("garmin-submit-mfa", { code: "123456" })).text).toBe('{"status":"success"}');
    expect((await call("get-devices")).isError).toBe(false);
    await call("garmin-logout");
    expect((await call("get-devices")).text).toContain("Not signed in");
  });

  it("asks to start again when the login waited too long for its code", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await formLogin("mfa@example.com", "pw");
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const { text, isError } = await call("garmin-submit-mfa", { code: "123456" });
    expect(isError).toBe(true);
    expect(text).toContain("The sign-in expired, please start again");
  });
});

describe("the saved token has to be renewed, and Garmin can't do it right now", () => {
  const saved = new FileTokenStorage(dir);
  beforeEach(async () => {
    const { oauth1, oauth2 } = (await fakeTokenStorage().load())!;
    await saved.save(oauth1, { ...oauth2!, expires_at: 1 });
  });
  afterEach(() => vi.unstubAllGlobals());
  afterAll(() => saved.clear());
  const garminAnswers = (status: number) =>
    vi.stubGlobal("fetch", async () => new Response("", { status }));
  const offline = () =>
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND") });
    });

  it.each([
    ["offline", offline, "failed: getaddrinfo ENOTFOUND"],
    ["rate limited", () => garminAnswers(429), "Rate limit exceeded"],
    ["an error at Garmin", () => garminAnswers(503), "API error: 503"],
  ])("%s: says so, and asks for no sign-in", async (_, happens, reason) => {
    happens();
    // One tool of each kind: with a view, data only, workouts
    for (const [name, args] of [
      ["get-steps", { date: "2026-10-01" }],
      ["get-devices", {}],
      ["list-workouts", {}],
    ] as const) {
      const { text, isError } = await call(name, args);
      expect(isError).toBe(true);
      expect(text).toContain(reason);
      expect(text).toContain("You're still signed in: try again in a few minutes.");
      expect(text).not.toMatch(/not.?(signed|authenticated)|signin/i);
    }
    // The app shows its form only for `authenticated: false`
    const check = JSON.parse((await call("garmin-check-auth")).text);
    expect(check).toEqual({ authenticated: true, error: expect.stringContaining(reason) });
  });

  it.each([400, 401, 403])("Garmin refuses it (%i): asks for a new sign-in", async (status) => {
    garminAnswers(status);
    expect((await call("get-devices")).text).toContain("Not signed in to Garmin Connect.");
    expect(JSON.parse((await call("garmin-check-auth")).text)).toEqual({ authenticated: false });
  });
});
