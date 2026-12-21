/**
 * Calls every MCP tool through a real MCP client, with Garmin answered by the
 * recorded fixtures (MSW). IDs are passed as numbers, the way Claude passes
 * them back from Garmin responses.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, type ClientCapabilities } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/client";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  fakeTokenStorage,
  garminMockServer,
  loadContext,
} from "../packages/garmin-connect/tests/helpers/msw.ts";
import { createServer } from "../src/server.ts";
import { localDeps } from "../src/local-deps.ts";
import { APP_HOST_CAPABILITIES } from "../src/tools/view.ts";
import type { TrainingWeek } from "../src/tools/week.ts";

const ctx = loadContext();
const [year, month] = ctx.date.split("-").map(Number);

/** Arguments per tool, matching the recorded requests. */
const toolArgs: Record<string, Record<string, unknown>> = {
  "garmin-check-auth": {},
  "get-steps": { date: ctx.weekAgo, endDate: ctx.date },
  "get-heart-rates": { date: ctx.date },
  "get-sleep": { date: ctx.date },
  "get-stress": { date: ctx.date },
  "get-activities": { start: 0, limit: 20 },
  "get-training-readiness": { date: ctx.date },
  "get-training-status": { date: ctx.date },
  "get-hrv": { startDate: ctx.twoWeeksAgo, endDate: ctx.date },
  "get-body-battery": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-activity-details": { activityId: ctx.activityId },
  "get-activity-splits": { activityId: ctx.activityId },
  "get-activity-hr-zones": { activityId: ctx.activityId },
  "get-vo2-max": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-race-predictions": {},
  "get-user-settings": {},
  "get-training-context": { date: ctx.date },
  "get-daily-briefing": { date: ctx.date },
  "list-workouts": { start: 0, limit: 5 },
  "get-workout": { workoutId: ctx.workoutId },
  "get-daily-summary": { date: ctx.date },
  "get-respiration": { date: ctx.date },
  "get-spo2": { date: ctx.date },
  "get-intensity-minutes": { date: ctx.date },
  "get-floors": { date: ctx.date },
  "get-resting-heart-rate": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-body-battery-events": { date: ctx.date },
  "get-hydration": { date: ctx.date },
  "get-body-composition": { date: ctx.date },
  "get-weigh-ins": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-weekly-steps": { endDate: ctx.date, weeks: 4 },
  "get-weekly-stress": { endDate: ctx.date, weeks: 4 },
  "get-weekly-intensity-minutes": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-endurance-score": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-hill-score": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-running-tolerance": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-lactate-threshold": {},
  "get-cycling-ftp": {},
  "get-heart-rate-zones": {},
  "get-fitness-age": { date: ctx.date },
  "get-personal-records": {},
  "get-progress-summary": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-activities-by-date": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-activity-typed-splits": { activityId: ctx.activityId },
  "get-activity-weather": { activityId: ctx.activityId },
  "get-activity-exercise-sets": { activityId: ctx.activityId },
  "get-activity-chart-data": { activityId: ctx.activityId, maxPoints: 100 },
  "get-activity-gear": { activityId: ctx.activityId },
  "get-activity-types": {},
  "get-devices": {},
  "get-primary-training-device": {},
  "get-last-used-device": {},
  "get-gear": {},
  "get-goals": {},
  "get-training-plans": {},
  // Synthetic fixtures: activeTrainingPlans.json, trainingPlanAdaptive.json
  "get-training-plan": { date: ctx.planDate },
  "get-calendar": { year, month },
  // Synthetic fixtures: week-calendar.json, week-workouts.json
  "show-training-week": { startDate: ctx.date },
  "create-structured-workout": {
    name: "Test intervals",
    sport: "running",
    scheduleDate: "2026-10-05",
    steps: [
      { type: "warmup", duration: { seconds: 600 }, target: { hrZone: 2 } },
      {
        repeat: 4,
        steps: [
          {
            type: "run",
            duration: { meters: 1000 },
            target: { pace: { fast: "4:30", slow: "4:40" } },
          },
          { type: "recovery", duration: { seconds: 90 } },
        ],
      },
      { type: "cooldown", duration: "lap.button" },
    ],
  },
  "show-run-replay": { activityId: ctx.activityId },
  "garmin-get-run-replay": { activityId: ctx.activityId, maxPoints: 100 },
  "garmin-run-map-settings": {},
  "show-performance-dashboard": {
    metrics: ["restingHR", "hrv"],
    range: "4w",
    endDate: ctx.date,
  },
};

