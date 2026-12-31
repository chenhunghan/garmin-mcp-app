import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  GarminApiError,
  GarminAuthError,
  GarminNetworkError,
  GarminRateLimitError,
  GarminTokenExpiredError,
  computeKmSplits,
  type GarminClient,
} from "garmin-connect";
import { SignInRequiredError, type ServerDeps } from "../deps.js";
import { readinessMetric, trainingStatusSummary } from "../briefing-model.js";
import { activitiesUntil } from "../lib/recent-activities.js";
import { viewRouting } from "./view.js";
import {
  prune,
  shapeActivities,
  shapeActivity,
  shapeActivityDetails,
  shapeActivityHrZones,
  shapeBodyBattery,
  shapeHeartRates,
  shapeHrv,
  shapeSleep,
  shapeSplits,
  shapeStress,
  shapeTrainingStatus,
  shapeVo2Max,
} from "../lib/shape.js";

type ToolResult = {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

/** Someone has to sign in: nobody is, or Garmin refused the saved sign-in. */
export const needsSignIn = (err: unknown) =>
  err instanceof GarminAuthError || err instanceof GarminTokenExpiredError;

/**
 * Why the saved sign-in can't be used right now, when that passes by itself:
 * offline, rate limited or an error at Garmin while renewing the token.
 */
export function tryLater(err: unknown): Error | null {
  if (
    err instanceof GarminNetworkError ||
    err instanceof GarminRateLimitError ||
    err instanceof GarminApiError
  ) {
    return new Error(
      `Garmin isn't answering right now (${err.message.trim()}). You're still signed in: try again in a few minutes.`,
    );
  }
  return null;
}

/**
 * Runs a Garmin call signed in with the saved tokens, or throws
 * SignInRequiredError when someone has to sign in, at the start or because
 * Garmin stopped accepting them. The tokens are read on every call: another
 * assistant's process may have signed out or switched accounts since the last.
 * `fn` uses the client it gets, which stays with one account; the one from
 * `deps` follows whatever the calls next to this one find.
 */
export async function signedIn<T>(
  deps: ServerDeps,
  fn: (client: GarminClient) => Promise<T>,
): Promise<T> {
  const client = deps.getClient();
  try {
    await client.resume();
  } catch (err) {
    // Nothing was asked of Garmin yet, so trying again is safe, also for a write
    throw needsSignIn(err) ? await deps.auth.signInRequired() : (tryLater(err) ?? err);
  }
  try {
    return await fn(client.pinned());
  } catch (err) {
    throw needsSignIn(err) ? await deps.auth.signInRequired() : err;
  }
}

/**
 * `withAuth(fn, view, args)`: run a Garmin call. `view` picks the chart;
 * `args` are echoed so the chart shows what was asked for (a specific date or
 * activity) rather than today/latest. Clients that can't render the app get
 * the text only (`viewRouting`).
 *
 * Note: results are NOT pruned here. Curated results (briefing, week,
 * dashboard) use explicit nulls the app checks for, and app-only replay
 * results carry GPS channels that rounding would destroy. Raw Garmin
 * passthroughs prune/shape at their own call sites.
 */
export function authed(server: McpServer, deps: ServerDeps) {
  return async function withAuth(
    fn: (client: GarminClient) => Promise<unknown>,
    view?: string,
    args?: Record<string, unknown>,
  ): Promise<ToolResult> {
    const structured = view ? viewRouting(server, view, args) : {};
    try {
      const data = await signedIn(deps, fn);
      // A 204 from Garmin is missing data, not a result: say so instead
      // of serializing undefined (which is not even valid JSON text)
      const result =
        data === undefined
          ? {
              unavailableReason:
                "Garmin returned no data for this request (204). Treat as missing, not zero.",
            }
          : data;
      return { content: [{ type: "text", text: JSON.stringify(result) }], ...structured };
    } catch (err) {
      // The view opens with the sign-in form, the text carries a sign-in link
      if (err instanceof SignInRequiredError) return { ...notAuthenticated(err), ...structured };
      throw err;
    }
  };
}

/** The `not_authenticated` error the app answers with its sign-in form. */
export function notAuthenticated(err: SignInRequiredError): ToolResult {
  const { message, signInUrl } = err;
  const text = JSON.stringify({ code: "not_authenticated", message, signInUrl });
  return { isError: true, content: [{ type: "text", text }] };
}

/**
 * Prefix for anything kept in memory between calls: the sign-in it was read
 * with. One process serves several accounts (a household on the Worker), and
 * one account's data must never answer another's call.
 */
export function signInKey(client: GarminClient): string {
  return client.tokens.oauth1?.oauth_token ?? crypto.randomUUID();
}

function readinessForContext(raw: unknown, date: string) {
  if (raw == null) return null;
  const m = readinessMetric(raw, date);
  if (m.value === null) return null;
  return {
    score: m.value,
    level: m.status?.label ?? null,
    feedback: (m.details?.garminFeedback as string | null) ?? null,
  };
}

function statusForContext(raw: unknown) {
  const s = trainingStatusSummary(raw);
  return s ? { trainingStatus: s.label, acuteLoad: s.acwrStatus } : null;
}

/**
 * Why a secondary fetch failed, for degrading to the primary answer
 * instead of discarding it — or null when the failure must surface.
 * Only a refused/expired sign-in surfaces: it applies to the whole
 * account and the user can act on it. Everything else degrades with
 * the status named, including 403 and 429: Garmin answers 403 for
 * chart data on treadmill activities while other tools succeed, so a
 * 403 is endpoint-specific, not the account being refused; a rate
 * limit likewise must not destroy data already fetched, and the
 * reason names it so a reader knows to try again later rather than
 * treating the missing part as absent.
 */
export function secondaryFailure(err: unknown): string | null {
  if (needsSignIn(err)) return null;
  if (err instanceof GarminApiError) return `Garmin returned ${err.status}`;
  if (err instanceof GarminRateLimitError)
    return "Garmin rate limit (429); try again in a few minutes";
  if (err instanceof GarminNetworkError) return "network error reaching Garmin";
  return "unexpected error";
}

/**
 * Recorded laps, plus per-km splits computed from the time series when the
 * activity has a single lap (auto-lap off) — like Garmin Connect shows. Falls
 * back to the laps alone if the time series isn't available.
 */
async function splitsWithKmFallback(client: GarminClient, activityId: string | number) {
  const splits = (await client.getActivitySplits(activityId)) as {
    lapDTOs?: unknown[];
  } | null;
  if ((splits?.lapDTOs?.length ?? 0) >= 2) return splits;
  // No laps at all (a 204, or an empty lapDTOs): if the chart fallback
  // also fails, the answer must state the laps' absence too, not only
  // the km splits'
  const noLaps = !Array.isArray(splits?.lapDTOs) || splits.lapDTOs.length === 0;
  const lapsNote = noLaps
    ? "Garmin returned no laps for this activity, and per-km splits could not be computed either"
    : "Per-km splits could not be computed";
  try {
    const kmSplits = computeKmSplits(
      (await client.getActivityChartDetails(activityId, 2000)) as Parameters<
        typeof computeKmSplits
      >[0],
    );
    if (kmSplits.length >= 2) return { ...splits, kmSplits };
    // Chart data answered but holds too little to split per km: say so,
    // rather than kmSplits silently being absent
    return {
      ...splits,
      kmSplitsUnavailable: `${lapsNote}: the activity's chart data holds fewer than two kilometre splits (too short, or no distance/duration series). Treat ${noLaps ? "laps and kmSplits" : "kmSplits"} as missing, not zero.`,
    };
  } catch (err) {
    // The laps already fetched are still a valid answer when the chart
    // fetch fails — including a 403 (treadmill chart data) or a rate
    // limit; only a refused sign-in surfaces (see secondaryFailure)
    const failure = secondaryFailure(err);
    if (failure === null) throw err;
    return {
      ...splits,
      kmSplitsUnavailable: `${lapsNote}: Garmin chart data unavailable (${failure}). Treat ${noLaps ? "laps and kmSplits" : "kmSplits"} as missing, not zero.`,
    };
  }
}

const MAX_RANGE_DAYS = 14;

/** Calendar days from start to end inclusive (YYYY-MM-DD), capped at MAX_RANGE_DAYS. */
function daysBetween(start: string, end: string): string[] {
  const days: string[] = [];
  const t0 = Date.parse(`${start}T00:00:00Z`);
  const t1 = Date.parse(`${end}T00:00:00Z`);
  for (let t = t0; t <= t1 && days.length < MAX_RANGE_DAYS; t += 86_400_000) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

/**
 * One day's data, or every day in [date, endDate] from a single tool call
 * (fetched a few at a time to stay gentle on Garmin). Each tool call opens a
 * chart, so one ranged call beats several single-day calls.
 */
async function perDay(
  fetchDay: (day: string) => Promise<unknown>,
  date: string,
  endDate?: string,
): Promise<unknown> {
  if (!endDate || endDate === date) return fetchDay(date);
  const days = daysBetween(date, endDate);
  const results: { date: string; data: unknown }[] = [];
  for (let i = 0; i < days.length; i += 4) {
    const batch = days.slice(i, i + 4);
    const data = await Promise.all(batch.map(fetchDay));
    batch.forEach((d, j) => results.push({ date: d, data: data[j] }));
  }
  return results;
}

const dayOrRangeSchema = {
  date: z.string().describe("Date in YYYY-MM-DD format (the first day when endDate is given)"),
  endDate: z
    .string()
    .optional()
    .describe(
      `Optional last day (YYYY-MM-DD, max ${MAX_RANGE_DAYS} days) to get every day in the range in ONE call. Prefer this over calling the tool once per day: each call shows its own chart.`,
    ),
};

const dateSchema = { date: z.string().describe("Date in YYYY-MM-DD format") };
const dateRangeSchema = {
  startDate: z.string().describe("Start date in YYYY-MM-DD format"),
  endDate: z.string().describe("End date in YYYY-MM-DD format"),
};
const activityIdSchema = {
  activityId: z.union([z.string(), z.number()]).describe("Garmin activity ID"),
};

export function registerDataTools(server: McpServer, resourceUri: string, deps: ServerDeps) {
  const withAuth = authed(server, deps);

  registerAppTool(
    server,
    "get-steps",
    {
      title: "Get Steps",
      description:
        "Get step count data from Garmin Connect. Supports a single date or a date range.",
      inputSchema: z.object({
        date: z.string().describe("Start date in YYYY-MM-DD format"),
        endDate: z.string().optional().describe("End date in YYYY-MM-DD format (defaults to date)"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ date, endDate }) =>
      withAuth(async (client) => prune(await client.getSteps(date, endDate)), "steps", {
        date,
        endDate,
      }),
  );

  registerAppTool(
    server,
    "get-heart-rates",
    {
      title: "Get Heart Rates",
      description:
        "Get heart rate data (resting, min/max, intraday samples) for a day, or for each day from date to endDate in one call. The chart shows the days ending at the last requested date. Each day carries restingHeartRate, minHeartRate/maxHeartRate and dailyMinHeartRate/dailyMaxHeartRate (the highest HR reached that day); pass summaryOnly to omit the hourly buckets when only those daily figures are needed, e.g. over a range.",
      inputSchema: z.object({
        ...dayOrRangeSchema,
        summaryOnly: z
          .boolean()
          .optional()
          .describe("Omit hourly buckets, returning only each day's resting/min/max heart rate"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ date, endDate, summaryOnly }) =>
      withAuth(
        (client) =>
          perDay(
            async (d) => shapeHeartRates(await client.getHeartRates(d), summaryOnly ?? false),
            date,
            endDate,
          ),
        "heart-rate",
        {
          date,
          endDate,
        },
      ),
  );

  registerAppTool(
    server,
    "get-sleep",
    {
      title: "Get Sleep",
      description:
        "Get sleep data (stages, score, HRV, breathing) for a day, or for each day from date to endDate in one call. The chart shows the days ending at the last requested date.",
      inputSchema: z.object(dayOrRangeSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ date, endDate }) =>
      withAuth(
        (client) => perDay(async (d) => shapeSleep(await client.getSleepData(d)), date, endDate),
        "sleep",
        {
          date,
          endDate,
        },
      ),
  );

  registerAppTool(
    server,
    "get-stress",
    {
      title: "Get Stress",
      description:
        "Get stress data (average, max, intraday levels) for a day, or for each day from date to endDate in one call. The chart shows the days ending at the last requested date.",
      inputSchema: z.object(dayOrRangeSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ date, endDate }) =>
      withAuth(
        (client) => perDay(async (d) => shapeStress(await client.getStressData(d)), date, endDate),
        "stress",
        {
          date,
          endDate,
        },
      ),
  );

  registerAppTool(
    server,
    "get-activities",
    {
      title: "Get Activities",
      description:
        "Get recent activities from Garmin Connect. When present, an activity's vO2MaxValue is Garmin's per-activity VO2 max estimate for that activity (not the daily trend from get-vo2-max).",
      inputSchema: z.object({
        start: z.number().optional().describe("Start index (default 0)"),
        limit: z.number().optional().describe("Max results (default 20)"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ start, limit }) =>
      withAuth(
        async (client) => shapeActivities(await client.getActivities(start ?? 0, limit ?? 20)),
        "activities",
        { limit },
      ),
  );

  // ── Recovery & Readiness ─────────────────────────────

  registerAppTool(
    server,
    "get-training-readiness",
    {
      title: "Get Training Readiness",
      description:
        "Get training readiness score (0-100) and breakdown (sleep, HRV, recovery, stress) for a given date",
      inputSchema: z.object(dateSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ date }) =>
      withAuth(async (client) => prune(await client.getTrainingReadiness(date)), "training", {
        date,
      }),
  );

  registerAppTool(
    server,
    "get-training-status",
    {
      title: "Get Training Status",
      description:
        "Get training status including acute/chronic load, ACWR, and load status for a given date, with failed or empty sections named in unavailableSections rather than shown as empty. Shaped server-side: trainingStatuses (feedback phrase, acuteTrainingLoad with dailyAcuteChronicWorkloadRatio), trainingLoadBalance (monthly loads vs target ranges), vo2Max and heatAltitudeAcclimation. A section Garmin failed or returned empty appears in unavailableSections with a generic reason and statusCode (Garmin's error text is never echoed); a section in an unrecognized shape passes through in unrecognizedSections.",
      inputSchema: z.object(dateSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ date }) =>
      withAuth(
        async (client) => shapeTrainingStatus(await client.getTrainingStatus(date)),
        "training",
        { date },
      ),
  );

  registerAppTool(
    server,
    "get-hrv",
    {
      title: "Get HRV",
      description:
        "Get heart rate variability data (nightly avg, weekly avg, baseline, status) for a date range, in ms with null averages meaning no reading and statusBasis an inferred reading of Garmin's status. Values are overnight HRV (Garmin does not name the statistic); statusBasis is understood to compare weeklyAvg against the baseline band, not last night alone, but the payload does not state this.",
      inputSchema: z.object(dateRangeSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ startDate, endDate }) =>
      withAuth(
        async (client) => shapeHrv(await client.getHrvData(startDate, endDate)),
        "training",
        {
          date: endDate,
        },
      ),
  );

  registerAppTool(
    server,
    "get-body-battery",
    {
      title: "Get Body Battery",
      description: "Get daily body battery charged/drained values for a date range",
      inputSchema: z.object(dateRangeSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ startDate, endDate }) =>
      withAuth(
        async (client) => shapeBodyBattery(await client.getBodyBattery(startDate, endDate)),
        "heart-rate",
        {
          date: endDate,
        },
      ),
  );

  // ── Activity Deep Dive ──────────────────────────────

  registerAppTool(
    server,
    "get-activity-details",
    {
      title: "Get Activity Details",
      description: "Get full details for a specific Garmin activity by ID",
      inputSchema: z.object(activityIdSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ activityId }) =>
      withAuth(
        async (client) => shapeActivityDetails(await client.getActivityDetails(activityId)),
        "splits",
        { activityId },
      ),
  );

  registerAppTool(
    server,
    "get-activity-splits",
    {
      title: "Get Activity Splits",
      description:
        "Get splits (pace, HR, cadence) for a specific activity — lapDTOs are recorded laps and kmSplits computed per-km splits, with impossible laps dropped and counted and missing splits meaning missing data, not zero. lapDTOs are the laps the watch recorded, workout steps included when the activity followed a workout; when the activity was recorded as a single lap (auto-lap off), kmSplits adds per-km splits computed from the time series. Impossible laps/km splits (e.g. a sentinel duration with zero distance) are dropped and counted in droppedImpossibleLaps/droppedImpossibleKmSplits, non-record entries in droppedNonRecordLaps/droppedNonRecordKmSplits. Indoor/treadmill activities may have no splits; an error means missing data, not zero. A single-lap activity costs one extra Garmin request (chart data, to compute kmSplits). When kmSplits cannot be computed for a single-lap activity, kmSplitsUnavailable says why instead of kmSplits silently being absent; a chart-data failure (403, rate limit) degrades to the recorded laps with the status named in kmSplitsUnavailable, rather than failing the call.",
      inputSchema: z.object(activityIdSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ activityId }) =>
      withAuth(
        async (client) => {
          try {
            return shapeSplits(await splitsWithKmFallback(client, activityId));
          } catch (err) {
            if (err instanceof GarminApiError) {
              // A 404 is not evidence of an indoor activity: the activity
              // itself may not exist or not be visible to this account
              throw new Error(
                err.status === 404
                  ? `Activity splits unavailable (${err.message}). Garmin returned 404, which may mean the activity does not exist or is not visible to this account; it does not by itself mean the activity was indoor. Treat as missing, not zero.`
                  : `Activity splits unavailable for this activity (${err.message}). Indoor/treadmill activities may not have splits; treat as missing, not zero.`,
              );
            }
            throw err;
          }
        },
        "splits",
        { activityId },
      ),
  );

  registerAppTool(
    server,
    "get-activity-hr-zones",
    {
      title: "Get Activity HR Zones",
      description:
        "Get heart rate time-in-zones breakdown for a specific activity, where belowZone1Seconds is null with unavailableReason when zones are missing, zeroed or invalid and zone seconds must not be renormalized to the duration. Zones carry explicit floor/ceiling bpm; belowZone1Seconds is the timer duration the zones don't account for (mostly below Zone 1), so zone seconds need not sum to the duration — do not renormalize. It is null with unavailableReason when Garmin recorded no zones, returned all-zero/invalid zones, and null with zonedSecondsExceedDurationSeconds when zone seconds exceed the duration. Boundaries are the ones recorded for this activity and can differ slightly from current config (get-heart-rate-zones). Costs one extra Garmin request (activity details, for the timer duration) beyond the zones request; if that secondary fetch fails (403, rate limit), the zones still answer with activityDurationUnavailableReason naming the status and belowZone1Seconds null.",
      inputSchema: z.object(activityIdSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ activityId }) =>
      withAuth(
        async (client) => {
          // The zones endpoint alone can't say how much time fell below
          // Zone 1; the activity's timer duration can. Fetch both, and
          // let a details failure degrade to zones without the remainder
          // rather than failing the call.
          const [zonesResult, detailsResult] = await Promise.allSettled([
            client.getActivityHrZones(activityId),
            client.getActivityDetails(activityId),
          ]);
          // The details fetch is secondary: its failure (403, rate
          // limit, …) degrades to zones without the remainder, with the
          // status named, rather than discarding zones already fetched;
          // only a refused sign-in surfaces (see secondaryFailure)
          let durationUnavailableReason: string | undefined;
          if (detailsResult.status === "rejected") {
            const failure = secondaryFailure(detailsResult.reason);
            if (failure === null) throw detailsResult.reason;
            durationUnavailableReason = `Activity details unavailable (${failure}), so the activity duration and below-Zone-1 time could not be derived. Treat belowZone1Seconds as missing, not zero; do not renormalize zone seconds to a duration.`;
          }
          const details =
            detailsResult.status === "fulfilled" &&
            typeof detailsResult.value === "object" &&
            detailsResult.value !== null
              ? (detailsResult.value as Record<string, unknown>)
              : null;
          const summary =
            details && typeof details.summaryDTO === "object" && details.summaryDTO !== null
              ? (details.summaryDTO as Record<string, unknown>)
              : null;
          const duration = typeof summary?.duration === "number" ? summary.duration : null;
          const metadata =
            details && typeof details.metadataDTO === "object" && details.metadataDTO !== null
              ? (details.metadataDTO as Record<string, unknown>)
              : null;
          const noZonesRecorded = metadata?.hasHrTimeInZones === false;
          if (zonesResult.status === "rejected") {
            // Distinguish "Garmin recorded no zones for this activity"
            // (common indoors) from an opaque API failure, when we can
            if (noZonesRecorded && zonesResult.reason instanceof GarminApiError) {
              return shapeActivityHrZones(
                [],
                duration,
                "Garmin recorded no HR time-in-zones for this activity (hasHrTimeInZones is false); indoor/treadmill activities may not have it. Treat as missing, not zero.",
              );
            }
            throw zonesResult.reason;
          }
          const zones = zonesResult.value;
          const empty = !Array.isArray(zones) || zones.length === 0;
          return shapeActivityHrZones(
            zones,
            duration,
            empty && noZonesRecorded
              ? "Garmin recorded no HR time-in-zones for this activity (hasHrTimeInZones is false); indoor/treadmill activities may not have it. Treat as missing, not zero."
              : undefined,
            {
              hasHrTimeInZones:
                typeof metadata?.hasHrTimeInZones === "boolean" ? metadata.hasHrTimeInZones : null,
              durationUnavailableReason,
            },
          );
        },
        "hr-zones",
        { activityId },
      ),
  );

  // ── Fitness Benchmarks ──────────────────────────────

  registerAppTool(
    server,
    "get-vo2-max",
    {
      title: "Get VO2 Max",
      description:
        "Get VO2 Max trend data for a date range, trending vo2MaxPrecise over Garmin's rounded display value and treating heatAltitudeAcclimation (whose currentAltitude unit is unknown) as descriptive only. Each entry labels vo2MaxPrecise (the estimate to trend) vs vo2MaxRounded (Garmin's rounded display value, which can flip by a point on the same precise value). heatAltitudeAcclimation is reported descriptively; Garmin does not state that it adjusts the estimate, so do not explain a VO2 move with it.",
      inputSchema: z.object(dateRangeSchema),
      _meta: { ui: { resourceUri } },
    },
    async ({ startDate, endDate }) =>
      withAuth(
        async (client) => shapeVo2Max(await client.getVo2Max(startDate, endDate)),
        "race-predictions",
        {
          date: endDate,
        },
      ),
  );

  registerAppTool(
    server,
    "get-race-predictions",
    {
      title: "Get Race Predictions",
      description: "Get predicted race times for 5K, 10K, half marathon, and marathon",
      inputSchema: z.object({}),
      _meta: { ui: { resourceUri } },
    },
    async () =>
      withAuth(async (client) => prune(await client.getRacePredictions()), "race-predictions"),
  );

  // ── Composite: Training Context ───────────────────────

  registerAppTool(
    server,
    "get-training-context",
    {
      title: "Get Training Context",
      description:
        "Collects comprehensive training context for workout planning: recent running activities, sleep, HRV, training readiness, body battery, VO2 max, and training status. `failed` names what couldn't be loaded, which isn't the same as having none. Use this before planning a workout.",
      inputSchema: z.object({
        date: z.string().describe("Reference date (YYYY-MM-DD), typically today"),
      }),
      _meta: { ui: { resourceUri } },
    },
    async ({ date }) =>
      withAuth(
        async (client) => {
          // Compute relative dates in UTC: a local-midnight Date printed with
          // toISOString() lands on the previous day east of UTC
          const refDate = new Date(date + "T00:00:00Z");
          const daysAgo = (n: number) =>
            new Date(refDate.getTime() - n * 86_400_000).toISOString().slice(0, 10);
          // `date` is one of the days, as in the briefing
          const start7 = daysAgo(6);
          const start14 = daysAgo(13);
          const start30 = daysAgo(30);

          // Fetch all data in parallel
          const [
            activitiesResult,
            sleepResult,
            hrvResult,
            readinessResult,
            batteryResult,
            vo2Result,
            statusResult,
          ] = await Promise.allSettled([
            activitiesUntil(client, date, start7),
            client.getSleepData(date),
            client.getHrvData(start14, date),
            client.getTrainingReadiness(date),
            client.getBodyBattery(start7, date),
            client.getVo2Max(start30, date),
            client.getTrainingStatus(date),
          ]);

          const val = <T>(r: PromiseSettledResult<T>): T | null =>
            r.status === "fulfilled" ? r.value : null;

          // Named, or "couldn't be loaded" would read as "there's none"
          const failures = Object.entries({
            activities: activitiesResult,
            sleep: sleepResult,
            HRV: hrvResult,
            "training readiness": readinessResult,
            "body battery": batteryResult,
            "VO2 max": vo2Result,
            "training status": statusResult,
          }).flatMap(([name, r]) => (r.status === "rejected" ? [{ name, reason: r.reason }] : []));
          if (failures.length === 7) {
            throw (failures.find((f) => needsSignIn(f.reason)) ?? failures[0]).reason;
          }

          // Filter to running activities
          const allActivities = val(activitiesResult) ?? [];
          const runningActivities = allActivities.filter((a) => {
            const typeKey = (a.activityType as Record<string, unknown>)?.typeKey as
              | string
              | undefined;
            const sportTypeId = a.sportTypeId as number | undefined;
            return (typeKey && typeKey.includes("running")) || sportTypeId === 1;
          });
          const recentRuns = runningActivities.slice(0, 10);

          // Days since last run
          let daysSinceLastRun: number | null = null;
          if (recentRuns.length > 0) {
            const lastRunDay = recentRuns[0].startTimeLocal.slice(0, 10);
            daysSinceLastRun = Math.round(
              (refDate.getTime() - new Date(lastRunDay + "T00:00:00Z").getTime()) / 86_400_000,
            );
          }

          // Weekly volume: runs in the last 7 days. startTimeLocal is wall-clock
          // time ("YYYY-MM-DD HH:mm:ss"), so compare its date part as a string
          const runsThisWeek = runningActivities.filter(
            (a) => a.startTimeLocal.slice(0, 10) >= start7,
          );
          const weeklyVolume = {
            distanceKm: runsThisWeek.reduce(
              (sum, a) => sum + ((a.distance as number) ?? 0) / 1000,
              0,
            ),
            durationHours: runsThisWeek.reduce(
              (sum, a) => sum + ((a.duration as number) ?? 0) / 3600,
              0,
            ),
            count: runsThisWeek.length,
          };

          const noRuns = activitiesResult.status === "rejected";
          return {
            failed: failures.map((f) => f.name),
            recentRuns: noRuns ? null : recentRuns.map(shapeActivity),
            daysSinceLastRun,
            weeklyVolume: noRuns ? null : weeklyVolume,
            sleep: shapeSleep(val(sleepResult)) ?? null,
            // Null when the fetch failed (named in `failed`); a fulfilled
            // 204 shapes to an explicit unavailable HRV object
            hrv: hrvResult.status === "fulfilled" ? shapeHrv(hrvResult.value) : null,
            // Garmin returns readiness as a list of readings and training status
            // nested per device; hand both over parsed (same logic as the briefing)
            trainingReadiness: readinessForContext(val(readinessResult), date),
            bodyBattery: shapeBodyBattery(val(batteryResult)) ?? null,
            vo2Max: shapeVo2Max(val(vo2Result)) ?? null,
            trainingStatus: statusForContext(val(statusResult)),
          };
        },
        "run-planner",
        { date },
      ),
  );
}
