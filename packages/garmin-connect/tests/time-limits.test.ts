/**
 * Garmin takes a request and never answers, or stops in the middle of its
 * answer. Every request ends by itself, nothing is sent twice, and the saved
 * sign-in stays.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GarminClient, GarminNetworkError, GarminUnconfirmedError } from "../src/index.ts";
import { FileTokenStorage } from "../src/node.ts";
import type { MfaState, OAuth1Token, OAuth2Token } from "../src/types.ts";

const oauthConsumer = { consumer_key: "k", consumer_secret: "s" };
const oauth1: OAuth1Token = {
  oauth_token: "saved",
  oauth_token_secret: "s",
  domain: "garmin.com",
};
const oauth2 = (access_token: string, expires_at: number): OAuth2Token => ({
  access_token,
  token_type: "Bearer",
  refresh_token: "r",
  expires_in: 3600,
  expires_at,
  refresh_token_expires_in: 7200,
  refresh_token_expires_at: 2e9,
});

const LOGIN = "POST /sso/signin";
const CODE = "POST /sso/verifyMFA/loginEnterMfaCode";
const TICKET = "GET /oauth-service/oauth/preauthorized";
const EXCHANGE = "POST /oauth-service/oauth/exchange/user/2.0";
const SUCCESS = `<title>Success</title><a href="https://sso.garmin.com/sso/embed?ticket=ST-1">x</a>`;
const ANSWERS: Record<string, () => Response> = {
  "GET /sso/embed": () => new Response("ok"),
  "GET /sso/signin": () => new Response(`<input name="_csrf" value="c"/>`),
  [LOGIN]: () => new Response(SUCCESS),
  [CODE]: () => new Response(SUCCESS),
  [TICKET]: () => new Response("oauth_token=new&oauth_token_secret=s"),
  [EXCHANGE]: () =>
    Response.json({ ...oauth2("renewed", 0), expires_in: 3600, refresh_token_expires_in: 7200 }),
};

type Hang = "before the answer" | "in the middle of the answer";

/** Garmin, which doesn't finish its first answer to `silent`. */
function garmin(silent: string, hang: Hang) {
  const sent: string[] = [];
  let arrive!: () => void;
  const arrived = new Promise<void>((r) => (arrive = r));
  let hung = false;
  vi.stubGlobal("fetch", async (url: string, { method = "GET", signal }: RequestInit = {}) => {
    const request = `${method} ${new URL(url).pathname}`;
    sent.push(request);
    if (request !== silent || hung) return (ANSWERS[request] ?? (() => Response.json({})))();
    hung = true;
    arrive();
    const cutOff = (end: (reason: unknown) => void) =>
      signal?.addEventListener("abort", () => end(signal.reason));
    if (hang === "before the answer") return new Promise<Response>((_, reject) => cutOff(reject));
    return new Response(new ReadableStream({ start: (body) => cutOff((r) => body.error(r)) }));
  });
  const count = (request: string) => sent.filter((s) => s === request).length;
  return { sent, count, arrived };
}

/** How `work` ends when `seconds` pass after its request got to a silent Garmin. */
async function after(seconds: number, arrived: Promise<void>, work: Promise<unknown>) {
  const end = work.then(
    () => "worked",
    (err: unknown) => err,
  );
  await arrived;
  await vi.advanceTimersByTimeAsync(seconds * 1000);
  return end;
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each<Hang>(["before the answer", "in the middle of the answer"])(
  "Garmin goes silent %s",
  (hang) => {
    let folder: string;
    let files: FileTokenStorage;
    let client: GarminClient;
    beforeEach(async () => {
      folder = await mkdtemp(join(tmpdir(), "garmin-limits-"));
      files = new FileTokenStorage(folder);
      client = new GarminClient({ storage: files, oauthConsumer });
    });
    afterEach(() => rm(folder, { recursive: true }));

    it("a renewal is given up after 15 seconds, and the next one works with the same sign-in", async () => {
      const saved = { oauth1, oauth2: oauth2("expired", 1) };
      await files.save(saved.oauth1, saved.oauth2);
      const { sent, arrived } = garmin(EXCHANGE, hang);

      const err = await after(15, arrived, client.resume());
      expect(err).toBeInstanceOf(GarminNetworkError);
      expect((err as Error).message).toContain("no answer in 15 seconds");
      expect(await files.load()).toMatchObject(saved);

      await client.resume();
      expect(await files.load()).toMatchObject({ oauth1, oauth2: { access_token: "renewed" } });
      // Renewing never signs in
      expect(sent).toEqual([EXCHANGE, EXCHANGE]);
    });

    it.each([
      ["GET /sso/signin", 20, 0],
      [LOGIN, 20, 1],
      [TICKET, 15, 1],
      [EXCHANGE, 15, 1],
    ])(
      "a login that stops at %s sends the password at most once, and keeps the saved sign-in",
      async (silent, seconds, passwords) => {
        const saved = { oauth1, oauth2: oauth2("still-good", 2e9) };
        await files.save(saved.oauth1, saved.oauth2);
        const { count, arrived } = garmin(silent, hang);

        const err = await after(seconds, arrived, client.login("a@b.com", "pw"));
        expect(err).toBeInstanceOf(GarminNetworkError);
        await vi.advanceTimersByTimeAsync(600_000);
        // Asking for data afterwards doesn't send it either
        await client.resume();
        await client.getUserProfile();
        expect(count(LOGIN)).toBe(passwords);
        expect(await files.load()).toMatchObject(saved);
      },
    );

    it("a code is sent once", async () => {
      const { count, arrived } = garmin(CODE, hang);
      const cookies = JSON.stringify({ version: "tough-cookie", cookies: [] });
      const state: MfaState = { signinParams: {}, cookies, csrfToken: "c" };
      const err = await after(20, arrived, client.submitMfa("123456", state));
      expect(err).toBeInstanceOf(GarminNetworkError);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(count(CODE)).toBe(1);
      expect(count(LOGIN)).toBe(0);
    });

    it("reading is given up after 30 seconds; a change is unconfirmed then, and sent once", async () => {
      await files.save(oauth1, oauth2("good", 2e9));
      await client.resume();
      const read = garmin("GET /workout-service/workouts", hang);
      expect(await after(30, read.arrived, client.getWorkouts())).toBeInstanceOf(
        GarminNetworkError,
      );

      const change = garmin("DELETE /workout-service/workout/1", hang);
      expect(await after(30, change.arrived, client.deleteWorkout(1))).toBeInstanceOf(
        GarminUnconfirmedError,
      );
      expect(change.sent).toEqual(["DELETE /workout-service/workout/1"]);
    });

    it("the keys for signing are given up after 5 seconds: the built-in ones do", async () => {
      vi.resetModules();
      const { getConsumer } = await import("../src/oauth.ts");
      const { arrived } = garmin("GET /oauth_consumer.json", hang);
      expect(await after(5, arrived, getConsumer())).toBe("worked");
      expect((await getConsumer()).consumer_key).toMatch(/^fc3e99d2/);
    });
  },
);

it("an answer in time leaves no timer behind", async () => {
  garmin("nothing", "before the answer");
  const save = vi.fn(async () => {});
  const storage = { load: async () => null, save, clear: async () => {} };
  await new GarminClient({ storage, oauthConsumer }).login("a@b.com", "pw");
  expect(save).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
