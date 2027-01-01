/**
 * Payload shaping: Garmin's raw responses carry profile blocks, role lists,
 * descriptor tables and per-minute epoch arrays. These tests pin what the
 * model (and the app charts reading the same results) actually receives.
 */
import { describe, expect, it } from "vitest";
import {
  prune,
  shapeActivities,
  shapeActivityDetails,
  shapeActivityHrZones,
  shapeActivityTrack,
  shapeActivityWeather,
  shapeCalendar,
  shapeChartData,
  shapeDevices,
  shapeFloors,
  shapeTrainingPlan,
  shapeTrainingStatus,
  shapeGear,
  gearToMeasure,
  shapeHeartRateZones,
  shapeHrv,
  shapeLactateThreshold,
  shapePersonalRecords,
  shapeHeartRates,
  shapeBodyBattery,
  shapePrimaryDevice,
  shapeProgressSummary,
  shapeUserSettings,
  shapeSplits,
  shapeSleep,
  shapeStress,
  shapeTypedSplits,
  shapeVo2Max,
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
      inRequestedMonth: true,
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
          {
            displayName: "Watch",
            deviceId: 42,
            weight: 3,
            primaryWearableDevice: true,
            imageUrl: "x",
          },
        ],
      },
      RegisteredDevices: [
        { deviceId: 42, productDisplayName: "Watch", capabilities: ["X"], serialNumber: "S" },
      ],
    }) as Record<string, unknown>;
    expect(shaped.PrimaryTrainingDevice).toEqual({ deviceId: 42 });
    expect(shaped.WearableDevices).toEqual({
      wearableDeviceCount: 1,
      deviceWeights: [
        { displayName: "Watch", deviceId: 42, weight: 3, primaryWearableDevice: true },
      ],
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
      userSleepWindows: [
        { sleepWindowFrequency: "WEEKDAYS", startSleepTimeSecondsFromMidnight: 81000 },
      ],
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
    const [day] = shapeBodyBattery([
      { date: "2026-03-29", charged: 10, drained: 5, ...dstDay },
    ]) as Record<string, unknown>[];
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

describe("shapeTrainingPlan", () => {
  const task = (
    calendarDate: string,
    w: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ) => ({
    // Adaptive weeks are 7-day blocks from the start (Mon 10 Aug 2026)
    weekId: Math.floor((Date.parse(calendarDate) - Date.parse("2026-08-10")) / 604_800_000) + 1,
    dayOfWeekId: 1,
    workoutOrder: 1,
    calendarDate,
    taskWorkout: { workoutId: null, sportType: { sportTypeKey: "running" }, restDay: false, ...w },
    ...extra,
  });
  const adaptive = {
    trainingPlanId: 7,
    trainingPlanCategory: "FBT_ADAPTIVE",
    trainingType: { typeKey: "Running" },
    trainingSubType: { subTypeKey: "HalfMarathon" },
    trainingStatus: { statusKey: "Scheduled" },
    name: "Half Marathon",
    durationInWeeks: 16,
    startDate: "2026-08-10T00:00:00.0",
    endDate: "2026-11-29T00:00:00.0",
    ownerId: 123,
    description: "long text the model doesn't need",
    adaptivePlanPhases: [
      {
        startDate: "2026-08-10",
        endDate: "2026-09-20",
        trainingPhase: "BASE",
        currentPhase: false,
      },
      {
        startDate: "2026-09-21",
        endDate: "2026-10-25",
        trainingPhase: "BUILD",
        currentPhase: true,
      },
    ],
    taskList: [
      task("2026-10-01", { workoutName: "Old", adaptiveCoachingWorkoutStatus: "COMPLETE" }),
      task("2026-10-02", { workoutName: "Missed", adaptiveCoachingWorkoutStatus: "NOT_COMPLETE" }),
      task("2026-10-02", { restDay: true, adaptiveCoachingWorkoutStatus: "NOT_COMPLETE" }),
      task(
        "2026-10-04",
        {
          workoutName: "Long Run",
          estimatedDurationInSecs: 5700,
          estimatedDistanceInMeters: 16000,
          trainingEffectLabel: "AEROBIC_BASE",
          adaptiveCoachingWorkoutStatus: "NOT_COMPLETE",
        },
        { longWkt: true },
      ),
      task("2026-10-03", { restDay: true }),
      task(
        "2026-10-03",
        { workoutName: "Strength", sportType: { sportTypeKey: "strength_training" } },
        { workoutOrder: 2 },
      ),
      task("2026-10-10", { workoutName: "Beyond the window" }),
    ],
  };

  it("frames the plan at the date and keeps only that window's workouts", () => {
    expect(shapeTrainingPlan(adaptive, "2026-10-03", 7)).toEqual({
      id: 7,
      name: "Half Marathon",
      adaptive: true,
      sport: "Running",
      goal: "HalfMarathon",
      status: "Scheduled",
      startDate: "2026-08-10",
      endDate: "2026-11-29",
      weeks: 16,
      week: 8,
      phase: "BUILD",
      phases: [
        { phase: "BASE", startDate: "2026-08-10", endDate: "2026-09-20" },
        { phase: "BUILD", startDate: "2026-09-21", endDate: "2026-10-25" },
      ],
      tasksFrom: "2026-10-01",
      tasksTo: "2026-10-10",
      // Rest days don't count; one of two workouts before the date was done
      progress: { completed: 1, planned: 2 },
      workouts: [
        { date: "2026-10-03", rest: true },
        { date: "2026-10-03", name: "Strength", sport: "strength_training" },
        {
          date: "2026-10-04",
          name: "Long Run",
          focus: "AEROBIC_BASE",
          minutes: 95,
          km: 16,
          long: true,
        },
      ],
    });
  });

  it("a phased plan has no progress but keeps its block lengths and workout IDs", () => {
    const phased = {
      trainingPlanId: 8,
      trainingPlanCategory: "ITP",
      trainingType: { typeKey: "Cycling" },
      name: "Gran Fondo",
      startDate: "2026-09-01T00:00:00.0",
      endDate: "2027-02-28T00:00:00.0",
      baseWeeks: 12,
      buildWeeks: 8,
      peakWeeks: 6,
      weekTypes: { RECOVERY: [4, 8] },
      adaptivePlanPhases: null,
      planPhases: null,
      taskList: [
        task("2026-09-01", { workoutName: "Done?", workoutId: 1 }, { weekId: 1 }),
        task(
          "2026-09-02",
          { workoutName: "FTP test", workoutId: 2, sportType: { sportTypeKey: "cycling" } },
          { weekId: 1 },
        ),
      ],
    };
    expect(shapeTrainingPlan(phased, "2026-09-02", 1)).toEqual({
      id: 8,
      name: "Gran Fondo",
      sport: "Cycling",
      startDate: "2026-09-01",
      endDate: "2027-02-28",
      week: 1,
      phase: "BASE",
      baseWeeks: 12,
      buildWeeks: 8,
      peakWeeks: 6,
      recoveryWeeks: [4, 8],
      tasksFrom: "2026-09-01",
      tasksTo: "2026-09-02",
      workouts: [{ date: "2026-09-02", name: "FTP test", workoutId: 2 }],
    });
  });

  it("infers a phased plan's block from its week when Garmin sends no phases", () => {
    const phased = (weekId: number) => ({
      trainingPlanId: 8,
      trainingPlanCategory: "ITP",
      name: "Gran Fondo",
      durationInWeeks: 30,
      baseWeeks: 12,
      buildWeeks: 8,
      peakWeeks: 6,
      planPhases: null,
      taskList: [task("2026-09-02", { workoutName: "Ride", workoutId: 2 }, { weekId })],
    });
    const phaseAt = (weekId: number) =>
      (shapeTrainingPlan(phased(weekId), "2026-09-02", 1) as Record<string, unknown>).phase;
    expect(phaseAt(12)).toBe("BASE");
    expect(phaseAt(13)).toBe("BUILD");
    expect(phaseAt(26)).toBe("PEAK");
    // Past the blocks (taper/race weeks) the phase isn't guessed
    expect(phaseAt(27)).toBeUndefined();
  });

  it("counts progress only up to today when looking ahead", () => {
    // Asking on Thu 1 Oct about the week from Sat 3 Oct: the 2 Oct workout isn't due yet
    const shaped = shapeTrainingPlan(adaptive, "2026-10-03", 7, "2026-10-02") as Record<
      string,
      unknown
    >;
    expect(shaped.progress).toEqual({ completed: 1, planned: 1 });
    // Without a today, the requested date is the cutoff
    expect(
      (shapeTrainingPlan(adaptive, "2026-10-03", 7) as Record<string, unknown>).progress,
    ).toEqual({
      completed: 1,
      planned: 2,
    });
  });

  it("marks workouts due before today and not done as missed", () => {
    // Looking back at the week of 1 Oct on 5 Oct
    const shaped = shapeTrainingPlan(adaptive, "2026-10-01", 4, "2026-10-05") as {
      workouts: Record<string, unknown>[];
    };
    expect(shaped.workouts.find((w) => w.name === "Missed")).toMatchObject({ missed: true });
    expect(shaped.workouts.find((w) => w.name === "Old")).not.toHaveProperty("missed");
    // Rest days and tasks without a status are never missed
    for (const w of shaped.workouts.filter((x) => x.rest || x.name === "Strength")) {
      expect(w).not.toHaveProperty("missed");
    }
    // Today's and later workouts are not missed yet
    const ahead = shapeTrainingPlan(adaptive, "2026-10-04", 1, "2026-10-04") as {
      workouts: Record<string, unknown>[];
    };
    expect(ahead.workouts[0]).not.toHaveProperty("missed");
  });

  it("doesn't count optional workouts left undone as behind", () => {
    const withOptional = {
      ...adaptive,
      taskList: [
        ...adaptive.taskList,
        task("2026-10-02", {
          workoutName: "Optional strides",
          priorityType: "OPTIONAL",
          adaptiveCoachingWorkoutStatus: "NOT_COMPLETE",
        }),
      ],
    };
    const shaped = shapeTrainingPlan(withOptional, "2026-10-03", 7) as Record<string, unknown>;
    expect(shaped.progress).toEqual({ completed: 1, planned: 2 });
    // ...nor as missed when looking back
    const back = shapeTrainingPlan(withOptional, "2026-10-02", 1, "2026-10-05") as {
      workouts: Record<string, unknown>[];
    };
    expect(back.workouts.find((w) => w.name === "Optional strides")).not.toHaveProperty("missed");
    expect(back.workouts.find((w) => w.name === "Missed")).toMatchObject({ missed: true });
  });

  it("leaves note-only tasks (no workout) out of the workouts", () => {
    const withNote = {
      ...adaptive,
      taskList: [
        ...adaptive.taskList,
        { calendarDate: "2026-10-05", weekId: 9, taskWorkout: null, taskNote: "Race week tips" },
      ],
    };
    const shaped = shapeTrainingPlan(withNote, "2026-10-05", 1) as Record<string, unknown>;
    expect(shaped.workouts).toEqual([]);
  });

  it("takes the week from Garmin's weekId, never guessing across a boundary", () => {
    // Phased plan starting Tuesday 9 Sept: Monday 15 Sept is already week 2
    const plan = {
      trainingPlanId: 9,
      name: "Midweek start",
      durationInWeeks: 2,
      startDate: "2025-09-09T00:00:00.0",
      taskList: [
        task("2025-09-12", { workoutName: "Easy" }, { weekId: 1 }),
        task("2025-09-15", { workoutName: "Tempo" }, { weekId: 2 }),
        task("2025-09-18", { workoutName: "Long" }, { weekId: 2 }),
        task("2025-09-22", { workoutName: "Past the plan" }, { weekId: 3 }),
      ],
    };
    const week = (date: string) =>
      (shapeTrainingPlan(plan, date, 1) as Record<string, unknown>).week;
    expect(week("2025-09-15")).toBe(2); // a task that day
    expect(week("2025-09-16")).toBe(2); // between two week-2 tasks
    expect(week("2025-09-13")).toBeUndefined(); // between week 1 and week 2
    expect(week("2025-09-22")).toBeUndefined(); // beyond durationInWeeks
    expect(week("2025-10-01")).toBeUndefined(); // after the last listed task
  });

  it("says which days Garmin lists, so a later empty window isn't a rest week", () => {
    const shaped = shapeTrainingPlan(adaptive, "2026-11-01", 7) as Record<string, unknown>;
    expect(shaped).toMatchObject({ tasksFrom: "2026-10-01", tasksTo: "2026-10-10", workouts: [] });
  });

  it("before the plan starts there is no week or phase", () => {
    const shaped = shapeTrainingPlan(adaptive, "2026-08-01", 3) as Record<string, unknown>;
    expect(shaped.week).toBeUndefined();
    expect(shaped.phase).toBeUndefined();
    expect(shaped.workouts).toEqual([]);
  });
});

describe("shapeCalendar trainingPlanId", () => {
  it("marks a training plan's workouts, not every item", () => {
    const shaped = shapeCalendar({
      calendarItems: [
        { id: 1, itemType: "workout", title: "Coach run", trainingPlanId: 4000000001 },
        { id: 2, itemType: "workout", title: "My run", trainingPlanId: 0 },
        { id: 3, itemType: "activity", title: "Run", trainingPlanId: null },
      ],
    }) as { calendarItems: Record<string, unknown>[] };
    expect(shaped.calendarItems.map((i) => i.trainingPlanId)).toEqual([
      4000000001,
      undefined,
      undefined,
    ]);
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

describe("labeled payloads (dogfood fixes)", () => {
  it("personal records: labels/units from prtypes, fallback, and explicit unknown", () => {
    const records = [
      { typeId: 3, value: 1500, activityId: 1 },
      { typeId: 7, value: 30000, activityId: 2 },
      { typeId: 8, value: 123, activityId: 0 },
    ];
    const types = [
      { id: 3, key: "pr.label.5k.run", sport: "RUNNING" },
      { id: 8, key: "pr.label.something.else", sport: "GENERIC" },
    ];
    const [fiveK, longest, mystery] = shapePersonalRecords(records, types) as Record<
      string,
      unknown
    >[];
    expect(fiveK).toMatchObject({
      label: "5k run",
      unit: "seconds",
      labelSource: "garmin-prtypes",
      // The unit is inferred from the key, not stated by Garmin
      unitSource: "inferred-from-label-key",
      labelKey: "pr.label.5k.run",
    });
    // Not in the fetched types, and no longer in the fallback table (it
    // was demo-sourced, hence circular): explicitly unknown
    expect(longest).toMatchObject({
      label: "unknown",
      unit: "unknown",
      labelSource: "unknown",
      unitSource: "unknown",
    });
    // A key that implies no unit: labeled, but unit stays unknown
    expect(mystery).toMatchObject({
      label: "something else",
      unit: "unknown",
      unitSource: "unknown",
    });

    const [unknown] = shapePersonalRecords([{ typeId: 99, value: 1 }]) as Record<string, unknown>[];
    expect(unknown).toMatchObject({ typeId: 99, label: "unknown", unit: "unknown" });
    const [fallback] = shapePersonalRecords([{ typeId: 1, value: 240 }]) as Record<
      string,
      unknown
    >[];
    expect(fallback).toMatchObject({
      label: "1 km run",
      unit: "seconds",
      labelSource: "fallback",
      unitSource: "fallback-estimated",
    });
    // Type 6 is not corroborated as the marathon anywhere in the repo or
    // demo, so it stays unknown rather than guessed from the numbering
    const [six] = shapePersonalRecords([{ typeId: 6, value: 10000 }]) as Record<string, unknown>[];
    expect(six).toMatchObject({ label: "unknown", unit: "unknown" });
    // Streak/day keys imply no unit: not metres, not seconds
    const [streak] = shapePersonalRecords(
      [{ typeId: 20, value: 30 }],
      [{ id: 20, key: "pr.label.longest.streak.days", sport: "GENERIC" }],
    ) as Record<string, unknown>[];
    expect(streak).toMatchObject({ label: "longest streak days", unit: "unknown" });
    // A record's own label key is Garmin's, distinct from prtypes/fallback
    const [own] = shapePersonalRecords([
      { typeId: 5, value: 5400, prTypeLabelKey: "pr.label.half.marathon.run" },
    ]) as Record<string, unknown>[];
    expect(own).toMatchObject({
      label: "half marathon run",
      unit: "seconds",
      labelSource: "garmin-record",
      unitSource: "inferred-from-label-key",
    });
  });

  it("training status: unwraps envelopes, drops transport/identity noise", () => {
    const wrap = (payload: unknown) => ({
      requestUrl: "/x",
      statusCode: 200,
      headers: {},
      errorMessage: null,
      payload,
      successful: true,
    });
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: wrap({
        userId: 42,
        latestTrainingStatusData: {
          3001: {
            calendarDate: "2026-12-11",
            deviceId: 7,
            trainingStatusFeedbackPhrase: "PRODUCTIVE_1",
            primaryTrainingDevice: true,
            acuteTrainingLoadDTO: { dailyAcuteChronicWorkloadRatio: 1.1, acwrStatus: "OPTIMAL" },
          },
        },
        recordedDevices: [{ deviceId: 7, imageURL: "https://example.com/w.png" }],
        lastPrimarySyncDate: "2026-12-11",
      }),
      mostRecentTrainingLoadBalance: wrap({
        userId: 42,
        metricsTrainingLoadBalanceDTOMap: {
          3001: {
            calendarDate: "2026-12-11",
            deviceId: 7,
            monthlyLoadAerobicLow: 600,
            monthlyLoadAerobicLowTargetMin: 500,
            monthlyLoadAerobicLowTargetMax: 900,
            trainingBalanceFeedbackPhrase: "BALANCED",
          },
        },
        recordedDevices: [{ deviceId: 7, imageURL: "x" }],
      }),
      mostRecentVO2Max: wrap({
        userId: 42,
        generic: { calendarDate: "2026-12-11", vo2MaxPreciseValue: 46.5, vo2MaxValue: 47 },
        heatAltitudeAcclimation: { calendarDate: "2026-12-11", heatAcclimationPercentage: 12 },
      }),
    }) as Record<string, any>;
    const text = JSON.stringify(shaped);
    expect(text).not.toContain("requestUrl");
    expect(text).not.toContain("imageURL");
    expect(text).not.toContain("deviceId");
    expect(text).not.toContain("userId");
    expect(shaped.trainingStatuses[0]).toMatchObject({
      trainingStatusFeedbackPhrase: "PRODUCTIVE_1",
      acuteTrainingLoad: { dailyAcuteChronicWorkloadRatio: 1.1 },
    });
    expect(shaped.trainingLoadBalance[0]).toMatchObject({
      monthlyLoadAerobicLow: 600,
      trainingBalanceFeedbackPhrase: "BALANCED",
    });
    expect(shaped.vo2Max.generic).toMatchObject({ vo2MaxPrecise: 46.5, vo2MaxRounded: 47 });
    expect(shaped.heatAltitudeAcclimation.heatAcclimationPercentage).toBe(12);
  });

  it("progress summary: lifetime aggregate, cm/ms converted, units labeled", () => {
    const shaped = shapeProgressSummary(
      [
        {
          date: "2026-12-12",
          countOfActivities: 3,
          stats: {
            running: {
              distance: { count: 2, min: 500000, max: 1930000, avg: 1215000, sum: 2430000 },
            },
            walking: { distance: { count: 1, min: 200000, max: 200000, avg: 200000, sum: 200000 } },
          },
        },
      ],
      { startDate: "2026-11-11", endDate: "2026-12-11", metric: "distance" },
    ) as Record<string, any>;
    expect(shaped).toMatchObject({
      aggregation: "lifetime",
      startDate: "2026-11-11",
      endDate: "2026-12-11",
      metric: "distance",
      unit: "meters",
    });
    expect(shaped.rows[0].stats.running.distance).toEqual({
      count: 2,
      unit: "meters",
      unitSource: "converted",
      min: 5000,
      max: 19300,
      avg: 12150,
      sum: 24300,
    });
    expect(shaped.rows[0].stats.walking.distance.sum).toBe(2000);

    const duration = shapeProgressSummary(
      [{ date: "2026-12-12", stats: { running: { duration: { count: 1, sum: 3600000 } } } }],
      { startDate: "2026-12-01", endDate: "2026-12-11", metric: "duration" },
    ) as Record<string, any>;
    expect(duration.unit).toBe("seconds");
    expect(duration.rows[0].stats.running.duration.sum).toBe(3600);
  });

  it("weather: Fahrenheit converted to Celsius, wind unit unknown, station dropped", () => {
    const shaped = shapeActivityWeather({
      issueDate: "2026-12-11T10:00:00.000+00:00",
      temp: 37,
      apparentTemp: 32,
      dewPoint: 23,
      relativeHumidity: 80,
      windDirection: 180,
      windDirectionCompassPoint: "s",
      windSpeed: 8,
      windGust: null,
      latitude: 60.1,
      longitude: 24.9,
      weatherStationDTO: { stationId: 1 },
      weatherTypeDTO: { weatherTypePk: 3, desc: "Cloudy", image: "x" },
    }) as Record<string, unknown>;
    expect(shaped).toMatchObject({
      tempC: 2.8,
      apparentTempC: 0,
      dewPointC: -5,
      windSpeed: 8,
      windSpeedUnit: "unknown",
      condition: "Cloudy",
    });
    expect(shaped).not.toHaveProperty("latitude");
    expect(shaped).not.toHaveProperty("weatherStationDTO");
    expect(shaped).not.toHaveProperty("temp");
  });

  it("lactate threshold: hearRate renamed, 0 becomes null, ids dropped", () => {
    expect(
      shapeLactateThreshold([
        { userProfilePK: 1, version: 2, sequence: 3, calendarDate: "2026-12-11", hearRate: 0 },
      ]),
    ).toEqual([
      {
        calendarDate: "2026-12-11",
        heartRate: null,
        speed: null,
        heartRateCycling: null,
        rowSpeed: null,
        heartRateRowing: null,
      },
    ]);
    expect(
      shapeLactateThreshold([
        { hearRate: 168, speed: 0.35, heartRateCycling: 0, rowSpeed: 0, heartRateRowing: 150 },
      ]),
    ).toEqual([
      {
        heartRate: 168,
        speed: 0.35,
        speedUnit: "unknown",
        heartRateCycling: null,
        rowSpeed: null,
        heartRateRowing: 150,
      },
    ]);
  });

  it("user settings: weightKg/heightCm, threshold 0 becomes null", () => {
    const shaped = shapeUserSettings({
      userData: {
        weight: 84099,
        height: 183,
        lactateThresholdHeartRate: 0,
        thresholdHeartRateAutoDetected: false,
      },
    }) as { userData: Record<string, unknown> };
    expect(shaped.userData.weightKg).toBe(84.099);
    expect(shaped.userData.heightCm).toBe(183);
    expect(shaped.userData.lactateThresholdHeartRate).toBeNull();
    expect(shaped.userData).not.toHaveProperty("weight");
    expect(shaped.userData).not.toHaveProperty("height");
  });

  it("hrv: metric/unit/status basis labeled, dead fields dropped, 0 is null", () => {
    const shaped = shapeHrv({
      userProfilePk: 1,
      hrvSummaries: [
        {
          calendarDate: "2026-12-11",
          weeklyAvg: 55,
          lastNightAvg: 50,
          lastNight5MinHigh: 0,
          baseline: { lowUpper: 40, balancedLow: 48, balancedUpper: 62, markerValue: 0.13 },
          status: "BALANCED",
          feedbackPhrase: "HRV_BALANCED_1",
          createTimeStamp: "2026-12-11T06:00:00",
        },
      ],
    }) as Record<string, any>;
    expect(shaped).toMatchObject({
      metric: "overnight HRV",
      unit: "ms",
      statusBasis:
        "Garmin's status is understood to compare weeklyAvg against the baseline band, not last night alone (inferred; the payload does not state this)",
    });
    expect(shaped.hrvSummaries[0]).toEqual({
      calendarDate: "2026-12-11",
      status: "BALANCED",
      weeklyAvg: 55,
      lastNightAvg: 50,
      // 0 in the source: dropped, not kept as a null reading
      baseline: { balancedLow: 48, balancedUpper: 62 },
    });
  });

  it("calendar: month echoed 1-indexed, adjacent items flagged, averageHR rounded", () => {
    const shaped = shapeCalendar(
      {
        month: 4,
        year: 2027,
        calendarItems: [
          { id: 1, itemType: "activity", date: "2027-05-02", averageHR: 124.571 },
          { id: 2, itemType: "workout", date: "2027-04-30" },
          { id: 3, itemType: "workout", date: "2027-06-01" },
        ],
      },
      { year: 2027, month: 5 },
    ) as Record<string, any>;
    expect(shaped.month).toBe(5);
    expect(shaped.adjacentMonthItemCount).toBe(2);
    expect(shaped.calendarItems[0]).toMatchObject({ inRequestedMonth: true, averageHR: 125 });
    expect(shaped.calendarItems[1].inRequestedMonth).toBe(false);
    // Without the requested month, Garmin's 0-indexed echo is corrected
    expect((shapeCalendar({ month: 4, year: 2027, calendarItems: [] }) as any).month).toBe(5);
  });

  it("activity hr zones: ceilings, totals and below-zone-1 remainder", () => {
    const zones = [
      { zoneNumber: 1, secsInZone: 488, zoneLowBoundary: 129 },
      { zoneNumber: 2, secsInZone: 0, zoneLowBoundary: 143 },
      { zoneNumber: 3, secsInZone: 0, zoneLowBoundary: 156 },
      { zoneNumber: 4, secsInZone: 0, zoneLowBoundary: 166 },
      { zoneNumber: 5, secsInZone: 0, zoneLowBoundary: 176 },
    ];
    const shaped = shapeActivityHrZones(zones, 2700) as Record<string, any>;
    expect(shaped.totalSecondsInZones).toBe(488);
    expect(shaped.activityDurationSeconds).toBe(2700);
    expect(shaped.belowZone1Seconds).toBe(2212);
    expect(shaped.zones[0]).toMatchObject({ zoneLowBoundary: 129, zoneHighBoundary: 142 });
    expect(shaped.zones[4].zoneHighBoundary).toBeNull();

    const noDuration = shapeActivityHrZones(zones) as Record<string, any>;
    expect(noDuration.belowZone1Seconds).toBeNull();
    expect(noDuration.note).toContain("Do not renormalize");
  });

  it("heart rate zones: explicit ceilings and max-HR provenance stated", () => {
    const [entry] = shapeHeartRateZones([
      {
        sport: "RUNNING",
        trainingMethod: "HR_RESERVE",
        restingHeartRateUsed: 50,
        restingHrAutoUpdateUsed: true,
        zone1Floor: 129,
        zone2Floor: 143,
        zone3Floor: 156,
        zone4Floor: 166,
        zone5Floor: 176,
        maxHeartRateUsed: 182,
      },
    ]) as Record<string, any>[];
    expect(entry.zones).toEqual([
      { zone: 1, floorBpm: 129, ceilingBpm: 142 },
      { zone: 2, floorBpm: 143, ceilingBpm: 155 },
      { zone: 3, floorBpm: 156, ceilingBpm: 165 },
      { zone: 4, floorBpm: 166, ceilingBpm: 175 },
      { zone: 5, floorBpm: 176, ceilingBpm: 182 },
    ]);
    expect(entry.maxHeartRateProvenance).toContain("not exposed");
    expect(entry).not.toHaveProperty("maxHeartRateAutoDetected");
  });

  it("heart rates: summaryOnly drops hourly, daily max/min present either way", () => {
    const hour = Date.UTC(2026, 11, 11, 8, 0, 0);
    const raw = {
      calendarDate: "2026-12-11",
      restingHeartRate: 50,
      minHeartRate: 45,
      maxHeartRate: 175,
      heartRateValues: [[hour, 60]],
    };
    const summary = shapeHeartRates(raw, true) as Record<string, unknown>;
    expect(summary).toMatchObject({ dailyMaxHeartRate: 175, dailyMinHeartRate: 45 });
    expect(summary).not.toHaveProperty("hourly");
    const full = shapeHeartRates(raw) as Record<string, any>;
    expect(full.dailyMaxHeartRate).toBe(175);
    expect(full.hourly).toHaveLength(1);
  });

  it("splits: impossible laps dropped and counted, averageHR rounded", () => {
    const shaped = shapeSplits({
      activityId: 1,
      lapDTOs: [
        { lapIndex: 1, distance: 1000, duration: 300, averageHR: 140.4 },
        { lapIndex: 2, distance: 0, duration: 4294967 },
        { lapIndex: 3, distance: 0, duration: 90000 },
      ],
    }) as Record<string, any>;
    expect(shaped.lapDTOs).toHaveLength(1);
    expect(shaped.lapDTOs[0].averageHR).toBe(140);
    expect(shaped.droppedImpossibleLaps).toBe(2);
  });

  it("vo2 max: precise vs rounded labeled, previous-* duplicates gone", () => {
    const [entry] = shapeVo2Max([
      {
        userId: 1,
        generic: { calendarDate: "2026-12-11", vo2MaxPreciseValue: 46.5, vo2MaxValue: 47 },
        heatAltitudeAcclimation: {
          calendarDate: "2026-12-11",
          heatAcclimationPercentage: 0,
          previousHeatAcclimationPercentage: 99,
          heatTrend: "DECREASING",
        },
      },
    ]) as Record<string, any>[];
    expect(entry.generic).toEqual({
      calendarDate: "2026-12-11",
      vo2MaxPrecise: 46.5,
      vo2MaxRounded: 47,
    });
    expect(entry.heatAltitudeAcclimation).not.toHaveProperty("previousHeatAcclimationPercentage");
  });

  it("activities: fractional averageHR rounded", () => {
    const [a] = shapeActivities([{ activityId: 1, averageHR: 124.571, maxHR: 174.2 }]) as Record<
      string,
      unknown
    >[];
    expect(a.averageHR).toBe(125);
    expect(a.maxHR).toBe(174);
  });
});

describe("review round 1 fixes", () => {
  it("activity hr zones: empty/non-array zones never fabricate below-zone-1", () => {
    for (const raw of [[], null, undefined, { zones: [] }, "nope"]) {
      const shaped = shapeActivityHrZones(raw, 2700) as Record<string, any>;
      expect(shaped.zones).toEqual([]);
      expect(shaped.belowZone1Seconds).toBeNull();
      expect(shaped.totalSecondsInZones).toBeNull();
      expect(shaped.activityDurationSeconds).toBe(2700);
      expect(shaped.unavailableReason).toContain("missing");
    }
    // Even with a metadata reason supplied, the remainder stays null
    const withReason = shapeActivityHrZones([], 2700, "hasHrTimeInZones is false") as Record<
      string,
      any
    >;
    expect(withReason.belowZone1Seconds).toBeNull();
    expect(withReason.unavailableReason).toBe("hasHrTimeInZones is false");
  });

  it("activity hr zones: zoned seconds past the duration are flagged, not clamped", () => {
    const shaped = shapeActivityHrZones(
      [
        { zoneNumber: 1, secsInZone: 2000, zoneLowBoundary: 129 },
        { zoneNumber: 2, secsInZone: 1000, zoneLowBoundary: 143 },
      ],
      2700,
    ) as Record<string, any>;
    expect(shaped.totalSecondsInZones).toBe(3000);
    expect(shaped.belowZone1Seconds).toBeNull();
    expect(shaped.zonedSecondsExceedDurationSeconds).toBe(300);
    expect(shaped.note).toContain("exceed");
  });

  it("equal/non-monotonic zone floors have no ceiling", () => {
    const shaped = shapeActivityHrZones(
      [
        { zoneNumber: 1, secsInZone: 10, zoneLowBoundary: 129 },
        { zoneNumber: 2, secsInZone: 10, zoneLowBoundary: 129 },
        { zoneNumber: 3, secsInZone: 10, zoneLowBoundary: 120 },
        { zoneNumber: 4, secsInZone: 10, zoneLowBoundary: 150 },
      ],
      100,
    ) as Record<string, any>;
    expect(shaped.zones.map((z: any) => z.zoneHighBoundary)).toEqual([null, null, 149, null]);

    const [entry] = shapeHeartRateZones([
      {
        sport: "RUNNING",
        zone1Floor: 129,
        zone2Floor: 129,
        zone3Floor: 120,
        zone4Floor: 150,
        zone5Floor: 176,
        maxHeartRateUsed: 170,
      },
    ]) as Record<string, any>[];
    expect(entry.zones.map((z: any) => z.ceilingBpm)).toEqual([null, null, 149, 175, null]);
  });

  it("training status: a failed envelope surfaces, never empty arrays", () => {
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: {
        requestUrl: "/x",
        statusCode: 500,
        headers: {},
        errorMessage: "boom",
        payload: null,
        successful: false,
      },
      mostRecentVO2Max: {
        requestUrl: "/y",
        statusCode: 200,
        headers: {},
        errorMessage: null,
        payload: { userId: 42, generic: { calendarDate: "2026-12-11", vo2MaxValue: 47 } },
        successful: true,
      },
    }) as Record<string, any>;
    expect(shaped).not.toHaveProperty("trainingStatuses");
    expect(shaped.unavailableSections).toEqual([
      { section: "trainingStatus", reason: "Garmin reported this section unavailable", statusCode: 500 },
    ]);
    expect(shaped.vo2Max.generic.vo2MaxRounded).toBe(47);

    const allFailed = shapeTrainingStatus({
      mostRecentTrainingStatus: { successful: false, payload: null, errorMessage: null },
    }) as Record<string, any>;
    expect(allFailed.unavailableSections[0].section).toBe("trainingStatus");
    expect(allFailed).not.toHaveProperty("trainingStatuses");
  });

  it("training status: an unrecognized section shape is kept deny-listed, not dropped", () => {
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: {
        successful: true,
        errorMessage: null,
        payload: {
          userId: 42,
          // Renamed container: the expected latestTrainingStatusData is gone
          statusByDevice: { "3000000001": { trainingStatusFeedbackPhrase: "PRODUCTIVE_1" } },
        },
      },
      mostRecentSomethingNew: {
        successful: true,
        errorMessage: null,
        payload: { userProfilePk: 42, displayName: "someone", newMetric: 7 },
      },
    }) as Record<string, any>;
    const text = JSON.stringify(shaped);
    expect(text).toContain("PRODUCTIVE_1");
    expect(text).toContain("newMetric");
    expect(text).not.toContain("3000000001");
    expect(text).not.toContain("userProfilePk");
    expect(text).not.toContain("someone");
    expect(shaped.unrecognizedSections.trainingStatus).toBeDefined();
    expect(shaped.unrecognizedSections.mostRecentSomethingNew).toEqual({ newMetric: 7 });
  });

  it("nested IDs are stripped from acute load, fallbacks and hr-zone config", () => {
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: {
        successful: true,
        errorMessage: null,
        payload: {
          latestTrainingStatusData: {
            "3000000001": {
              calendarDate: "2026-12-11",
              trainingStatusFeedbackPhrase: "PRODUCTIVE_1",
              acuteTrainingLoadDTO: {
                dailyAcuteChronicWorkloadRatio: 1.1,
                userId: 42,
                nested: { deviceId: 7, userProfilePk: 42, displayName: "someone", lat: 60.1 },
              },
            },
          },
        },
      },
    }) as Record<string, any>;
    const text = JSON.stringify(shaped);
    for (const leaked of ["userId", "deviceId", "userProfilePk", "displayName", "someone", "60.1"])
      expect(text).not.toContain(leaked);
    expect(shaped.trainingStatuses[0].acuteTrainingLoad.dailyAcuteChronicWorkloadRatio).toBe(1.1);

    const [zones] = shapeHeartRateZones([
      {
        sport: "RUNNING",
        userProfilePk: 42,
        displayName: "someone",
        latitude: 60.1,
        zone1Floor: 129,
        maxHeartRateUsed: 182,
      },
    ]) as Record<string, any>[];
    expect(zones).not.toHaveProperty("userProfilePk");
    expect(zones).not.toHaveProperty("displayName");
    expect(zones).not.toHaveProperty("latitude");
    expect(zones).not.toHaveProperty("zone1Floor");
  });

  it("heart rates: a zero-HR day has null daily max/min", () => {
    const shaped = shapeHeartRates(
      {
        calendarDate: "2026-12-11",
        restingHeartRate: 50,
        minHeartRate: 0,
        maxHeartRate: 0,
        heartRateValues: [],
      },
      true,
    ) as Record<string, any>;
    expect(shaped.dailyMaxHeartRate).toBeNull();
    expect(shaped.dailyMinHeartRate).toBeNull();
    expect(shaped.maxHeartRate).toBeNull();
    expect(shaped.minHeartRate).toBeNull();
  });

  it("calendar: undated items are flagged and counted", () => {
    const shaped = shapeCalendar(
      {
        month: 4,
        year: 2027,
        calendarItems: [
          { id: 1, itemType: "workout", date: "2027-05-02" },
          { id: 2, itemType: "workout" },
          { id: 3, itemType: "event", date: null },
        ],
      },
      { year: 2027, month: 5 },
    ) as Record<string, any>;
    expect(shaped.undatedItemCount).toBe(2);
    expect(shaped.calendarItems[0]).not.toHaveProperty("dateMissing");
    expect(shaped.calendarItems[1].dateMissing).toBe(true);
    expect(shaped.calendarItems[2].dateMissing).toBe(true);
    expect(shaped.calendarItems[1]).not.toHaveProperty("inRequestedMonth");
  });

  it("progress summary: the unexplained row date is dropped", () => {
    const shaped = shapeProgressSummary([{ date: "2026-12-12", countOfActivities: 1, stats: {} }], {
      startDate: "2026-12-01",
      endDate: "2026-12-11",
      metric: "distance",
    }) as Record<string, any>;
    expect(shaped.rows[0]).not.toHaveProperty("date");
    expect(shaped.rows[0].countOfActivities).toBe(1);
  });
});

