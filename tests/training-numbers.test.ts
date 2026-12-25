/**
 * The week's training as the briefing and the run planner tell it: the same
 * seven days, for any day asked about, and never "none" for what couldn't be
 * loaded. Garmin is the demo account with made-up activities.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { shiftDate } from "../src/briefing-model.ts";
import { createDemoServer, writeDemoTokens } from "../src/demo/server.ts";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

const SUNDAY = "2026-10-04";
const ACTIVITIES = "*/activitylist-service/activities/search/activities";
const mock = createDemoServer();
let client: Client;
let dir: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "garmin-numbers-test-"));
  writeDemoTokens(dir);
  process.env.GARMIN_TOKEN_PATH = dir;
  mock.listen({ onUnhandledRequest: "error" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
});
afterEach(() => mock.resetHandlers());
afterAll(() => {
  mock.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(name: string, date: string) {
  const { isError, content } = (await client.callTool({ name, arguments: { date } })) as {
    isError?: boolean;
    content: { text: string }[];
  };
  return { isError: isError === true, text: content[0]!.text };
}
const ask = async (name: string, date: string) => JSON.parse((await call(name, date)).text);

/** Garmin's activities: a run of `km(day)` on each of the 60 days up to SUNDAY, newest first. */
function runs(km: (day: string, weekday: number) => number) {
  const all = Array.from({ length: 60 }, (_, back) => {
    const day = shiftDate(SUNDAY, back);
    return { day, km: km(day, new Date(`${day}T00:00:00Z`).getUTCDay()) };
  })
    .filter((r) => r.km > 0)
    .map((r, i) => ({
      activityId: i,
      activityName: "Run",
      activityType: { typeKey: "running" },
      startTimeLocal: `${r.day} 08:00:00`,
      distance: r.km * 1000,
      duration: r.km * 330,
    }));
  mock.use(
    http.get(ACTIVITIES, ({ request }) => {
      const q = new URL(request.url).searchParams;
      const [from, to] = [q.get("startDate") ?? "", q.get("endDate") ?? "9"];
      const start = Number(q.get("start"));
      return HttpResponse.json(
        all
          .filter((a) => a.startTimeLocal >= from && a.startTimeLocal.slice(0, 10) <= to)
          .slice(start, start + Number(q.get("limit"))),
      );
    }),
  );
}

it("the briefing of a day weeks ago has that week's activities", async () => {
  runs(() => 5);
  const date = shiftDate(SUNDAY, 35);
  const { last7Days, lastActivity, failed } = await ask("get-daily-briefing", date);
  expect(last7Days).toMatchObject({ activities: 7, distanceKm: 35 });
  expect(lastActivity).toMatchObject({ startTimeLocal: `${date} 08:00:00`, daysAgo: 0 });
  expect(failed).toEqual([]);
});

it("the briefing says so when that week's activities can't be loaded", async () => {
  runs(() => 5);
  mock.use(
    http.get(
      ({ request }) => /activities\?.*startDate/.test(request.url),
      () => new HttpResponse(null, { status: 500 }),
    ),
  );
  const { last7Days, lastActivity, failed } = await ask(
    "get-daily-briefing",
    shiftDate(SUNDAY, 34),
  );
  expect(last7Days).toBeNull();
  expect(lastActivity).toBeNull();
  expect(failed).toEqual(["activities"]);
});

it("the run planner's week is the briefing's: 7 days, not the same weekday twice", async () => {
  // 20 km every Sunday, 5 km on Tuesdays and Thursdays
  runs((_, weekday) => (weekday === 0 ? 20 : weekday === 2 || weekday === 4 ? 5 : 0));
  const { weeklyVolume, daysSinceLastRun, hrv, bodyBattery } = await ask(
    "get-training-context",
    SUNDAY,
  );
  expect(weeklyVolume).toMatchObject({ distanceKm: 30, count: 3 });
  expect((await ask("get-daily-briefing", SUNDAY)).last7Days.distanceKm).toBe(30);
  expect(daysSinceLastRun).toBe(0);
  // "Last 7 days" and "Last 14 days" in the view
  expect(bodyBattery).toHaveLength(7);
  expect(hrv.hrvSummaries).toHaveLength(14);
});

it.each([
  ["the day before", 1],
  ["weeks ago", 35],
])("the run planner knows nothing of what came after the day asked about: %s", async (_, back) => {
  runs(() => 5);
  const date = shiftDate(SUNDAY, back);
  const context = await ask("get-training-context", date);
  expect(context.weeklyVolume).toMatchObject({ distanceKm: 35, count: 7 });
  expect(context.daysSinceLastRun).toBe(0);
  expect(context.recentRuns[0].startTimeLocal.slice(0, 10)).toBe(date);
});

/** Garmin's answer to everything that matches, until the end of the test. */
const answers = (what: RegExp, status: number) =>
  mock.use(
    http.all(
      ({ request }) => what.test(request.url),
      () => new HttpResponse(null, { status }),
    ),
  );

it("the run planner names what couldn't be loaded, and gives no sum of it", async () => {
  answers(/\/activities\?|\/hrv\//, 500);
  const context = await ask("get-training-context", SUNDAY);
  expect(context.failed).toEqual(["activities", "HRV"]);
  expect(context).toMatchObject({ weeklyVolume: null, recentRuns: null, daysSinceLastRun: null });
  expect(context.hrv).toBeNull();
  expect(context.sleep).not.toBeNull();

  mock.resetHandlers();
  runs(() => 0);
  const rest = await ask("get-training-context", SUNDAY);
  expect(rest).toMatchObject({ failed: [], weeklyVolume: { distanceKm: 0, count: 0 } });
});

it("the run planner fails when nothing could be loaded", async () => {
  answers(/connectapi/, 429);
  expect(await call("get-training-context", SUNDAY)).toEqual({
    isError: true,
    text: "Rate limit exceeded",
  });
});
