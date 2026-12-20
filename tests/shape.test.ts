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
  shapeTrainingPlan,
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

describe("shapeTrainingPlan", () => {
  const task = (calendarDate: string, w: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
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
      { startDate: "2026-08-10", endDate: "2026-09-20", trainingPhase: "BASE", currentPhase: false },
      { startDate: "2026-09-21", endDate: "2026-10-25", trainingPhase: "BUILD", currentPhase: true },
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
      task("2026-10-03", { workoutName: "Strength", sportType: { sportTypeKey: "strength_training" } }, { workoutOrder: 2 }),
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
        { date: "2026-10-04", name: "Long Run", focus: "AEROBIC_BASE", minutes: 95, km: 16, long: true },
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
    const shaped = shapeTrainingPlan(adaptive, "2026-10-03", 7, "2026-10-02") as Record<string, unknown>;
    expect(shaped.progress).toEqual({ completed: 1, planned: 1 });
    // Without a today, the requested date is the cutoff
    expect((shapeTrainingPlan(adaptive, "2026-10-03", 7) as Record<string, unknown>).progress).toEqual({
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
      taskList: [...adaptive.taskList, { calendarDate: "2026-10-05", weekId: 9, taskWorkout: null, taskNote: "Race week tips" }],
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
    const week = (date: string) => (shapeTrainingPlan(plan, date, 1) as Record<string, unknown>).week;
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
    expect(shaped.calendarItems.map((i) => i.trainingPlanId)).toEqual([4000000001, undefined, undefined]);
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