describe("review round 2 fixes", () => {
  const zeroZones = [1, 2, 3, 4, 5].map((zoneNumber) => ({
    zoneNumber,
    secsInZone: 0,
    zoneLowBoundary: 100 + zoneNumber * 10,
  }));

  it("activity hr zones: zeroed zones never fabricate below-zone-1", () => {
    for (const opts of [{ hasHrTimeInZones: false }, { hasHrTimeInZones: true }, undefined]) {
      const shaped = shapeActivityHrZones(zeroZones, 2700, undefined, opts) as Record<
        string,
        any
      >;
      expect(shaped.belowZone1Seconds).toBeNull();
      expect(shaped.totalSecondsInZones).toBeNull();
      expect(shaped.activityDurationSeconds).toBe(2700);
      expect(shaped.unavailableReason).toContain("missing");
      expect(shaped.zones).toHaveLength(5);
    }
    const flagged = shapeActivityHrZones(zeroZones, 2700, undefined, {
      hasHrTimeInZones: false,
    }) as Record<string, any>;
    expect(flagged.unavailableReason).toContain("hasHrTimeInZones is false");
  });

  it("activity hr zones: invalid secs/zoneNumber are unavailable, never raw", () => {
    const invalid: unknown[] = [
      [{ zoneNumber: 1, secsInZone: -5, zoneLowBoundary: 100 }],
      [{ zoneNumber: 1, secsInZone: "300", zoneLowBoundary: 100 }],
      [{ zoneNumber: 1, secsInZone: null, zoneLowBoundary: 100 }],
      [{ zoneNumber: 0, secsInZone: 300, zoneLowBoundary: 100 }],
      [{ zoneNumber: 99, secsInZone: 300, zoneLowBoundary: 100 }],
      [{ zoneNumber: 1.5, secsInZone: 300, zoneLowBoundary: 100 }],
      [{ zoneNumber: "1", secsInZone: 300, zoneLowBoundary: 100 }],
      [
        { zoneNumber: 1, secsInZone: 300, zoneLowBoundary: 100 },
        { zoneNumber: 1, secsInZone: 10, zoneLowBoundary: 110 },
      ],
      [{ zoneNumber: 1, secsInZone: 300 }, "nope"],
    ];
    for (const raw of invalid) {
      const shaped = shapeActivityHrZones(raw, 2700) as Record<string, any>;
      expect(shaped.zones).toEqual([]);
      expect(shaped.belowZone1Seconds).toBeNull();
      expect(shaped.totalSecondsInZones).toBeNull();
      expect(shaped.unavailableReason).toContain("invalid");
      expect(JSON.stringify(shaped)).not.toContain("-5");
    }
    // A non-numeric/negative boundary is nulled, not passed raw
    const shaped = shapeActivityHrZones(
      [{ zoneNumber: 1, secsInZone: 300, zoneLowBoundary: -1 }],
      2700,
    ) as Record<string, any>;
    expect(shaped.zones[0].zoneLowBoundary).toBeNull();
    expect(shaped.belowZone1Seconds).toBe(2400);
  });

  it("training status: empty-but-successful sections are unavailable, not empty", () => {
    const wrap = (payload: unknown) => ({ successful: true, errorMessage: null, payload });
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: wrap({ latestTrainingStatusData: {} }),
      mostRecentTrainingLoadBalance: wrap({}),
      mostRecentVO2Max: wrap([]),
      mostRecentHeatAltitudeAcclimation: wrap({ userId: 42 }),
    }) as Record<string, any>;
    expect(shaped).not.toHaveProperty("trainingStatuses");
    expect(shaped).not.toHaveProperty("trainingLoadBalance");
    const sections = shaped.unavailableSections.map((u: any) => u.section);
    expect(sections).toEqual(
      expect.arrayContaining([
        "trainingStatus",
        "trainingLoadBalance",
        "vo2Max",
        "heatAltitudeAcclimation",
      ]),
    );
    for (const u of shaped.unavailableSections) expect(u.reason).toContain("empty");
    // Empty nested entries/VO2 objects mask absence the same way
    const nested = shapeTrainingStatus({
      mostRecentTrainingStatus: wrap({ latestTrainingStatusData: { "42": {} } }),
      mostRecentVO2Max: wrap({ generic: {}, cycling: {} }),
    }) as Record<string, any>;
    expect(nested).not.toHaveProperty("trainingStatuses");
    expect(nested).not.toHaveProperty("vo2Max");
    expect(nested.unavailableSections.map((u: any) => u.section)).toEqual(
      expect.arrayContaining(["trainingStatus", "vo2Max"]),
    );
    // Top-level empty / 204 shapes say so too
    for (const raw of [{}, null, undefined, []]) {
      const top = shapeTrainingStatus(raw) as Record<string, any>;
      expect(top.unavailableSections[0].section).toBe("trainingStatus");
    }
  });

  it("training status: array payloads are kept deny-listed, error text never echoed", () => {
    const shaped = shapeTrainingStatus({
      mostRecentTrainingStatus: {
        successful: true,
        errorMessage: null,
        payload: [{ trainingStatusFeedbackPhrase: "PRODUCTIVE_1", accountId: 42 }],
      },
      mostRecentVO2Max: {
        successful: false,
        statusCode: 500,
        headers: { authorization: "Bearer secret" },
        errorMessage:
          "failed for user 123456789 at https://connectapi.garmin.com/x/test-user?token=abc",
        payload: null,
      },
    }) as Record<string, any>;
    expect(shaped.unrecognizedSections.trainingStatus).toEqual([
      { trainingStatusFeedbackPhrase: "PRODUCTIVE_1" },
    ]);
    expect(shaped.unavailableSections).toEqual([
      { section: "vo2Max", reason: "Garmin reported this section unavailable", statusCode: 500 },
    ]);
    const text = JSON.stringify(shaped);
    for (const leaked of ["123456789", "connectapi", "test-user", "secret", "accountId"])
      expect(text).not.toContain(leaked);
  });

  it("unexpected shapes strip IDs/headers/URLs in every labeled shaper", () => {
    const probe = {
      accountId: 111,
      athleteId: 222,
      primaryDeviceId: 333,
      serialNumber: "ABC123",
      gearUuid: "123e4567-e89b-12d3-a456-426614174000",
      ownerDisplayName: "someone",
      profileImageUrlLarge: "https://example.com/a.png",
      startLat: 60.1,
      startLon: 24.9,
      endLng: 24.8,
      headers: { authorization: "Bearer secret" },
      requestUrl: "https://connectapi.garmin.com/x/test-user",
      note: "see https://example.com/test-user for details",
      newMetric: 7,
    };
    const outputs: unknown[] = [
      shapeTrainingStatus({ mostRecentSomethingNew: { successful: true, payload: probe } }),
      shapeTrainingStatus(probe),
      shapeHeartRateZones(probe),
      shapeHeartRateZones([probe]),
      shapeVo2Max(probe),
      shapeVo2Max([probe]),
      shapePersonalRecords(probe),
      shapePersonalRecords([probe]),
      shapeHrv([probe]),
      shapeProgressSummary(probe, {
        startDate: "2026-12-01",
        endDate: "2026-12-11",
        metric: "distance",
      }),
      shapeProgressSummary(
        [{ stats: { "123456789": { distance: { count: 1, sum: 100 } } } }],
        { startDate: "2026-12-01", endDate: "2026-12-11", metric: "distance" },
      ),
      shapeActivityWeather([probe]),
    ];
    for (const out of outputs) {
      const text = JSON.stringify(out);
      for (const leaked of [
        "accountId",
        "athleteId",
        "primaryDeviceId",
        "serialNumber",
        "ABC123",
        "gearUuid",
        "123e4567",
        "someone",
        "profileImage",
        "startLat",
        "60.1",
        "headers",
        "secret",
        "connectapi",
        "test-user",
        "example.com",
        "123456789",
      ])
        expect(text).not.toContain(leaked);
    }
  });

  it("ID-keyed maps unkey mixed and short keys safely", () => {
    const shaped = shapeTrainingStatus({
      mostRecentSomethingNew: {
        successful: true,
        payload: {
          byDevice: { "42": { metric: 1 }, "3000000001": { metric: 2 } },
          mixed: { "42": { metric: 3 }, note: "kept" },
          shortOnly: { "7": { metric: 4 } },
        },
      },
    }) as Record<string, any>;
    const section = shaped.unrecognizedSections.mostRecentSomethingNew;
    expect(section.byDevice).toEqual([{ metric: 1 }, { metric: 2 }]);
    expect(section.mixed).toEqual({ note: "kept", entries: [{ metric: 3 }] });
    expect(section.shortOnly).toEqual([{ metric: 4 }]);
    const text = JSON.stringify(shaped);
    expect(text).not.toContain('"42"');
    expect(text).not.toContain("3000000001");
  });

  it("personal records: string type ids are coerced for labeling", () => {
    const [record] = shapePersonalRecords(
      [{ typeId: "3", value: 1500, activityType: { typeId: 1, typeKey: "running" } }],
      [{ id: "3", key: "pr.label.5k.run", sport: "RUNNING" }],
    ) as Record<string, any>[];
    expect(record).toMatchObject({
      typeId: 3,
      label: "5k run",
      unit: "seconds",
      labelSource: "garmin-prtypes",
      activityType: { typeKey: "running" },
    });
    const [fallback] = shapePersonalRecords([{ typeId: "1", value: 240 }]) as Record<
      string,
      any
    >[];
    expect(fallback).toMatchObject({ typeId: 1, label: "1 km run" });
  });

  it("sentinel zeros: resting HR, zone used fields, HRV baseline, VO2 precise", () => {
    const hr = shapeHeartRates(
      { calendarDate: "2026-12-11", restingHeartRate: 0, lastSevenDaysAvgRestingHeartRate: 0 },
      true,
    ) as Record<string, any>;
    expect(hr.restingHeartRate).toBeNull();
    expect(hr.lastSevenDaysAvgRestingHeartRate).toBeNull();

    const [zones] = shapeHeartRateZones([
      {
        sport: "RUNNING",
        restingHeartRateUsed: 0,
        lactateThresholdHeartRateUsed: 0,
        maxHeartRateUsed: 0,
        zone1Floor: 0,
        zone2Floor: 143,
      },
    ]) as Record<string, any>[];
    expect(zones.restingHeartRateUsed).toBeNull();
    expect(zones.lactateThresholdHeartRateUsed).toBeNull();
    expect(zones.maxHeartRateUsed).toBeNull();
    expect(zones.zones[0]).toEqual({ zone: 1, floorBpm: null, ceilingBpm: null });
    expect(zones.zones[4].ceilingBpm).toBeNull();

    const hrv = shapeHrv({
      hrvSummaries: [
        { calendarDate: "2026-12-11", weeklyAvg: 55, lastNightAvg: null, baseline: { balancedLow: 0, balancedUpper: 62 } },
        { calendarDate: "2026-12-12", weeklyAvg: 0, lastNightAvg: 0, baseline: { balancedLow: 0, balancedUpper: 0 } },
      ],
    }) as Record<string, any>;
    expect(hrv.hrvSummaries[0].lastNightAvg).toBeNull();
    expect(hrv.hrvSummaries[0].baseline).toEqual({ balancedUpper: 62 });
    expect(hrv.hrvSummaries[1]).not.toHaveProperty("baseline");
    expect(shapeHrv(undefined)).toMatchObject({ hrvSummaries: [] });
    expect((shapeHrv(undefined) as Record<string, any>).unavailableReason).toContain("missing");

    const [vo2] = shapeVo2Max([
      { generic: { vo2MaxPreciseValue: 0, vo2MaxValue: 47, fitnessAge: 0 } },
    ]) as Record<string, any>[];
    expect(vo2.generic).toEqual({ vo2MaxRounded: 47 });
  });

  it("splits: km splits filtered like laps, non-record entries counted", () => {
    const shaped = shapeSplits({
      activityId: 1,
      lapDTOs: [{ lapIndex: 1, distance: 1000, duration: 300 }, "junk", null],
      kmSplits: [
        { distance: 1000, duration: 300, averageHR: 140.4 },
        { distance: 0, duration: 4294967 },
        42,
      ],
    }) as Record<string, any>;
    expect(shaped.lapDTOs).toHaveLength(1);
    expect(shaped.droppedNonRecordLaps).toBe(2);
    expect(shaped.kmSplits).toHaveLength(1);
    expect(shaped.kmSplits[0].averageHR).toBe(140);
    expect(shaped.droppedImpossibleKmSplits).toBe(1);
    expect(shaped.droppedNonRecordKmSplits).toBe(1);

    const typed = shapeTypedSplits({
      activityId: 1,
      splits: [{ distance: 100, duration: 30 }, "junk"],
    }) as Record<string, any>;
    expect(typed.splits).toHaveLength(1);
    expect(typed.droppedNonRecordSplits).toBe(1);
  });

  it("calendar units renamed for activities, unknown noted for scheduled", () => {
    const shaped = shapeCalendar(
      {
        month: 4,
        year: 2027,
        calendarItems: [
          {
            id: 1,
            itemType: "activity",
            date: "2027-05-02",
            duration: 1351000,
            elapsedDuration: 2918.331,
            distance: 412300,
            totalAscent: 11,
            maxSpeed: 3.5655,
          },
          { id: 2, itemType: "workout", date: "2027-05-03", duration: 3600, distance: 10000 },
        ],
      },
      { year: 2027, month: 5 },
    ) as Record<string, any>;
    expect(shaped.calendarItems[0]).toMatchObject({
      durationSeconds: 1351,
      elapsedDurationSeconds: 2918.331,
      distanceMeters: 4123,
      totalAscentMeters: 11,
      maxSpeedMetersPerSecond: 3.566,
    });
    expect(shaped.calendarItems[0]).not.toHaveProperty("elapsedDuration");
    expect(shaped.calendarItems[1].duration).toBe(3600);
    expect(shaped.calendarItems[1].unitNote).toContain("not labeled");
  });

  it("settings/heat/progress unit caveats are in the payload", () => {
    const settings = shapeUserSettings({
      userData: { lactateThresholdSpeed: 0.35, lactateThresholdHeartRate: 168 },
    }) as Record<string, any>;
    expect(settings.userData.lactateThresholdSpeed).toBe(0.35);
    expect(settings.userData.lactateThresholdSpeedUnit).toBe("unknown");
    const noSpeed = shapeUserSettings({ userData: { lactateThresholdSpeed: 0 } }) as Record<
      string,
      any
    >;
    expect(noSpeed.userData.lactateThresholdSpeed).toBeNull();
    expect(noSpeed.userData).not.toHaveProperty("lactateThresholdSpeedUnit");

    const [vo2] = shapeVo2Max([
      { heatAltitudeAcclimation: { currentAltitude: 1200, heatAcclimationPercentage: 5 } },
    ]) as Record<string, any>[];
    expect(vo2.heatAltitudeAcclimation.currentAltitudeUnit).toBe("unknown");

    for (const metric of ["elevationGain", "movingDuration"]) {
      const progress = shapeProgressSummary(
        [{ stats: { running: { [metric]: { count: 1, sum: 10000 } } } }],
        { startDate: "2026-12-01", endDate: "2026-12-11", metric },
      ) as Record<string, any>;
      expect(progress.unitSource).toBe("inferred");
      expect(progress.rows[0].stats.running[metric].unitSource).toBe("inferred");
      expect(progress.note).toContain("inferred");
    }
  });
});

