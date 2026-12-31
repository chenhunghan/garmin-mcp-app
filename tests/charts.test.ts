/** What the charts write next to the data: paces, times and dates. */
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import {
  CustomTooltip as ActivityTooltip,
  formatPace as activityPace,
} from "../src/activities-chart.tsx";
import { buildBriefing } from "../src/briefing-model.ts";
import { MetricTiles } from "../src/briefing-view.tsx";
import {
  formatDuration as stepDuration,
  intensityHint,
  Steps,
} from "../src/components/workout-steps.tsx";
import { xTicks } from "../src/dashboard-view.tsx";
import { hrZonesChartModel, nightlyHrvValue } from "../src/lib/chart-data.ts";
import { formatDate } from "../src/lib/dates.ts";
import { shapeStress } from "../src/lib/shape.ts";
import { formatPace as plannerPace } from "../src/run-planner.tsx";
import {
  CustomTooltip as SleepTooltip,
  formatDuration as sleepDuration,
  parseSleepData,
} from "../src/sleep-chart.tsx";
import { formatTime as splitTime } from "../src/splits-chart.tsx";
import { transformStepsData } from "../src/steps-chart.tsx";
import { stressLevels, transformStressData } from "../src/stress-chart.tsx";

const TZ = process.env.TZ;
afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

describe("paces and times", () => {
  // 4:00/km as Garmin keeps it, in m/s
  const speed = 4.167;

  it("round before they're split into minutes and seconds", () => {
    expect(activityPace(speed)).toBe("4:00 /km");
    expect(plannerPace(speed)).toBe("4:00 /km");
    expect(splitTime(1000 / speed)).toBe("4:00");
    expect(splitTime(3599.8)).toBe("1:00:00");
    expect(stepDuration(3599.8)).toBe("1:00:00");
    expect(sleepDuration(28_785)).toBe("8h 0m");
  });

  it("show a planned pace as planned", () => {
    const step = {
      stepType: { stepTypeKey: "interval" },
      targetType: { workoutTargetTypeKey: "pace.zone" },
      targetValueOne: 1000 / 250,
      targetValueTwo: 1000 / 240,
    };
    expect(intensityHint([step])).toBe("4:00/km – 4:10/km");
  });

  it("never have 60 seconds or minutes, and stay right in between", () => {
    for (let s = 1; s < 20_000; s += Math.PI / 4) {
      const whole = Math.round(s);
      const [h, m, sec] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
      const ss = String(sec).padStart(2, "0");
      const time = h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
      expect(splitTime(s)).toBe(time);
      expect(stepDuration(s)).toBe(time);
      expect(activityPace(1000 / s)).toBe(`${h * 60 + m}:${ss} /km`);
      expect(plannerPace(1000 / s)).toBe(`${h * 60 + m}:${ss} /km`);
      const mins = Math.round(s / 60);
      expect(sleepDuration(s)).toBe(`${Math.floor(mins / 60)}h ${mins % 60}m`);
    }
  });
});

describe("the stress chart's clock", () => {
  /** A day from midnight to midnight at these offsets, with one reading at 08:00 by the first */
  const day = (startOffset: number, endOffset = startOffset) => {
    const local = Date.UTC(2026, 11, 20);
    const iso = (ms: number) => new Date(ms).toISOString().slice(0, 19);
    return shapeStress({
      calendarDate: "2026-12-20",
      startTimestampLocal: iso(local),
      startTimestampGMT: iso(local - startOffset * 60_000),
      endTimestampLocal: iso(local + 86_400_000),
      endTimestampGMT: iso(local + 86_400_000 - endOffset * 60_000),
      stressValuesArray: [[local + 8 * 3_600_000 - startOffset * 60_000, 90]],
    });
  };

  it("is that of the place where the day was", () => {
    process.env.TZ = "Europe/Helsinki";
    expect(transformStressData(day(480))[0]?.time).toBe("08:00"); // Taipei
    expect(transformStressData(day(-210))[0]?.time).toBe("08:00"); // Newfoundland
    expect(transformStressData(day(120))[0]?.time).toBe("08:00"); // at home
  });

  it("is the viewer's when the clocks changed that day, or the offset isn't known", () => {
    process.env.TZ = "Europe/Helsinki";
    expect(transformStressData(day(120, 180))[0]?.time).toBe("08:00");
    const reading = [Date.UTC(2026, 11, 20, 6), 90];
    expect(transformStressData({ stressValuesArray: [reading] })[0]?.time).toBe("08:00");
  });
});

