/**
 * One process can serve several Garmin accounts: the Worker a household, the
 * stdio build whoever signs in next. What one account's call left in memory
 * must never answer another's.
 */
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { GarminClient } from "garmin-connect";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeTokenStorage } from "../packages/garmin-connect/tests/helpers/msw.ts";
import type { ServerDeps } from "../src/deps.ts";
import { createServer } from "../src/server.ts";

const SAMPLES = 12;
/** While set, Garmin's time series of an activity waits for it */
let chartHeld: Promise<void> | undefined;
/** While set, every answer to account 1 waits for it */
let account1Held: Promise<void> | undefined;
/** What each account was asked for */
const asked: Record<1 | 2, string[]> = { 1: [], 2: [] };

/** Garmin's answers name the account whose access token asked. */
const garmin = setupServer(
  http.all("https://connectapi.garmin.com/*", async ({ request }) => {
    const id = request.headers.get("Authorization") === "Bearer access-1" ? 1 : 2;
    const { pathname } = new URL(request.url);
    asked[id].push(pathname);
    if (id === 1) await account1Held;
    if (pathname === "/workout-service/workout") return HttpResponse.json({ workoutId: 5 });
    if (pathname.endsWith("/activities/search/activities")) {
      return HttpResponse.json([
        {
          activityId: id,
          activityName: `Run ${id} of account ${id}`,
          activityType: { typeKey: "running" },
          startTimeLocal: "2026-10-01 08:00:00",
          distance: 5000,
          duration: 1800,
        },
      ]);
    }
    // The same activity too, as when one of them opens a run the other shared
    const activity = /^\/activity-service\/activity\/(\d+)(.*)$/.exec(pathname);
    if (activity) {
      const [, activityId, part] = activity;
      if (part === "") {
        return HttpResponse.json({
          activityId,
          activityName: `Run ${activityId} of account ${id}`,
        });
      }
      if (part === "/details") {
        await chartHeld;
        return HttpResponse.json({
          metricDescriptors: [
            { metricsIndex: 0, key: "sumElapsedDuration", unit: { key: "second", factor: 1000 } },
            { metricsIndex: 1, key: "sumDistance", unit: { key: "meter", factor: 100 } },
            { metricsIndex: 2, key: "directHeartRate", unit: { key: "bpm", factor: 1 } },
            { metricsIndex: 3, key: "directLatitude", unit: { key: "dd", factor: 1 } },
            { metricsIndex: 4, key: "directLongitude", unit: { key: "dd", factor: 1 } },
          ],
          activityDetailMetrics: Array.from({ length: SAMPLES }, (_, i) => ({
            metrics: [i * 10, i * 30, 100 + id, 20 + id, 121 + i / 1000],
          })),
        });
      }
      if (part === "/weather") return HttpResponse.json({ temp: 50, relativeHumidity: 60 + id });
    }
    if (pathname.endsWith("/user-settings")) {
      return HttpResponse.json({ userData: { height: 170 + id, weight: 60_000 + id * 1000 } });
    }
    return new HttpResponse(null, { status: 204 });
  }),
);

beforeAll(() => garmin.listen({ onUnhandledRequest: "error" }));
afterAll(() => garmin.close());

/** An MCP client whose server is signed in to Garmin account `id()`. */
async function connect(id: () => number) {
  const saved = (await fakeTokenStorage().load())!;
  const garminClient = new GarminClient({
    storage: {
      ...fakeTokenStorage(),
      load: async () => ({
        oauth1: { ...saved.oauth1, oauth_token: `token-${id()}` },
        oauth2: { ...saved.oauth2, access_token: `access-${id()}` },
      }),
    },
  });
  const deps = {
    getClient: () => garminClient,
    settings: { read: async () => ({ realMap: true }) },
    geoFetch: async () => new Uint8Array(),
  } as Partial<ServerDeps> as ServerDeps;
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", deps).connect(serverTransport);
  const mcp = new Client({ name: "test", version: "0" });
  await mcp.connect(clientTransport);
  return { mcp, garminClient };
}
const account = async (id: number) => (await connect(() => id)).mcp;

