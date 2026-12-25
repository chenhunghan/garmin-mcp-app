import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  GarminApiError,
  GarminUnconfirmedError,
  buildWorkout,
  type GarminClient,
  type WorkoutSpec,
} from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "../deps.js";
import { needsSignIn, notAuthenticated, signedIn } from "./data.js";
import { rendersViews } from "./view.js";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/**
 * Run a workout call and open the workouts view. `args` (or `argsFrom` the
 * result, e.g. a newly created workout's ID) tell the view what to highlight.
 */
async function workoutResult(
  server: McpServer,
  deps: ServerDeps,
  fn: (client: GarminClient) => Promise<unknown>,
  args: Record<string, unknown> = {},
  argsFrom?: (data: unknown) => Record<string, unknown>,
): Promise<ToolResult> {
  // Decide routing now, synchronously within the request's identity scope;
  // after the awaits below another call may have replaced/cleared it.
  const showView = rendersViews(server);
  try {
    const data = await signedIn(deps, fn);
    return {
      content: [{ type: "text", text: JSON.stringify(data ?? null) }],
      ...(showView
        ? { structuredContent: { view: "workouts", args: { ...args, ...argsFrom?.(data) } } }
        : {}),
    };
  } catch (err) {
    if (err instanceof SignInRequiredError) return notAuthenticated(err);
    throw err;
  }
}

/**
 * One change on Garmin. It's never repeated here, and when Garmin's answer is
 * lost, neither should the assistant before it has looked: `look` says where.
 * `gone` is for removing something Garmin doesn't have.
 */
async function change(
  request: Promise<unknown>,
  { look, gone }: { look: string; gone?: string },
): Promise<unknown> {
  try {
    return await request;
  } catch (err) {
    if (err instanceof GarminUnconfirmedError) {
      throw new Error(`${err.message} It may have gone through: don't do it again. ${look}`);
    }
    if (gone && err instanceof GarminApiError && err.status === 404) {
      throw new Error(`${err.message.trim()}. ${gone}`);
    }
    throw err;
  }
}

const lookFor = (name: string) => `Look for "${name}" with list-workouts first.`;

/** Why a workout that was just saved isn't on the calendar, and how to go on without saving it twice. */
async function notOnCalendar(deps: ServerDeps, err: unknown, date: string): Promise<string> {
  const saved = "The workout is saved: don't create it again.";
  const schedule = "call schedule-workout with this workoutId";
  if (err instanceof GarminUnconfirmedError) {
    return `${saved} ${err.message} It may be on the calendar too: look at ${date} with show-training-week first. If it isn't there, ${schedule}.`;
  }
  if (needsSignIn(err)) {
    const signIn = await deps.auth
      .signInRequired()
      .catch(() => new SignInRequiredError(undefined, 0));
    return `${saved} It isn't on the calendar, because the sign-in at Garmin ended. ${signIn.howTo}, then ${schedule}.`;
  }
  const reason = err instanceof Error ? err.message.trim() : String(err);
  return `${saved} It isn't on the calendar (${reason}). To put it there, ${schedule}.`;
}

/** For a search by name: this many at a time, in at most this many requests. */
const PAGE = 100;
const MOST_PAGES = 5;

/** The saved workouts, and whether that's all of them. */
async function savedWorkouts(client: GarminClient): Promise<{ all: boolean; list: unknown[] }> {
  const list: unknown[] = [];
  for (let i = 0; i < MOST_PAGES; i++) {
    const page = await client.getWorkouts(list.length, PAGE);
    if (Array.isArray(page)) list.push(...page);
    // Garmin may send less at once than it was asked for, but it does send 20
    if (!Array.isArray(page) || page.length < 20) return { all: true, list };
  }
  return { all: false, list };
}

const workoutIdSchema = {
  workoutId: z.union([z.string(), z.number()]).describe("Garmin workout ID"),
};

/**
 * An object that keeps the fields it doesn't list, so they reach Garmin. Zod writes that as
 * `additionalProperties: {}`; `true` means the same, and some clients only take a boolean.
 */
const open = <T extends z.ZodRawShape>(fields: T) =>
  z.looseObject(fields).meta({ additionalProperties: true });

