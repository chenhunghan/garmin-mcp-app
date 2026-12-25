/**
 * What the assistant is told when a change to workouts or the calendar goes
 * wrong: whether it can do it again, or would do it twice. Garmin is the demo
 * account, so what a change left behind can be looked at.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { http, HttpResponse } from "msw";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleDemoRequest } from "../src/demo/garmin-api.ts";
import { createDemoServer, writeDemoTokens } from "../src/demo/server.ts";
import { addDays } from "../src/demo/time.ts";
import { getWorld } from "../src/demo/world.ts";
import { localDeps } from "../src/local-deps.ts";
import { createServer } from "../src/server.ts";

const mock = createDemoServer();
const day = addDays(getWorld().today, 20);
const dir = mkdtempSync(join(tmpdir(), "garmin-changes-test-"));
let client: Client;

beforeAll(async () => {
  process.env.GARMIN_TOKEN_PATH = dir;
  mock.listen({ onUnhandledRequest: "error" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await createServer("test", localDeps()).connect(serverTransport);
  client = new Client({ name: "test", version: "0" });
  await client.connect(clientTransport);
});
beforeEach(() => writeDemoTokens(dir));
afterEach(() => mock.resetHandlers());
afterAll(() => {
  mock.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown>) {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean;
    content: { text: string }[];
    structuredContent?: { args?: Record<string, unknown> };
  };
  return {
    isError: result.isError === true,
    text: result.content[0]!.text,
    args: result.structuredContent?.args,
  };
}

/** The next request like this gets `answer`, after Garmin made the change unless `refused`. */
function next(request: RegExp, answer: () => Response, { refused = false } = {}) {
  mock.use(
    http.all(
      ({ request: r }) => request.test(`${r.method} ${new URL(r.url).pathname}`),
      async ({ request: r }) => {
        const body = await r.json().catch(() => undefined);
        if (!refused) handleDemoRequest(r.method, new URL(r.url), body);
        return answer();
      },
      { once: true },
    ),
  );
}
const refusal = (status: number) => () => new HttpResponse(null, { status });
/** The ways to lose an answer to something that was done */
const LOST: [string, () => Response][] = [
  ["an error of Garmin's own", () => new HttpResponse(null, { status: 502 })],
  ["the connection ends", () => HttpResponse.error()],
  ["an answer that's cut short", () => new HttpResponse('{"workoutId": 1')],
];

const steps = [{ type: "run", duration: { seconds: 2700 } }];
const structured = (name: string, scheduleDate?: string) => ({
  name,
  sport: "running",
  steps,
  ...(scheduleDate && { scheduleDate }),
});
const raw = (workoutName: string) => ({
  workoutName,
  sportType: { sportTypeId: 1, sportTypeKey: "running" },
  workoutSegments: [],
});
const saved = async (name: string) =>
  JSON.parse((await call("list-workouts", { limit: 1000 })).text).filter(
    (w: { workoutName: string }) => w.workoutName === name,
  ).length;
const make = async (name: string, date?: string) =>
  JSON.parse((await call("create-structured-workout", structured(name, date))).text);

const CREATE = /^POST .*\/workout$/;
const SCHEDULE = /^POST .*\/schedule\//;

