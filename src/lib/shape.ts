/**
 * Shaping Garmin payloads for the model (and the app charts, which read the
 * same tool results). Garmin's raw responses carry profile IDs, avatar URLs,
 * role lists, capability catalogs, descriptor tables and per-minute epoch
 * arrays — none of which help an LLM answer, and all of which cost context
 * on every call. Each shaper keeps the fields a reader (human, model or
 * chart) actually uses, summarizes dense series at a resolution that still
 * shows the shape of the day, and drops the rest.
 *
 * Shapers are defensive: unexpected shapes pass through `prune`d rather
 * than throwing, so a Garmin field rename degrades to "more data", not an
 * error.
 */

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);

/** Round to 3 decimals: 5981.35986328125 m is 5981.36 m to any reader. */
function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/**
 * Drop null/undefined fields recursively and round long floats. Empty
 * arrays/objects stay: "none" is information the caller may check for.
 */
export function prune(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(prune);
  if (isRec(value)) {
    const out: Rec = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) continue;
      out[k] = prune(v);
    }
    return out;
  }
  if (typeof value === "number" && !Number.isInteger(value)) return round3(value);
  return value;
}

function pick(obj: Rec, keys: string[]): Rec {
  const out: Rec = {};
  for (const k of keys) if (obj[k] !== undefined && obj[k] !== null) out[k] = prune(obj[k]);
  return out;
}

const typeKey = (v: unknown): string | undefined =>
  isRec(v) && typeof v.typeKey === "string" ? v.typeKey : undefined;

// ── Activities ────────────────────────────────────────────────────────────

const ACTIVITY_KEYS = [
  "activityId",
  "activityName",
  "startTimeLocal",
  "locationName",
  "distance",
  "duration",
  "elapsedDuration",
  "movingDuration",
  "elevationGain",
  "elevationLoss",
  "averageSpeed",
  "maxSpeed",
  "avgGradeAdjustedSpeed",
  "calories",
  "averageHR",
  "maxHR",
  "averageRunningCadenceInStepsPerMinute",
  "maxRunningCadenceInStepsPerMinute",
  "steps",
  "avgPower",
  "maxPower",
  "normPower",
  "avgStrideLength",
  "vO2MaxValue",
  "aerobicTrainingEffect",
  "anaerobicTrainingEffect",
  "trainingEffectLabel",
  "activityTrainingLoad",
  "lapCount",
  "isPR",
  "isFavorite",
  "fastestSplit_1000",
  "fastestSplit_1609",
  "fastestSplit_5000",
  "hrTimeInZone_1",
  "hrTimeInZone_2",
  "hrTimeInZone_3",
  "hrTimeInZone_4",
  "hrTimeInZone_5",
  "powerTimeInZone_1",
  "powerTimeInZone_2",
  "powerTimeInZone_3",
  "powerTimeInZone_4",
  "powerTimeInZone_5",
  "moderateIntensityMinutes",
  "vigorousIntensityMinutes",
];

/**
 * One activity as a reader needs it. Drops the owner block (name, avatar
 * URLs, 39 role strings), GPS start/end points, device/privacy flags and
 * the duplicated boolean aliases Garmin sends alongside the `is*` fields.
 */
export function shapeActivity(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = pick(raw, ACTIVITY_KEYS);
  const type = typeKey(raw.activityType);
  if (type) out.activityType = { typeKey: type };
  const event = typeKey(raw.eventType);
  if (event) out.eventType = { typeKey: event };
  return out;
}

export function shapeActivities(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map(shapeActivity) : prune(raw);
}

const LAP_KEYS = [
  "lapIndex",
  "intensityType",
  "startTimeGMT",
  "distance",
  "duration",
  "movingDuration",
  "elapsedDuration",
  "elevationGain",
  "elevationLoss",
  "averageSpeed",
  "averageMovingSpeed",
  "maxSpeed",
  "avgGradeAdjustedSpeed",
  "calories",
  "averageHR",
  "maxHR",
  "averageRunCadence",
  "maxRunCadence",
  "averagePower",
  "maxPower",
  "normalizedPower",
  "strideLength",
];

/** Laps (and computed km splits); the timer-event list is dropped. */
export function shapeSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.lapDTOs))
    out.lapDTOs = raw.lapDTOs.map((lap) => (isRec(lap) ? pick(lap, LAP_KEYS) : prune(lap)));
  if (Array.isArray(raw.kmSplits)) out.kmSplits = prune(raw.kmSplits);
  return out;
}

