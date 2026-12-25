import type { McpServer } from "@modelcontextprotocol/server";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { GarminAuthError, GarminTokenExpiredError, type GarminClient } from "garmin-connect";
import type { ServerDeps } from "../deps.js";
import { authed, signInKey } from "./data.js";
import {
  buildBriefing,
  shiftDate,
  type Briefing,
  type BriefingSources,
} from "../briefing-model.js";
import { activitiesUntil } from "../lib/recent-activities.js";
import { entrypointIcons, openaiEntrypoint } from "./openai.js";
import { today } from "../today.js";

/**
 * Six requests in parallel. The daily summary covers steps, resting HR (with
 * Garmin's 7-day average), stress and body battery in one call; HRV over 14
 * nights gives the baseline band and a trend; the activities give the last one
 * and the past week's volume (one request more when those are further back).
 */
async function fetchBriefing(
  client: GarminClient,
  date: string,
  timeZone?: string,
): Promise<Briefing> {
  const settled = await Promise.allSettled([
    client.getTrainingReadiness(date),
    client.getSleepData(date),
    client.getHrvData(shiftDate(date, 14), date),
    client.getUserSummary(date),
    activitiesUntil(client, date, shiftDate(date, 6)),
    client.getTrainingStatus(date),
  ]);
  // Expired sign-in: let withAuth show the sign-in form instead of an empty briefing
  const authError = settled.find(
    (r) =>
      r.status === "rejected" &&
      (r.reason instanceof GarminAuthError || r.reason instanceof GarminTokenExpiredError),
  );
  if (authError && settled.every((r) => r.status === "rejected")) {
    throw (authError as PromiseRejectedResult).reason;
  }
  const [readiness, sleep, hrv, summary, activities, trainingStatus] = settled.map((r) =>
    r.status === "fulfilled" ? (r.value ?? undefined) : null,
  );
  const sources: BriefingSources = { readiness, sleep, hrv, summary, activities, trainingStatus };
  return buildBriefing(date, today(timeZone), sources);
}

/**
 * Claude calls the tool, then the view calls it again to render: keep the
 * result briefly so that doesn't double the Garmin requests. Only a finished
 * one: on Cloudflare, a promise never settles once the request that made it has
 * ended, and the next one would wait for it.
 */
const CACHE_MS = 2 * 60_000;
const cache = new Map<string, { at: number; briefing: Briefing }>();

async function cachedBriefing(
  client: GarminClient,
  date: string,
  timeZone?: string,
): Promise<Briefing> {
  const key = `${signInKey(client)}:${date}`;
  const now = Date.now();
  // Also other sign-ins' entries: nobody may ask for those again
  for (const [k, v] of cache) if (now - v.at >= CACHE_MS) cache.delete(k);
  const hit = cache.get(key);
  if (hit) return hit.briefing;
  const briefing = await fetchBriefing(client, date, timeZone);
  // Don't keep failures, or briefings where every source failed
  if (briefing.failed.length < 6) cache.set(key, { at: now, briefing });
  return briefing;
}

export function registerBriefingTools(server: McpServer, resourceUri: string, deps: ServerDeps) {
  const withAuth = authed(server, deps);
  registerAppTool(
    server,
    "get-daily-briefing",
    {
      title: "Daily Briefing",
      ...entrypointIcons,
      description: [
        "Morning briefing: how the user is today, framed against their own baselines.",
        "Use for 'how am I today', 'morning briefing', 'daily check-in', 'should I train today', 'am I recovered'.",
        "Returns training readiness (with its limiting factors), last night's sleep (score, duration vs Garmin's optimal, stages), HRV (vs 7-night avg and the balanced range), body battery (vs at wake), resting HR (vs 7-day avg), stress, steps vs goal, training status, the last activity and the past 7 days' volume.",
        "Each metric has value, unit, a named baseline, delta and a neutral status (from Garmin's own status fields where it has one); missing metrics carry a reason.",
        "After calling it: give a short, warm briefing that leads with the 1–2 numbers that matter most today, then 2–3 concrete, personal suggestions grounded in the numbers (e.g. intensity or duration of today's session, bedtime, recovery), and one thing to watch.",
        "Say what you're unsure about (missing metrics, a single bad night vs a trend). Don't restate every number: the app already shows them.",
      ].join(" "),
      inputSchema: z.object({
        date: z
          .string()
          .optional()
          .describe("Day to brief on (YYYY-MM-DD), defaults to today in the user's time zone"),
      }),
      _meta: { ui: { resourceUri }, ...openaiEntrypoint("global") },
    },
    async ({ date }) => {
      const day = date || today(deps.timeZone);
      return withAuth((client) => cachedBriefing(client, day, deps.timeZone), "briefing", {
        date: day,
      });
    },
  );
}