/** Tools not exercised here, and why. */
const untested: Record<string, string> = {
  "garmin-get-login-key": "covered by the encrypted login round trip",
  "garmin-login": "needs SSO; covered by sso.test.ts",
  "garmin-submit-mfa": "needs SSO; covered by sso.test.ts",
  "garmin-logout": "clears tokens",
  "garmin-get-run-map":
    "fetches AWS elevation tiles and OpenStreetMap; parsing is unit-tested in geo.test.ts",
  "garmin-get-replay-asset":
    "serves the downloaded asset pack; the store is unit-tested in replay-assets.test.ts",
  "create-workout": "write operation, no recording",
  "update-workout": "write operation, no recording",
  "delete-workout": "write operation, no recording",
  "schedule-workout": "write operation, no recording",
  "unschedule-workout": "write operation, no recording",
};

const mock = garminMockServer();
let client: Client;
let claudeCode: Client;

beforeAll(async () => {
  // Fake saved tokens, so the server's client resumes without signing in
  const dir = mkdtempSync(join(tmpdir(), "garmin-tokens-"));
  const tokens = await fakeTokenStorage().load();
  writeFileSync(join(dir, "oauth1_token.json"), JSON.stringify(tokens!.oauth1));
  writeFileSync(join(dir, "oauth2_token.json"), JSON.stringify(tokens!.oauth2));
  process.env.GARMIN_TOKEN_PATH = dir;

  mock.listen({ onUnhandledRequest: "error" });
  const server = createServer("test", localDeps());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);

  // Claude Code: gives the model structuredContent instead of the text, renders no app
  claudeCode = await connect("claude-code");
});

async function connect(name: string, capabilities?: ClientCapabilities): Promise<Client> {
  const server = createServer("test", localDeps());
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const c = new Client({ name, version: "0" }, capabilities ? { capabilities } : undefined);
  await c.connect(clientTransport);
  return c;
}

afterAll(() => mock.close());
afterEach(() => mock.resetHandlers());

