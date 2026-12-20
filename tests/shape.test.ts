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
  shapeGear,
  gearToMeasure,
  shapePersonalRecords,
  shapeHeartRates,
  shapeBodyBattery,
  shapePrimaryDevice,
  shapeUserSettings,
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
      { start: "2026-12-11T08:00:00", avg: 70, min: 60, max: 80 },
      { start: "2026-12-11T09:00:00", avg: 100, min: 100, max: 100 },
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
    expect(shaped.bodyBatteryHourly).toEqual([
      { start: "2026-12-11T08:00:00", level: 20, min: 17, max: 20 },
    ]);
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
  it("converts floor period starts from GMT to local time", () => {
    const shaped = shapeFloors({
      startTimestampLocal: "2026-12-11T00:00:00.0",
      startTimestampGMT: "2026-12-10T22:00:00.0",
      floorValuesArray: [
        ["2026-12-10T22:00:00.0", "2026-12-10T22:15:00.0", 0, 0],
        ["2026-12-11T06:00:00.0", "2026-12-11T06:15:00.0", 3, 1],
      ],
    }) as { floorsAscended: number; periods: unknown[]; utcOffsetMinutes: number };
    expect(shaped.floorsAscended).toBe(3);
    expect(shaped.utcOffsetMinutes).toBe(120);
    expect(shaped.periods).toEqual([{ start: "2026-12-11T08:00:00", ascended: 3, descended: 1 }]);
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

describe("deny-list shaping and time zones", () => {
  it("keeps non-running activity fields the allow-list would have dropped", () => {
    const [a] = shapeActivities([
      {
        activityId: 2,
        activityType: { typeKey: "cycling" },
        averageBikingCadenceInRevPerMinute: 85,
        max20MinPower: 280,
        workoutId: 99,
        userRoles: ["SCOPE_CONNECT_READ"],
      },
    ]) as Record<string, unknown>[];
    expect(a.averageBikingCadenceInRevPerMinute).toBe(85);
    expect(a.max20MinPower).toBe(280);
    expect(a.workoutId).toBe(99);
    expect(a).not.toHaveProperty("userRoles");
  });

  it("buckets heart rate on local hours and reports the offset", () => {
    // UTC+05:30: 08:00Z is 13:30 local, inside the 13:00 local bucket
    const shaped = shapeHeartRates({
      calendarDate: "2026-12-11",
      startTimestampLocal: "2026-12-11T05:30:00.0",
      startTimestampGMT: "2026-12-11T00:00:00.0",
      heartRateValues: [[Date.UTC(2026, 11, 11, 8, 0, 0), 70]],
    }) as { hourly: { start: string }[]; utcOffsetMinutes: number };
    expect(shaped.utcOffsetMinutes).toBe(330);
    expect(shaped.hourly[0]?.start).toBe("2026-12-11T13:00:00");
  });

  it("keeps the sleep stage timeline in local time", () => {
    const shaped = shapeSleep({
      dailySleepDTO: {
        calendarDate: "2026-12-11",
        sleepTimeSeconds: 23311,
        sleepStartTimestampLocal: Date.UTC(2026, 11, 11, 0, 2, 0),
        sleepStartTimestampGMT: Date.UTC(2026, 11, 10, 22, 2, 0),
        sleepNeed: { actual: 28800 },
      },
      sleepLevels: [
        { startGMT: "2026-12-10T22:02:00.0", endGMT: "2026-12-10T22:40:00.0", activityLevel: 0 },
      ],
    }) as {
      dailySleepDTO: Record<string, unknown>;
      sleepLevels: unknown[];
      utcOffsetMinutes: number;
    };
    expect(shaped.utcOffsetMinutes).toBe(120);
    expect(shaped.dailySleepDTO.sleepNeed).toEqual({ actual: 28800 });
    expect(shaped.sleepLevels).toEqual([
      { start: "2026-12-11T00:02:00", end: "2026-12-11T00:40:00", stage: "deep" },
    ]);
  });

  it("converts calendar activity units to seconds and meters", () => {
    const shaped = shapeCalendar({
      month: 11,
      year: 2026,
      calendarItems: [
        {
          id: 1,
          itemType: "activity",
          title: "Run",
          date: "2026-12-11",
          duration: 3343781,
          distance: 598136,
        },
      ],
    }) as { calendarItems: Record<string, unknown>[] };
    expect(shaped.calendarItems[0]).toMatchObject({
      durationSeconds: 3343.781,
      distanceMeters: 5981.36,
    });
    expect(shaped.calendarItems[0]).not.toHaveProperty("duration");
  });

  it("emits age instead of birth date", () => {
    const shaped = shapeUserSettings({
      userData: { birthDate: "1986-09-17", weight: 84099, ftpAutoDetected: true },
    }) as { userData: Record<string, unknown> };
    expect(shaped.userData).not.toHaveProperty("birthDate");
    expect(typeof shaped.userData.age).toBe("number");
    expect(shaped.userData.ftpAutoDetected).toBe(true);
  });
});

describe("body battery offset / sleep windows", () => {
  it("anchors body battery readings with the day's offset", () => {
    const [day] = shapeBodyBattery([
      {
        date: "2026-12-11",
        charged: 56,
        drained: 46,
        startTimestampLocal: "2026-12-11T00:00:00.0",
        startTimestampGMT: "2026-12-10T22:00:00.0",
        bodyBatteryValuesArray: [[1796940000000, 73]],
        bodyBatteryValueDescriptorDTOList: [{ bodyBatteryValueDescriptorKey: "timestamp" }],
      },
    ]) as Record<string, unknown>[];
    expect(day.utcOffsetMinutes).toBe(120);
    expect(day).not.toHaveProperty("bodyBatteryValueDescriptorDTOList");
  });

  it("keeps weekday-specific sleep windows", () => {
    const shaped = shapeUserSettings({
      userData: {},
      userSleepWindows: [{ sleepWindowFrequency: "WEEKDAYS", startSleepTimeSecondsFromMidnight: 81000 }],
    }) as { userSleepWindows: unknown[] };
    expect(shaped.userSleepWindows).toHaveLength(1);
  });
});

describe("activity leftovers / DST sleep", () => {
  it("slims splitSummaries and drops empty dive info and TE message codes", () => {
    const [a] = shapeActivities([
      {
        activityId: 3,
        aerobicTrainingEffectMessage: "MAINTAINING_AEROBIC_BASE_7",
        summarizedDiveInfo: { summarizedDiveGases: [] },
        splitSummaries: [
          {
            splitType: "RWD_RUN",
            noOfSplits: 4,
            distance: 5000,
            duration: 1500,
            averageSpeed: 3.3,
            maxDistanceWithPrecision: 2000.123,
            maxSpeed: 4.5,
          },
        ],
      },
    ]) as Record<string, unknown>[];
    expect(a).not.toHaveProperty("aerobicTrainingEffectMessage");
    expect(a).not.toHaveProperty("summarizedDiveInfo");
    expect(a.splitSummaries).toEqual([
      { splitType: "RWD_RUN", noOfSplits: 4, distance: 5000, duration: 1500, averageSpeed: 3.3 },
    ]);
  });

  it("keeps sleep levels in UTC when the offset changes overnight", () => {
    const shaped = shapeSleep({
      dailySleepDTO: {
        calendarDate: "2026-03-29",
        sleepTimeSeconds: 25200,
        // Starts UTC+01, ends UTC+02 (spring forward)
        sleepStartTimestampLocal: Date.UTC(2026, 2, 28, 23, 0, 0),
        sleepStartTimestampGMT: Date.UTC(2026, 2, 28, 22, 0, 0),
        sleepEndTimestampLocal: Date.UTC(2026, 2, 29, 8, 0, 0),
        sleepEndTimestampGMT: Date.UTC(2026, 2, 29, 6, 0, 0),
      },
      sleepLevels: [
        { startGMT: "2026-03-29T05:00:00.0", endGMT: "2026-03-29T06:00:00.0", activityLevel: 2 },
      ],
    }) as { sleepLevels: { start: string; end: string }[] };
    expect(shaped.sleepLevels[0]?.end).toBe("2026-03-29T06:00:00.000Z");
  });
});

describe("DST transition days", () => {
  const dstDay = {
    startTimestampLocal: "2026-03-29T00:00:00.0",
    startTimestampGMT: "2026-03-28T23:00:00.0",
    endTimestampLocal: "2026-03-30T00:00:00.0",
    endTimestampGMT: "2026-03-29T22:00:00.0",
  };

  it("keeps hourly heart rate in UTC when the offset changes", () => {
    const shaped = shapeHeartRates({
      ...dstDay,
      calendarDate: "2026-03-29",
      heartRateValues: [[Date.UTC(2026, 2, 29, 6, 30), 60]],
    }) as { hourly: { start: string }[] };
    expect(shaped.hourly[0]?.start).toBe("2026-03-29T06:00:00.000Z");
  });

  it("retains body battery timestamp pairs and the end offset", () => {
    const [day] = shapeBodyBattery([{ date: "2026-03-29", charged: 10, drained: 5, ...dstDay }]) as Record<
      string,
      unknown
    >[];
    expect(day.startTimestampLocal).toBe(dstDay.startTimestampLocal);
    expect(day.endTimestampGMT).toBe(dstDay.endTimestampGMT);
    expect(day.utcOffsetMinutes).toBe(60);
    expect(day.utcOffsetMinutesEnd).toBe(120);
  });
});

describe("floors missing data", () => {
  it("does not turn null-only readings into zero totals", () => {
    const shaped = shapeFloors({
      floorValuesArray: [["2026-12-11T00:00:00.0", "2026-12-11T00:15:00.0", null, null]],
    }) as Record<string, unknown>;
    expect(shaped).not.toHaveProperty("floorsAscended");
  });
});

describe("shapeGear / gearToMeasure", () => {
  const gear = [
    {
      gearPk: 1,
      uuid: "aaaa",
      gearMakeName: "Other",
      gearModelName: "Unknown Shoes",
      gearTypeName: "Shoes",
      gearStatusName: "active",
      displayName: "Daily Trainer",
      customMakeModel: "Daily Trainer",
      imageNameLarge: null,
      dateBegin: "2026-03-01T12:00:00.0",
      dateEnd: null,
      maximumMeters: 800000,
      notified: false,
    },
    {
      gearPk: 2,
      uuid: "bbbb",
      gearMakeName: "Other",
      gearModelName: "Unknown Shoes",
      gearTypeName: "Shoes",
      gearStatusName: "retired",
      displayName: "Old Trainer",
      customMakeModel: "Pegasus 40",
      dateBegin: "2025-01-01T12:00:00.0",
      dateEnd: "2026-03-01T12:00:00.0",
      maximumMeters: 0,
    },
    {
      gearPk: 3,
      uuid: "cccc",
      gearStatusName: "active",
      dateBegin: "2026-06-01T12:00:00.0",
    },
  ];

  it("measures active gear only, newest first, up to the limit", () => {
    expect(gearToMeasure(gear, 20)).toEqual(["cccc", "aaaa"]);
    expect(gearToMeasure(gear, 1)).toEqual(["cccc"]);
    expect(gearToMeasure(gear, -1)).toEqual([]);
    expect(gearToMeasure(null, 5)).toEqual([]);
  });

  it("keeps the activity count when Garmin has no distance", () => {
    const stats = new Map([["aaaa", { totalDistance: null, totalActivities: 0 }]]);
    const [first] = shapeGear(gear, stats) as Record<string, unknown>[];
    expect(first).toMatchObject({ activities: 0, maxKm: 800 });
    expect(first).not.toHaveProperty("distanceKm");
    expect(first).not.toHaveProperty("usedPercent");
  });

  it("one compact line per item, with usage when measured", () => {
    const stats = new Map([["aaaa", { totalDistance: 612345.6, totalActivities: 87 }]]);
    expect(shapeGear(gear, stats)).toEqual([
      {
        name: "Daily Trainer",
        type: "Shoes",
        status: "active",
        since: "2026-03-01",
        distanceKm: 612.3,
        activities: 87,
        maxKm: 800,
        usedPercent: 77,
      },
      {
        name: "Old Trainer",
        model: "Pegasus 40",
        type: "Shoes",
        status: "retired",
        since: "2025-01-01",
        until: "2026-03-01",
      },
      { status: "active", since: "2026-06-01" },
    ]);
  });
});
