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

/**
 * Deny-list shaping: drop named noise, keep everything else. Allow-lists
 * silently lose fields for sports/watches the fixtures don't cover; a
 * deny-list degrades to "slightly bigger" when Garmin adds a field.
 */
function omit(obj: Rec, drop: Set<string>): Rec {
  const out: Rec = {};
  for (const [k, v] of Object.entries(obj)) {
    if (drop.has(k) || v === null || v === undefined) continue;
    out[k] = prune(v);
  }
  return out;
}

// ── Time zones ────────────────────────────────────────────────────────────
// Convention: shaped timestamps are local wall-clock ISO strings, and the
// payload carries `utcOffsetMinutes` so a reader can convert. Garmin's
// daily payloads pair startTimestampLocal with startTimestampGMT, which
// is the only place the user's offset appears.

function parseGarminTime(v: unknown): number | null {
  if (typeof v !== "string") return null;
  const t = Date.parse(v.endsWith("Z") ? v : `${v}Z`);
  return Number.isNaN(t) ? null : t;
}

/** UTC offset in minutes from a payload's local/GMT timestamp pair. */
function utcOffsetMinutes(raw: Rec): number | null {
  const local = parseGarminTime(raw.startTimestampLocal);
  const gmt = parseGarminTime(raw.startTimestampGMT);
  if (local === null || gmt === null) return null;
  return Math.round((local - gmt) / 60_000);
}

/** UTC offset at the end of the payload window, when Garmin pairs it. */
function endOffsetMinutes(raw: Rec): number | null {
  const local = parseGarminTime(raw.endTimestampLocal);
  const gmt = parseGarminTime(raw.endTimestampGMT);
  if (local === null || gmt === null) return null;
  return Math.round((local - gmt) / 60_000);
}

/**
 * True when the offset changes inside the window (a daylight-saving
 * transition day). One fixed offset would mislabel part of the day, so
 * shaped timestamps stay in UTC (explicit Z) on those days.
 */
function offsetChanges(raw: Rec): boolean {
  const start = utcOffsetMinutes(raw);
  const end = endOffsetMinutes(raw);
  return start !== null && end !== null && start !== end;
}

/** Epoch ms → local wall-clock ISO string at the given offset. */
function localIso(ts: number, offsetMinutes: number | null): string {
  return new Date(ts + (offsetMinutes ?? 0) * 60_000).toISOString().slice(0, 19);
}

// ── Activities ────────────────────────────────────────────────────────────

const ACTIVITY_DROP = new Set([
  // Owner/profile block and role list
  "ownerId",
  "ownerDisplayName",
  "ownerFullName",
  "ownerProfileImageUrlSmall",
  "ownerProfileImageUrlMedium",
  "ownerProfileImageUrlLarge",
  "userRoles",
  "privacy",
  "userPro",
  "activityUUID",
  // GPS endpoints (replay tools serve tracks)
  "startLatitude",
  "startLongitude",
  "endLatitude",
  "endLongitude",
  "hasPolyline",
  "hasImages",
  "hasVideo",
  "hasHeatMap",
  // Internal ids and flags
  "deviceId",
  "timeZoneId",
  "beginTimestamp",
  "sportTypeId",
  "manufacturer",
  "isAutoCalcCalories",
  "isParent",
  "isDecoDive",
  "isAtpActivity",
  "isManualActivity",
  "isElevationCorrected",
  "isPurposeful",
  // Duplicate boolean aliases of the is* fields
  "favorite",
  "purposeful",
  "pr",
  "parent",
  "decoDive",
  "manualActivity",
  "autoCalcCalories",
  "elevationCorrected",
  "atpActivity",
  "qualifyingDive",
  // Internal message codes repeating trainingEffectLabel + numeric TE
  "aerobicTrainingEffectMessage",
  "anaerobicTrainingEffectMessage",
  "minActivityLapDuration",
  "hasIntensityIntervals",
  "hasSplits",
]);

/**
 * One activity as a reader needs it: everything except the owner block,
 * GPS endpoints and internal flags. Deny-list, so cycling/swimming/
 * strength fields and running dynamics survive without being named here.
 */