describe("MCP tools", () => {
  it("every tool is tested or explicitly excluded", async () => {
    const { tools } = await client.listTools();
    const missing = tools
      .map((t) => t.name)
      .filter((name) => !(name in toolArgs) && !(name in untested));
    expect(missing).toEqual([]);
  });

  for (const [name, args] of Object.entries(toolArgs)) {
    it(name, async () => {
      const result = (await client.callTool({ name, arguments: args })) as {
        isError?: boolean;
        content: { type: string; text: string }[];
      };
      const text = result.content[0]?.text ?? "";
      expect(result.isError, text).toBeFalsy();
      expect(() => JSON.parse(text)).not.toThrow();
    });
  }

  it("get-training-context gets every sub-request from the recordings", async () => {
    const result = (await client.callTool({
      name: "get-training-context",
      arguments: { date: ctx.date },
    })) as { content: { text: string }[] };
    const data = JSON.parse(result.content[0]!.text);
    // allSettled swallows failures as null, so check each section is present
    for (const [k, v] of Object.entries(data)) {
      expect(v, `training context section ${k}`).not.toBeNull();
    }
  });

  it("get-training-plan returns the active plan's week, not every task", async () => {
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate, days: 7 },
    })) as { content: { text: string }[] };
    const data = JSON.parse(result.content[0]!.text);
    expect(data.date).toBe(ctx.planDate);
    expect(data.plans).toHaveLength(1);
    const [plan] = data.plans;
    expect(plan).toMatchObject({ name: "Half Marathon", adaptive: true, phase: "BUILD" });
    expect(plan.progress.planned).toBeGreaterThan(0);
    expect(plan.workouts.length).toBeGreaterThan(0);
    expect(plan.workouts.length).toBeLessThanOrEqual(7);
    for (const w of plan.workouts) expect(w.date >= ctx.planDate!).toBe(true);
  });

  it("get-training-plan still names a plan whose details fail", async () => {
    mock.use(
      http.get(
        /\/trainingplan-service\/trainingplan\/fbt-adaptive\//,
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    const [plan] = JSON.parse(result.content[0]!.text).plans;
    expect(plan).toMatchObject({ name: "Half Marathon", detailsUnavailable: "failed" });
    expect(plan).not.toHaveProperty("workouts");
  });

  it.each([
    ["rate_limited", () => new HttpResponse(null, { status: 429 })],
    ["empty", () => new HttpResponse(null, { status: 204 })],
    ["empty", () => HttpResponse.json(null)],
  ] as const)("get-training-plan says why details are missing: %s", async (reason, respond) => {
    mock.use(http.get(/\/trainingplan-service\/trainingplan\/fbt-adaptive\//, respond));
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    const [plan] = JSON.parse(result.content[0]!.text).plans;
    expect(plan).toMatchObject({ name: "Half Marathon", detailsUnavailable: reason });
    expect(plan).not.toHaveProperty("workouts");
  });

  it.each([
    ["no task list", { trainingPlanId: 4000000001, name: "Half Marathon", taskList: null }],
    ["another plan", { trainingPlanId: 4000000099, name: "Other", taskList: [] }],
  ])("get-training-plan doesn't present incomplete details as a plan: %s", async (_, body) => {
    mock.use(
      http.get(/\/trainingplan-service\/trainingplan\/fbt-adaptive\//, () =>
        HttpResponse.json(body),
      ),
    );
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { content: { text: string }[] };
    const [plan] = JSON.parse(result.content[0]!.text).plans;
    expect(plan).toMatchObject({ name: "Half Marathon", detailsUnavailable: "incomplete" });
    expect(plan).not.toHaveProperty("workouts");
  });

  it("get-training-plan only requests plans with a valid ID", async () => {
    mock.use(
      http.get(/\/trainingplan-service\/trainingplan\/active-plans/, () =>
        HttpResponse.json({
          trainingPlanList: [
            { trainingPlanId: -1, trainingPlanCategory: "FBT_ADAPTIVE", name: "Negative" },
            { trainingPlanId: 1.5, trainingPlanCategory: "ITP", name: "Fraction" },
            { trainingPlanId: "12/../x", trainingPlanCategory: "ITP", name: "Path" },
          ],
        }),
      ),
    );
    // Any detail request would be unhandled and fail the test
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0]!.text).plans).toEqual([]);
  });

  it.each([
    ["not an object", "oops"],
    ["no list", {}],
    ["list isn't an array", { trainingPlanList: {} }],
  ])("get-training-plan reports a malformed active plans list: %s", async (_, body) => {
    mock.use(
      http.get(/\/trainingplan-service\/trainingplan\/active-plans/, () => HttpResponse.json(body)),
    );
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/unexpected active training plans/);
  });

  it("get-training-plan keeps the active list's name when details leave it out", async () => {
    const real = await import("../packages/garmin-connect/tests/fixtures/trainingPlanAdaptive.json");
    mock.use(
      http.get(/\/trainingplan-service\/trainingplan\/fbt-adaptive\//, () =>
        HttpResponse.json({ ...real.default[0]!.body, name: null, trainingPlanCategory: null }),
      ),
    );
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate },
    })) as { content: { text: string }[] };
    const [plan] = JSON.parse(result.content[0]!.text).plans;
    expect(plan).toMatchObject({ id: 4000000001, name: "Half Marathon", adaptive: true });
    expect(plan.workouts.length).toBeGreaterThan(0);
  });

  it("get-training-plan reads a non-adaptive plan from the phased endpoint", async () => {
    const requested: string[] = [];
    mock.use(
      http.get(/\/trainingplan-service\/trainingplan\/active-plans/, () =>
        HttpResponse.json({
          trainingPlanList: [
            { trainingPlanId: 77, trainingPlanCategory: "ITP", name: "Gran Fondo" },
          ],
        }),
      ),
      http.get(/\/trainingplan-service\/trainingplan\//, ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json({
          trainingPlanId: 77,
          trainingPlanCategory: "ITP",
          name: "Gran Fondo",
          taskList: [
            {
              calendarDate: ctx.planDate,
              weekId: 1,
              taskWorkout: { workoutName: "FTP test", workoutId: 5 },
            },
          ],
        });
      }),
    );
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: ctx.planDate, days: 1 },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBeFalsy();
    expect(requested).toEqual(["/trainingplan-service/trainingplan/phased/77"]);
    const [plan] = JSON.parse(result.content[0]!.text).plans;
    expect(plan).toMatchObject({ id: 77, name: "Gran Fondo" });
    expect(plan.adaptive).toBeFalsy();
    expect(plan.workouts).toEqual([{ date: ctx.planDate, name: "FTP test", workoutId: 5 }]);
  });

  it("get-training-plan refuses a date that isn't on the calendar", async () => {
    const result = (await client.callTool({
      name: "get-training-plan",
      arguments: { date: "2026-02-30" },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/calendar date/);
  });

  it("get-gear merges each active item's recorded stats by UUID", async () => {
    const result = (await client.callTool({ name: "get-gear", arguments: {} })) as {
      content: { text: string }[];
    };
    const gear = JSON.parse(result.content[0]!.text) as Record<string, unknown>[];
    const active = gear.filter((g) => g.status === "active");
    expect(active.length).toBeGreaterThan(0);
    for (const g of active) {
      expect(g).toHaveProperty("distanceKm");
      expect(g).toHaveProperty("activities");
    }
  });

  it("get-daily-briefing gets every source from the recordings", async () => {
    const result = (await client.callTool({
      name: "get-daily-briefing",
      arguments: { date: ctx.date },
    })) as {
      content: { text: string }[];
      structuredContent?: { view?: string; args?: Record<string, unknown> };
    };
    expect(result.structuredContent).toEqual({ view: "briefing", args: { date: ctx.date } });
    const data = JSON.parse(result.content[0]!.text);
    // allSettled turns failed requests into a "failed" entry, so none should be listed
    expect(data.failed).toEqual([]);
    expect(data.date).toBe(ctx.date);
    for (const [k, m] of Object.entries(data.metrics as Record<string, { value: unknown }>)) {
      expect(m.value, `briefing metric ${k}`).not.toBeNull();
    }
    expect(data.lastActivity).not.toBeNull();
    expect(data.trainingStatus).not.toBeNull();
  });

  it("every tool that opens the app UI routes to a view (no empty panels)", async () => {
    const { tools } = await client.listTools();
    const authTools = new Set(["garmin-check-auth", "garmin-logout"]);
    const withUi = tools.filter(
      (t) =>
        (t._meta as { ui?: { resourceUri?: string; visibility?: string[] } } | undefined)?.ui
          ?.resourceUri &&
        // app-only tools never open a panel from the model side
        !(t._meta as { ui?: { visibility?: string[] } }).ui?.visibility?.every((v) => v === "app"),
    );
    const noView: string[] = [];
    for (const t of withUi) {
      if (authTools.has(t.name) || !(t.name in toolArgs)) continue;
      const result = (await client.callTool({ name: t.name, arguments: toolArgs[t.name] })) as {
        structuredContent?: { view?: string };
      };
      if (!result.structuredContent?.view) noView.push(t.name);
    }
    expect(noView).toEqual([]);
  });

  it("Claude Code gets the data as text and no structuredContent", async () => {
    const { tools } = await claudeCode.listTools();
    const routed: string[] = [];
    for (const t of tools) {
      if (!(t.name in toolArgs)) continue;
      const result = (await claudeCode.callTool({ name: t.name, arguments: toolArgs[t.name] })) as {
        content: { text: string }[];
        structuredContent?: unknown;
        isError?: boolean;
      };
      if (result.structuredContent !== undefined) routed.push(t.name);
      expect(result.isError, t.name).toBeFalsy();
      expect(result.content[0]?.text, t.name).toBeTruthy();
    }
    expect(routed).toEqual([]);

    const briefing = (await claudeCode.callTool({
      name: "get-daily-briefing",
      arguments: { date: ctx.date },
    })) as { content: { text: string }[] };
    expect(JSON.parse(briefing.content[0]!.text).date).toBe(ctx.date);
  });

  it("every other client keeps the view routing, whatever it announces", async () => {
    const steps = { name: "get-steps", arguments: toolArgs["get-steps"] };
    type Routed = { structuredContent?: { view?: string } };
    // No capabilities at all (the `client` of the other tests is one too)
    const unknown = await connect("some-other-client");
    expect(((await unknown.callTool(steps)) as Routed).structuredContent?.view).toBe("steps");
    // An app host, and a Claude Code that says it renders the app
    const host = await connect("claude-ai", APP_HOST_CAPABILITIES);
    expect(((await host.callTool(steps)) as Routed).structuredContent?.view).toBe("steps");
    const codeWithUi = await connect("claude-code", APP_HOST_CAPABILITIES);
    expect(((await codeWithUi.callTool(steps)) as Routed).structuredContent?.view).toBe("steps");
  });

  it("keeps a modern (2026-07-28) Claude Code text-only too", async () => {
    // No initialize on modern connections: identity arrives per request in
    // the envelope, so the text-only guard must read it from there.
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    serveStdio(() => createServer("test", localDeps()), { transport: serverTransport });
    const modern = new Client(
      { name: "claude-code", version: "0" },
      { versionNegotiation: { mode: { pin: "2026-07-28" } } },
    );
    await modern.connect(clientTransport);
    const result = (await modern.callTool({
      name: "get-steps",
      arguments: toolArgs["get-steps"],
    })) as { structuredContent?: unknown; content: { text: string }[] };
    expect(result.structuredContent).toBeUndefined();
    expect(result.content[0]?.text).toBeTruthy();
    // Overlapping calls must not clear each other's identity before a
    // pending workout result is routed.
    const [workouts, steps] = (await Promise.all([
      modern.callTool({ name: "list-workouts", arguments: {} }),
      modern.callTool({ name: "get-steps", arguments: toolArgs["get-steps"] }),
    ])) as { structuredContent?: unknown }[];
    expect(workouts!.structuredContent).toBeUndefined();
    expect(steps!.structuredContent).toBeUndefined();
  });

  it("echoes the call's arguments so the chart shows what was asked for", async () => {
    const splits = (await client.callTool({
      name: "get-activity-splits",
      arguments: { activityId: ctx.activityId },
    })) as { structuredContent?: { view?: string; args?: Record<string, unknown> } };
    expect(splits.structuredContent).toEqual({
      view: "splits",
      args: { activityId: ctx.activityId },
    });

    const hrv = (await client.callTool({
      name: "get-hrv",
      arguments: { startDate: ctx.twoWeeksAgo, endDate: ctx.date },
    })) as { structuredContent?: { view?: string; args?: Record<string, unknown> } };
    expect(hrv.structuredContent).toEqual({ view: "training", args: { date: ctx.date } });

    const workout = (await client.callTool({
      name: "get-workout",
      arguments: { workoutId: ctx.workoutId },
    })) as { structuredContent?: { view?: string; args?: Record<string, unknown> } };
    expect(workout.structuredContent).toEqual({
      view: "workouts",
      args: { workoutId: ctx.workoutId },
    });
  });

  it("show-performance-dashboard returns series and summaries per metric", async () => {
    const result = (await client.callTool({
      name: "show-performance-dashboard",
      arguments: toolArgs["show-performance-dashboard"],
    })) as {
      content: { text: string }[];
      structuredContent?: { view?: string; args?: Record<string, unknown> };
    };
    expect(result.structuredContent).toEqual({
      view: "dashboard",
      args: { metrics: ["restingHR", "hrv"], range: "4w", endDate: ctx.date },
    });
    const data = JSON.parse(result.content[0]!.text);
    expect(data).toMatchObject({ range: "4w", granularity: "daily", endDate: ctx.date });
    const [rhr, hrv] = data.metrics;
    expect(rhr).toMatchObject({ metric: "restingHR", unit: "bpm" });
    expect(rhr.error).toBeUndefined();
    expect(rhr.points).toHaveLength(28);
    expect(rhr.summary.trend).toBe("down");
    expect(hrv.points[0]).toHaveProperty("low");
    expect(hrv.summary.trend).toBe("up");
  });

  it("list-workouts finds a workout by name", async () => {
    const all = (await client.callTool({ name: "list-workouts", arguments: { limit: 5 } })) as {
      content: { text: string }[];
    };
    const [first] = JSON.parse(all.content[0]!.text) as { workoutName: string }[];
    const byName = (await client.callTool({
      name: "list-workouts",
      arguments: { name: first!.workoutName.slice(0, 3).toUpperCase(), limit: 5 },
    })) as { content: { text: string }[] };
    expect(JSON.parse(byName.content[0]!.text)).toEqual([first]);
    const none = (await client.callTool({
      name: "list-workouts",
      arguments: { name: "no such workout", limit: 5 },
    })) as { content: { text: string }[] };
    expect(JSON.parse(none.content[0]!.text)).toEqual([]);
  });

  it("show-training-week groups the calendar into Monday-Sunday with a summary", async () => {
    const result = (await client.callTool({
      name: "show-training-week",
      arguments: { startDate: ctx.date }, // a Saturday; the week spans September/October
    })) as {
      content: { text: string }[];
      structuredContent?: { view?: string; args?: Record<string, unknown> };
    };
    expect(result.structuredContent).toEqual({ view: "week", args: { startDate: "2026-09-28" } });
    const week = JSON.parse(result.content[0]!.text) as TrainingWeek;
    expect(week.startDate).toBe("2026-09-28");
    expect(week.endDate).toBe("2026-10-04");
    expect(week.days.map((d) => d.weekday)).toEqual([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);

    const [mon, tue, wed] = week.days;
    // Planned workout with details from get-workout, done by the matching activity
    expect(mon!.planned).toHaveLength(1);
    expect(mon!.planned[0]).toMatchObject({
      workoutId: 2000000101,
      name: "Easy 45 min",
      sport: "running",
      estimatedDurationSecs: 2700,
      completed: true,
    });
    expect(mon!.planned[0]!.steps[0]).toMatchObject({ zoneNumber: 2, endConditionValue: 2700 });
    // Calendar units: ms → s, cm → m
    expect(mon!.activities).toEqual([
      expect.objectContaining({ activityId: 1000000101, durationSecs: 2700, distanceMeters: 8000 }),
    ]);
    // The same activity in both months' calendars counts once
    expect(tue!.activities.filter((a) => a.activityId === 1000000005)).toHaveLength(1);
    expect(tue!.other).toEqual([{ itemType: "event", title: "Test 10K" }]);
    expect(wed!.planned[0]).toMatchObject({ workoutId: Number(ctx.workoutId), completed: true });
    // Sunday before the week is left out
    expect(week.days.flatMap((d) => d.activities.map((a) => a.activityId))).not.toContain(
      1000000102,
    );

    expect(week.summary).toMatchObject({ plannedCount: 2, plannedCompletedCount: 2 });
    expect(week.summary.activityCount).toBe(week.days.flatMap((d) => d.activities).length);
    expect(week.summary.plannedDurationSecs).toBeGreaterThanOrEqual(2700);
  });

  it("create-structured-workout builds, creates and schedules the workout", async () => {
    const posted: unknown[] = [];
    const onRequest = async ({ request }: { request: Request }) => {
      if (request.method === "POST") posted.push(await request.clone().json());
    };
    mock.events.on("request:start", onRequest);
    try {
      const result = (await client.callTool({
        name: "create-structured-workout",
        arguments: toolArgs["create-structured-workout"],
      })) as {
        isError?: boolean;
        content: { text: string }[];
        structuredContent?: { view?: string; args?: Record<string, unknown> };
      };
      expect(result.isError, result.content[0]?.text).toBeFalsy();
      expect(result.structuredContent).toEqual({
        view: "workouts",
        args: { action: "scheduled", date: "2026-10-05", workoutId: 2000000201 },
      });
      expect(JSON.parse(result.content[0]!.text)).toMatchObject({
        workoutId: 2000000201,
        scheduled: { date: "2026-10-05", workoutScheduleId: 3000000201 },
      });
    } finally {
      mock.events.removeListener("request:start", onRequest);
    }
    const [workout, schedule] = posted as [
      { workoutName: string; workoutSegments: { workoutSteps: { type: string }[] }[] },
      unknown,
    ];
    expect(workout.workoutName).toBe("Test intervals");
    expect(workout.workoutSegments[0]!.workoutSteps.map((s) => s.type)).toEqual([
      "ExecutableStepDTO",
      "RepeatGroupDTO",
      "ExecutableStepDTO",
    ]);
    expect(schedule).toEqual({ date: "2026-10-05" });
  });

  it("create-structured-workout rejects an invalid spec without calling Garmin", async () => {
    const result = (await client.callTool({
      name: "create-structured-workout",
      arguments: {
        name: "Bad",
        sport: "running",
        steps: [{ type: "run", target: { pace: { fast: "4:30", slow: "4:60" } } }],
      },
    })) as { isError?: boolean };
    expect(result.isError).toBe(true);
  });

  it("data-only tools don't open the app UI", async () => {
    const { tools } = await client.listTools();
    const settings = tools.find((t) => t.name === "get-user-settings");
    expect((settings?._meta as { ui?: unknown } | undefined)?.ui).toBeUndefined();
  });

  it("rejects nothing for numeric IDs (regression: #19)", async () => {
    const result = await client.callTool({
      name: "get-activity-splits",
      arguments: { activityId: Number(ctx.activityId) },
    });
    expect(result.isError).toBeFalsy();
  });
});