describe("two accounts in one process", () => {
  it("the same run replayed by each has their own data in every part", async () => {
    for (const id of [1, 2]) {
      const mcp = await account(id);
      const result = (await mcp.callTool({
        name: "garmin-get-run-replay",
        arguments: { activityId: 7 },
      })) as { content: { text: string }[] };
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        activity: { name: `Run 7 of account ${id}` },
        channels: { hr: Array(SAMPLES).fill(100 + id) },
        weather: { humidity: 60 + id },
        athlete: { heightCm: 170 + id, weightKg: 60 + id },
      });
    }
  });

  it.each([
    ["get-daily-briefing", { date: "2026-10-01" }],
    ["show-run-replay", {}],
  ])("%s answers each with its own data", async (name, args) => {
    for (const id of [1, 2]) {
      const mcp = await account(id);
      const result = (await mcp.callTool({ name, arguments: args })) as {
        content: { text: string }[];
      };
      expect(result.content[0]!.text).toContain(`Run ${id} of account ${id}`);
    }
  });

  it("another account signs in while the map of a run loads: each gets its own", async () => {
    let id = 1;
    const { mcp, garminClient } = await connect(() => id);
    const map = async () => {
      const args = { name: "garmin-get-run-map", arguments: { activityId: 8 } };
      const result = (await mcp.callTool(args)) as { content: { text: string }[] };
      return JSON.parse(result.content[0]!.text).origin.lat as number;
    };
    let release!: () => void;
    chartHeld = new Promise((done) => (release = done));
    const first = map();
    await new Promise((asked) => garmin.events.once("request:start", asked));
    id = 2;
    await garminClient.logout();
    await garminClient.resume();
    release();
    chartHeld = undefined;
    expect(await first).toBe(21);
    expect(await map()).toBe(22);
  });

  it.each([
    [
      "create-structured-workout",
      { name: "Easy", sport: "running", scheduleDate: "2026-10-05", steps: [{ type: "run" }] },
    ],
    // More days than are asked for at the same time
    ["get-heart-rates", { date: "2026-10-01", endDate: "2026-10-08" }],
  ])("another account signs in during %s: it doesn't go on with that one", async (name, args) => {
    let id = 1;
    const { mcp } = await connect(() => id);
    let release!: () => void;
    account1Held = new Promise((done) => (release = done));
    asked[2] = [];
    const running = mcp.callTool({ name, arguments: args });
    await new Promise((started) => garmin.events.once("request:start", started));
    id = 2;
    await mcp.callTool({ name: "get-devices", arguments: {} });
    release();
    account1Held = undefined;
    await running.catch(() => undefined);
    expect(asked[2]).toEqual(["/device-service/deviceregistration/devices"]);
  });
});

// On Cloudflare the first request can end early, and what it waited for never comes
it.each([
  ["get-daily-briefing", { date: "2026-10-02" }, 6],
  ["show-run-replay", { activityId: 21 }, 2],
  ["garmin-get-run-replay", { activityId: 22 }, 5],
])(
  "%s answers although the one that asked first never got an answer, and is kept for the next",
  async (name, args, atLeast) => {
    const ask = async () => {
      const mcp = await account(1);
      const { content } = (await mcp.callTool({ name, arguments: args })) as {
        content: { text: string }[];
      };
      return content[0]!.text;
    };
    const reached = new Promise((asked) => garmin.events.once("request:start", asked));
    account1Held = new Promise(() => {});
    void ask().catch(() => undefined);
    await reached;
    // All of its requests are on their way
    await new Promise((r) => setTimeout(r, 50));
    account1Held = undefined;

    const before = asked[1].length;
    const answer = await ask();
    expect(answer).toContain("of account 1");
    const requests = asked[1].length - before;
    expect(requests).toBeGreaterThanOrEqual(atLeast);
    // Far below what one call may send on Cloudflare
    expect(requests).toBeLessThan(10);
    expect(await ask()).toBe(answer);
    expect(asked[1]).toHaveLength(before + requests);
  },
);
