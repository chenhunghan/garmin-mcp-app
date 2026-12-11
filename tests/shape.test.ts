/**
 * Payload shaping: Garmin's raw responses carry profile blocks, role lists,
 * descriptor tables and per-minute epoch arrays. These tests pin what the
 * model (and the app charts reading the same results) actually receives.
 */
import { describe, expect, it } from "vitest";
import {
  prune,
  shapeActivities,
  shapeCalendar,
  shapeChartData,
  shapeDevices,
  shapeFloors,
  shapePersonalRecords,
  shapeHeartRates,
  shapePrimaryDevice,
  shapeSplits,
  shapeSleep,
  shapeStress,
} from "../src/lib/shape.ts";

describe("prune", () => {
  it("drops nulls, rounds long floats, keeps empty arrays", () => {
    expect(prune({ a: null, b: 1.7890000343322754, c: [], d: { e: undefined, f: 2 } })).toEqual({
      b: 1.789,
      c: [],
      d: { f: 2 },
    });
  });
});

describe("shapeActivities", () => {
  it("keeps the training numbers, drops owner/roles/GPS", () => {
    const [a] = shapeActivities([
      {
        activityId: 1,
        activityName: "Helsinki Running",
        activityType: { typeId: 1, typeKey: "running", parentTypeId: 17 },
        distance: 5981.35986328125,
        duration: 3343.78,
        averageHR: 129,
        userRoles: ["SCOPE_CONNECT_READ"],
        ownerFullName: "A Runner",
        ownerProfileImageUrlLarge: "https://example.com/a.png",
        startLatitude: 60.189,
        startLongitude: 24.976,
        privacy: { typeKey: "private" },
      },
    ]) as Record<string, unknown>[];
    expect(a).toEqual({
      activityId: 1,
      activityName: "Helsinki Running",
      distance: 5981.36,
      duration: 3343.78,
      averageHR: 129,
      activityType: { typeKey: "running" },
    });
  });
});

describe("shapeSleep", () => {
  it("keeps stages and scores, drops epoch arrays", () => {
    const shaped = shapeSleep({
      dailySleepDTO: {
        calendarDate: "2026-12-11",
        userProfilePK: 123,
        sleepTimeSeconds: 23311,
        deepSleepSeconds: 4260,
        sleepStartTimestampLocal: Date.UTC(2026, 11, 11, 0, 2, 0),
        sleepEndTimestampLocal: Date.UTC(2026, 11, 11, 6, 45, 31),
        sleepScores: { overall: { value: 75, qualifierKey: "FAIR" } },
      },
      sleepMovement: [{ startGMT: "x", activityLevel: 1 }],
      wellnessEpochRespirationDataDTOList: [{ respirationValue: 12 }],
      avgOvernightHrv: 59,
      hrvStatus: "BALANCED",
    }) as { dailySleepDTO: Record<string, unknown>; avgOvernightHrv: number };
    expect(shaped.dailySleepDTO).toMatchObject({
      calendarDate: "2026-12-11",
      sleepTimeSeconds: 23311,
      deepSleepSeconds: 4260,
      sleepStartLocal: "2026-12-11T00:02:00",
      sleepEndLocal: "2026-12-11T06:45:31",
    });
    expect(shaped.dailySleepDTO).not.toHaveProperty("userProfilePK");
    expect(shaped).not.toHaveProperty("sleepMovement");
    expect(shaped.avgOvernightHrv).toBe(59);
  });
});

describe("shapeHeartRates", () => {
  it("summarizes samples hourly", () => {
    const hour = Date.UTC(2026, 11, 11, 8, 0, 0);
    const shaped = shapeHeartRates({
      calendarDate: "2026-12-11",
      restingHeartRate: 50,
      userProfilePK: 123,
      heartRateValues: [
        [hour, 60],
        [hour + 120_000, 80],
        [hour + 3_600_000, 100],
      ],
    }) as { hourly: unknown[] };
    expect(shaped.hourly).toEqual([
      { start: new Date(hour).toISOString(), avg: 70, min: 60, max: 80 },
      { start: new Date(hour + 3_600_000).toISOString(), avg: 100, min: 100, max: 100 },
    ]);
  });
});

describe("shapeStress", () => {
  it("buckets stress to 15 minutes and body battery hourly, skipping markers", () => {
    const t0 = Date.UTC(2026, 11, 11, 8, 0, 0);
    const shaped = shapeStress({
      calendarDate: "2026-12-11",
      avgStressLevel: 36,
      maxStressLevel: 93,
      stressValuesArray: [
        [t0, 30],
        [t0 + 180_000, 40],
        [t0 + 360_000, -1], // rest marker
        [t0 + 900_000, 60],
      ],
      bodyBatteryValuesArray: [
        [t0, "MEASURED", 17, 2],
        [t0 + 1_800_000, "MEASURED", 20, 2],
      ],
    }) as { stressValuesArray: unknown[]; bodyBatteryHourly: unknown[] };
    expect(shaped.stressValuesArray).toEqual([
      [t0, 35],
      [t0 + 900_000, 60],
    ]);
    expect(shaped.bodyBatteryHourly).toEqual([{ start: new Date(t0).toISOString(), level: 20 }]);
  });
});