const workoutBodySchema = {
  workout: open({
    workoutName: z.string().describe("Name for the workout"),
    sportType: open({
      sportTypeId: z.number().describe("Sport type ID (1=running, 2=cycling, 3=other, 4=swimming)"),
      sportTypeKey: z.string().describe("Sport type key (e.g. 'running')"),
    }).describe("Sport type"),
    workoutSegments: z
      .array(z.record(z.string(), z.unknown()).meta({ additionalProperties: true }))
      .describe(
        "Array of workout segments containing steps (warmup, intervals, cooldown). Each segment has sportType and workoutSteps array.",
      ),
    // Garmin gives null for a workout without one
    description: z.string().nullable().optional().describe("Optional workout description"),
  }).describe(
    "Workout object following Garmin workout JSON structure. Every field is sent to Garmin as it is, also those not listed here (e.g. poolLength, poolLengthUnit). Names aren't checked, so use the ones get-workout shows.",
  ),
};

// ── Structured workout spec (built into Garmin JSON by buildWorkout) ──

const durationSchema = z
  .union([
    z.object({ seconds: z.number().positive().describe("Step length in seconds") }),
    z.object({ meters: z.number().positive().describe("Step length in meters") }),
    z.literal("lap.button"),
  ])
  .describe(
    'How the step ends: { seconds: 600 }, { meters: 1000 }, or "lap.button" (until the user presses lap). Default "lap.button".',
  );

const paceSchema = z
  .string()
  .regex(/^\d{1,2}:[0-5]\d$/, 'min:sec per km, e.g. "4:30"')
  .describe('Pace per km as min:sec, e.g. "4:30"');

const targetSchema = z
  .union([
    z.object({ hrZone: z.number().int().min(1).max(5).describe("Heart rate zone 1-5") }),
    z.object({
      pace: z
        .object({ fast: paceSchema, slow: paceSchema })
        .describe('Pace range per km, e.g. { fast: "4:30", slow: "4:50" }'),
    }),
  ])
  .describe("Optional intensity target: an HR zone or a pace range. Omit for no target.");

const simpleStepSchema = z.object({
  type: z
    .enum(["warmup", "run", "recovery", "rest", "cooldown", "other"])
    .describe(
      'Step kind. "run" is a work interval or the main set; "recovery" is an easy jog between reps.',
    ),
  duration: durationSchema.optional(),
  target: targetSchema.optional(),
  description: z.string().optional().describe("Optional note shown on the watch"),
});

// Repeats nest up to two levels (enough for ladders and sets), which keeps the
// JSON schema free of recursive $refs
const innerRepeatSchema = z.object({
  repeat: z.number().int().min(1).describe("Number of times to repeat the steps"),
  steps: z.array(simpleStepSchema).min(1),
});
const repeatSchema = z.object({
  repeat: z.number().int().min(1).describe("Number of times to repeat the steps"),
  steps: z
    .array(z.union([simpleStepSchema, innerRepeatSchema]))
    .min(1)
    .describe("Steps inside the repeat (e.g. a run and a recovery)"),
});

const structuredWorkoutSchema = {
  name: z.string().min(1).describe('Workout name, e.g. "Easy 45 min" or "5x1km @ 4:00"'),
  sport: z
    .enum([
      "running",
      "cycling",
      "swimming",
      "strength_training",
      "cardio_training",
      "yoga",
      "pilates",
      "hiit",
      "other",
    ])
    .describe("Sport"),
  description: z.string().optional().describe("Optional workout description"),
  steps: z
    .array(z.union([simpleStepSchema, repeatSchema]))
    .min(1)
    .describe(
      "Steps in order. A step is { type, duration?, target? }; a repeat is { repeat: n, steps: [...] }.",
    ),
  scheduleDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe("Optional YYYY-MM-DD: also put the workout on the user's Garmin calendar that day"),
};