export function shapeActivity(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out = omit(raw, ACTIVITY_DROP);
  // Empty dive-gas list on every non-dive activity
  if (
    isRec(out.summarizedDiveInfo) &&
    Array.isArray(out.summarizedDiveInfo.summarizedDiveGases) &&
    out.summarizedDiveInfo.summarizedDiveGases.length === 0
  )
    delete out.summarizedDiveInfo;
  // Run/walk/rest totals, without the per-split extremes that dominate
  // the shaped payload
  if (Array.isArray(out.splitSummaries)) {
    out.splitSummaries = out.splitSummaries.map((entry) =>
      isRec(entry)
        ? pick(entry, ["splitType", "noOfSplits", "distance", "duration", "averageSpeed"])
        : entry,
    );
  }
  const type = typeKey(raw.activityType);
  if (type) out.activityType = { typeKey: type };
  const event = typeKey(raw.eventType);
  if (event) out.eventType = { typeKey: event };
  return out;
}

export function shapeActivities(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map(shapeActivity) : prune(raw);
}

const LAP_DROP = new Set([
  "startLatitude",
  "startLongitude",
  "endLatitude",
  "endLongitude",
  "messageIndex",
  "connectIQMeasurement",
  "bmrCalories",
]);

/** Laps (and computed km splits); the timer-event list is dropped. */
export function shapeSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.lapDTOs))
    out.lapDTOs = raw.lapDTOs.map((lap) => (isRec(lap) ? omit(lap, LAP_DROP) : prune(lap)));
  if (Array.isArray(raw.kmSplits)) out.kmSplits = prune(raw.kmSplits);
  return out;
}

const TYPED_SPLIT_DROP = new Set([
  "startLatitude",
  "startLongitude",
  "endLatitude",
  "endLongitude",
  "messageIndex",
  "bmrCalories",
  "endTimeGMT",
]);

/** Run/walk/rest segments, without their GPS endpoints. */
export function shapeTypedSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.splits))
    out.splits = raw.splits.map((s) => (isRec(s) ? omit(s, TYPED_SPLIT_DROP) : prune(s)));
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

/**
 * [timestampMs, value] samples → hourly avg/min/max buckets, cut on local
 * hours (UTC buckets straddle local hours in half-hour zones) and labeled
 * with local wall-clock start times.
 */
function hourly(
  values: unknown,
  offsetMinutes: number | null,
  utc = false,
): { start: string; avg: number; min: number; max: number }[] {
  if (!Array.isArray(values)) return [];
  const shift = utc ? 0 : (offsetMinutes ?? 0) * 60_000;
  const buckets = new Map<number, number[]>();
  for (const entry of values) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const [ts, v] = entry as [unknown, unknown];
    if (typeof ts !== "number" || typeof v !== "number" || v < 0) continue;
    const hour = Math.floor((ts + shift) / 3_600_000) * 3_600_000 - shift;
    const list = buckets.get(hour) ?? [];
    list.push(v);
    buckets.set(hour, list);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, vs]) => ({
      start: utc ? new Date(hour).toISOString() : localIso(hour, offsetMinutes),
      avg: round3(vs.reduce((s, v) => s + v, 0) / vs.length),
      min: Math.min(...vs),
      max: Math.max(...vs),
    }));
}

/**
 * Sleep: stage totals, scores, the stage timeline and overnight
 * summaries. The per-minute movement/respiration/HR/stress/body-battery
 * epoch arrays (the bulk of the raw payload) are dropped; the chart
 * reads only `dailySleepDTO`. The DTO itself is deny-listed so fields
 * from newer watches (sleep need, skin temperature, …) survive.
 */
const SLEEP_DTO_DROP = new Set([
  "id",
  "userProfilePK",
  "sleepStartTimestampGMT",
  "sleepEndTimestampGMT",
  "sleepStartTimestampLocal",
  "sleepEndTimestampLocal",
  "autoSleepStartTimestampGMT",
  "autoSleepEndTimestampGMT",
  "sleepQualityTypePK",
  "sleepResultTypePK",
  "deviceRemCapable",
  "retro",
  "sleepFromDevice",
  "ageGroup",
  "sleepVersion",
  "sleepWindowConfirmed",
  "sleepWindowConfirmationType",
]);

const SLEEP_STAGES: Record<number, string> = { 0: "deep", 1: "light", 2: "rem", 3: "awake" };