const TYPED_SPLIT_KEYS = [
  "type",
  "startTimeLocal",
  "distance",
  "duration",
  "movingDuration",
  "elapsedDuration",
  "elevationGain",
  "elevationLoss",
  "averageSpeed",
  "averageMovingSpeed",
  "maxSpeed",
  "calories",
  "averageHR",
  "maxHR",
  "averageRunCadence",
  "maxRunCadence",
  "averagePower",
  "maxPower",
  "normalizedPower",
  "strideLength",
];

/** Run/walk/rest segments, without their GPS endpoints. */
export function shapeTypedSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.splits))
    out.splits = raw.splits.map((s) => (isRec(s) ? pick(s, TYPED_SPLIT_KEYS) : prune(s)));
  return out;
}

/**
 * Activity details: the summary numbers, not the upload metadata, the
 * owner's profile block or the access-control DTO.
 */
export function shapeActivityDetails(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = pick(raw, ["activityId", "activityName", "locationName", "isMultiSportParent"]);
  const type = typeKey(raw.activityTypeDTO);
  if (type) out.activityTypeDTO = { typeKey: type };
  const event = typeKey(raw.eventTypeDTO);
  if (event) out.eventTypeDTO = { typeKey: event };
  if (isRec(raw.summaryDTO)) {
    const summary = { ...raw.summaryDTO };
    delete summary.startLatitude;
    delete summary.startLongitude;
    delete summary.endLatitude;
    delete summary.endLongitude;
    out.summaryDTO = prune(summary);
  }
  if (Array.isArray(raw.splitSummaries)) out.splitSummaries = prune(raw.splitSummaries);
  if (isRec(raw.metadataDTO)) {
    out.metadataDTO = pick(raw.metadataDTO, [
      "lapCount",
      "hasPolyline",
      "hasChartData",
      "hasHrTimeInZones",
      "hasPowerTimeInZones",
      "associatedWorkoutId",
      "personalRecord",
      "manualActivity",
      "favorite",
      "manufacturer",
    ]);
  }
  return out;
}

/**
 * Activity time series as columns + rows. The raw form repeats a 19-entry
 * descriptor table (with unit IDs) and a GPS polyline, and pads every row
 * with nulls for metrics the activity doesn't have. Columns that are null
 * throughout, and the GPS coordinates (the replay tools serve those), are
 * dropped; units are named once.
 */
export function shapeChartData(raw: unknown): unknown {
  if (
    !isRec(raw) ||
    !Array.isArray(raw.metricDescriptors) ||
    !Array.isArray(raw.activityDetailMetrics)
  )
    return prune(raw);
  const descriptors = raw.metricDescriptors.filter(isRec);
  const rows = raw.activityDetailMetrics
    .map((r) => (isRec(r) && Array.isArray(r.metrics) ? r.metrics : null))
    .filter((r): r is unknown[] => r !== null);
  const keep = descriptors.filter((d) => {
    const key = d.key as string;
    if (key === "directLatitude" || key === "directLongitude") return false;
    const idx = d.metricsIndex as number;
    return rows.some((r) => r[idx] !== null && r[idx] !== undefined);
  });
  const units: Rec = {};
  for (const d of keep) {
    const unit = isRec(d.unit) ? (d.unit.key as string) : undefined;
    if (unit) units[d.key as string] = unit;
  }
  return {
    activityId: raw.activityId,
    metrics: keep.map((d) => d.key),
    units,
    samples: rows.map((r) =>
      keep.map((d) => {
        const v = r[d.metricsIndex as number];
        return typeof v === "number" && !Number.isInteger(v) ? round3(v) : (v ?? null);
      }),
    ),
  };
}

// ── Daily wellness series ─────────────────────────────────────────────────

/** [timestampMs, value] samples → hourly avg/min/max buckets. */
function hourly(values: unknown): { start: string; avg: number; min: number; max: number }[] {
  if (!Array.isArray(values)) return [];
  const buckets = new Map<number, number[]>();
  for (const entry of values) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [ts, v] = entry as [unknown, unknown];
    if (typeof ts !== "number" || typeof v !== "number" || v < 0) continue;
    const hour = Math.floor(ts / 3_600_000) * 3_600_000;
    const list = buckets.get(hour) ?? [];
    list.push(v);
    buckets.set(hour, list);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, vs]) => ({
      start: new Date(hour).toISOString(),
      avg: round3(vs.reduce((s, v) => s + v, 0) / vs.length),
      min: Math.min(...vs),
      max: Math.max(...vs),
    }));
}

