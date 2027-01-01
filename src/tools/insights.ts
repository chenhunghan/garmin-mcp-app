import type { McpServer } from "@modelcontextprotocol/server";
import { z, type ZodRawShape } from "zod";
import {
  GarminApiError,
  GarminAuthError,
  GarminRateLimitError,
  GarminTokenExpiredError,
  type GarminClient,
} from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "../deps.js";
import { needsSignIn, secondaryFailure, signedIn } from "./data.js";
import { today } from "../today.js";
import { collectGearStats } from "../lib/gear-stats.js";
import {
  prune,
  shapeActivities,
  shapeActivityTrack,
  shapeActivityTypes,
  shapeActivityWeather,
  shapeCalendar,
  shapeChartData,
  shapeDailySummary,
  shapeDevices,
  shapeFloors,
  gearToMeasure,
  shapeGear,
  shapeHeartRateZones,
  shapeLactateThreshold,
  shapePersonalRecords,
  shapePrimaryDevice,
  shapeProgressSummary,
  shapeRespiration,
  shapeTrainingPlan,
  shapeTypedSplits,
  shapeUserSettings,
} from "../lib/shape.js";

/**
 * Data-only tools (no UI). They can't show the sign-in form: when the user
 * isn't signed in, the message with the link is the whole answer.
 */
async function plainResult(
  deps: ServerDeps,
  fn: (client: GarminClient) => Promise<unknown>,
  keepNulls = false,
) {
  try {
    const raw = await signedIn(deps, fn);
    // A 204 from Garmin is missing data, not a null result
    const data =
      raw === undefined
        ? {
            unavailableReason:
              "Garmin returned no data for this request (204). Treat as missing, not zero.",
          }
        : raw;
    // Most results prune nulls away; a few shaped payloads use an explicit
    // null to mean "no estimate" (lactate threshold), which must survive
    const text = JSON.stringify(keepNulls ? (data ?? null) : prune(data ?? null));
    return { content: [{ type: "text" as const, text }] };
  } catch (err) {
    if (err instanceof SignInRequiredError) {
      return { isError: true, content: [{ type: "text" as const, text: err.message }] };
    }
    throw err;
  }
}

/**
 * An activity-detail failure with its likely meaning attached, when Garmin
 * only said e.g. "403". Indoor/treadmill activities may simply have no
 * weather/chart data; that is missing data, not zero, and retrying the
 * same call won't create it. Auth/rate-limit errors pass through as-is.
 */
async function activityDetail<T>(what: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GarminApiError) {
      // A 404 is not evidence of an indoor activity: the activity itself
      // may not exist or not be visible to this account
      throw new Error(
        err.status === 404
          ? `${what} unavailable (${err.message}). Garmin returned 404, which may mean the activity does not exist or is not visible to this account; it does not by itself mean the activity was indoor. Treat as missing, not zero.`
          : `${what} unavailable for this activity (${err.message}). Indoor/treadmill activities may not have it; treat as missing, not zero.`,
      );
    }
    throw err;
  }
}

const date = z.string().describe("Date in YYYY-MM-DD format");
const startDate = z.string().describe("Start date in YYYY-MM-DD format");
const endDate = z.string().describe("End date in YYYY-MM-DD format");
/** A real calendar day as YYYY-MM-DD (2026-02-30 is refused, not rolled into March). */
const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .refine((s) => {
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, "Not a calendar date");

/**
 * A plan whose details couldn't be read, named from the active-plan list,
 * without workouts, and why: `rate_limited` (Garmin asked to slow down: try
 * later), `failed`, `empty` (no plan in the response) or `incomplete` (no
 * task list, or another plan's details).
 */
function planWithoutDetails(
  summary: unknown,
  reason: "rate_limited" | "failed" | "empty" | "incomplete",
) {
  const { workouts: _, ...rest } = summary as Record<string, unknown>;
  return { ...rest, detailsUnavailable: reason };
}

/**
 * The plans in an active-plans response. No content (204), `null` or a null
 * list mean no active plan; anything else that isn't a list is an unexpected
 * response, not "no plan", so it's an error rather than an empty answer.
 */
function activePlanList(
  response: unknown,
): { trainingPlanId?: unknown; trainingPlanCategory?: string }[] {
  if (response === undefined || response === null) return [];
  const list =
    typeof response === "object" && !Array.isArray(response)
      ? (response as { trainingPlanList?: unknown }).trainingPlanList
      : undefined;
  if (list === null) return [];
  if (!Array.isArray(list)) {
    throw new Error("Garmin returned an unexpected active training plans response");
  }
  return list as { trainingPlanId?: unknown; trainingPlanCategory?: string }[];
}

/** What identifies a plan, from its active-list summary. */
function planIdentity(summary: unknown) {
  const s = summary as Record<string, unknown>;
  const keys = [
    "id",
    "name",
    "adaptive",
    "sport",
    "goal",
    "level",
    "status",
    "startDate",
    "endDate",
    "weeks",
  ];
  return Object.fromEntries(keys.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]));
}

