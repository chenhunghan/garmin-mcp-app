import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import {
  METRICS,
  METRIC_KEYS,
  SeriesFetcher,
  fetchMetricSeries,
  metricRequests,
  seriesRange,
  type GarminClient,
  type MetricKey,
  type SeriesRange,
} from "garmin-connect";
import type { ServerDeps } from "../deps.js";
import { authed } from "./data.js";
import { entrypointIcons, openaiEntrypoint } from "./openai.js";
import { today } from "../today.js";

export const RANGE_WEEKS = { "4w": 4, "12w": 12, "26w": 26, "52w": 52 } as const;
export type DashboardRange = keyof typeof RANGE_WEEKS;
export const DEFAULT_METRICS: MetricKey[] = ["restingHR", "hrv", "vo2max", "sleepScore"];

/**
 * The metrics one call fetches within a request `budget` (worst case per
 * metric, shared pages counted once; the first always), and the rest.
 */
export function planDashboard(metrics: MetricKey[], r: SeriesRange, budget?: number) {
  if (budget === undefined) return { now: metrics, deferred: [] as MetricKey[] };
  const now: MetricKey[] = [];
  const deferred: MetricKey[] = [];
  const counted = new Set<string>();
  let used = 0;
  for (const m of metrics) {
    const { shared, requests } = metricRequests(m, r);
    const cost = counted.has(shared) ? 0 : requests;
    if (now.length > 0 && used + cost > budget) {
      deferred.push(m);
      continue;
    }
    counted.add(shared);
    used += cost;
    now.push(m);
  }
  return { now, deferred };
}

/**
 * Series + summaries for up to 4 metrics over the range ending at endDate.
 * With a request `budget`, metrics that might not fit are left out and listed
 * in `deferred`: the view asks for them in its next call.
 */
export async function buildDashboard(
  client: GarminClient,
  metrics: MetricKey[],
  range: DashboardRange,
  endDate: string,
  budget?: number,
  todayIs = today(),
) {
  const r = seriesRange(endDate, RANGE_WEEKS[range]);
  const fetcher = new SeriesFetcher(client);
  const { now, deferred } = planDashboard(metrics, r, budget);
  const series = await Promise.all(now.map((m) => fetchMetricSeries(fetcher, m, r, todayIs)));
  return {
    range,
    startDate: r.start,
    endDate: r.end,
    granularity: r.granularity,
    metrics: series,
    garminRequests: fetcher.requests,
    ...(deferred.length > 0 && { deferred }),
    availableMetrics: METRIC_KEYS.map((k) => ({
      key: k,
      label: METRICS[k].label,
      unit: METRICS[k].unit,
    })),
  };
}

export function registerDashboardTools(server: McpServer, resourceUri: string, deps: ServerDeps) {
  const withAuth = authed(server, deps);
  registerAppTool(
    server,
    "show-performance-dashboard",
    {
      title: "Performance Dashboard",
      ...entrypointIcons,
      description: `Show how key health and fitness metrics trend over 4 weeks to 1 year, one small chart per metric on a shared time range. Use it for trends, progress and comparing metrics over time: "is my fitness improving?", "how has my HRV changed?", "why did my resting HR go up in March?" (pick a range/endDate that covers the period).

Metrics (max 4): restingHR, hrv (nightly avg, with Garmin's baseline band), vo2max, sleepScore, sleepDuration (h), steps (per day, without today), stress (avg), bodyBattery (daily high), intensityMinutes (weekly, vigorous counted double), trainingLoad (acute load with Garmin's optimal range), weight (kg, only if the user weighs in). Points are daily for 4w/12w and weekly means for 26w/52w.

Each metric has a summary: end = current level (mean of the last 7 days, or the latest week), mean = the period's average, vsMean/vsMeanPct = current level vs that average (the headline comparison; % omitted when the average is near zero), min/max with dates, start = the first 7 days/week (often unrepresentative, e.g. a new watch still calibrating or load ramping up from zero, so don't quote start→end percentages), and trend (direction of a least-squares fit; "flat" = fitted change under 3% of the mean). The chart only shows the data: interpret it for the user — what changed, how the metrics relate (e.g. HRV vs resting HR vs training load vs sleep), and gaps in the data. Don't over-read small changes.

On servers that limit Garmin requests per call, metrics that didn't fit are listed in \`deferred\` (not fetched): call again with those metrics and the same range and endDate before interpreting them.`,
      inputSchema: z.object({
        metrics: z
          .array(z.enum(METRIC_KEYS))
          .min(1)
          .max(4)
          .optional()
          .describe(`Metrics to show (max 4), default ${DEFAULT_METRICS.join(", ")}`),
        range: z
          .enum(["4w", "12w", "26w", "52w"])
          .optional()
          .describe("Time range ending at endDate: 4, 12, 26 or 52 weeks (default 12w)"),
        endDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .optional()
          .describe("Last day shown, YYYY-MM-DD (default today)"),
      }),
      _meta: { ui: { resourceUri }, ...openaiEntrypoint("global") },
    },
    async ({ metrics, range, endDate }) => {
      const args = {
        metrics: [...new Set(metrics ?? DEFAULT_METRICS)],
        range: range ?? "12w",
        endDate: endDate ?? today(deps.timeZone),
      };
      return withAuth(
        (client) =>
          buildDashboard(
            client,
            args.metrics,
            args.range,
            args.endDate,
            deps.garminRequestBudget,
            today(deps.timeZone),
          ),
        "dashboard",
        args,
      );
    },
  );
}