/**
 * Sleep: stage totals, scores and overnight summaries. The per-minute
 * movement/respiration/HR/stress/body-battery epoch arrays (the bulk of
 * the raw payload) and the stage-segment timeline are dropped; the chart
 * reads only `dailySleepDTO`.
 */
export function shapeSleep(raw: unknown): unknown {
  if (!isRec(raw) || !isRec(raw.dailySleepDTO)) return prune(raw);
  const dto = pick(raw.dailySleepDTO, [
    "calendarDate",
    "sleepTimeSeconds",
    "napTimeSeconds",
    "deepSleepSeconds",
    "lightSleepSeconds",
    "remSleepSeconds",
    "awakeSleepSeconds",
    "unmeasurableSleepSeconds",
    "awakeCount",
    "averageRespirationValue",
    "lowestRespirationValue",
    "highestRespirationValue",
    "avgSleepStress",
    "sleepScoreFeedback",
    "sleepScoreInsight",
    "sleepScores",
  ]);
  // Local wall-clock start/end as ISO strings (Garmin sends them as
  // epoch ms in local time); the GMT duplicates and profile ID go.
  for (const [from, to] of [
    ["sleepStartTimestampLocal", "sleepStartLocal"],
    ["sleepEndTimestampLocal", "sleepEndLocal"],
  ] as const) {
    const ts = raw.dailySleepDTO[from];
    if (typeof ts === "number") dto[to] = new Date(ts).toISOString().slice(0, 19);
  }
  return {
    dailySleepDTO: dto,
    ...pick(raw, [
      "avgOvernightHrv",
      "hrvStatus",
      "restingHeartRate",
      "bodyBatteryChange",
      "restlessMomentsCount",
    ]),
  };
}

/** Heart rate: the day's summary plus hourly shape, not 2-minute samples. */
export function shapeHeartRates(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  return {
    ...pick(raw, [
      "calendarDate",
      "restingHeartRate",
      "lastSevenDaysAvgRestingHeartRate",
      "minHeartRate",
      "maxHeartRate",
    ]),
    hourly: hourly(raw.heartRateValues),
  };
}

/**
 * Stress: summary plus the intraday series at 15-minute resolution (the
 * chart plots it; 3-minute samples are 287 points of noise to a reader),
 * and body battery as hourly levels instead of a second 287-point series.
 */
export function shapeStress(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const buckets = new Map<number, number[]>();
  if (Array.isArray(raw.stressValuesArray)) {
    for (const entry of raw.stressValuesArray) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [ts, v] = entry as [unknown, unknown];
      // Negative levels are rest/sleep markers, not measurements
      if (typeof ts !== "number" || typeof v !== "number" || v < 0) continue;
      const bucket = Math.floor(ts / 900_000) * 900_000;
      const list = buckets.get(bucket) ?? [];
      list.push(v);
      buckets.set(bucket, list);
    }
  }
  const stressValuesArray = [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([ts, vs]) => [ts, Math.round(vs.reduce((s, v) => s + v, 0) / vs.length)]);
  const bbHourly = new Map<number, number>();
  if (Array.isArray(raw.bodyBatteryValuesArray)) {
    for (const entry of raw.bodyBatteryValuesArray) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const [ts, , level] = entry as [unknown, unknown, unknown];
      if (typeof ts !== "number" || typeof level !== "number") continue;
      bbHourly.set(Math.floor(ts / 3_600_000) * 3_600_000, level);
    }
  }
  return {
    ...pick(raw, ["calendarDate", "avgStressLevel", "maxStressLevel"]),
    stressValuesArray,
    bodyBatteryHourly: [...bbHourly.entries()]
      .sort(([a], [b]) => a - b)
      .map(([ts, level]) => ({ start: new Date(ts).toISOString(), level })),
  };
}