export function shapeSleep(raw: unknown): unknown {
  if (!isRec(raw) || !isRec(raw.dailySleepDTO)) return prune(raw);
  const dtoRaw = raw.dailySleepDTO;
  const dto = omit(dtoRaw, SLEEP_DTO_DROP);
  // Local wall-clock start/end as ISO strings (Garmin sends them as
  // epoch ms in local time); the GMT duplicates give the offset
  let offset: number | null = null;
  for (const [from, to] of [
    ["sleepStartTimestampLocal", "sleepStartLocal"],
    ["sleepEndTimestampLocal", "sleepEndLocal"],
  ] as const) {
    const ts = dtoRaw[from];
    if (typeof ts === "number") dto[to] = new Date(ts).toISOString().slice(0, 19);
  }
  if (
    typeof dtoRaw.sleepStartTimestampLocal === "number" &&
    typeof dtoRaw.sleepStartTimestampGMT === "number"
  ) {
    offset = Math.round((dtoRaw.sleepStartTimestampLocal - dtoRaw.sleepStartTimestampGMT) / 60_000);
  }
  let endOffset: number | null = null;
  if (
    typeof dtoRaw.sleepEndTimestampLocal === "number" &&
    typeof dtoRaw.sleepEndTimestampGMT === "number"
  ) {
    endOffset = Math.round((dtoRaw.sleepEndTimestampLocal - dtoRaw.sleepEndTimestampGMT) / 60_000);
  }
  // A daylight-saving change during the night makes a single fixed
  // offset wrong for part of the timeline; keep those levels in UTC
  const offsetChanges = offset !== null && endOffset !== null && offset !== endOffset;
  const out: Rec = {
    dailySleepDTO: dto,
    ...pick(raw, [
      "avgOvernightHrv",
      "hrvStatus",
      "restingHeartRate",
      "bodyBatteryChange",
      "restlessMomentsCount",
    ]),
  };
  if (offset !== null) out.utcOffsetMinutes = offset;
  // Stage timeline: when deep/REM/awake happened, in local time
  if (Array.isArray(raw.sleepLevels) && raw.sleepLevels.length) {
    out.sleepLevels = raw.sleepLevels.filter(isRec).map((level) => {
      const start = parseGarminTime(level.startGMT);
      const end = parseGarminTime(level.endGMT);
      return {
        start:
          start !== null
            ? offsetChanges
              ? new Date(start).toISOString()
              : localIso(start, offset)
            : level.startGMT,
        end:
          end !== null
            ? offsetChanges
              ? new Date(end).toISOString()
              : localIso(end, offset)
            : level.endGMT,
        stage:
          typeof level.activityLevel === "number"
            ? (SLEEP_STAGES[level.activityLevel] ?? level.activityLevel)
            : level.activityLevel,
      };
    });
  }
  return out;
}

