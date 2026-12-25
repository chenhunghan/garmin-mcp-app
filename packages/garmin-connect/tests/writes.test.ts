/**
 * What a change on Garmin is told as when it fails: refused, never sent, or
 * sent without knowing whether Garmin made it. Only the last must not be
 * repeated, and the client never does so by itself.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GarminApiError,
  GarminClient,
  GarminNetworkError,
  GarminRateLimitError,
  GarminTokenExpiredError,
  GarminUnconfirmedError,
} from "../src/index.ts";
import { fakeTokenStorage } from "./helpers/msw.ts";

afterEach(() => vi.unstubAllGlobals());

type Reply = () => Response | Promise<Response>;

/** A signed-in client whose requests for data get `replies`, in turn. */
async function clientWith(...replies: Reply[]) {
  const sent: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url);
    if (pathname.includes("/oauth-service/")) {
      return Response.json({
        access_token: "new",
        token_type: "Bearer",
        refresh_token: "r",
        expires_in: 3600,
        refresh_token_expires_in: 7200,
      });
    }
    sent.push(`${init.method} ${pathname}`);
    return replies.shift()!();
  });
  const client = new GarminClient({
    storage: fakeTokenStorage(),
    oauthConsumer: { consumer_key: "k", consumer_secret: "s" },
  });
  await client.resume();
  return { client, sent };
}

const status = (code: number) => () => new Response(null, { status: code });
const broken =
  (code?: string): Reply =>
  () => {
    const cause = Object.assign(new Error(code ?? "other side closed"), { code });
    throw new TypeError("fetch failed", { cause });
  };

const writes: [string, (c: GarminClient) => Promise<unknown>][] = [
  ["createWorkout", (c) => c.createWorkout({ workoutName: "Easy" })],
  ["updateWorkout", (c) => c.updateWorkout(1, { workoutName: "Easy" })],
  ["deleteWorkout", (c) => c.deleteWorkout(1)],
  ["scheduleWorkout", (c) => c.scheduleWorkout(1, "2026-10-05")],
  ["unscheduleWorkout", (c) => c.unscheduleWorkout(1)],
];

describe.each(writes)("%s", (_, write) => {
  it.each<[string, Reply]>([
    ["the connection ends", broken("UND_ERR_SOCKET")],
    ["the connection ends, without a reason", broken()],
    ["no answer comes in time", broken("UND_ERR_HEADERS_TIMEOUT")],
    ["Garmin has an error", status(500)],
    ["a gateway gives up", status(504)],
    ["a gateway stops waiting", status(408)],
    ["the answer is cut short", () => new Response('{"workoutId": 1', { status: 200 })],
  ])("says that the outcome isn't known, and sends it once: %s", async (_name, reply) => {
    const { client, sent } = await clientWith(reply);
    await expect(write(client)).rejects.toBeInstanceOf(GarminUnconfirmedError);
    expect(sent).toHaveLength(1);
  });

  it.each<[string, Reply, new () => Error]>([
    ["400", status(400), GarminApiError as never],
    ["404", status(404), GarminApiError as never],
    ["429", status(429), GarminRateLimitError],
  ])("a refusal stays one: %s", async (_name, reply, error) => {
    const { client, sent } = await clientWith(reply);
    await expect(write(client)).rejects.toBeInstanceOf(error);
    expect(sent).toHaveLength(1);
  });

  it.each(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"])(
    "without a connection nothing was sent: %s",
    async (code) => {
      const { client } = await clientWith(broken(code));
      await expect(write(client)).rejects.toBeInstanceOf(GarminNetworkError);
    },
  );

  it("is sent again only after Garmin refused the token", async () => {
    const { client, sent } = await clientWith(status(401), status(204));
    await expect(write(client)).resolves.toBeUndefined();
    expect(sent).toHaveLength(2);

    const refused = await clientWith(status(401), status(401));
    await expect(write(refused.client)).rejects.toBeInstanceOf(GarminTokenExpiredError);
    expect(refused.sent).toHaveLength(2);

    const lost = await clientWith(status(401), status(502));
    await expect(write(lost.client)).rejects.toBeInstanceOf(GarminUnconfirmedError);
    expect(lost.sent).toHaveLength(2);
  });
});

it("reading is told as before: it can be asked again", async () => {
  const failing = async (reply: Reply) => (await clientWith(reply)).client.getWorkouts();
  await expect(failing(status(500))).rejects.toBeInstanceOf(GarminApiError);
  await expect(failing(broken("UND_ERR_SOCKET"))).rejects.toBeInstanceOf(GarminNetworkError);
  await expect(failing(() => new Response("[{"))).rejects.toBeInstanceOf(SyntaxError);
});