/** Respiration: waking/sleep averages plus hourly shape. */
export function shapeRespiration(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = pick(raw, [
    "calendarDate",
    "avgWakingRespirationValue",
    "avgSleepRespirationValue",
    "lowestRespirationValue",
    "highestRespirationValue",
    "sleepStartTimestampLocal",
    "sleepEndTimestampLocal",
  ]);
  // Garmin's own hourly averages when present, else bucket the samples
  if (
    Array.isArray(raw.respirationAveragesValuesArray) &&
    raw.respirationAveragesValuesArray.length
  ) {
    out.hourly = raw.respirationAveragesValuesArray
      .filter((e): e is unknown[] => Array.isArray(e) && e.length >= 4)
      .map(([ts, avg, high, low]) => ({
        start: typeof ts === "number" ? new Date(ts).toISOString() : ts,
        avg: typeof avg === "number" ? round3(avg) : avg,
        min: low,
        max: high,
      }));
  } else {
    out.hourly = hourly(raw.respirationValuesArray);
  }
  return out;
}

/** Floors: totals and the periods that actually had floors. */
export function shapeFloors(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  // No readings is not zero floors: pass the raw shape through so the
  // absence stays distinguishable from a day with no climbing
  if (!Array.isArray(raw.floorValuesArray) || raw.floorValuesArray.length === 0) return prune(raw);
  let ascended = 0;
  let descended = 0;
  const periods: { startTimeGMT: unknown; ascended: number; descended: number }[] = [];
  if (Array.isArray(raw.floorValuesArray)) {
    for (const entry of raw.floorValuesArray) {
      if (!Array.isArray(entry) || entry.length < 4) continue;
      const [start, , asc, desc] = entry as [unknown, unknown, unknown, unknown];
      const a = typeof asc === "number" ? asc : 0;
      const d = typeof desc === "number" ? desc : 0;
      ascended += a;
      descended += d;
      if (a > 0 || d > 0) {
        // Column 0 is startTimeGMT but Garmin's strings carry no zone
        // suffix; make the UTC explicit so nobody reads it as local time
        const startTimeGMT =
          typeof start === "string" && !/(Z|[+-]\d{2}:?\d{2})$/.test(start) ? `${start}Z` : start;
        periods.push({ startTimeGMT, ascended: a, descended: d });
      }
    }
  }
  return {
    ...pick(raw, ["startTimestampLocal", "endTimestampLocal"]),
    floorsAscended: ascended,
    floorsDescended: descended,
    periods,
  };
}

/** Body battery days: charged/drained and the sparse level readings. */
export function shapeBodyBattery(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((day) =>
    isRec(day) ? pick(day, ["date", "charged", "drained", "bodyBatteryValuesArray"]) : prune(day),
  );
}

/** HRV summaries without the profile ID. */
export function shapeHrv(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  return { hrvSummaries: prune(raw.hrvSummaries ?? []) };
}

/** VO2 max entries flattened to the numbers that change. */
export function shapeVo2Max(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((entry) => {
    if (!isRec(entry)) return prune(entry);
    const out: Rec = {};
    for (const sport of ["generic", "cycling"] as const) {
      const v = entry[sport];
      if (isRec(v)) {
        out[sport] = pick(v, [
          "calendarDate",
          "vo2MaxValue",
          "vo2MaxPreciseValue",
          "fitnessAge",
          "sport",
        ]);
      }
    }
    const heat = entry.heatAltitudeAcclimation;
    if (isRec(heat)) {
      out.heatAltitudeAcclimation = pick(heat, [
        "calendarDate",
        "heatAcclimationPercentage",
        "heatTrend",
        "altitudeAcclimation",
        "acclimationPercentage",
      ]);
    }
    return out;
  });
}

// ── Catalogs, devices, calendar, profile-ish ─────────────────────────────

/** Activity types as id/key/parent; the capability flags go. */
export function shapeActivityTypes(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((t) => (isRec(t) ? pick(t, ["typeId", "typeKey", "parentTypeId"]) : prune(t)));
}

const DEVICE_KEYS = [
  "deviceId",
  "productDisplayName",
  "displayName",
  "deviceTypeSimpleName",
  "primary",
  "primaryActivityTrackerIndicator",
  "deviceStatus",
  "currentFirmwareVersion",
  "deviceCategories",
  "hasOpticalHeartRate",
  "supportedHrZones",
  "registeredDate",
];

/**
 * A device as a reader needs it. The raw object has 322 keys, a 269-entry
 * capability list and ~90 `*Capable: true` flags; serial numbers and
 * registration IDs are identifiers, not information.
 */