/** Heart rate: the day's summary plus hourly shape, not 2-minute samples. */
export function shapeHeartRates(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const offset = utcOffsetMinutes(raw);
  return {
    ...pick(raw, [
      "calendarDate",
      "restingHeartRate",
      "lastSevenDaysAvgRestingHeartRate",
      "minHeartRate",
      "maxHeartRate",
    ]),
    ...(offset !== null ? { utcOffsetMinutes: offset } : {}),
    hourly: hourly(raw.heartRateValues, offset, offsetChanges(raw)),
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
  const offset = utcOffsetMinutes(raw);
  const dst = offsetChanges(raw);
  const shift = dst ? 0 : (offset ?? 0) * 60_000;
  const bbHourly = new Map<number, number[]>();
  if (Array.isArray(raw.bodyBatteryValuesArray)) {
    for (const entry of raw.bodyBatteryValuesArray) {
      if (!Array.isArray(entry) || entry.length < 3) continue;
      const [ts, , level] = entry as [unknown, unknown, unknown];
      if (typeof ts !== "number" || typeof level !== "number") continue;
      const hour = Math.floor((ts + shift) / 3_600_000) * 3_600_000 - shift;
      const list = bbHourly.get(hour) ?? [];
      list.push(level);
      bbHourly.set(hour, list);
    }
  }
  return {
    ...pick(raw, ["calendarDate", "avgStressLevel", "maxStressLevel"]),
    ...(offset !== null ? { utcOffsetMinutes: offset } : {}),
    ...(dst ? { utcOffsetMinutesEnd: endOffsetMinutes(raw) } : {}),
    // Epoch ms, as the chart plots it; utcOffsetMinutes anchors it locally
    stressValuesArray,
    bodyBatteryHourly: [...bbHourly.entries()]
      .sort(([a], [b]) => a - b)
      .map(([ts, levels]) => ({
        start: dst ? new Date(ts).toISOString() : localIso(ts, offset),
        level: levels[levels.length - 1],
        min: Math.min(...levels),
        max: Math.max(...levels),
      })),
  };
}

/** Respiration: waking/sleep averages plus hourly shape, in local time. */
export function shapeRespiration(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const offset = utcOffsetMinutes(raw);
  const out = pick(raw, [
    "calendarDate",
    "avgWakingRespirationValue",
    "avgSleepRespirationValue",
    "lowestRespirationValue",
    "highestRespirationValue",
  ]);
  if (offset !== null) out.utcOffsetMinutes = offset;
  // Sleep window as local ISO strings, not local wall-clock disguised
  // as epoch ms
  for (const [from, to] of [
    ["sleepStartTimestampLocal", "sleepStartLocal"],
    ["sleepEndTimestampLocal", "sleepEndLocal"],
  ] as const) {
    const ts = parseGarminTime(raw[from]);
    if (ts !== null) out[to] = new Date(ts).toISOString().slice(0, 19);
  }
  // Garmin's own hourly averages when present, else bucket the samples
  if (
    Array.isArray(raw.respirationAveragesValuesArray) &&
    raw.respirationAveragesValuesArray.length
  ) {
    out.hourly = raw.respirationAveragesValuesArray
      .filter((e): e is unknown[] => Array.isArray(e) && e.length >= 4)
      .map(([ts, avg, high, low]) => ({
        start:
          typeof ts === "number"
            ? offsetChanges(raw)
              ? new Date(ts).toISOString()
              : localIso(ts, offset)
            : ts,
        avg: typeof avg === "number" ? round3(avg) : avg,
        min: low,
        max: high,
      }));
  } else {
    out.hourly = hourly(raw.respirationValuesArray, offset, offsetChanges(raw));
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
  let measured = false;
  const offset = utcOffsetMinutes(raw);
  const periods: { start: unknown; ascended: number; descended: number }[] = [];
  if (Array.isArray(raw.floorValuesArray)) {
    for (const entry of raw.floorValuesArray) {
      if (!Array.isArray(entry) || entry.length < 4) continue;
      const [start, , asc, desc] = entry as [unknown, unknown, unknown, unknown];
      if (typeof asc === "number" || typeof desc === "number") measured = true;
      const a = typeof asc === "number" ? asc : 0;
      const d = typeof desc === "number" ? desc : 0;
      ascended += a;
      descended += d;
      if (a > 0 || d > 0) {
        // Column 0 is startTimeGMT with no zone suffix; convert to the
        // local wall-clock convention the other shaped tools use
        const ts = parseGarminTime(start);
        periods.push({
          start:
            ts !== null
              ? offsetChanges(raw)
                ? new Date(ts).toISOString()
                : localIso(ts, offset)
              : start,
          ascended: a,
          descended: d,
        });
      }
    }
  }
  // Null-only readings are missing data, not measured inactivity
  if (!measured) return prune(raw);
  return {
    ...pick(raw, ["startTimestampLocal", "endTimestampLocal"]),
    ...(offset !== null ? { utcOffsetMinutes: offset } : {}),
    floorsAscended: ascended,
    floorsDescended: descended,
    periods,
  };
}

/** Body battery days: charged/drained and the sparse level readings. */
export function shapeBodyBattery(raw: unknown): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((day) => {
    if (!isRec(day)) return prune(day);
    const offset = utcOffsetMinutes(day);
    return {
      ...pick(day, [
        "date",
        "charged",
        "drained",
        "bodyBatteryValuesArray",
        // Local/GMT pairs anchor the epoch-ms readings, including on
        // daylight-saving transition days where the offset changes
        "startTimestampLocal",
        "startTimestampGMT",
        "endTimestampLocal",
        "endTimestampGMT",
      ]),
      ...(offset !== null ? { utcOffsetMinutes: offset } : {}),
      ...(offsetChanges(day) ? { utcOffsetMinutesEnd: endOffsetMinutes(day) } : {}),
    };
  });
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
    ? raw.calendarItems.map((item) => {
        if (!isRec(item)) return prune(item);
        const shaped = pick(item, CALENDAR_ITEM_KEYS);
        // A training plan's workout (Garmin sends 0 on every other item)
        if (typeof item.trainingPlanId === "number" && item.trainingPlanId > 0) {
          shaped.trainingPlanId = item.trainingPlanId;
        }
        // Calendar activity items report duration in milliseconds and
        // distance in centimeters; convert and rename so the units are
        // in the field names, not in a gotcha the model can't see
        if (item.itemType === "activity") {
          if (typeof shaped.duration === "number") {
            shaped.durationSeconds = round3(shaped.duration / 1000);
            delete shaped.duration;
          }
          if (typeof shaped.distance === "number") {
            shaped.distanceMeters = round3(shaped.distance / 100);
            delete shaped.distance;
          }
        }
        return shaped;
      })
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
      "ftpAutoDetected",
      "thresholdHeartRateAutoDetected",
    ]);
    // Age for max-HR/zone reasoning, without exposing the birth date
    const birth = raw.userData.birthDate;
    if (typeof birth === "string") {
      const born = new Date(`${birth}T00:00:00Z`);
      if (!Number.isNaN(born.getTime())) {
        const now = new Date();
        let age = now.getUTCFullYear() - born.getUTCFullYear();
        const beforeBirthday =
          now.getUTCMonth() < born.getUTCMonth() ||
          (now.getUTCMonth() === born.getUTCMonth() && now.getUTCDate() < born.getUTCDate());
        if (beforeBirthday) age -= 1;
        (out.userData as Rec).age = age;
      }
    }
    const firstDay = raw.userData.firstDayOfWeek;
    if (isRec(firstDay) && typeof firstDay.dayName === "string")
      (out.userData as Rec).firstDayOfWeek = firstDay.dayName;
  }
  if (isRec(raw.userSleep)) out.userSleep = pick(raw.userSleep, ["sleepTime", "wakeTime"]);
  // Weekday-specific sleep windows, when the user set them
  if (Array.isArray(raw.userSleepWindows) && raw.userSleepWindows.length)
    out.userSleepWindows = prune(raw.userSleepWindows);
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
/** Make/model strings Garmin fills in when the user picked none. */
const PLACEHOLDER_GEAR = /^(other|unknown.*)?$/i;