describe("review round 3 fixes", () => {
  it("stripNoise: coordinate/identity spellings do not survive unrecognized sections", () => {
    const probe = {
      latitudeDeg: 60.123,
      longitudeDeg: 24.987,
      LatitudeDeg: 60.124,
      LATITUDE_DEG: 60.125,
      start_latitude: 60.126,
      gpsLongitude: 24.988,
      latDeg: 60.127,
      lonValue: 24.989,
      owner: "Owner Person",
      name: "Person Name",
      address: "1 Secret Street",
      homeAddress: "2 Secret Street",
      phone: "+358 40 1234567",
      mobilePhone: "+358 40 7654321",
      deviceSerial: "SERIAL123",
      serialNo: "SERIAL456",
      coords: [60.128, 24.99],
      coordinates: { lat: 60.129, lon: 24.991 },
      username: "secret-user",
      user_name: "secret_user",
      full_name: "Secret Person",
      first_name: "Secret",
      dateOfBirth: "1990-01-01",
      dob: "1990-01-02",
      birthdate: "1990-01-03",
      postalCode: "00100",
      city: "Secret City",
      locationName: "Secret Place",
      latMax: 60.13,
      latitudeMax: 60.131,
      lonMin: 24.992,
      lat_center: 60.132,
      LAT_MAX: 60.133,
      nested: {
        owner: "Nested Owner",
        deviceSerial: "SERIAL789",
        username: "nested-secret",
        city: "Nested City",
        LAT_MAX: 60.134,
        newMetric: 7,
      },
      // Qualified names and lat/lon lookalikes are legitimate fields
      activityName: "Morning Run",
      workoutName: "FTP test",
      relativeHumidity: 50,
      longestRun: 21097,
      triathlon: true,
      lactateThresholdHeartRate: 168,
      lactateThresholdSpeed: 0.35,
      newMetric: 7,
    };
    const shaped = shapeTrainingStatus({
      mostRecentSomethingNew: { successful: true, errorMessage: null, payload: probe },
    }) as Record<string, any>;
    const section = shaped.unrecognizedSections.mostRecentSomethingNew;
    expect(section).toEqual({
      nested: { newMetric: 7 },
      activityName: "Morning Run",
      workoutName: "FTP test",
      relativeHumidity: 50,
      longestRun: 21097,
      triathlon: true,
      lactateThresholdHeartRate: 168,
      lactateThresholdSpeed: 0.35,
      newMetric: 7,
    });
    const text = JSON.stringify(shaped);
    for (const leaked of [
      "60.12",
      "60.13",
      "24.98",
      "24.99",
      "Owner Person",
      "Person Name",
      "Secret Street",
      "1234567",
      "7654321",
      "SERIAL",
      "latitudeDeg",
      "coords",
      "secret-user",
      "secret_user",
      "Secret Person",
      "1990-01-01",
      "00100",
      "Secret City",
      "Secret Place",
      "username",
      "postalCode",
      "locationName",
      "latMax",
      "LAT_MAX",
      "nested-secret",
      "Nested City",
    ])
      expect(text).not.toContain(leaked);
  });

  it("hourly heart rate: zero samples are sentinels, not averaged in", () => {
    const hour = Date.UTC(2026, 11, 11, 8, 0, 0);
    const shaped = shapeHeartRates({
      calendarDate: "2026-12-11",
      heartRateValues: [
        [hour, 0],
        [hour + 120_000, 0],
        [hour + 240_000, 120],
        [hour + 360_000, null],
      ],
    }) as Record<string, any>;
    expect(shaped.hourly).toEqual([
      { start: "2026-12-11T08:00:00", avg: 120, min: 120, max: 120 },
    ]);
    expect(shaped.dailyMinHeartRate).toBe(120);
  });

  it("km/typed splits drop GPS endpoints like lapDTOs", () => {
    const gps = {
      startLatitude: 60.1,
      startLongitude: 24.9,
      endLatitude: 60.2,
      endLongitude: 25.0,
      latitudeDeg: 60.3,
      longitudeDeg: 25.1,
      coords: [60.4, 25.2],
    };
    const shaped = shapeSplits({
      activityId: 1,
      lapDTOs: [{ lapIndex: 1, distance: 1000, duration: 300, ...gps }],
      kmSplits: [{ lapIndex: 1, distance: 1000, duration: 300, averageHR: 140.4, ...gps }],
      kmSplitsUnavailable: "chart data unavailable (test)",
    }) as Record<string, any>;
    expect(shaped.lapDTOs[0]).toEqual({ lapIndex: 1, distance: 1000, duration: 300 });
    expect(shaped.kmSplits[0]).toEqual({
      lapIndex: 1,
      distance: 1000,
      duration: 300,
      averageHR: 140,
    });
    // The caller's degradation marker survives shaping
    expect(shaped.kmSplitsUnavailable).toContain("unavailable");

    const typed = shapeTypedSplits({
      activityId: 1,
      splits: [{ distance: 1000, duration: 300, type: "RUN", ...gps }],
    }) as Record<string, any>;
    expect(typed.splits[0]).toEqual({ distance: 1000, duration: 300, type: "RUN" });
  });
});