describe("shapeChartData", () => {
  it("returns columns + rows without GPS or all-null metrics", () => {
    const shaped = shapeChartData({
      activityId: 1,
      metricDescriptors: [
        { metricsIndex: 0, key: "sumDistance", unit: { key: "meter" } },
        { metricsIndex: 1, key: "directHeartRate", unit: { key: "bpm" } },
        { metricsIndex: 2, key: "directLatitude", unit: { key: "dd" } },
        { metricsIndex: 3, key: "directPower", unit: { key: "watt" } },
      ],
      activityDetailMetrics: [{ metrics: [0, 94, 60.189, null] }],
      geoPolylineDTO: { polyline: [{ lat: 60.189, lon: 24.976 }] },
    });
    expect(shaped).toEqual({
      activityId: 1,
      metrics: ["sumDistance", "directHeartRate"],
      units: { sumDistance: "meter", directHeartRate: "bpm" },
      samples: [[0, 94]],
    });
  });
});

describe("shapeCalendar / shapeDevices", () => {
  it("keeps item essentials only", () => {
    const shaped = shapeCalendar({
      month: 11,
      year: 2026,
      startDayOfMonth: 2,
      calendarItems: [
        {
          id: 1,
          itemType: "workout",
          title: "Easy 45 min",
          date: "2026-12-11",
          sportTypeKey: "running",
          workoutId: 2,
          isRace: true,
          eventTimeLocal: { startTimeHhMm: "08:30", timeZoneId: null },
          completionTarget: { value: 21097.5, unit: "meter", unitType: "distance" },
          maxDepth: null,
          userBadgeId: null,
        },
      ],
    }) as { calendarItems: Record<string, unknown>[] };
    expect(shaped.calendarItems[0]).toEqual({
      id: 1,
      itemType: "workout",
      title: "Easy 45 min",
      date: "2026-12-11",
      sportTypeKey: "running",
      workoutId: 2,
      isRace: true,
      eventTimeLocal: { startTimeHhMm: "08:30" },
      completionTarget: { value: 21097.5, unit: "meter", unitType: "distance" },
    });
  });

  it("drops capability catalogs and serial numbers", () => {
    const [d] = shapeDevices([
      {
        productDisplayName: "Instinct 2X Solar",
        primary: true,
        currentFirmwareVersion: "17.22",
        capabilities: ["CAPABILITY_X"],
        serialNumber: "81E002296",
        sleepScoreCapable: true,
      },
    ]) as Record<string, unknown>[];
    expect(d).toEqual({
      productDisplayName: "Instinct 2X Solar",
      primary: true,
      currentFirmwareVersion: "17.22",
    });
  });
});

describe("shapeSplits / shapePrimaryDevice", () => {
  it("keeps lap intensityType for phase labels", () => {
    const shaped = shapeSplits({
      activityId: 1,
      lapDTOs: [{ lapIndex: 1, intensityType: "WARMUP", distance: 1000, startLatitude: 60.1 }],
      eventDTOs: [{ sectionTypeDTO: { key: "timerTrigger" } }],
    }) as { lapDTOs: Record<string, unknown>[] };
    expect(shaped.lapDTOs[0]).toEqual({ lapIndex: 1, intensityType: "WARMUP", distance: 1000 });
    expect(shaped).not.toHaveProperty("eventDTOs");
  });

  it("keeps primary-device wrapper metadata, shapes registered devices", () => {
    const shaped = shapePrimaryDevice({
      PrimaryTrainingDevice: { deviceId: 42 },
      WearableDevices: {
        wearableDeviceCount: 1,
        deviceWeights: [
          { displayName: "Watch", deviceId: 42, weight: 3, primaryWearableDevice: true, imageUrl: "x" },
        ],
      },
      RegisteredDevices: [
        { deviceId: 42, productDisplayName: "Watch", capabilities: ["X"], serialNumber: "S" },
      ],
    }) as Record<string, unknown>;
    expect(shaped.PrimaryTrainingDevice).toEqual({ deviceId: 42 });
    expect(shaped.WearableDevices).toEqual({
      wearableDeviceCount: 1,
      deviceWeights: [{ displayName: "Watch", deviceId: 42, weight: 3, primaryWearableDevice: true }],
    });
    expect(shaped.RegisteredDevices).toEqual([{ deviceId: 42, productDisplayName: "Watch" }]);
  });
});

describe("shapeFloors / shapePersonalRecords", () => {
  it("marks floor period starts as UTC explicitly", () => {
    const shaped = shapeFloors({
      startTimestampLocal: "2026-12-11T00:00:00.0",
      floorValuesArray: [
        ["2026-12-10T22:00:00.0", "2026-12-10T22:15:00.0", 0, 0],
        ["2026-12-11T06:00:00.0", "2026-12-11T06:15:00.0", 3, 1],
      ],
    }) as { floorsAscended: number; periods: unknown[] };
    expect(shaped.floorsAscended).toBe(3);
    expect(shaped.periods).toEqual([
      { startTimeGMT: "2026-12-11T06:00:00.0Z", ascended: 3, descended: 1 },
    ]);
  });

  it("does not turn missing floor readings into zero totals", () => {
    expect(shapeFloors({ floorValuesArray: [] })).toEqual({ floorValuesArray: [] });
    expect(shapeFloors({})).toEqual({});
  });

  it("keeps the PR-start date on records with no activity", () => {
    const [r] = shapePersonalRecords([
      {
        typeId: 7,
        activityId: 0,
        value: 10000,
        prStartTimeLocalFormatted: "2026-10-14T17:08:12.0",
        prStartTimeGmtFormatted: "2026-10-14T14:08:12.0",
      },
    ]) as Record<string, unknown>[];
    expect(r.prStartTimeLocalFormatted).toBe("2026-10-14T17:08:12.0");
    expect(r).not.toHaveProperty("prStartTimeGmtFormatted");
  });
});