/**
 * Active gear whose lifetime stats are worth a request, most recently started
 * first (`limit` caps the requests one call makes).
 */
export function gearToMeasure(raw: unknown, limit: number): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (g): g is Rec =>
        isRec(g) && g.gearStatusName === "active" && typeof g.uuid === "string" && g.uuid !== "",
    )
    .sort((a, b) => String(b.dateBegin ?? "").localeCompare(String(a.dateBegin ?? "")))
    .slice(0, Math.max(0, limit))
    .map((g) => g.uuid as string);
}

/**
 * One compact line per gear item: name, kind, status, dates (days only) and,
 * when `stats` (by uuid, from getGearStats) has it, lifetime distance,
 * activity count and how much of the user's distance limit is used. Drops
 * IDs, image names and Garmin's "Other"/"Unknown Shoes" placeholders.
 */
export function shapeGear(raw: unknown, stats: ReadonlyMap<string, unknown> = new Map()): unknown {
  if (!Array.isArray(raw)) return prune(raw);
  return raw.map((g) => {
    if (!isRec(g)) return prune(g);
    const name = g.displayName ?? g.customMakeModel;
    const make = [g.gearMakeName, g.gearModelName]
      .filter((v) => typeof v === "string" && !PLACEHOLDER_GEAR.test(v.trim()))
      .join(" ");
    const model =
      typeof g.customMakeModel === "string" && g.customMakeModel !== name
        ? g.customMakeModel
        : make || undefined;
    const out: Rec = {
      name,
      model,
      type: g.gearTypeName,
      status: g.gearStatusName,
      since: typeof g.dateBegin === "string" ? g.dateBegin.slice(0, 10) : undefined,
      until: typeof g.dateEnd === "string" ? g.dateEnd.slice(0, 10) : undefined,
    };
    const s = typeof g.uuid === "string" ? stats.get(g.uuid) : undefined;
    const meters = isRec(s) && typeof s.totalDistance === "number" ? s.totalDistance : undefined;
    const max =
      typeof g.maximumMeters === "number" && g.maximumMeters > 0 ? g.maximumMeters : undefined;
    if (meters !== undefined) out.distanceKm = Math.round(meters / 100) / 10;
    if (isRec(s) && typeof s.totalActivities === "number") out.activities = s.totalActivities;
    if (max !== undefined) out.maxKm = Math.round(max / 100) / 10;
    if (meters !== undefined && max !== undefined)
      out.usedPercent = Math.round((meters / max) * 100);
    return pick(out, Object.keys(out));
  });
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

/** Days from `a` to `b` (YYYY-MM-DD), as whole calendar days. */
function daysBetween(a: string, b: string): number {
  const ms = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

const day = (v: unknown) => (typeof v === "string" && v.length >= 10 ? v.slice(0, 10) : undefined);
/**
 * The plan week `date` is in, from Garmin's `weekId` only: the task on that
 * day, else the tasks either side when they agree. Weeks don't follow one
 * rule (adaptive plans count 7-day blocks from the start, phased plans turn
 * on Mondays), so a day between two weeks, or past `weeks`, has no week.
 */
function weekOf(
  tasks: Rec[],
  taskDate: (t: Rec) => string | undefined,
  date: string,
  weeks: unknown,
) {
  let before: Rec | undefined;
  let after: Rec | undefined;
  let beforeDate = "";
  let afterDate = "";
  for (const t of tasks) {
    const d = taskDate(t);
    if (d === undefined || typeof t.weekId !== "number") continue;
    if (d <= date && d >= beforeDate) [before, beforeDate] = [t, d];
    if (d >= date && (afterDate === "" || d < afterDate)) [after, afterDate] = [t, d];
  }
  const week =
    beforeDate === date
      ? before!.weekId
      : before && after && before.weekId === after.weekId
        ? before.weekId
        : undefined;
  return typeof week === "number" && (typeof weeks !== "number" || week <= weeks)
    ? week
    : undefined;
}

/**
 * A phased plan's phase from its block lengths (`baseWeeks`, `buildWeeks`,
 * `peakWeeks`, in that order from week 1) when it has no dated phases. Unset
 * when the week or any block length is unknown, or the week is past them.
 */
function blockPhase(week: number | undefined, raw: Rec): string | undefined {
  const blocks: [string, unknown][] = [
    ["BASE", raw.baseWeeks],
    ["BUILD", raw.buildWeeks],
    ["PEAK", raw.peakWeeks],
  ];
  if (week === undefined || blocks.some(([, n]) => !Number.isInteger(n) || (n as number) < 0)) {
    return undefined;
  }
  let end = 0;
  for (const [phase, n] of blocks) {
    end += n as number;
    if (week <= end) return phase;
  }
  return undefined;
}

/** `obj` without null/undefined fields (and long floats rounded). */
const compact = (obj: Rec) => pick(obj, Object.keys(obj));
const key = (v: unknown, k: string) => (isRec(v) && typeof v[k] === "string" ? v[k] : undefined);

/**
 * A training plan (adaptive `fbt-adaptive/{id}` or `phased/{id}` detail) for
 * the model: what the plan is, where `date` falls in it (week, phase), how many
 * of its workouts before `date` are done (adaptive plans only report status),
 * the days Garmin lists tasks for (`tasksFrom`–`tasksTo`), and only the
 * workouts from `date` for `days` days. Progress stops at
 * `today` (default `date`): asking about next week mustn't count this week's
 * remaining workouts as missed. A plan holds 100–200
 * tasks with long descriptions; returning them all would cost far more context
 * than "what's on this week" needs.
 */
export function shapeTrainingPlan(
  raw: unknown,
  date: string,
  days: number,
  today: string = date,
): unknown {
  if (!isRec(raw)) return prune(raw);
  const sport = key(raw.trainingType, "typeKey");
  const start = day(raw.startDate);
  const end = day(raw.endDate);
  const phases = (
    Array.isArray(raw.adaptivePlanPhases) ? raw.adaptivePlanPhases : raw.planPhases
  ) as unknown[] | null | undefined;
  const phaseList = Array.isArray(phases)
    ? phases.filter(isRec).map((p) => ({
        phase: p.trainingPhase,
        startDate: day(p.startDate),
        endDate: day(p.endDate),
      }))
    : undefined;
  const current = phaseList?.find(
    (p) => p.startDate && p.endDate && p.startDate <= date && date <= p.endDate,
  );
  const weekTypes = isRec(raw.weekTypes) ? raw.weekTypes : undefined;

  const tasks = (Array.isArray(raw.taskList) ? raw.taskList : []).filter(isRec);
  const taskDate = (t: Rec) =>
    day(t.calendarDate) ?? day(isRec(t.taskWorkout) ? t.taskWorkout.scheduledDate : undefined);
  const week = weekOf(tasks, taskDate, date, raw.durationInWeeks);
  const isRest = (t: Rec) => isRec(t.taskWorkout) && t.taskWorkout.restDay === true;
  const statusOf = (t: Rec) =>
    isRec(t.taskWorkout) && typeof t.taskWorkout.adaptiveCoachingWorkoutStatus === "string"
      ? t.taskWorkout.adaptiveCoachingWorkoutStatus
      : undefined;

  const cutoff = today < date ? today : date;
  const before = tasks.filter((t) => {
    const d = taskDate(t);
    return d !== undefined && !isRest(t) && d < cutoff;
  });
  // Optional workouts left undone don't put the runner behind
  const required = (t: Rec) =>
    !isRec(t.taskWorkout) ||
    t.taskWorkout.priorityType === undefined ||
    t.taskWorkout.priorityType === null ||
    t.taskWorkout.priorityType === "REQUIRED";
  const withStatus = before.filter((t) => statusOf(t) !== undefined && required(t));
  const progress = withStatus.length
    ? {
        completed: withStatus.filter((t) => statusOf(t) === "COMPLETE").length,
        planned: withStatus.length,
      }
    : undefined;

  // Garmin may list only part of an adaptive plan: say which days it covers,
  // so an empty week past them isn't read as "nothing planned"
  const dated = tasks
    .map(taskDate)
    .filter((d): d is string => d !== undefined)
    .sort();
  const workouts = tasks
    .filter((t) => {
      const d = taskDate(t);
      // A task without a workout is a note, not something to do
      return (
        d !== undefined &&
        isRec(t.taskWorkout) &&
        daysBetween(date, d) >= 0 &&
        daysBetween(date, d) < days
      );
    })
    .sort(
      (a, b) =>
        (taskDate(a) ?? "").localeCompare(taskDate(b) ?? "") ||
        Number(a.workoutOrder ?? 0) - Number(b.workoutOrder ?? 0),
    )
    .map((t) => {
      const w = isRec(t.taskWorkout) ? t.taskWorkout : {};
      if (w.restDay === true) return { date: taskDate(t), rest: true };
      const wSport = key(w.sportType, "sportTypeKey");
      const secs =
        typeof w.estimatedDurationInSecs === "number" ? w.estimatedDurationInSecs : undefined;
      const meters =
        typeof w.estimatedDistanceInMeters === "number" ? w.estimatedDistanceInMeters : undefined;
      const status = statusOf(t);
      return compact({
        date: taskDate(t),
        name: w.workoutName,
        sport: wSport && wSport.toLowerCase() !== sport?.toLowerCase() ? wSport : undefined,
        focus: w.trainingEffectLabel,
        minutes: secs !== undefined ? Math.round(secs / 60) : undefined,
        km: meters !== undefined ? Math.round(meters / 100) / 10 : undefined,
        key: t.keyWorkout === true ? true : undefined,
        long: t.longWkt === true ? true : undefined,
        optional: w.priorityType && w.priorityType !== "REQUIRED" ? w.priorityType : undefined,
        status: status && status !== "NOT_COMPLETE" ? status : undefined,
        // Due before today and not done (a looked-back window, or today's plan)
        missed: status === "NOT_COMPLETE" && required(t) && taskDate(t)! < today ? true : undefined,
        workoutId: w.workoutId,
      });
    });

  return compact({
    id: raw.trainingPlanId,
    name: raw.name,
    adaptive: raw.trainingPlanCategory === "FBT_ADAPTIVE" ? true : undefined,
    sport,
    goal: key(raw.trainingSubType, "subTypeKey"),
    level: key(raw.trainingLevel, "levelKey"),
    status: key(raw.trainingStatus, "statusKey"),
    startDate: start,
    endDate: end,
    weeks: raw.durationInWeeks,
    week,
    avgWeeklyWorkouts: raw.avgWeeklyWorkouts,
    phase: current?.phase ?? blockPhase(week, raw),
    phases: phaseList?.length ? phaseList : undefined,
    baseWeeks: raw.baseWeeks,
    buildWeeks: raw.buildWeeks,
    peakWeeks: raw.peakWeeks,
    recoveryWeeks: Array.isArray(weekTypes?.RECOVERY) ? weekTypes.RECOVERY : undefined,
    tasksFrom: dated[0],
    tasksTo: dated.at(-1),
    progress,
    workouts,
  });
}