describe("review round 4 fixes", () => {
  it("heart rates: daily max/min reconcile summary fields with the samples", () => {
    const hour = Date.UTC(2026, 11, 11, 8, 0, 0);
    // Summary contradicts the buckets both ways: daily figures must not
    // deny a reading the same payload shows
    const shaped = shapeHeartRates({
      calendarDate: "2026-12-11",
      maxHeartRate: 150,
      minHeartRate: 60,
      heartRateValues: [
        [hour, 45],
        [hour + 120_000, 175],
      ],
    }) as Record<string, any>;
    expect(shaped.dailyMaxHeartRate).toBe(175);
    expect(shaped.dailyMinHeartRate).toBe(45);
    // Summary wins when it is the extreme; null summary falls back
    const summaryWins = shapeHeartRates({
      calendarDate: "2026-12-11",
      maxHeartRate: 190,
      minHeartRate: 40,
      heartRateValues: [[hour, 120]],
    }) as Record<string, any>;
    expect(summaryWins.dailyMaxHeartRate).toBe(190);
    expect(summaryWins.dailyMinHeartRate).toBe(40);
    const noSummary = shapeHeartRates({
      calendarDate: "2026-12-11",
      maxHeartRate: 0,
      minHeartRate: null,
      heartRateValues: [[hour, 120]],
    }) as Record<string, any>;
    expect(noSummary.dailyMaxHeartRate).toBe(120);
    expect(noSummary.dailyMinHeartRate).toBe(120);
  });

  it("empty-but-successful answers name their absence", () => {
    for (const raw of [{}, { hrvSummaries: [] }]) {
      const hrv = shapeHrv(raw) as Record<string, any>;
      expect(hrv.hrvSummaries).toEqual([]);
      expect(hrv.unavailableReason).toContain("missing, not zero");
    }
    const lactate = shapeLactateThreshold([]) as Record<string, any>;
    expect(lactate.unavailableReason).toContain("missing, not zero");
    const zones = shapeHeartRateZones([]) as Record<string, any>;
    expect(zones.unavailableReason).toContain("missing, not zero");
    const weather = shapeActivityWeather({}) as Record<string, any>;
    expect(weather.unavailableReason).toContain("missing, not zero");
    const settings = shapeUserSettings({}) as Record<string, any>;
    expect(settings.unavailableReason).toContain("missing, not zero");
  });

  it("training status: heat is not duplicated or contradicted", () => {
    const wrap = (payload: unknown) => ({ successful: true, errorMessage: null, payload });
    // VO2 payload in an unrecognized shape, carrying heat: heat is
    // extracted once, not duplicated inside unrecognizedSections.vo2Max
    const shaped = shapeTrainingStatus({
      mostRecentVO2Max: wrap({
        someNewMetric: 3,
        heatAltitudeAcclimation: { calendarDate: "2026-12-11", heatAcclimationPercentage: 12 },
      }),
    }) as Record<string, any>;
    expect(shaped.heatAltitudeAcclimation.heatAcclimationPercentage).toBe(12);
    expect(shaped.unrecognizedSections.vo2Max).toEqual({ someNewMetric: 3 });
    expect(shaped.unavailableSections ?? []).not.toContainEqual(
      expect.objectContaining({ section: "heatAltitudeAcclimation" }),
    );

    // Heat envelope empty, but the VO2 payload's copy has the value:
    // present, and not also reported unavailable
    const contradicted = shapeTrainingStatus({
      mostRecentHeatAltitudeAcclimation: wrap({}),
      mostRecentVO2Max: wrap({
        generic: { calendarDate: "2026-12-11", vo2MaxPreciseValue: 46.5, vo2MaxValue: 47 },
        heatAltitudeAcclimation: { calendarDate: "2026-12-11", heatAcclimationPercentage: 9 },
      }),
    }) as Record<string, any>;
    expect(contradicted.heatAltitudeAcclimation.heatAcclimationPercentage).toBe(9);
    expect(contradicted.unavailableSections ?? []).not.toContainEqual(
      expect.objectContaining({ section: "heatAltitudeAcclimation" }),
    );
  });

  it("splits: a sentinel elapsedDuration alone does not drop a sane lap", () => {
    const shaped = shapeSplits({
      activityId: 1,
      lapDTOs: [
        { lapIndex: 1, distance: 1000, duration: 300, elapsedDuration: 4294967 },
        { lapIndex: 2, distance: 0, duration: 4294967, elapsedDuration: 4294967 },
        { lapIndex: 3, distance: 1000, elapsedDuration: 4294967 },
      ],
    }) as Record<string, any>;
    // Lap 1 kept with the sentinel field dropped; laps 2-3 impossible
    expect(shaped.lapDTOs).toEqual([{ lapIndex: 1, distance: 1000, duration: 300 }]);
    expect(shaped.droppedImpossibleLaps).toBe(2);
  });

  it("personal records: 0 value is null, string activityType only as a type key", () => {
    const [zero, bare, verbatim] = shapePersonalRecords([
      { typeId: 1, value: 0, activityType: { typeKey: "running" } },
      { typeId: 3, value: 1500, activityType: "running" },
      { typeId: 4, value: 3000, activityType: "https://example.com/secret-user" },
    ]) as Record<string, any>[];
    expect(zero.value).toBeNull();
    expect(bare.activityType).toEqual({ typeKey: "running" });
    expect(verbatim).not.toHaveProperty("activityType");
    expect(JSON.stringify(verbatim)).not.toContain("secret-user");
  });

  it("calendar: a non-list calendarItems is named, not an empty month", () => {
    for (const raw of [
      { month: 4, year: 2027 },
      { month: 4, year: 2027, calendarItems: "nope" },
      { month: 4, year: 2027, calendarItems: null },
    ]) {
      const shaped = shapeCalendar(raw, { year: 2027, month: 5 }) as Record<string, any>;
      expect(shaped.calendarItems).toEqual([]);
      expect(shaped.unavailableReason).toContain("not because the month is empty");
    }
    const empty = shapeCalendar(
      { month: 4, year: 2027, calendarItems: [] },
      { year: 2027, month: 5 },
    ) as Record<string, any>;
    expect(empty).not.toHaveProperty("unavailableReason");
  });

  it("activity details: splitSummaries HR rounded, nested GPS dropped", () => {
    const shaped = shapeActivityDetails({
      activityId: 1,
      splitSummaries: [
        {
          splitType: "RUN",
          averageHR: 140.4,
          startLatitude: 60.1,
          lengthDTOs: [{ averageHR: 141.6, latitude: 60.2, distance: 25 }],
        },
      ],
    }) as Record<string, any>;
    expect(shaped.splitSummaries[0].averageHR).toBe(140);
    expect(shaped.splitSummaries[0]).not.toHaveProperty("startLatitude");
    expect(shaped.splitSummaries[0].lengthDTOs[0]).toEqual({ averageHR: 142, distance: 25 });
  });

  it("training status: failed heat envelope plus empty VO2 heat fallback does not duplicate unavailableSections", () => {
    const shaped = shapeTrainingStatus({
      mostRecentHeatAltitudeAcclimation: {
        successful: false,
        statusCode: 500,
        errorMessage: "boom",
        payload: null,
      },
      mostRecentVO2Max: {
        successful: true,
        payload: {
          generic: { calendarDate: "2026-10-03", vo2MaxPreciseValue: 52.3, vo2MaxValue: 52 },
          heatAltitudeAcclimation: {},
        },
      },
    }) as Record<string, any>;
    expect(shaped.unavailableSections).toEqual([
      {
        section: "heatAltitudeAcclimation",
        reason: "Garmin reported this section unavailable",
        statusCode: 500,
      },
    ]);
  });
});

