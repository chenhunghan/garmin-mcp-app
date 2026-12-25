import { describe, expect, it } from "vitest";
import { addDays, seriesRange, type GarminClient } from "garmin-connect";
import { buildDashboard, planDashboard } from "../src/tools/dashboard.ts";

describe("planDashboard", () => {
  const year = seriesRange("2026-10-28", 52);

  it("fetches everything without a budget", () => {
    expect(planDashboard(["restingHR", "hrv", "vo2max", "sleepScore"], year)).toEqual({
      now: ["restingHR", "hrv", "vo2max", "sleepScore"],
      deferred: [],
    });
  });

  it("counts each metric's own requests: a year of the defaults fits in 40", () => {
    // restingHR 2 (+ profile), hrv 1, vo2max 1, sleep 14 pages
    expect(planDashboard(["restingHR", "hrv", "vo2max", "sleepScore"], year, 40)).toEqual({
      now: ["restingHR", "hrv", "vo2max", "sleepScore"],
      deferred: [],
    });
  });

  it("counts shared sleep pages once and defers what doesn't fit", () => {
    expect(planDashboard(["sleepScore", "sleepDuration", "bodyBattery", "hrv"], year, 20)).toEqual({
      now: ["sleepScore", "sleepDuration", "hrv"],
      deferred: ["bodyBattery"],
    });
  });

  it("always fetches the first metric", () => {
    expect(planDashboard(["bodyBattery"], year, 5)).toEqual({ now: ["bodyBattery"], deferred: [] });
  });
});

describe("daily steps", () => {
  const TODAY = "2026-10-28";
  /** Someone who walks `usual` steps a day, `lately` in the last 7 whole days and `soFar` today. */
  const walker = (usual: number, lately: number, soFar: number) =>
    ({
      getSteps: async (from: string, to: string) => {
        const days = [];
        for (let d = from; d <= to; d = addDays(d, 1)) {
          const totalSteps = d === TODAY ? soFar : d >= addDays(TODAY, -7) ? lately : usual;
          days.push({ calendarDate: d, totalSteps });
        }
        return days;
      },
    }) as unknown as GarminClient;
  const steps = async (client: GarminClient, range: "4w" | "12w", endDate = TODAY) =>
    (await buildDashboard(client, ["steps"], range, endDate, undefined, TODAY)).metrics[0]!;

  it.each(["4w", "12w"] as const)("a morning doesn't read as a drop: %s", async (range) => {
    const { points, summary } = await steps(walker(10_000, 10_000, 500), range);
    expect(summary).toMatchObject({ vsMeanPct: 0, trend: "flat", min: { value: 10_000 } });
    expect(points.at(-1)!.date).toBe("2026-10-27");
  });

  it("a real drop is still told", async () => {
    const { summary } = await steps(walker(10_000, 6000, 500), "12w");
    expect(summary.end).toBe(6000);
    expect(summary.vsMeanPct).toBeLessThan(-20);
  });

  it("a range that ended earlier keeps its last day", async () => {
    const { points } = await steps(walker(10_000, 10_000, 500), "4w", "2026-10-20");
    expect(points).toHaveLength(28);
    expect(points.at(-1)!.date).toBe("2026-10-20");
  });
});