describe.each(LOST)("the answer to a change is lost: %s", (how, lost) => {
  const cases: [string, RegExp, string, () => Promise<Record<string, unknown>>][] = [
    [
      "create-workout",
      CREATE,
      `Look for "New ${how}" with list-workouts first.`,
      async () => ({ workout: raw(`New ${how}`) }),
    ],
    [
      "create-structured-workout",
      CREATE,
      `Look for "Easy ${how}" with list-workouts first. If it's there, use schedule-workout`,
      async () => structured(`Easy ${how}`, day),
    ],
    [
      "update-workout",
      /^PUT /,
      "get-workout first",
      async () => ({ ...(await make("Old")), workout: raw("Changed") }),
    ],
    ["delete-workout", /^DELETE .*\/workout\//, "list-workouts first", () => make("Unwanted")],
    [
      "schedule-workout",
      SCHEDULE,
      `Look at ${day} with show-training-week first.`,
      async () => ({ ...(await make("Later")), date: day }),
    ],
    [
      "unschedule-workout",
      /^DELETE .*\/schedule\//,
      "show-training-week first",
      async () => ({ scheduleId: (await make("Moved", day)).scheduled.workoutScheduleId }),
    ],
  ];

  it.each(cases)("%s says to look before doing it again", async (tool, request, look, args) => {
    const given = await args();
    next(request, lost);
    const { isError, text } = await call(tool, given);
    expect(isError).toBe(true);
    expect(text).toContain("It may have gone through: don't do it again.");
    expect(text).toContain(look);
  });

  it("a saved workout is named when only the calendar's answer is lost", async () => {
    next(SCHEDULE, lost);
    const name = `Calendar ${how}`;
    const { isError, text, args } = await call("create-structured-workout", structured(name, day));
    const { workoutId, problem, scheduled } = JSON.parse(text);
    expect(isError).toBe(false);
    expect(await saved(name)).toBe(1);
    expect(problem).toContain("The workout is saved: don't create it again.");
    expect(problem).toContain(`It may be on the calendar too: look at ${day}`);
    expect(scheduled).toBeUndefined();
    expect(args).toEqual({ action: "created", workoutId });
  });
});

describe("a change that Garmin refused", () => {
  it.each([
    ["create-workout", CREATE, { workout: raw("Refused") }],
    ["create-structured-workout", CREATE, structured("Refused", day)],
    ["update-workout", /^PUT /, { workoutId: 1, workout: raw("Refused") }],
    ["delete-workout", /^DELETE /, { workoutId: 1 }],
    ["schedule-workout", SCHEDULE, { workoutId: 1, date: day }],
    ["unschedule-workout", /^DELETE /, { scheduleId: 1 }],
  ])("%s is told as refused", async (tool, request, args) => {
    next(request, refusal(429), { refused: true });
    expect(await call(tool, args)).toEqual({ isError: true, text: "Rate limit exceeded" });
    next(request, refusal(400), { refused: true });
    expect(await call(tool, args)).toEqual({ isError: true, text: "API error: 400 Bad Request" });
    expect(await saved("Refused")).toBe(0);
  });

  it("on the calendar only: the saved workout is named, not lost in an error", async () => {
    next(SCHEDULE, refusal(429), { refused: true });
    const { isError, text, args } = await call(
      "create-structured-workout",
      structured("Half", day),
    );
    const { workoutId, problem } = JSON.parse(text);
    expect(isError).toBe(false);
    expect(problem).toBe(
      "The workout is saved: don't create it again. It isn't on the calendar (Rate limit exceeded). To put it there, call schedule-workout with this workoutId.",
    );
    expect(args).toEqual({ action: "created", workoutId });
    expect((await call("schedule-workout", { workoutId, date: day })).isError).toBe(false);
  });

  it("because the sign-in ended in between: it says so, with a link", async () => {
    // Garmin refuses the token, and refuses to give a new one
    mock.use(
      http.post(/\/workout-service\/schedule\//, refusal(401)),
      http.all(/\/oauth-service\//, refusal(401)),
      http.get("https://thegarth.s3.amazonaws.com/oauth_consumer.json", () =>
        HttpResponse.json({ consumer_key: "k", consumer_secret: "s" }),
      ),
    );
    const { isError, text } = await call("create-structured-workout", structured("Signed", day));
    const { workoutId, problem } = JSON.parse(text);
    expect(isError).toBe(false);
    expect(workoutId).toEqual(expect.any(Number));
    expect(problem).toMatch(
      /^The workout is saved: don't create it again\. It isn't on the calendar, because the sign-in at Garmin ended\. Sign in .*http:\/\/127\.0\.0\.1:\d+\/signin\?t=.*, then call schedule-workout with this workoutId\.$/,
    );
    expect(text).not.toContain("try again");
  });
});

it("a workout that Garmin saved without saying its ID isn't told as scheduled", async () => {
  next(CREATE, () => HttpResponse.json({}));
  const { text, args } = await call("create-structured-workout", structured("Nameless", day));
  expect(JSON.parse(text).problem).toContain("don't create it again");
  expect(args).toEqual({ action: "created" });
});

it("removing what's gone already says so: the first answer may have been lost", async () => {
  const { workoutId, scheduled } = await make("Gone", day);
  const scheduleId = scheduled.workoutScheduleId;
  await call("unschedule-workout", { scheduleId });
  expect((await call("unschedule-workout", { scheduleId })).text).toContain("removed already");
  await call("delete-workout", { workoutId });
  expect((await call("delete-workout", { workoutId })).text).toContain("deleted already");
});

/** Garmin's answer with a pool: the recorded one, with fields a recording of a run has as null */
function swimming(recorded: Record<string, any>) {
  const sportType = { sportTypeId: 4, sportTypeKey: "swimming", displayOrder: 4 };
  const pool = { poolLength: 25, poolLengthUnit: { unitId: 1, unitKey: "meter", factor: 100 } };
  const [segment] = recorded.workoutSegments;
  const strokeType = { strokeTypeId: 6, strokeTypeKey: "free", displayOrder: 6 };
  const workoutSteps = segment.workoutSteps.map((s: object) => ({ ...s, strokeType }));
  const workoutSegments = [{ ...segment, sportType, ...pool, workoutSteps }];
  return { ...recorded, sportType, ...pool, description: null, workoutSegments };
}
function multisport(recorded: Record<string, any>) {
  const sportType = { sportTypeId: 10, sportTypeKey: "multi_sport", displayOrder: 10 };
  const [swim] = swimming(recorded).workoutSegments;
  const [run] = recorded.workoutSegments;
  const workoutSegments = [swim, { ...run, segmentOrder: 2 }];
  return { ...recorded, sportType, isSessionTransitionEnabled: true, workoutSegments };
}
const recordings = ["workout.json", "week-workouts.json"].flatMap((file) =>
  JSON.parse(
    readFileSync(
      new URL(`../packages/garmin-connect/tests/fixtures/${file}`, import.meta.url),
      "utf8",
    ),
  ).filter((r: { method: string }) => r.method === "GET"),
);
const [recorded] = recordings.map((r) => r.body);

/** What the tool sent to Garmin, if anything */
async function sentBy(tool: string, args: Record<string, unknown>) {
  let sent: unknown;
  mock.use(
    http.all(
      ({ request: r }) => /^(POST|PUT) .*\/workout(\/\d+)?$/.test(`${r.method} ${r.url}`),
      async ({ request: r }) => {
        sent = await r.json();
        return HttpResponse.json({ workoutId: 1 });
      },
    ),
  );
  return { ...(await call(tool, args)), sent };
}

describe("every field of a workout reaches Garmin", () => {
  const workout = {
    ...raw("Swim"),
    description: null,
    sportType: { sportTypeId: 10, sportTypeKey: "multi_sport", displayOrder: 10 },
    poolLength: 25,
    poolLengthUnit: { unitId: 1, unitKey: "meter" },
    estimatedDurationInSecs: 600,
    isSessionTransitionEnabled: true,
    workoutSegments: multisport(recorded).workoutSegments,
  };
  it.each([
    ["create-workout", {}],
    ["update-workout", { workoutId: 1 }],
  ])("%s", async (tool, id) => {
    const { isError, text, sent } = await sentBy(tool, { ...id, workout });
    expect(isError, text).toBe(false);
    expect(sent).toEqual(workout);
  });
});

describe("a workout from get-workout can be sent back with update-workout", () => {
  it.each([
    ...recordings.map((r): [string, any] => [`recorded ${r.body.workoutId}`, r.body]),
    ["swimming", swimming(recorded)],
    ["multisport", multisport(recorded)],
  ])("%s", async (_, body) => {
    mock.use(http.get(/\/workout-service\/workout\/\d+$/, () => HttpResponse.json(body)));
    const { workoutId } = body;
    const workout = JSON.parse((await call("get-workout", { workoutId })).text);
    expect(workout).toEqual(body);
    const { isError, text, sent } = await sentBy("update-workout", { workoutId, workout });
    expect(isError, text).toBe(false);
    expect(sent).toEqual(body);
  });

  it("each one of the demo account, and it reads the same afterwards", async () => {
    const read = async (workoutId: number) =>
      JSON.parse((await call("get-workout", { workoutId })).text);
    // Garmin's own: new with each read or change
    const own = new Set(["stepId", "updateDate", "updatedDate"]);
    const rest = (w: unknown) =>
      JSON.parse(JSON.stringify(w, (key, value) => (own.has(key) ? undefined : value)));

    const { workoutId: made } = await make("Pool");
    const swim = { ...swimming(recorded), workoutId: made };
    expect((await call("update-workout", { workoutId: made, workout: swim })).isError).toBe(false);
    expect(rest(await read(made))).toMatchObject({
      poolLength: 25,
      workoutSegments: [
        { poolLength: 25, workoutSteps: rest(swim.workoutSegments[0].workoutSteps) },
      ],
    });

    const list = JSON.parse((await call("list-workouts", { limit: 1000 })).text);
    expect(list.length).toBeGreaterThan(5);
    for (const { workoutId } of list) {
      const before = await read(workoutId);
      const { isError, text } = await call("update-workout", { workoutId, workout: before });
      expect(isError, text).toBe(false);
      expect(rest(await read(workoutId))).toEqual(rest(before));
    }
  });
});

describe("a workout with the ID of another one changes nothing", () => {
  it("update-workout", async () => {
    const workout = { ...raw("Other"), workoutId: 2 };
    const { isError, text, sent } = await sentBy("update-workout", { workoutId: 1, workout });
    expect(isError).toBe(true);
    expect(text).toContain("Nothing was sent");
    expect(sent).toBeUndefined();
    // The same one, as text
    const same = await sentBy("update-workout", { workoutId: "2", workout });
    expect(same.sent).toEqual(workout);
  });

  it("create-workout", async () => {
    const { isError, text, sent } = await sentBy("create-workout", {
      workout: { ...raw("Copy"), workoutId: 2 },
    });
    expect(isError).toBe(true);
    expect(text).toContain("leave workoutId out");
    expect(sent).toBeUndefined();
  });
});