describe("shapeActivityTrack", () => {
  const descriptors = [
    { metricsIndex: 0, key: "directLatitude", unit: { key: "dd" } },
    { metricsIndex: 1, key: "directLongitude", unit: { key: "dd" } },
    { metricsIndex: 2, key: "sumDistance", unit: { key: "meter" } },
    { metricsIndex: 3, key: "sumElapsedDuration", unit: { key: "second" } },
    { metricsIndex: 4, key: "directTimestamp", unit: { key: "gmt" } },
  ];

  it("extracts compact 6-decimal tuples with summary metadata and even-index downsampling", () => {
    const raw = {
      activityId: 25578374863,
      metricDescriptors: descriptors,
      activityDetailMetrics: Array.from({ length: 100 }, (_, i) => ({
        metrics: [
          60.1865124 + i * 0.0001,
          24.9771234 + i * 0.0002,
          i * 69.08,
          i * 34.27,
          1700000000000 + i * 34270,
        ],
      })),
    };
    const track = shapeActivityTrack(raw, {
      activityId: 25578374863,
      maxPoints: 10,
      details: {
        activityName: "Helsinki Running",
        summaryDTO: {
          startTimeLocal: "2027-01-01T17:12:16.0",
          distance: 6839.4,
          duration: 3392.6,
        },
      },
    });
    expect(track.activityId).toBe(25578374863);
    expect(track.activityName).toBe("Helsinki Running");
    expect(track.startTimeLocal).toBe("2027-01-01T17:12:16.0");
    expect(track.distanceMeters).toBe(6839);
    expect(track.durationSeconds).toBe(3393);
    expect(track.pointCount).toBe(10);
    expect(track.sourcePointCount).toBe(100);
    expect(track.points).toHaveLength(10);
    // Preserves 6-decimal precision and exact first/last points
    expect(track.points[0]).toEqual([60.186512, 24.977123, 0, 0]);
    expect(track.points.at(-1)).toEqual([60.196412, 24.996923, 6839, 3393]);
  });

  it("drops null/(0,0) fixes, keeps Prime Meridian and Equator fixes, sorts and dedups timestamps", () => {
    const t0 = 1700000000000;
    const raw = {
      activityId: 42,
      metricDescriptors: [
        { metricsIndex: 0, key: "directLatitude" },
        { metricsIndex: 1, key: "directLongitude" },
        { metricsIndex: 2, key: "sumDistance" },
        { metricsIndex: 3, key: "directTimestamp" },
      ],
      activityDetailMetrics: [
        // Pre-GPS-lock at t=0 (sets firstTimestamp, then dropped)
        { metrics: [0, 0, 0, t0] },
        { metrics: [null, null, 20, t0 + 10_000] },
        // Out of order + duplicate timestamp (auto-lap)
        { metrics: [0, -78.467838, 120.4, t0 + 40_000] }, // Equator (lat === 0)
        { metrics: [51.477928, 0, 60.2, t0 + 25_000] }, // Prime Meridian (lon === 0)
        { metrics: [51.477928, 0, 60.2, t0 + 25_000] }, // duplicate timestamp
        { metrics: [51.478511, 0.001234, null, t0 + 55_000] }, // missing distance -> forward-filled
        { metrics: [95, 10, 150, t0 + 60_000] }, // out-of-range lat -> dropped
      ],
    };
    const track = shapeActivityTrack(raw, { activityId: 42, maxPoints: 400 });
    expect(track.pointCount).toBe(3);
    expect(track.sourcePointCount).toBe(3);
    expect(track.points).toEqual([
      [51.477928, 0, 60, 25],
      [0, -78.467838, 120, 40],
      [51.478511, 0.001234, 120, 55],
    ]);
    // Falls back to track end when details are absent
    expect(track.distanceMeters).toBe(120);
    expect(track.durationSeconds).toBe(55);
    expect(track).not.toHaveProperty("activityName");
    expect(track).not.toHaveProperty("startTimeLocal");
  });

  it("throws when there are no valid GPS coordinates (indoor/treadmill/204)", () => {
    expect(() => shapeActivityTrack(undefined, { activityId: 1, maxPoints: 400 })).toThrow(
      /No GPS track/,
    );
    expect(() =>
      shapeActivityTrack(
        {
          activityId: 1,
          metricDescriptors: [{ metricsIndex: 0, key: "directHeartRate" }],
          activityDetailMetrics: [{ metrics: [140] }],
        },
        { activityId: 1, maxPoints: 400 },
      ),
    ).toThrow(/No GPS track/);
    expect(() =>
      shapeActivityTrack(
        {
          activityId: 1,
          metricDescriptors: descriptors,
          activityDetailMetrics: [
            { metrics: [0, 0, 0, 0, 1700000000000] },
            { metrics: [null, null, 100, 30, 1700000030000] },
          ],
        },
        { activityId: 1, maxPoints: 400 },
      ),
    ).toThrow(/No GPS track/);
  });

  it("preserves summaryUnavailableReason when summary details degraded", () => {
    const track = shapeActivityTrack(
      {
        activityId: 7,
        metricDescriptors: descriptors,
        activityDetailMetrics: [
          { metrics: [60.186512, 24.977123, 0, 0, 1700000000000] },
          { metrics: [60.187204, 24.978451, 112.4, 41.2, 1700000041200] },
        ],
      },
      {
        activityId: 7,
        maxPoints: 400,
        summaryUnavailableReason: "Activity details unavailable (Garmin returned 500)",
      },
    );
    expect(track.summaryUnavailableReason).toContain("500");
    expect(track.distanceMeters).toBe(112);
    expect(track.durationSeconds).toBe(41);
  });
});