export function registerWorkoutTools(server: McpServer, resourceUri: string, deps: ServerDeps) {
  const withAuth = (
    fn: (client: GarminClient) => Promise<unknown>,
    args?: Record<string, unknown>,
    argsFrom?: (data: unknown) => Record<string, unknown>,
  ) => workoutResult(server, deps, fn, args, argsFrom);

  registerAppTool(
    server,
    "list-workouts",
    {
      title: "List Workouts",
      description:
        "List the user's saved/custom workouts (structured workouts they created, e.g. 'LT', 'Tempo 5K', '4x1km'). Use this whenever the user refers to a workout by name, then get-workout for its steps.",
      inputSchema: z.object({
        name: z
          .string()
          .optional()
          .describe("Only workouts whose name contains this text (case-insensitive)"),
        start: z.number().optional().describe("Start index (default 0)"),
        limit: z.number().optional().describe("Max results (default 20)"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ name, start, limit }) =>
      withAuth(async (client) => {
        const [from, most] = [start ?? 0, limit ?? 20];
        if (!name) return client.getWorkouts(from, most);
        const { all, list } = await savedWorkouts(client);
        const needle = name.toLowerCase();
        const workouts = list
          .filter((w) =>
            (w as { workoutName?: string }).workoutName?.toLowerCase().includes(needle),
          )
          .slice(from, from + most);
        return all
          ? workouts
          : { workouts, note: `Only ${list.length} of the saved workouts were searched.` };
      }),
  );

  registerAppTool(
    server,
    "get-workout",
    {
      title: "Get Workout",
      description:
        "Get a saved workout's steps (warm-up, intervals, targets) by ID. To find a workout by name, call list-workouts first.",
      inputSchema: z.object(workoutIdSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ workoutId }) => withAuth((client) => client.getWorkout(workoutId), { workoutId }),
  );

  registerAppTool(
    server,
    "create-workout",
    {
      title: "Create Workout",
      description: `Create a workout from raw Garmin workout JSON. Prefer create-structured-workout, which builds this JSON from a simple step list and avoids format mistakes; use this only for something it can't express.

Workout structure:
- sportType: { sportTypeId: 1, sportTypeKey: 'running' } for running
- workoutSegments: array of segments, each with segmentOrder and workoutSteps
- Each step uses type "ExecutableStepDTO" for regular steps, "RepeatGroupDTO" for repeat groups
- Common step structure: { stepOrder, stepType, endCondition, endConditionValue, targetType, targetValueLow, targetValueHigh }

Step types: warmup, cooldown, interval, rest, recovery, repeat
End conditions: time (seconds), distance (meters), lap.button (manual lap)
Target types: heart.rate.zone (1-5), pace.zone, speed.zone, no.target

Example - 5x1000m intervals:
- Warmup: 15min easy (endCondition: time, endConditionValue: 900)
- Repeat group (numberOfIterations: 5):
  - Interval: 1000m (endCondition: distance, endConditionValue: 1000)
  - Recovery: 90s jog (endCondition: time, endConditionValue: 90)
- Cooldown: 10min easy (endCondition: time, endConditionValue: 600)`,
      inputSchema: z.object(workoutBodySchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ workout }) => {
      if (workout.workoutId != null) {
        throw new Error(
          "Nothing was sent: this workout has the workoutId of a saved one. To change that one, use update-workout; to save a copy, leave workoutId out.",
        );
      }
      return withAuth(
        (client) => change(client.createWorkout(workout), { look: lookFor(workout.workoutName) }),
        { action: "created" },
        (data) => ({ workoutId: (data as { workoutId?: number } | null)?.workoutId }),
      );
    },
  );

  registerAppTool(
    server,
    "create-structured-workout",
    {
      title: "Create Structured Workout",
      description: `Create a workout on Garmin Connect from a simple step list, and optionally put it on the calendar (scheduleDate). Use this instead of create-workout. The app shows the new workout's steps.

Example: 5x1km intervals on a Tuesday
{ "name": "5x1km @ 4:00", "sport": "running", "scheduleDate": "2026-10-06",
  "steps": [
    { "type": "warmup", "duration": { "seconds": 900 }, "target": { "hrZone": 2 } },
    { "repeat": 5, "steps": [
      { "type": "run", "duration": { "meters": 1000 }, "target": { "pace": { "fast": "3:55", "slow": "4:05" } } },
      { "type": "recovery", "duration": { "seconds": 90 } } ] },
    { "type": "cooldown", "duration": { "seconds": 600 }, "target": { "hrZone": 1 } } ] }

An easy run is a single { "type": "run", "duration": { "seconds": 2700 }, "target": { "hrZone": 2 } } step. Base targets on the user's own zones and recent paces (get-training-context).`,
      inputSchema: z.object(structuredWorkoutSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ scheduleDate, ...spec }) => {
      let workout;
      try {
        workout = buildWorkout(spec as WorkoutSpec);
      } catch (err) {
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `Invalid workout: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }
      return withAuth(
        async (client) => {
          const created = (await change(
            client.createWorkout(workout as unknown as Record<string, unknown>),
            {
              look:
                lookFor(spec.name) +
                (scheduleDate
                  ? " If it's there, use schedule-workout to put it on the calendar."
                  : ""),
            },
          )) as {
            workoutId?: number;
            workoutName?: string;
            estimatedDurationInSecs?: number | null;
            estimatedDistanceInMeters?: number | null;
          } | null;
          const workoutId = created?.workoutId;
          // A compact answer for Claude; the app fetches the steps itself
          const result: Record<string, unknown> = {
            workoutId,
            workoutName: created?.workoutName ?? workout.workoutName,
            sport: spec.sport,
            estimatedDurationInSecs:
              created?.estimatedDurationInSecs ?? workout.estimatedDurationInSecs ?? null,
            estimatedDistanceInMeters:
              created?.estimatedDistanceInMeters ?? workout.estimatedDistanceInMeters ?? null,
          };
          if (workoutId === undefined) {
            const problem = `The workout is saved, but Garmin didn't say its ID: don't create it again. ${lookFor(spec.name)}`;
            return { problem, ...result };
          }
          if (!scheduleDate) return result;
          try {
            const scheduled = (await client.scheduleWorkout(workoutId, scheduleDate)) as {
              workoutScheduleId?: number;
            } | null;
            result.scheduled = {
              date: scheduleDate,
              workoutScheduleId: scheduled?.workoutScheduleId ?? null,
            };
            return result;
          } catch (err) {
            // An error alone would hide that the workout exists, and get it saved twice
            return { problem: await notOnCalendar(deps, err, scheduleDate), ...result };
          }
        },
        {},
        (data) => {
          const { workoutId, scheduled } = data as { workoutId?: number; scheduled?: object };
          return scheduled
            ? { action: "scheduled", date: scheduleDate, workoutId }
            : { action: "created", workoutId };
        },
      );
    },
  );

  registerAppTool(
    server,
    "update-workout",
    {
      title: "Update Workout",
      description:
        "Update an existing workout on Garmin Connect. Send the whole workout, not only the change: take it from get-workout, change what's needed and give back every other field as it was, because what's left out may be lost. " +
        "When its steps change, correct estimatedDurationInSecs and estimatedDistanceInMeters too, or leave them out.",
      inputSchema: z.object({ ...workoutIdSchema, ...workoutBodySchema }),
      _meta: { ui: { resourceUri } },
    },
    async ({ workoutId, workout }) => {
      if (workout.workoutId != null && String(workout.workoutId) !== String(workoutId)) {
        throw new Error(
          `Nothing was sent: the workout given is ${String(workout.workoutId)}, not ${workoutId}. Look which one you mean with get-workout first.`,
        );
      }
      return withAuth(
        (client) =>
          change(client.updateWorkout(workoutId, workout), {
            look: "Look at it with get-workout first.",
          }),
        { workoutId, action: "updated" },
      );
    },
  );

  registerAppTool(
    server,
    "delete-workout",
    {
      title: "Delete Workout",
      description:
        "Delete a workout from Garmin Connect, with every calendar entry it has. To take one scheduled workout off the calendar and keep the workout, use unschedule-workout.",
      inputSchema: z.object(workoutIdSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ workoutId }) =>
      withAuth(
        (client) =>
          change(client.deleteWorkout(workoutId), {
            look: "Look with list-workouts first.",
            gone: "Garmin has no workout with this ID: it's deleted already, or the ID is wrong. Look with list-workouts.",
          }),
        { action: "deleted" },
      ),
  );

  registerAppTool(
    server,
    "schedule-workout",
    {
      title: "Schedule Workout",
      description: "Schedule a workout on a specific calendar date in Garmin Connect",
      inputSchema: z.object({
        ...workoutIdSchema,
        date: z.string().describe("Date to schedule the workout (YYYY-MM-DD)"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ workoutId, date }) =>
      withAuth(
        (client) =>
          change(client.scheduleWorkout(workoutId, date), {
            look: `Look at ${date} with show-training-week first.`,
          }),
        { workoutId, date, action: "scheduled" },
      ),
  );

  registerAppTool(
    server,
    "unschedule-workout",
    {
      title: "Unschedule Workout",
      description:
        "Remove one scheduled workout from the Garmin calendar; the workout itself and its other dates are kept. " +
        "scheduleId is the calendar entry's ID, not the workout's: workoutScheduleId from schedule-workout or create-structured-workout, or scheduleId from show-training-week. " +
        "To move a workout to another day, unschedule it, then schedule-workout on the new date.",
      inputSchema: z.object({
        scheduleId: z.union([z.string(), z.number()]).describe("Calendar schedule entry ID"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ scheduleId }) =>
      withAuth(
        (client) =>
          change(client.unscheduleWorkout(scheduleId), {
            look: "Look with show-training-week first.",
            gone: "The calendar has no entry with this ID: it's removed already, or the ID is wrong. Look with show-training-week.",
          }),
        { action: "unscheduled" },
      ),
  );
}