describe("the dashboard's date marks", () => {
  const marks = (start: string, end: string, range: "4w" | "12w") =>
    xTicks(start, end, range).map((t) => formatDate(new Date(t)));

  it("stay whole weeks apart when the clocks change", () => {
    process.env.TZ = "Europe/Helsinki";
    expect(marks("2026-10-12", "2026-11-08", "4w")).toEqual([
      "2026-10-12",
      "2026-10-19",
      "2026-10-26", // the day after the clocks went back
      "2026-11-02",
    ]);
    expect(marks("2026-10-03", "2026-12-25", "12w")).toEqual([
      "2026-10-03",
      "2026-10-24",
      "2026-11-14",
      "2026-12-05",
    ]);
    expect(marks("2026-03-19", "2026-04-15", "4w")).toEqual([
      "2026-03-19",
      "2026-03-26",
      "2026-04-02",
      "2026-04-09",
    ]);
  });
});

describe("what Garmin has no value for", () => {
  /** The words a view shows, with these properties */
  const text = <P extends object>(view: ComponentType<P>, props: P) =>
    renderToStaticMarkup(createElement(view, props))
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  // Garmin's own null, and how it reaches a view: without the field
  const none = [null, undefined];

  it("is missing in the briefing's sleep, not 0 minutes", () => {
    const tiles = (rem: number | null | undefined) => {
      const sleep = {
        dailySleepDTO: {
          sleepTimeSeconds: 25_200,
          deepSleepSeconds: 5400,
          lightSleepSeconds: 19_800,
          remSleepSeconds: rem,
        },
      };
      const nothing = { hrv: {}, summary: {}, activities: [], trainingStatus: {} };
      return text(MetricTiles, {
        b: buildBriefing("2026-12-20", "2026-12-25", { readiness: [], sleep, ...nothing }),
      });
    };
    for (const rem of none) {
      expect(tiles(rem)).toContain("7h asleep · deep 1h 30m");
      expect(tiles(rem)).not.toContain("REM");
    }
    expect(tiles(0)).toContain("deep 1h 30m · REM 0m");
  });

  it("is a dash in the sleep chart", () => {
    const night = (dto: object) =>
      parseSleepData({ dailySleepDTO: { calendarDate: "2026-12-20", ...dto } });
    const stages = { deepSleepSeconds: 5400, lightSleepSeconds: 19_800, awakeSleepSeconds: 0 };
    for (const rem of none) {
      const day = night({ ...stages, remSleepSeconds: rem, sleepTimeSeconds: 25_200 })!;
      expect(day.rem).toBeNull();
      expect(text(SleepTooltip, { active: true, payload: [{ payload: day }] })).toBe(
        "2026-12-20 Deep 1h 30m Light 5h 30m REM – Awake 0h 0m Total 7h 0m",
      );
      expect(night({ sleepTimeSeconds: rem, remSleepSeconds: rem })).toBeNull();
    }
    const awakeOnly = night({ ...stages, remSleepSeconds: 0 })!;
    expect(text(SleepTooltip, { active: true, payload: [{ payload: awakeOnly }] })).toBe(
      "2026-12-20 Deep 1h 30m Light 5h 30m REM 0h 0m Awake 0h 0m Total –",
    );
  });

  it("isn't a day of 0 steps in the steps chart, and a real one stays", () => {
    const steps = (list: unknown[]) =>
      transformStepsData(
        list.map((totalSteps, i) => ({ calendarDate: `2026-12-0${i + 1}`, totalSteps })),
      ).map((d) => d.steps);
    expect(steps([8000, null, undefined, 0])).toEqual([8000, null, null, 0]);
  });

  it("isn't written as 0 in an activity's details", () => {
    const details = (raw: object) =>
      text(ActivityTooltip as ComponentType<object>, {
        active: true,
        payload: [{ payload: { activityName: "Run", typeLabel: "Run", date: "12/20", raw } }],
      });
    expect(details({ averageHR: 142, maxHR: 171 })).toContain("HR 142 / 171 bpm");
    const effect = { aerobicTrainingEffect: 3 };
    const minutes = { moderateIntensityMinutes: 0, vigorousIntensityMinutes: 25 };
    expect(details({ ...effect, ...minutes })).toContain("Intensity 0m mod · 25m vig");
    for (const no of none) {
      expect(details({ averageHR: 142, maxHR: no })).toContain("HR 142 / – bpm");
      const vigorous = { ...effect, ...minutes, moderateIntensityMinutes: no };
      expect(details(vigorous)).toContain("Intensity 25m vig");
    }
  });

  it("isn't an average stress of 0", () => {
    expect(stressLevels({ avgStressLevel: 0, maxStressLevel: 74 })).toEqual({ avg: 0, max: 74 });
    expect(stressLevels({ avgStressLevel: 0, maxStressLevel: 0 })).toEqual({ avg: 0, max: 0 });
    expect(stressLevels({ avgStressLevel: 0 })).toEqual({ avg: 0, max: null });
    // -1 is Garmin's "not enough data"
    for (const no of [...none, -1]) {
      expect(stressLevels({ avgStressLevel: no, maxStressLevel: 74 })).toEqual({
        avg: null,
        max: 74,
      });
      expect(stressLevels({ avgStressLevel: no, maxStressLevel: no })).toBeNull();
    }
    expect(stressLevels(null)).toBeNull();
  });

  it("isn't a workout step of 0:00 or 0 m", () => {
    const step = (conditionTypeKey: string, endConditionValue?: number | null) =>
      text(Steps, {
        steps: [
          {
            stepType: { stepTypeKey: "interval" },
            endCondition: { conditionTypeKey },
            endConditionValue,
          },
        ],
      });
    expect(step("time", 90)).toBe("Run 1:30");
    expect(step("lap.button")).toBe("Run Until lap button");
    for (const no of none) {
      expect(step("time", no)).toBe("Run");
      expect(step("distance", no)).toBe("Run");
    }
  });
});