export function shapeDevice(raw: unknown): unknown {
  return isRec(raw) ? pick(raw, DEVICE_KEYS) : prune(raw);
}

export function shapeDevices(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map(shapeDevice) : prune(raw);
}

/**
 * Primary-training-device: the registered devices shaped as above, plus
 * the wrapper metadata that says which device is primary (deviceId,
 * weights, counts). The wrappers are not devices themselves.
 */
export function shapePrimaryDevice(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k === "RegisteredDevices" && Array.isArray(v)) {
      out[k] = v.map(shapeDevice);
    } else if (isRec(v) && Array.isArray(v.deviceWeights)) {
      out[k] = {
        ...pick(v, ["wearableDeviceCount", "primaryTrainingDeviceCount"]),
        deviceWeights: v.deviceWeights.map((w) =>
          isRec(w)
            ? pick(w, ["displayName", "deviceId", "weight", "primaryWearableDevice"])
            : prune(w),
        ),
      };
    } else {
      out[k] = prune(v);
    }
  }
  return out;
}

const CALENDAR_ITEM_KEYS = [
  "id",
  "itemType",
  "title",
  "date",
  "sportTypeKey",
  "workoutId",
  "activityTypeId",
  "duration",
  "elapsedDuration",
  "distance",
  "calories",
  "averageHR",
  "maxSpeed",
  "totalAscent",
  "lapCount",
  "startTimestampLocal",
  "isRace",
  // Race entries carry their start time and target here, not in
  // duration/distance
  "eventTimeLocal",
  "completionTarget",
  "courseName",
  "location",
];

/** A month of calendar items without the 50-odd null dive/badge fields. */
export function shapeCalendar(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = pick(raw, ["month", "year"]);
  out.calendarItems = Array.isArray(raw.calendarItems)
    ? raw.calendarItems.map((item) => (isRec(item) ? pick(item, CALENDAR_ITEM_KEYS) : prune(item)))
    : [];
  return out;
}

/**
 * User settings a coach needs: body, units, thresholds, sleep schedule.
 * Exact birth date, weather location and the golf/dive/rowing blocks go.
 */
export function shapeUserSettings(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = {};
  if (isRec(raw.userData)) {
    out.userData = pick(raw.userData, [
      "gender",
      "weight",
      "height",
      "measurementSystem",
      "handedness",
      "vo2MaxRunning",
      "vo2MaxCycling",
      "lactateThresholdHeartRate",
      "lactateThresholdSpeed",
      "intensityMinutesCalcMethod",
      "moderateIntensityMinutesHrZone",
      "vigorousIntensityMinutesHrZone",
      "availableTrainingDays",
      "preferredLongTrainingDays",
    ]);
    const firstDay = raw.userData.firstDayOfWeek;
    if (isRec(firstDay) && typeof firstDay.dayName === "string")
      (out.userData as Rec).firstDayOfWeek = firstDay.dayName;
  }
  if (isRec(raw.userSleep)) out.userSleep = pick(raw.userSleep, ["sleepTime", "wakeTime"]);
  return out;
}

/** Personal records without the duplicated formatted timestamps. */
export function shapePersonalRecords(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((r) =>
    isRec(r)
      ? pick(r, [
          "typeId",
          "status",
          "activityId",
          "activityName",
          "activityType",
          "activityStartDateTimeLocalFormatted",
          // Records with no activity (activityId 0) carry only this date
          "prStartTimeLocalFormatted",
          "value",
          "prTypeLabelKey",
        ])
      : prune(r),
  );
}

/** Gear without UUIDs, profile IDs and image names. */
export function shapeGear(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((g) =>
    isRec(g)
      ? pick(g, [
          "gearPk",
          "displayName",
          "customMakeModel",
          "gearMakeName",
          "gearModelName",
          "gearTypeName",
          "gearStatusName",
          "dateBegin",
          "dateEnd",
          "maximumMeters",
        ])
      : prune(g),
  );
}

/** Daily summary totals without profile/uuid/rule internals. */
export function shapeDailySummary(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = { ...raw };
  for (const k of [
    "userProfileId",
    "userDailySummaryId",
    "uuid",
    "rule",
    "wellnessStartTimeGmt",
    "wellnessEndTimeGmt",
  ])
    delete out[k];
  return prune(out);
}
