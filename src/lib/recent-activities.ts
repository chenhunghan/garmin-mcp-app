import type { GarminClient } from "garmin-connect";
import { shiftDate } from "../briefing-model.js";

export type Activity = Record<string, unknown> & { startTimeLocal: string };

/** Asked for by date when the newest don't reach back far enough. */
const BY_DATE = 100;

/** startTimeLocal is wall-clock time ("YYYY-MM-DD HH:mm:ss"), so its date is the user's day. */
const day = (a: Activity) => a.startTimeLocal.slice(0, 10);

/**
 * Activities on or before `date`, newest first, with every one since `from`:
 * sums over those days are right. The 20 newest usually have them all; for an
 * earlier day, or someone with more, the year up to `date` is asked for.
 */
export async function activitiesUntil(
  client: Pick<GarminClient, "getActivities" | "getActivitiesByDate">,
  date: string,
  from: string,
): Promise<Activity[]> {
  let list = rows(await client.getActivities(0, 20));
  if (!reaches(list, 20, from)) {
    const year = shiftDate(date, 365);
    list = rows(await client.getActivitiesByDate(year, date, undefined, 0, BY_DATE));
    if (!reaches(list, BY_DATE, from)) throw new Error(`Too many activities since ${from}`);
    // Not seen on the real Garmin: the oldest of the year would pass for the whole week
    const days = list.filter(dated).map(day);
    if (list.length >= BY_DATE && days[0]! < days.at(-1)!) {
      throw new Error("Garmin sent the oldest activities first");
    }
  }
  return list
    .filter(dated)
    .filter((a) => day(a) <= date)
    .sort((a, b) => b.startTimeLocal.localeCompare(a.startTimeLocal));
}

/** Garmin's list; nothing at all (204 No Content) is an empty one. */
function rows(raw: unknown): unknown[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new Error("Garmin sent no list of activities");
  return raw;
}

const dated = (a: unknown): a is Activity =>
  typeof (a as Activity | null)?.startTimeLocal === "string";

/** Nothing since `from` is missing: the list isn't full, or goes back to before that day. */
function reaches(list: unknown[], limit: number, from: string): boolean {
  return list.length < limit || list.some((a) => dated(a) && day(a) < from);
}