describe("HRV nightly points", () => {
  it("a null lastNightAvg is a gap, never the weekly average", () => {
    expect(nightlyHrvValue({ lastNightAvg: null, weeklyAvg: 55 })).toBeNull();
    expect(nightlyHrvValue({ weeklyAvg: 55 })).toBeNull();
    expect(nightlyHrvValue({ lastNightAvg: 0, weeklyAvg: 55 })).toBeNull();
    expect(nightlyHrvValue({ lastNightAvg: 50, weeklyAvg: 55 })).toBe(50);
    // Alternate nightly field names are still nightly, not weekly
    expect(nightlyHrvValue({ lastNightAvg: null, hrvValue: 48, weeklyAvg: 55 })).toBe(48);
  });
});

describe("HR zones chart model", () => {
  const zones = [
    { zoneNumber: 1, secsInZone: 488, zoneLowBoundary: 129 },
    { zoneNumber: 2, secsInZone: 212, zoneLowBoundary: 143 },
  ];

  it("percentages are of the activity when duration is known", () => {
    const model = hrZonesChartModel({
      zones,
      totalSecondsInZones: 700,
      activityDurationSeconds: 2700,
      belowZone1Seconds: 2000,
    });
    expect(model.unavailable).toBeNull();
    expect(model.totalLabel).toBe("Total");
    expect(model.totalSeconds).toBe(2700);
    expect(model.warning).toBeNull();
    expect(model.points[0]).toMatchObject({ zone: "Below Zone 1", percentageBasis: "activity" });
    expect(model.points[1]!.percentage).toBeCloseTo((488 / 2700) * 100);
  });

  it("duration unavailable: zoned time is labeled, never presented as total", () => {
    const model = hrZonesChartModel({
      zones,
      totalSecondsInZones: 700,
      activityDurationSeconds: null,
      belowZone1Seconds: null,
    });
    expect(model.totalLabel).toBe("Zoned time");
    expect(model.totalSeconds).toBe(700);
    expect(model.warning).toContain("percentages are of zoned time only");
    expect(model.warning).toContain("below-Zone-1 time is unknown");
    expect(model.points.every((p) => p.percentageBasis === "zoned time")).toBe(true);
    expect(model.points.some((p) => p.zoneNumber === 0)).toBe(false);
  });

  it("zone seconds past the duration use the zoned basis with a warning", () => {
    const model = hrZonesChartModel({
      zones,
      totalSecondsInZones: 700,
      activityDurationSeconds: 600,
      belowZone1Seconds: null,
    });
    expect(model.totalLabel).toBe("Zoned time");
    expect(model.warning).toContain("exceed the activity duration");
    expect(model.points.every((p) => p.percentageBasis === "zoned time")).toBe(true);
  });

  it("missing, zeroed or invalid zones are unavailable, not renormalized", () => {
    for (const result of [
      null,
      { zones: [], unavailableReason: "no zones" },
      {
        zones: zones.map((z) => ({ ...z, secsInZone: 0 })),
        totalSecondsInZones: null,
        unavailableReason: "zeroed",
      },
      { zones: [{ zoneNumber: 1, secsInZone: -5, zoneLowBoundary: 129 }] },
    ]) {
      const model = hrZonesChartModel(result as never);
      expect(model.points).toEqual([]);
      expect(model.unavailable).toBeTruthy();
    }
  });
});
