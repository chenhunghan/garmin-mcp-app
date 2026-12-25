import { describe, expect, it } from "vitest";
import { shiftDate } from "../src/briefing-model.ts";
import { activitiesUntil } from "../src/lib/recent-activities.ts";

const TODAY = "2026-10-04"; // a Sunday
const WEEK = (date: string) => shiftDate(date, 6);

/** Garmin with `perDay` activities on each of the last `days` days, newest first. */
function garmin(perDay: number, days: number) {
  const all = Array.from({ length: perDay * days }, (_, i) => ({
    activityId: i,
    startTimeLocal: `${shiftDate(TODAY, Math.floor(i / perDay))} ${20 - (i % perDay)}:00:00`,
  }));
  const asked: string[] = [];
  return {
    asked,
    client: {
      getActivities: async (start = 0, limit = 20) => {
        asked.push("newest");
        return all.slice(start, start + limit);
      },
      getActivitiesByDate: async (
        from: string,
        to = "9",
        _type?: string,
        start = 0,
        limit = 20,
      ) => {
        asked.push(`${from} to ${to}`);
        const within = all.filter((a) => {
          const day = a.startTimeLocal.slice(0, 10);
          return day >= from && day <= to;
        });
        return within.slice(start, start + limit);
      },
    },
  };
}

describe("activitiesUntil", () => {
  it.each([
    ["today", 0],
    ["12 days ago", 12],
    ["13 days ago", 13],
    ["14 days ago", 14],
    ["35 days ago", 35],
  ])("has the whole week up to a day: %s", async (_, back) => {
    const { client, asked } = garmin(1, 60);
    const date = shiftDate(TODAY, back);
    const list = await activitiesUntil(client, date, WEEK(date));
    expect(list[0]!.startTimeLocal.slice(0, 10)).toBe(date);
    expect(list.filter((a) => a.startTimeLocal.slice(0, 10) >= WEEK(date))).toHaveLength(7);
    // Only a day that needs it costs a second request
    expect(asked).toHaveLength(back <= 12 ? 1 : 2);
  });

  it("has the whole week of someone with several activities a day", async () => {
    const { client } = garmin(4, 20);
    const list = await activitiesUntil(client, TODAY, WEEK(TODAY));
    expect(list.filter((a) => a.startTimeLocal.slice(0, 10) >= WEEK(TODAY))).toHaveLength(28);
  });

  it("asks once when Garmin has fewer than it was asked for", async () => {
    const { client, asked } = garmin(1, 5);
    expect(await activitiesUntil(client, TODAY, WEEK(TODAY))).toHaveLength(5);
    expect(asked).toEqual(["newest"]);
  });

  it("finds the last activity from long before the day", async () => {
    const { client } = garmin(1, 40);
    const list = [...(await client.getActivities(0, 40))];
    client.getActivities = async () => list.slice(0, 20); // the last 20 days
    client.getActivitiesByDate = async (from) => {
      expect(from <= "2025-10-01").toBe(true);
      return [{ activityId: 1, startTimeLocal: "2026-05-01 08:00:00" }];
    };
    const [last] = await activitiesUntil(client, "2026-08-01", WEEK("2026-08-01"));
    expect(last!.startTimeLocal).toBe("2026-05-01 08:00:00");
  });

  it("fails instead of leaving some out", async () => {
    const { client } = garmin(20, 10);
    await expect(activitiesUntil(client, TODAY, WEEK(TODAY))).rejects.toThrow(/Too many/);
    client.getActivitiesByDate = async () => Promise.reject(new Error("Rate limit exceeded"));
    await expect(activitiesUntil(client, TODAY, WEEK(TODAY))).rejects.toThrow(/Rate limit/);
  });

  it("fails when a full list has the oldest ones instead of the newest", async () => {
    const { client } = garmin(1, 300);
    const byDate = client.getActivitiesByDate;
    client.getActivitiesByDate = async (from, to) =>
      (await byDate(from, to, undefined, 0, 400)).reverse().slice(0, 100);
    const date = shiftDate(TODAY, 35);
    await expect(activitiesUntil(client, date, WEEK(date))).rejects.toThrow(/oldest/);
  });

  it("counts an entry without a time as one of the full list", async () => {
    const { client, asked } = garmin(1, 60);
    const newest = await client.getActivities(0, 20);
    client.getActivities = async () => [
      { ...newest[0]!, startTimeLocal: undefined as never },
      ...newest.slice(1),
    ];
    await activitiesUntil(client, shiftDate(TODAY, 35), WEEK(shiftDate(TODAY, 35)));
    expect(asked).toHaveLength(2);
  });

  it("none at all isn't a failure", async () => {
    const nothing = { getActivities: async () => undefined, getActivitiesByDate: async () => [] };
    expect(await activitiesUntil(nothing, TODAY, WEEK(TODAY))).toEqual([]);
  });
});