/** A plan ID that is safe to put in a request path: a positive integer. */
const isPlanId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** Most active plans one get-training-plan call reads (each is a request). */
const MAX_ACTIVE_PLANS = 3;
/** Longest window of planned workouts get-training-plan returns. */
const MAX_PLAN_DAYS = 28;
/** Most gear items one get-gear call fetches lifetime stats for. */
const MAX_GEAR_STATS = 20;
/** Upstream sample target for get-activity-track before local downsampling (at least 2x maxPoints). */
const MAX_TRACK_FETCH_POINTS = 2000;

const activityId = z.union([z.string(), z.number()]).describe("Garmin activity ID");

export function registerInsightTools(server: McpServer, deps: ServerDeps) {
  function tool<S extends ZodRawShape>(
    name: string,
    title: string,
    description: string,
    shape: S,
    run: (client: GarminClient, args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
    opts?: { keepNulls?: boolean },
  ) {
    server.registerTool(name, { title, description, inputSchema: z.object(shape) }, (args) =>
      plainResult(deps, (client) => run(client, args), opts?.keepNulls ?? false),
    );
  }

  // ── Daily wellness ──
  tool(
    "get-daily-summary",
    "Get Daily Summary",
    "Daily totals: steps, calories, distance, floors, intensity minutes, stress and body battery for a date",
    { date },
    async (c, a) => shapeDailySummary(await c.getUserSummary(a.date)),
  );
  tool(
    "get-respiration",
    "Get Respiration",
    "Breathing rate (breaths/min): waking/sleep averages and hourly shape for a date",
    { date },
    async (c, a) => shapeRespiration(await c.getRespiration(a.date)),
  );
  tool(
    "get-spo2",
    "Get Pulse Ox",
    "Blood oxygen saturation (SpO2) readings for a date",
    { date },
    (c, a) => c.getSpo2(a.date),
  );
  tool(
    "get-intensity-minutes",
    "Get Intensity Minutes",
    "Moderate/vigorous intensity minutes for a date and the running weekly total vs goal",
    { date },
    (c, a) => c.getIntensityMinutes(a.date),
  );
  tool(
    "get-floors",
    "Get Floors",
    "Floors climbed and descended for a date: totals and the periods that had floors",
    { date },
    async (c, a) => shapeFloors(await c.getFloors(a.date)),
  );
  tool(
    "get-resting-heart-rate",
    "Get Resting Heart Rate",
    "Daily resting heart rate over a date range",
    { startDate, endDate: endDate.optional() },
    (c, a) => c.getRestingHeartRate(a.startDate, a.endDate),
  );
  tool(
    "get-body-battery-events",
    "Get Body Battery Events",
    "Events that charged or drained body battery (sleep, activities, stress) for a date",
    { date },
    (c, a) => c.getBodyBatteryEvents(a.date),
  );
  tool(
    "get-hydration",
    "Get Hydration",
    "Water intake vs goal and sweat loss for a date",
    { date },
    (c, a) => c.getHydrationData(a.date),
  );
  tool(
    "get-body-composition",
    "Get Body Composition",
    "Weight, BMI, body fat and muscle mass for a date",
    { date },
    (c, a) => c.getBodyComposition(a.date),
  );
  tool(
    "get-weigh-ins",
    "Get Weigh-ins",
    "All weigh-ins over a date range",
    { startDate, endDate },
    (c, a) => c.getWeighIns(a.startDate, a.endDate),
  );

  // ── Weekly trends ──
  const weeks = z.number().int().min(1).max(52).optional().describe("Number of weeks (default 12)");
  tool(
    "get-weekly-steps",
    "Get Weekly Steps",
    "Weekly step totals for the weeks ending at a date",
    { endDate, weeks },
    (c, a) => c.getWeeklySteps(a.endDate, a.weeks),
  );
  tool(
    "get-weekly-stress",
    "Get Weekly Stress",
    "Weekly average stress for the weeks ending at a date",
    { endDate, weeks },
    (c, a) => c.getWeeklyStress(a.endDate, a.weeks),
  );
  tool(
    "get-weekly-intensity-minutes",
    "Get Weekly Intensity Minutes",
    "Weekly intensity minutes vs goal over a date range",
    { startDate, endDate },
    (c, a) => c.getWeeklyIntensityMinutes(a.startDate, a.endDate),
  );

  // ── Performance ──
  tool(
    "get-endurance-score",
    "Get Endurance Score",
    "Endurance score for a date, or weekly stats when endDate is given (a single date often has no data)",
    { startDate, endDate: endDate.optional() },
    (c, a) => c.getEnduranceScore(a.startDate, a.endDate),
  );
  tool(
    "get-hill-score",
    "Get Hill Score",
    "Hill score (strength + endurance on climbs) for a date, or weekly stats when endDate is given",
    { startDate, endDate: endDate.optional() },
    (c, a) => c.getHillScore(a.startDate, a.endDate),
  );
  tool(
    "get-running-tolerance",
    "Get Running Tolerance",
    "Running load tolerance over a date range",
    { startDate, endDate, aggregation: z.enum(["daily", "weekly"]).optional() },
    (c, a) => c.getRunningTolerance(a.startDate, a.endDate, a.aggregation),
  );
  tool(
    "get-lactate-threshold",
    "Get Lactate Threshold",
    "The user's latest lactate threshold measurement (heart rate and speed of unknown unit), a physiological metric detected by the watch, with nulls meaning no estimate. Not a saved workout: for workouts named like 'LT' use list-workouts. Returns an array (usually one entry). heartRate, heartRateCycling and heartRateRowing are null when the watch has no estimate for that sport, as are speed/rowSpeed when there is none; Garmin does not label the speed unit, so speedUnit/rowSpeedUnit are unknown — do not assume m/s or pace.",
    {},
    async (c) => shapeLactateThreshold(await c.getLactateThreshold()),
    { keepNulls: true },
  );
  tool(
    "get-cycling-ftp",
    "Get Cycling FTP",
    "Latest cycling functional threshold power (FTP)",
    {},
    (c) => c.getCyclingFtp(),
  );
  tool(
    "get-heart-rate-zones",
    "Get Heart Rate Zones",
    "Configured heart rate zones per sport (current config, explicit floor/ceiling bpm per zone, Zone 5 ceiling is maxHeartRateUsed whose provenance Garmin does not expose, and null ceilings/floors where none can be derived). These are the current config; an activity's recorded boundaries can differ by a bpm or so, which is not a settings change. Garmin exposes no provenance/auto-detect flag for maxHeartRateUsed.",
    {},
    async (c) => shapeHeartRateZones(await c.getHeartRateZones()),
    // Explicit null ceilings/floors and 0-sentinel "used" rates must
    // survive; the default prune would eat them
    { keepNulls: true },
  );
  tool(
    "get-fitness-age",
    "Get Fitness Age",
    "Fitness age vs chronological age and what drives it",
    { date },
    (c, a) => c.getFitnessAge(a.date),
  );
  tool(
    "get-personal-records",
    "Get Personal Records",
    "Personal records (fastest 1K/5K/10K, longest run, etc.), each labeled with a value unit that may be inferred from the label key (seconds for race times, meters for longest distance, steps for step records) or unknown for unknown types. labelSource says whether the label came from Garmin's own type list (garmin-prtypes), the record itself (garmin-record) or a fallback, and unitSource whether the unit was inferred from the label key (Garmin states no unit) or estimated by the fallback; unknown types keep their typeId with label/unit unknown. Costs one extra Garmin request (the prtypes type list) beyond the records request; if that secondary fetch fails (403, rate limit), the answer is {records, labelsUnavailableReason} with fallback labels and the status named, rather than an error. A value of null is Garmin's no-record sentinel, not zero.",
    {},
    async (c) => {
      const records = await c.getPersonalRecords();
      if (records === undefined) return undefined;
      // Label from Garmin's own type definitions; if that secondary
      // fetch fails (403, rate limit, …) the records still answer, with
      // fallback/unknown labels and the status named — discarding
      // records already fetched would be worse. Only a refused sign-in
      // surfaces (see secondaryFailure).
      let labelsUnavailableReason: string | undefined;
      const types = await c.getPersonalRecordTypes().catch((err: unknown) => {
        const failure = secondaryFailure(err);
        if (failure === null) throw err;
        labelsUnavailableReason = `Garmin's record-type list (prtypes) unavailable (${failure}), so labels/units are fallback or unknown rather than Garmin's own. The records themselves are as Garmin sent them.`;
        return undefined;
      });
      const shaped = shapePersonalRecords(records, types);
      return labelsUnavailableReason ? { records: shaped, labelsUnavailableReason } : shaped;
    },
    // A sentinel record value is an explicit null; prune would eat it
    { keepNulls: true },
  );
  tool(
    "get-progress-summary",
    "Get Progress Summary",
    "Totals per activity type over a date range for a metric, as one aggregate for the whole range (aggregation=lifetime, not weekly buckets), grouped by parent activity type with every type present included (walking too), with elevationGain/movingDuration unit conversions inferred rather than corroborated. Units are labeled and converted: distance/elevationGain in meters, duration/movingDuration in seconds (unitSource says which conversions are inferred).",
    {
      startDate,
      endDate,
      metric: z.enum(["distance", "duration", "elevationGain", "movingDuration"]).optional(),
    },
    async (c, a) =>
      shapeProgressSummary(await c.getProgressSummary(a.startDate, a.endDate, a.metric), {
        startDate: a.startDate,
        endDate: a.endDate,
        metric: a.metric ?? "distance",
      }),
  );

  // ── Activities ──
  tool(
    "get-activities-by-date",
    "Get Activities by Date",
    "Activities between two dates, optionally filtered by type (e.g. running, cycling). When present, an activity's vO2MaxValue is Garmin's per-activity VO2 max estimate for that activity (not the daily trend from get-vo2-max).",
    {
      startDate,
      endDate: endDate.optional(),
      activityType: z.string().optional().describe("Activity type key, e.g. running"),
      start: z.number().int().optional(),
      limit: z.number().int().max(100).optional(),
    },
    async (c, a) =>
      shapeActivities(
        await c.getActivitiesByDate(a.startDate, a.endDate, a.activityType, a.start, a.limit),
      ),
  );
  tool(
    "get-activity-typed-splits",
    "Get Activity Typed Splits",
    "Run/walk/rest splits of an activity",
    { activityId },
    async (c, a) => shapeTypedSplits(await c.getActivityTypedSplits(a.activityId)),
  );
  tool(
    "get-activity-weather",
    "Get Activity Weather",
    "Weather during an activity, with temperatures converted to Celsius and wind speed/gust raw in an unknown unit. Temperatures are converted to Celsius (tempC, apparentTempC, dewPointC; Garmin sends Fahrenheit regardless of account units). windSpeed/windGust are raw with unit unknown — Garmin does not label them, so do not assume mph or km/h. Indoor/treadmill activities may have no weather; an error means missing, not zero.",
    { activityId },
    async (c, a) =>
      shapeActivityWeather(
        await activityDetail("Activity weather", () => c.getActivityWeather(a.activityId)),
      ),
  );
  tool(
    "get-activity-exercise-sets",
    "Get Activity Exercise Sets",
    "Strength-training sets, reps and weights of an activity",
    { activityId },
    (c, a) => c.getActivityExerciseSets(a.activityId),
  );
  tool(
    "get-activity-chart-data",
    "Get Activity Chart Data",
    "Time series (HR, pace, cadence, elevation...) of an activity as columns + rows (metrics, units, samples), downsampled, where an error for indoor/treadmill activities means missing data, not zero. Indoor/treadmill activities may have no chart data; an error means missing, not zero.",
    {
      activityId,
      maxPoints: z
        .number()
        .int()
        .min(10)
        .max(2000)
        .optional()
        .describe("Max samples (default 200)"),
    },
    async (c, a) =>
      shapeChartData(
        await activityDetail("Activity chart data", () =>
          c.getActivityChartDetails(a.activityId, a.maxPoints ?? 200),
        ),
      ),
  );
  tool(
    "get-activity-track",
    "Get Activity Track",
    "GPS track of an activity as downsampled [lat, lon, distanceMeters, elapsedSeconds] points (default 400, max 1000), for map rendering or comparing against a planned course. Indoor activities have no track and return an error. Costs one extra Garmin request (activity details, for activityName, startTimeLocal and summary distance/duration); if that secondary fetch fails (403, rate limit), the track still answers from chart data alone with summaryUnavailableReason naming the status. durationSeconds is the activity's timer duration when summary details are available, while point elapsedSeconds is wall-clock seconds since activity start (pauses included).",
    {
      activityId,
      maxPoints: z
        .number()
        .int()
        .min(10)
        .max(1000)
        .optional()
        .describe("Max points to return (default 400, max 1000)"),
    },
    async (c, a) => {
      const [chartResult, detailsResult] = await Promise.allSettled([
        activityDetail("Activity GPS track", () =>
          c.getActivityChartDetails(a.activityId, MAX_TRACK_FETCH_POINTS),
        ),
        c.getActivityDetails(a.activityId),
      ]);
      if (chartResult.status === "rejected") {
        // Surface a refused/expired sign-in from either request over an API error
        if (detailsResult.status === "rejected" && needsSignIn(detailsResult.reason)) {
          throw detailsResult.reason;
        }
        throw chartResult.reason;
      }
      let summaryUnavailableReason: string | undefined;
      if (detailsResult.status === "rejected") {
        const failure = secondaryFailure(detailsResult.reason);
        if (failure === null) throw detailsResult.reason;
        summaryUnavailableReason = `Activity details unavailable (${failure}), so activityName and startTimeLocal are omitted and distanceMeters/durationSeconds are derived from the GPS track.`;
      }
      return shapeActivityTrack(chartResult.value, {
        activityId: a.activityId,
        maxPoints: a.maxPoints ?? 400,
        details: detailsResult.status === "fulfilled" ? detailsResult.value : undefined,
        summaryUnavailableReason,
      });
    },
    // 6-decimal GPS coordinates must not pass through prune(), which rounds floats to 3 decimals (~111 m)
    { keepNulls: true },
  );
  tool(
    "get-activity-gear",
    "Get Activity Gear",
    "Gear (e.g. shoes) used for an activity",
    { activityId },
    (c, a) => c.getActivityGear(a.activityId),
  );
  tool("get-activity-types", "Get Activity Types", "All Garmin activity type keys", {}, async (c) =>
    shapeActivityTypes(await c.getActivityTypes()),
  );

  // ── Devices, gear, plans ──
  // No profile tool on purpose: it would expose name, email and location to the LLM
  tool(
    "get-user-settings",
    "Get User Settings",
    "User settings: units, sleep schedule, physiological data (age, weightKg, heightCm, VO2 max, lactate threshold), with lactateThresholdHeartRate null when there is no estimate and lactateThresholdSpeed in an unknown unit. Weight is current-only; get-weigh-ins has history.",
    {},
    async (c) => shapeUserSettings(await c.getUserSettings()),
    { keepNulls: true },
  );
  tool("get-devices", "Get Devices", "Registered Garmin devices", {}, async (c) =>
    shapeDevices(await c.getDevices()),
  );
  tool(
    "get-primary-training-device",
    "Get Primary Training Device",
    "Device used as the source of training status and metrics",
    {},
    async (c) => shapePrimaryDevice(await c.getPrimaryTrainingDevice()),
  );
  tool("get-last-used-device", "Get Last Used Device", "Most recently synced device", {}, (c) =>
    c.getDeviceLastUsed(),
  );
  tool(
    "get-gear",
    "Get Gear",
    "All gear (shoes, bikes). Active items include lifetime distance, activity count and % of the user's distance limit used (e.g. when to replace running shoes)",
    {},
    async (c) => {
      const gear = await c.getGear();
      // One stats request per active item: cap them, leaving room in the
      // request budget for the gear list and the profile lookup
      const limit = Math.min(MAX_GEAR_STATS, (deps.garminRequestBudget ?? Infinity) - 2);
      const uuids = gearToMeasure(gear, limit);
      const stats = await collectGearStats(uuids, (u) => c.getGearStats(u));
      return shapeGear(gear, stats);
    },
  );
  tool(
    "get-goals",
    "Get Goals",
    "Goals by status",
    { status: z.enum(["active", "future", "past"]).optional() },
    (c, a) => c.getGoals(a.status),
  );
  tool("get-training-plans", "Get Training Plans", "Available and active training plans", {}, (c) =>
    c.getTrainingPlans(),
  );
  tool(
    "get-training-plan",
    "Get Training Plan",
    "The user's active Garmin training plan (e.g. a Garmin Coach adaptive plan for a race): goal, dates, current week and phase, workouts completed so far, and the planned workouts from `date` for `days` days. Garmin may list only part of a plan: `tasksFrom`/`tasksTo` are the first and last days it lists tasks for, so no workouts after `tasksTo` means not yet scheduled, not a rest week. Empty `plans` when no plan is active; a plan with `detailsUnavailable` (`rate_limited`: try again later) has no workouts",
    {
      date: calendarDate
        .optional()
        .describe("First day of the workouts shown, YYYY-MM-DD (default today)"),
      days: z
        .number()
        .int()
        .min(1)
        .max(MAX_PLAN_DAYS)
        .optional()
        .describe(
          `Days from \`date\` to include, within the days Garmin lists (default 7, max ${MAX_PLAN_DAYS})`,
        ),
    },
    async (c, a) => {
      const now = today(deps.timeZone);
      const date = a.date ?? now;
      const days = a.days ?? 7;
      const list = activePlanList(await c.getActiveTrainingPlans(date));
      const plans = list
        .filter((p): p is { trainingPlanId: number; trainingPlanCategory?: string } =>
          isPlanId(p?.trainingPlanId),
        )
        .slice(0, MAX_ACTIVE_PLANS);
      const details = await Promise.allSettled(
        plans.map((p) =>
          p.trainingPlanCategory === "FBT_ADAPTIVE"
            ? c.getAdaptiveTrainingPlan(p.trainingPlanId)
            : c.getPhasedTrainingPlan(p.trainingPlanId),
        ),
      );
      // Signed out: let plainResult answer with sign-in guidance
      const auth = details.find(
        (d) =>
          d.status === "rejected" &&
          (d.reason instanceof GarminAuthError || d.reason instanceof GarminTokenExpiredError),
      );
      if (auth?.status === "rejected") throw auth.reason;
      return {
        date,
        plans: details.map((d, i) => {
          const summary = () => shapeTrainingPlan(plans[i], date, days, now);
          if (d.status === "rejected") {
            const limited = d.reason instanceof GarminRateLimitError;
            return planWithoutDetails(summary(), limited ? "rate_limited" : "failed");
          }
          // 204 (undefined) or null: no plan to shape
          const value = d.value;
          if (typeof value !== "object" || value === null || Array.isArray(value)) {
            return planWithoutDetails(summary(), "empty");
          }
          // Without its task list (or for another plan) the details would read
          // as a plan with nothing scheduled
          const detail = value as { trainingPlanId?: unknown; taskList?: unknown };
          const otherPlan =
            detail.trainingPlanId != null && detail.trainingPlanId !== plans[i]!.trainingPlanId;
          if (!Array.isArray(detail.taskList) || otherPlan) {
            return planWithoutDetails(summary(), "incomplete");
          }
          // Details with null name/ID/category keep what the plan list says
          return {
            ...planIdentity(summary()),
            ...(shapeTrainingPlan(value, date, days, now) as object),
          };
        }),
      };
    },
  );
  tool(
    "get-calendar",
    "Get Calendar",
    "Calendar for a month (month echoed as requested, 1-12): scheduled workouts, activities and events, with neighbouring-day items flagged inRequestedMonth=false and activity units renamed into the field names. month is echoed as requested (1-12). itemType separates completed activities from scheduled workouts/events; neighbouring-grid-day items are included but flagged inRequestedMonth=false (counted in adjacentMonthItemCount); items with no date are flagged dateMissing and counted in undatedItemCount. Activity duration/distance/elapsed/ascent/speed are durationSeconds/distanceMeters/elapsedDurationSeconds/totalAscentMeters/maxSpeedMetersPerSecond; scheduled items keep raw duration/distance with a unitNote (units unknown).",
    { year: z.number().int(), month: z.number().int().min(1).max(12).describe("Month, 1-12") },
    async (c, a) =>
      shapeCalendar(await c.getCalendar(a.year, a.month), { year: a.year, month: a.month }),
  );
}
