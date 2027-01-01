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
import { toolArgs } from "./support/tool-args.ts";

const ctx = loadContext();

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
  "create-course-from-gpx": "write operation, no recording; unit-tested in courses.test.ts",
  "list-courses": "no recording; shaping unit-tested in courses.test.ts",
  "delete-course": "write operation, no recording",
  "get-activity-track": "recorded chart fixture scrubs GPS to (0, 0); covered by dedicated track tests",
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

  // Allowed in JSON Schema, but some clients only take a boolean there
  it("no tool's schema has an object as additionalProperties", async () => {
    const found: string[] = [];
    const look = (node: unknown, path: string) => {
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (key === "additionalProperties" && typeof value !== "boolean") found.push(path);
        look(value, `${path}.${key}`);
      }
    };
    const { tools } = await client.listTools();
    for (const { name, inputSchema, outputSchema } of tools) {
      look({ inputSchema, outputSchema }, name);
    }
    expect(found).toEqual([]);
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
    const real =
      await import("../packages/garmin-connect/tests/fixtures/trainingPlanAdaptive.json");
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

  // Labeled payloads: the fixtures answer the extra requests these tools
  // now make (prtypes for record labels — a provisional synthetic fixture,
  // not a live recording — and activity details for the below-Zone-1
  // remainder)
  async function callJson(name: string, args: Record<string, unknown> = {}) {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean;
      content: { text: string }[];
    };
    expect(result.isError, result.content[0]?.text).toBeFalsy();
    return JSON.parse(result.content[0]!.text);
  }

  it("get-personal-records labels records from the provisional prtypes fixture", async () => {
    const records = await callJson("get-personal-records");
    const byType = new Map(records.map((r: any) => [r.typeId, r]));
    expect(byType.get(1)).toMatchObject({
      label: "1k run",
      unit: "seconds",
      labelSource: "garmin-prtypes",
    });
    expect(byType.get(4)).toMatchObject({ label: "10k run", unit: "seconds" });
    // Types the provisional prtypes fixture doesn't define stay unknown
    expect(byType.get(8)).toMatchObject({ label: "unknown", unit: "unknown" });
  });

  it("get-personal-records still answers when prtypes fails", async () => {
    mock.use(
      http.get(/\/personalrecordtype\/prtypes\//, () => new HttpResponse(null, { status: 500 })),
    );
    const data = await callJson("get-personal-records");
    expect(data.labelsUnavailableReason).toContain("500");
    const byType = new Map(data.records.map((r: any) => [r.typeId, r]));
    expect(byType.get(1)).toMatchObject({ label: "1 km run", unit: "seconds" });
    expect(byType.get(8)).toMatchObject({ label: "unknown", unit: "unknown" });
  });

  it("get-activity-hr-zones includes the below-zone-1 remainder", async () => {
    // Hardcoded from the fixtures, not recomputed from the result:
    // activityHrZones.json zone seconds 988.0032 + 0*4, boundaries
    // 80/94/107/120/119; activityDetails.json summary duration 1589.1115
    const data = await callJson("get-activity-hr-zones", { activityId: ctx.activityId });
    expect(data.zones).toHaveLength(5);
    expect(data.totalSecondsInZones).toBe(988.003);
    expect(data.activityDurationSeconds).toBe(1589.112);
    expect(data.belowZone1Seconds).toBe(601.109);
    expect(data.zones.map((z: any) => z.zoneLowBoundary)).toEqual([80, 94, 107, 120, 119]);
    // Zone 4's next floor (119) is below its own (120): no ceiling
    expect(data.zones.map((z: any) => z.zoneHighBoundary)).toEqual([93, 106, 119, null, null]);
  });

  it("get-personal-records degrades on a prtypes rate limit, naming it", async () => {
    mock.use(
      http.get(/\/personalrecordtype\/prtypes\//, () => new HttpResponse(null, { status: 429 })),
    );
    const data = await callJson("get-personal-records");
    expect(data.labelsUnavailableReason).toContain("429");
    expect(data.labelsUnavailableReason).toMatch(/rate limit/i);
    const byType = new Map(data.records.map((r: any) => [r.typeId, r]));
    expect(byType.get(1)).toMatchObject({ label: "1 km run", unit: "seconds" });
    expect(byType.get(8)).toMatchObject({ label: "unknown", unit: "unknown" });
  });

  it("get-activity-hr-zones degrades on a details error or rate limit, naming it", async () => {
    mock.use(
      http.get(/\/activity-service\/activity\/\d+$/, () => new HttpResponse(null, { status: 500 })),
    );
    const degraded = await callJson("get-activity-hr-zones", { activityId: ctx.activityId });
    expect(degraded.zones).toHaveLength(5);
    expect(degraded.belowZone1Seconds).toBeNull();
    expect(degraded.activityDurationUnavailableReason).toContain("500");
    expect(degraded.note).toContain("Do not renormalize");

    mock.use(
      http.get(/\/activity-service\/activity\/\d+$/, () => new HttpResponse(null, { status: 429 })),
    );
    const limited = await callJson("get-activity-hr-zones", { activityId: ctx.activityId });
    expect(limited.zones).toHaveLength(5);
    expect(limited.belowZone1Seconds).toBeNull();
    expect(limited.activityDurationUnavailableReason).toContain("429");
    expect(limited.activityDurationUnavailableReason).toMatch(/rate limit/i);
  });

  it("secondary fetches degrade on a 403 instead of discarding the primary answer", async () => {
    // prtypes labels: records survive with fallback labels, 403 named
    // (Garmin 403s some endpoints, e.g. treadmill chart data, while
    // other tools succeed — it is not the account being refused)
    mock.use(
      http.get(/\/personalrecordtype\/prtypes\//, () => new HttpResponse(null, { status: 403 })),
    );
    const data = await callJson("get-personal-records");
    expect(data.labelsUnavailableReason).toContain("403");
    const byType = new Map(data.records.map((r: any) => [r.typeId, r]));
    expect(byType.get(1)).toMatchObject({ label: "1 km run", unit: "seconds" });

    // HR-zones details (for the below-Zone-1 remainder): zones survive
    mock.use(
      http.get(/\/activity-service\/activity\/\d+$/, () => new HttpResponse(null, { status: 403 })),
    );
    const zones = await callJson("get-activity-hr-zones", { activityId: ctx.activityId });
    expect(zones.zones).toHaveLength(5);
    expect(zones.belowZone1Seconds).toBeNull();
    expect(zones.activityDurationUnavailableReason).toContain("403");

    // Splits km fallback chart data (the fixture activity has one lap):
    // the recorded lap survives a chart-data 403
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    const splits = await callJson("get-activity-splits", { activityId: ctx.activityId });
    expect(splits.lapDTOs).toHaveLength(1);
    expect(splits.kmSplits).toBeUndefined();
    expect(splits.kmSplitsUnavailable).toContain("403");
    expect(splits.kmSplitsUnavailable).toContain("missing, not zero");
  });

  it("get-activity-splits states the laps' absence when splits 204 and chart data fails", async () => {
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/splits$/,
        () => new HttpResponse(null, { status: 204 }),
      ),
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    const data = await callJson("get-activity-splits", { activityId: ctx.activityId });
    expect(data.lapDTOs).toBeUndefined();
    expect(data.kmSplits).toBeUndefined();
    expect(data.kmSplitsUnavailable).toContain("no laps");
    expect(data.kmSplitsUnavailable).toContain("403");
    expect(data.kmSplitsUnavailable).toContain("missing, not zero");
  });

  it("get-activity-splits marks kmSplits unavailable when the fallback degrades", async () => {
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 500 }),
      ),
    );
    const data = await callJson("get-activity-splits", { activityId: ctx.activityId });
    expect(data.lapDTOs).toHaveLength(1);
    expect(data.kmSplits).toBeUndefined();
    expect(data.kmSplitsUnavailable).toContain("500");
    expect(data.kmSplitsUnavailable).toContain("missing, not zero");
  });

  it("get-activity-splits does not relabel a 404 as indoor", async () => {
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/splits$/,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    const result = (await client.callTool({
      name: "get-activity-splits",
      arguments: { activityId: ctx.activityId },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("404");
    expect(result.content[0]!.text).toContain("does not by itself mean");
  });

  it("get-training-status returns no transport envelopes or IDs", async () => {
    const data = await callJson("get-training-status", { date: ctx.date });
    const text = JSON.stringify(data);
    expect(text).not.toContain("requestUrl");
    expect(text).not.toContain("imageURL");
    expect(data.trainingStatuses[0].trainingStatusFeedbackPhrase).toBeDefined();
    expect(data.trainingStatuses[0].acuteTrainingLoad.dailyAcuteChronicWorkloadRatio).toBeDefined();
  });

  it("get-lactate-threshold renames hearRate and nulls the 0 estimate", async () => {
    const [entry] = await callJson("get-lactate-threshold");
    expect(entry).not.toHaveProperty("hearRate");
    expect(entry.heartRate).toBeNull();
    expect(entry).not.toHaveProperty("userProfilePK");
  });

  it("get-calendar echoes the requested month 1-indexed", async () => {
    const [year, month] = ctx.date.split("-").map(Number);
    const data = await callJson("get-calendar", { year, month });
    expect(data.month).toBe(month);
    expect(data.year).toBe(year);
  });

  it("get-activity-weather labels Celsius and unknown wind unit", async () => {
    const data = await callJson("get-activity-weather", { activityId: ctx.activityId });
    expect(typeof data.tempC).toBe("number");
    expect(data).not.toHaveProperty("temp");
    expect(data.windSpeedUnit).toBe("unknown");
    expect(data).not.toHaveProperty("latitude");
  });

  it("get-progress-summary labels the lifetime aggregate and meters", async () => {
    const data = await callJson("get-progress-summary", {
      startDate: ctx.monthAgo,
      endDate: ctx.date,
    });
    expect(data).toMatchObject({ aggregation: "lifetime", metric: "distance", unit: "meters" });
    expect(data.rows[0].stats.running.distance.unit).toBe("meters");
  });

  it("get-heart-rates summaryOnly omits hourly buckets", async () => {
    const data = await callJson("get-heart-rates", { date: ctx.date, summaryOnly: true });
    expect(data).not.toHaveProperty("hourly");
    // The fixture's summary max (84) contradicts its samples (90): the
    // daily figure reconciles both instead of denying the samples
    expect(data.maxHeartRate).toBe(84);
    expect(data.dailyMaxHeartRate).toBe(90);
  });

  it("get-heart-rates summaryOnly over a range omits hourly every day", async () => {
    mock.use(
      http.get(/\/wellness-service\/wellness\/dailyHeartRate/, ({ request }) => {
        const date = new URL(request.url).searchParams.get("date");
        return HttpResponse.json({
          calendarDate: date,
          restingHeartRate: 50,
          minHeartRate: 45,
          maxHeartRate: 175,
          heartRateValues: [[Date.UTC(2026, 9, 3, 8), 60]],
        });
      }),
    );
    const data = await callJson("get-heart-rates", {
      date: "2026-10-01",
      endDate: "2026-10-03",
      summaryOnly: true,
    });
    expect(data.map((d: any) => d.date)).toEqual(["2026-10-01", "2026-10-02", "2026-10-03"]);
    for (const day of data) {
      expect(day.data).not.toHaveProperty("hourly");
      expect(day.data.dailyMaxHeartRate).toBe(175);
      expect(day.data.dailyMinHeartRate).toBe(45);
    }
  });

  it("get-user-settings returns weightKg/heightCm, not grams", async () => {
    const data = await callJson("get-user-settings");
    expect(typeof data.userData.weightKg).toBe("number");
    expect(data.userData).not.toHaveProperty("weight");
    expect(typeof data.userData.heightCm).toBe("number");
  });

  it("get-hrv labels metric, unit and status basis", async () => {
    const data = await callJson("get-hrv", { startDate: ctx.twoWeeksAgo, endDate: ctx.date });
    expect(data).toMatchObject({
      metric: "overnight HRV",
      unit: "ms",
      statusBasis:
        "Garmin's status is understood to compare weeklyAvg against the baseline band, not last night alone (inferred; the payload does not state this)",
    });
    expect(data.hrvSummaries[0]).not.toHaveProperty("lastNight5MinHigh");
    expect(data.hrvSummaries[0]).not.toHaveProperty("feedbackPhrase");
  });

  it("get-heart-rate-zones keeps explicit null ceilings and sentinel nulls", async () => {
    mock.use(
      http.get(/\/biometric-service\/heartRateZones$/, () =>
        HttpResponse.json([
          {
            sport: "RUNNING",
            restingHeartRateUsed: 0,
            lactateThresholdHeartRateUsed: 0,
            maxHeartRateUsed: 0,
            zone1Floor: 129,
            zone2Floor: 129,
            zone3Floor: 156,
            zone4Floor: 166,
            zone5Floor: 176,
          },
        ]),
      ),
    );
    const [entry] = await callJson("get-heart-rate-zones");
    // Prune must not eat these: null is the answer, not an absent field
    expect(entry.zones[0].ceilingBpm).toBeNull();
    expect(entry.zones[4].ceilingBpm).toBeNull();
    expect(entry.restingHeartRateUsed).toBeNull();
    expect(entry.maxHeartRateUsed).toBeNull();
  });

  it("get-activity-hr-zones zeroed zones with hasHrTimeInZones false stay missing", async () => {
    mock.use(
      http.get(/\/hrTimeInZones$/, () =>
        HttpResponse.json(
          [1, 2, 3, 4, 5].map((zoneNumber) => ({
            zoneNumber,
            secsInZone: 0,
            zoneLowBoundary: 100 + zoneNumber * 10,
          })),
        ),
      ),
      http.get(/\/activity-service\/activity\/\d+$/, () =>
        HttpResponse.json({
          summaryDTO: { duration: 2700 },
          metadataDTO: { hasHrTimeInZones: false },
        }),
      ),
    );
    const data = await callJson("get-activity-hr-zones", { activityId: ctx.activityId });
    expect(data.belowZone1Seconds).toBeNull();
    expect(data.totalSecondsInZones).toBeNull();
    expect(data.unavailableReason).toContain("hasHrTimeInZones is false");
  });

  it("a Garmin 204 is missing data with a reason, not null/undefined", async () => {
    mock.use(http.get(/\/hrv-service\/hrv\/daily\//, () => new HttpResponse(null, { status: 204 })));
    const hrv = await callJson("get-hrv", { startDate: ctx.twoWeeksAgo, endDate: ctx.date });
    expect(hrv.hrvSummaries).toEqual([]);
    expect(hrv.unavailableReason).toContain("missing");

    mock.use(http.get(/\/weather$/, () => new HttpResponse(null, { status: 204 })));
    const weather = await callJson("get-activity-weather", { activityId: ctx.activityId });
    expect(weather.unavailableReason).toContain("204");

    mock.use(
      http.get(/\/personalrecord\/prs\//, () => new HttpResponse(null, { status: 204 })),
      http.get(/\/personalrecordtype\/prtypes\//, () => new HttpResponse(null, { status: 500 })),
    );
    const prs = await callJson("get-personal-records");
    expect(prs.unavailableReason).toContain("204");
    expect(prs).not.toHaveProperty("labelsUnavailableReason");
  });

  it("first sentences carry the caveats the manifest shows", async () => {
    const { tools } = await client.listTools();
    const first = (name: string) =>
      tools.find((t) => t.name === name)!.description!.split(/(?<!e\.g)\.\s|\n/)[0]!;
    expect(first("get-activity-hr-zones")).toContain("must not be renormalized");
    expect(first("get-activity-weather")).toContain("unknown unit");
    expect(first("get-activity-splits")).toContain("missing data, not zero");
    expect(first("get-heart-rate-zones")).toContain("provenance Garmin does not expose");
    expect(first("get-personal-records")).toContain("inferred");
    expect(first("get-progress-summary")).toContain("inferred");
    expect(first("get-training-status")).toContain("unavailableSections");
    expect(first("get-hrv")).toContain("null averages meaning no reading");
  });

  it("get-activity-track returns 6-decimal GPS tuples, downsamples to maxPoints and uses maxChartSize=2000", async () => {
    const requestedUrls: string[] = [];
    mock.use(
      http.get(/\/activity-service\/activity\/\d+\/details/, ({ request }) => {
        requestedUrls.push(request.url);
        return HttpResponse.json({
          activityId: Number(ctx.activityId),
          metricDescriptors: [
            { metricsIndex: 0, key: "directLatitude", unit: { key: "dd" } },
            { metricsIndex: 1, key: "directLongitude", unit: { key: "dd" } },
            { metricsIndex: 2, key: "sumDistance", unit: { key: "meter" } },
            { metricsIndex: 3, key: "sumElapsedDuration", unit: { key: "second" } },
          ],
          activityDetailMetrics: Array.from({ length: 50 }, (_, i) => ({
            metrics: [60.186512 + i * 0.000111, 24.977123 + i * 0.000222, i * 88.19, i * 32.43],
          })),
        });
      }),
    );
    const data = await callJson("get-activity-track", {
      activityId: ctx.activityId,
      maxPoints: 12,
    });
    expect(requestedUrls).toHaveLength(1);
    expect(requestedUrls[0]).toContain("maxChartSize=2000");
    expect(requestedUrls[0]).toContain("maxPolylineSize=0");
    expect(data.activityId).toBe(Number(ctx.activityId));
    expect(data.activityName).toBe("Activity");
    expect(data.startTimeLocal).toBe("2026-09-24T06:09:42.0");
    // Matches activityDetails.json summaryDTO (distance 4321.391, duration 1589.1115)
    expect(data.distanceMeters).toBe(4321);
    expect(data.durationSeconds).toBe(1589);
    expect(data.pointCount).toBe(12);
    expect(data.sourcePointCount).toBe(50);
    // 6-decimal precision must survive plainResult (not rounded to 3 decimals by prune)
    expect(data.points[0]).toEqual([60.186512, 24.977123, 0, 0]);
    expect(data.points.at(-1)).toEqual([60.191951, 24.988001, 4321, 1589]);
  });

  it("get-activity-track errors on indoor/no-GPS/204/403 and distinguishes 404", async () => {
    // No GPS coordinates (all 0,0)
    mock.use(
      http.get(/\/activity-service\/activity\/\d+\/details/, () =>
        HttpResponse.json({
          activityId: Number(ctx.activityId),
          metricDescriptors: [
            { metricsIndex: 0, key: "directLatitude" },
            { metricsIndex: 1, key: "directLongitude" },
          ],
          activityDetailMetrics: [{ metrics: [0, 0] }],
        }),
      ),
    );
    const noGps = (await client.callTool({
      name: "get-activity-track",
      arguments: { activityId: ctx.activityId },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(noGps.isError).toBe(true);
    expect(noGps.content[0]!.text).toContain("No GPS track");

    // 204 No Content must also error, never return empty points
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 204 }),
      ),
    );
    const empty204 = (await client.callTool({
      name: "get-activity-track",
      arguments: { activityId: ctx.activityId },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(empty204.isError).toBe(true);
    expect(empty204.content[0]!.text).toContain("No GPS track");

    // 403 (treadmill chart data)
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    const forbidden = (await client.callTool({
      name: "get-activity-track",
      arguments: { activityId: ctx.activityId },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(forbidden.isError).toBe(true);
    expect(forbidden.content[0]!.text).toContain("403");
    expect(forbidden.content[0]!.text).toContain("Indoor/treadmill");

    // 404 must not be relabeled as indoor
    mock.use(
      http.get(
        /\/activity-service\/activity\/\d+\/details/,
        () => new HttpResponse(null, { status: 404 }),
      ),
    );
    const notFound = (await client.callTool({
      name: "get-activity-track",
      arguments: { activityId: ctx.activityId },
    })) as { isError?: boolean; content: { text: string }[] };
    expect(notFound.isError).toBe(true);
    expect(notFound.content[0]!.text).toContain("404");
    expect(notFound.content[0]!.text).toContain("does not by itself mean");
  });

  it("get-activity-track degrades when summary details fail (403/429/500)", async () => {
    mock.use(
      http.get(/\/activity-service\/activity\/\d+\/details/, () =>
        HttpResponse.json({
          activityId: Number(ctx.activityId),
          metricDescriptors: [
            { metricsIndex: 0, key: "directLatitude" },
            { metricsIndex: 1, key: "directLongitude" },
            { metricsIndex: 2, key: "sumDistance" },
            { metricsIndex: 3, key: "sumElapsedDuration" },
          ],
          activityDetailMetrics: [
            { metrics: [60.186512, 24.977123, 0, 0] },
            { metrics: [60.187204, 24.978451, 250.4, 75.2] },
          ],
        }),
      ),
      http.get(/\/activity-service\/activity\/\d+$/, () => new HttpResponse(null, { status: 429 })),
    );
    const data = await callJson("get-activity-track", { activityId: ctx.activityId });
    expect(data.pointCount).toBe(2);
    expect(data.distanceMeters).toBe(250);
    expect(data.durationSeconds).toBe(75);
    expect(data.summaryUnavailableReason).toContain("429");
    expect(data).not.toHaveProperty("activityName");
  });

  it("get-activity-track rejects maxPoints outside [10, 1000]", async () => {
    for (const maxPoints of [9, 1001, 50.5]) {
      const result = (await client.callTool({
        name: "get-activity-track",
        arguments: { activityId: ctx.activityId, maxPoints },
      })) as { isError?: boolean };
      expect(result.isError, `maxPoints=${maxPoints}`).toBe(true);
    }
  });
});
