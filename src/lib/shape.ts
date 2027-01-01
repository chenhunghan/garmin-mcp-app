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

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Heart rates are whole bpm everywhere else; Garmin sometimes sends 124.571. */
function roundHeartRates(obj: Rec): Rec {
  for (const k of ["averageHR", "maxHR"]) {
    const v = num(obj[k]);
    if (v !== null) obj[k] = Math.round(v);
  }
  return obj;
}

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
  return roundHeartRates(out);
}

export function shapeActivities(raw: unknown): unknown {
  return Array.isArray(raw) ? raw.map(shapeActivity) : prune(raw);
}

/** GPS endpoint/coordinate keys, under the spellings Garmin uses. */
const GPS_DROP_KEYS = [
  "startLatitude",
  "startLongitude",
  "endLatitude",
  "endLongitude",
  "latitude",
  "longitude",
  "lat",
  "lon",
  "lng",
  "latitudeDeg",
  "longitudeDeg",
  "startLat",
  "startLon",
  "startLng",
  "endLat",
  "endLon",
  "endLng",
  "coords",
  "coordinates",
];

const LAP_DROP = new Set([...GPS_DROP_KEYS, "messageIndex", "connectIQMeasurement", "bmrCalories"]);

/**
 * A lap Garmin cannot have recorded: the uint32-max sentinel duration
 * (4,294,967 s, seen with zero distance), a negative duration, or a
 * zero-distance lap lasting over a day. Such laps poison every average a
 * reader computes, so they are dropped and counted, not silently kept.
 * A sentinel `elapsedDuration` alone does not condemn the lap when its
 * duration and distance are sane — the sentinel field is dropped
 * instead (`cleanLap`), keeping a lap Garmin did record.
 */
function impossibleLap(lap: Rec): boolean {
  const duration = num(lap.duration);
  const elapsed = num(lap.elapsedDuration);
  if (duration !== null && (duration < 0 || duration >= 4_000_000)) return true;
  const distance = num(lap.distance);
  if (elapsed !== null && elapsed >= 4_000_000) {
    const saneDuration = duration !== null && duration >= 0 && duration < 4_000_000;
    const saneDistance = distance === null || distance > 0;
    if (!saneDuration || !saneDistance) return true;
  }
  return distance === 0 && duration !== null && duration > 86_400;
}

/** A kept lap without GPS endpoints or a sentinel/negative elapsed time. */
function cleanLap(lap: Rec, drop: Set<string>): Rec {
  const out = roundHeartRates(omit(lap, drop));
  const elapsed = num(out.elapsedDuration);
  if (elapsed !== null && (elapsed < 0 || elapsed >= 4_000_000)) delete out.elapsedDuration;
  return out;
}

/**
 * Laps (and computed km splits); the timer-event list is dropped.
 * `lapDTOs` are the laps the watch recorded (workout steps included when
 * the activity followed a workout); `kmSplits`, when present, are per-km
 * splits computed server-side for single-lap activities.
 */
export function shapeSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.lapDTOs)) {
    const laps = raw.lapDTOs.filter(isRec);
    const kept = laps.filter((lap) => !impossibleLap(lap));
    out.lapDTOs = kept.map((lap) => cleanLap(lap, LAP_DROP));
    const dropped = laps.length - kept.length;
    if (dropped > 0) out.droppedImpossibleLaps = dropped;
    const nonRecord = raw.lapDTOs.length - laps.length;
    if (nonRecord > 0) out.droppedNonRecordLaps = nonRecord;
  }
  if (Array.isArray(raw.kmSplits)) {
    const splits = raw.kmSplits.filter(isRec);
    const kept = splits.filter((s) => !impossibleLap(s));
    out.kmSplits = kept.map((s) => cleanLap(s, LAP_DROP));
    if (splits.length > kept.length) out.droppedImpossibleKmSplits = splits.length - kept.length;
    const nonRecord = raw.kmSplits.length - splits.length;
    if (nonRecord > 0) out.droppedNonRecordKmSplits = nonRecord;
  }
  // The caller computed kmSplits from chart data; when that secondary
  // fetch degraded, its reason rides along instead of kmSplits silently
  // being absent
  if (typeof raw.kmSplitsUnavailable === "string" && raw.kmSplitsUnavailable)
    out.kmSplitsUnavailable = raw.kmSplitsUnavailable;
  return out;
}

const TYPED_SPLIT_DROP = new Set([...GPS_DROP_KEYS, "messageIndex", "bmrCalories", "endTimeGMT"]);

/** Run/walk/rest segments, without their GPS endpoints. */
export function shapeTypedSplits(raw: unknown): unknown {
  if (!isRec(raw)) return prune(raw);
  const out: Rec = pick(raw, ["activityId"]);
  if (Array.isArray(raw.splits)) {
    const splits = raw.splits.filter(isRec);
    const kept = splits.filter((s) => !impossibleLap(s));
    out.splits = kept.map((s) => cleanLap(s, TYPED_SPLIT_DROP));
    if (splits.length > kept.length) out.droppedImpossibleSplits = splits.length - kept.length;
    const nonRecord = raw.splits.length - splits.length;
    if (nonRecord > 0) out.droppedNonRecordSplits = nonRecord;
  }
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
    out.summaryDTO = roundHeartRates(prune(summary) as Rec);
  }
  if (Array.isArray(raw.splitSummaries)) {
    // Whole-number HR like everywhere else, and no GPS endpoints nested
    // in a summary or its lengthDTOs (the replay tools serve tracks)
    out.splitSummaries = raw.splitSummaries.map((entry) => {
      if (!isRec(entry)) return prune(entry);
      const shaped = roundHeartRates(omit(entry, new Set(GPS_DROP_KEYS)));
      if (Array.isArray(entry.lengthDTOs)) {
        shaped.lengthDTOs = entry.lengthDTOs.map((length) =>
          isRec(length) ? roundHeartRates(omit(length, new Set(GPS_DROP_KEYS))) : prune(length),
        );
      }
      return shaped;
    });
  }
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

function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6 || 0;
}

export type TrackPoint = [lat: number, lon: number, distanceMeters: number, elapsedSeconds: number];

export interface ActivityTrackResult {
  activityId: string | number;
  activityName?: string;
  startTimeLocal?: string;
  distanceMeters: number;
  durationSeconds: number;
  pointCount: number;
  sourcePointCount: number;
  summaryUnavailableReason?: string;
  points: TrackPoint[];
}

const NO_GPS_TRACK_ERROR =
  "No GPS track available for this activity. Indoor/treadmill activities have no GPS track; treat as missing, not zero.";

/**
 * Downsampled GPS track from `/activity-service/activity/{id}/details`,
 * paired with optional activity summary metadata from `/activity/{id}`.
 * Preserves 6-decimal WGS84 coordinates (~0.1 m); callers must NOT pass
 * the result through `prune()`, which rounds floats to 3 decimals (~111 m).
 */
export function shapeActivityTrack(
  raw: unknown,
  opts: {
    activityId: string | number;
    maxPoints: number;
    details?: unknown;
    summaryUnavailableReason?: string;
  },
): ActivityTrackResult {
  if (
    !isRec(raw) ||
    !Array.isArray(raw.metricDescriptors) ||
    !Array.isArray(raw.activityDetailMetrics)
  ) {
    throw new Error(NO_GPS_TRACK_ERROR);
  }
  const idxOf = new Map<string, number>();
  for (const d of raw.metricDescriptors) {
    if (
      isRec(d) &&
      typeof d.key === "string" &&
      typeof d.metricsIndex === "number" &&
      Number.isInteger(d.metricsIndex) &&
      d.metricsIndex >= 0
    ) {
      idxOf.set(d.key, d.metricsIndex);
    }
  }
  const latIdx = idxOf.get("directLatitude");
  const lonIdx = idxOf.get("directLongitude");
  if (latIdx === undefined || lonIdx === undefined) {
    throw new Error(NO_GPS_TRACK_ERROR);
  }
  const distIdx = idxOf.get("sumDistance");
  const elapsedIdx = idxOf.get("sumElapsedDuration");
  const durationIdx = idxOf.get("sumDuration");
  const tsIdx = idxOf.get("directTimestamp");
  const speedIdx = idxOf.get("directSpeed");

  const metricRows = raw.activityDetailMetrics
    .map((r) => (isRec(r) && Array.isArray(r.metrics) ? r.metrics : null))
    .filter((r): r is unknown[] => r !== null);

  // Anchor wall-clock timestamps before dropping pre-GPS-lock rows so
  // elapsedSeconds stays relative to activity start, not first GPS fix.
  let firstTimestamp: number | null = null;
  if (tsIdx !== undefined) {
    for (const m of metricRows) {
      const ts = num(m[tsIdx]);
      if (ts !== null && (firstTimestamp === null || ts < firstTimestamp)) firstTimestamp = ts;
    }
  }

  interface ParsedTrackRow {
    order: number;
    t: number | null;
    dist: number | null;
    speed: number | null;
    lat: number | null;
    lon: number | null;
    cumDist: number;
  }

  const parsed: ParsedTrackRow[] = metricRows.map((m, order) => {
    const elapsed = elapsedIdx !== undefined ? num(m[elapsedIdx]) : null;
    const ts = tsIdx !== undefined ? num(m[tsIdx]) : null;
    const dur = durationIdx !== undefined ? num(m[durationIdx]) : null;
    const t =
      elapsed !== null && elapsed >= 0
        ? elapsed
        : firstTimestamp !== null && ts !== null
          ? Math.max(0, (ts - firstTimestamp) / 1000)
          : dur !== null && dur >= 0
            ? dur
            : null;
    return {
      order,
      t,
      dist: distIdx !== undefined ? num(m[distIdx]) : null,
      speed: speedIdx !== undefined ? num(m[speedIdx]) : null,
      lat: num(m[latIdx]),
      lon: num(m[lonIdx]),
      cumDist: 0,
    };
  });

  const hasTime = parsed.some((r) => r.t !== null);
  if (hasTime) {
    parsed.sort((a, b) => {
      if (a.t === null && b.t === null) return a.order - b.order;
      if (a.t === null) return 1;
      if (b.t === null) return -1;
      return a.t - b.t || a.order - b.order;
    });
  }

  // Forward-fill monotonic cumulative distance across all samples before
  // filtering out rows without GPS lock.
  let lastDist = 0;
  let prevT: number | null = null;
  for (const r of parsed) {
    if (r.dist !== null && r.dist >= 0) {
      lastDist = Math.max(lastDist, r.dist);
    } else if (r.speed !== null && r.speed >= 0 && prevT !== null && r.t !== null && r.t > prevT) {
      lastDist += r.speed * (r.t - prevT);
    }
    r.cumDist = lastDist;
    if (r.t !== null) prevT = r.t;
  }

  // Keep valid WGS84 fixes; drop (0, 0) (Null Island / no-lock sentinel)
  // while keeping valid Prime Meridian (lon === 0) or Equator (lat === 0) fixes.
  // Also drop duplicate timestamps (e.g. auto-lap marks).
  const valid: ParsedTrackRow[] = [];
  for (const r of parsed) {
    if (
      r.lat === null ||
      r.lon === null ||
      r.lat < -90 ||
      r.lat > 90 ||
      r.lon < -180 ||
      r.lon > 180 ||
      (r.lat === 0 && r.lon === 0)
    ) {
      continue;
    }
    if (hasTime && r.t !== null && valid.length > 0 && valid.at(-1)!.t === r.t) continue;
    valid.push(r);
  }

  if (valid.length === 0) {
    throw new Error(NO_GPS_TRACK_ERROR);
  }

  const sourcePointCount = valid.length;
  const maxPoints = Math.max(1, Math.floor(opts.maxPoints));
  const selected =
    sourcePointCount <= maxPoints
      ? valid
      : maxPoints === 1
        ? [valid[0]!]
        : Array.from(
            { length: maxPoints },
            (_, i) => valid[Math.round((i * (sourcePointCount - 1)) / (maxPoints - 1))]!,
          );

  const points: TrackPoint[] = selected.map((p) => [
    round6(p.lat!),
    round6(p.lon!),
    Math.round(p.cumDist) || 0,
    Math.round(p.t ?? 0) || 0,
  ]);

  const details = isRec(opts.details) ? opts.details : null;
  const summary = details && isRec(details.summaryDTO) ? details.summaryDTO : null;
  const activityId = num(raw.activityId) ?? num(details?.activityId) ?? opts.activityId;
  const activityName =
    typeof details?.activityName === "string" && details.activityName
      ? details.activityName
      : undefined;
  const startTimeLocal =
    typeof summary?.startTimeLocal === "string" && summary.startTimeLocal
      ? summary.startTimeLocal
      : undefined;
  const summaryDistance = num(summary?.distance);
  const summaryDuration = num(summary?.duration);
  const distanceMeters =
    summaryDistance !== null && summaryDistance >= 0
      ? Math.round(summaryDistance) || 0
      : Math.round(valid.at(-1)!.cumDist) || 0;
  const durationSeconds =
    summaryDuration !== null && summaryDuration >= 0
      ? Math.round(summaryDuration) || 0
      : Math.round(valid.at(-1)!.t ?? 0) || 0;

  return {
    activityId,
    ...(activityName !== undefined ? { activityName } : {}),
    ...(startTimeLocal !== undefined ? { startTimeLocal } : {}),
    distanceMeters,
    durationSeconds,
    pointCount: points.length,
    sourcePointCount,
    ...(opts.summaryUnavailableReason
      ? { summaryUnavailableReason: opts.summaryUnavailableReason }
      : {}),
    points,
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
    // A 0 sample is Garmin's "no reading" sentinel (as in the daily
    // summary fields), not a measurement to average in
    if (typeof ts !== "number" || typeof v !== "number" || v <= 0) continue;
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
    ...pick(raw, ["hrvStatus", "bodyBatteryChange", "restlessMomentsCount"]),
  };
  // A 0 overnight HRV / resting HR is Garmin's "no reading", not a value
  for (const k of ["avgOvernightHrv", "restingHeartRate"] as const) {
    if (raw[k] !== undefined && raw[k] !== null) {
      const v = num(raw[k]);
      out[k] = v !== null && v > 0 ? v : null;
    }
  }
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

/**
 * Heart rate: the day's summary plus hourly shape, not 2-minute samples.
 * `summaryOnly` drops the hourly buckets for the common "what was the
 * highest HR reached" question over many days; the daily max/min/resting
 * fields are present either way.
 */
export function shapeHeartRates(raw: unknown, summaryOnly = false): unknown {
  if (!isRec(raw))
    return {
      restingHeartRate: null,
      lastSevenDaysAvgRestingHeartRate: null,
      minHeartRate: null,
      maxHeartRate: null,
      dailyMaxHeartRate: null,
      dailyMinHeartRate: null,
      unavailableReason:
        "Garmin returned no heart-rate data for this day. Treat as missing, not zero.",
      ...(summaryOnly ? {} : { hourly: [] }),
    };
  const offset = utcOffsetMinutes(raw);
  const buckets = hourly(raw.heartRateValues, offset, offsetChanges(raw));
  // A 0 max/min is Garmin's "no reading that day", not a heart rate of 0
  const positive = (v: unknown) => {
    const n = num(v);
    return n !== null && n > 0 ? n : null;
  };
  const bucketMax = buckets.length ? Math.max(...buckets.map((b) => b.max)) : null;
  const bucketMin = buckets.length ? Math.min(...buckets.map((b) => b.min)) : null;
  // The summary fields can contradict the samples beside them (a max
  // below an hourly bucket's max); the daily figures reconcile both, so
  // they never deny a reading the same payload shows
  const summaryMax = positive(raw.maxHeartRate);
  const summaryMin = positive(raw.minHeartRate);
  const dailyMax =
    summaryMax !== null && bucketMax !== null
      ? Math.max(summaryMax, bucketMax)
      : (summaryMax ?? (bucketMax !== null && bucketMax > 0 ? bucketMax : null));
  const dailyMin =
    summaryMin !== null && bucketMin !== null
      ? Math.min(summaryMin, bucketMin)
      : (summaryMin ?? (bucketMin !== null && bucketMin > 0 ? bucketMin : null));
  return {
    ...pick(raw, ["calendarDate"]),
    // A 0 resting HR (or 7-day average of it) is "no reading", not 0 bpm
    restingHeartRate: positive(raw.restingHeartRate),
    lastSevenDaysAvgRestingHeartRate: positive(raw.lastSevenDaysAvgRestingHeartRate),
    minHeartRate: positive(raw.minHeartRate),
    maxHeartRate: positive(raw.maxHeartRate),
    dailyMaxHeartRate: dailyMax,
    dailyMinHeartRate: dailyMin,
    ...(offset !== null ? { utcOffsetMinutes: offset } : {}),
    ...(summaryOnly ? {} : { hourly: buckets }),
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

/**
 * HRV summaries, labeled. Garmin does not name the statistic it averages
 * overnight (widely inferred to be rMSSD, never stated), so the metric is
 * named cautiously and only the unit (ms) is asserted. `statusBasis`
 * is a softened reading of Garmin's status (understood to compare the
 * weekly average against the baseline band, not last night alone; the
 * payload does not state this) — not a recomputation. Dead fields go:
 * `lastNight5MinHigh` is 0
 * (missing) on night after night, so it is kept only when present, and
 * baseline `lowUpper`/`markerValue` and
 * `feedbackPhrase` carry nothing a reader can interpret. A 0 average is
 * missing data, returned as null.
 */
export function shapeHrv(raw: unknown): unknown {
  const statusBasis =
    "Garmin's status is understood to compare weeklyAvg against the baseline band, not last night alone (inferred; the payload does not state this)";
  if (raw === null || raw === undefined)
    return {
      metric: "overnight HRV",
      unit: "ms",
      statusBasis,
      hrvSummaries: [],
      unavailableReason: "Garmin returned no HRV data for this range. Treat as missing, not zero.",
    };
  if (!isRec(raw)) return stripNoise(raw);
  const summaries = Array.isArray(raw.hrvSummaries) ? raw.hrvSummaries : [];
  return {
    metric: "overnight HRV",
    unit: "ms",
    statusBasis,
    // An empty-but-successful answer masks absence the way a 204 does:
    // name it, rather than an empty list reading as "no HRV recorded"
    ...(summaries.length === 0
      ? {
          unavailableReason:
            "Garmin returned no HRV data for this range (empty response). Treat as missing, not zero.",
        }
      : {}),
    hrvSummaries: summaries.map((s) => {
      if (!isRec(s)) return stripNoise(s);
      const positive = (v: unknown) => {
        const n = num(v);
        return n !== null && n > 0 ? n : null;
      };
      // A 0 baseline bound is missing, not a band edge at 0 ms
      const baseline: Rec = {};
      if (isRec(s.baseline)) {
        for (const k of ["balancedLow", "balancedUpper"] as const) {
          const v = positive(s.baseline[k]);
          if (v !== null) baseline[k] = v;
        }
      }
      const fiveMinHigh = positive(s.lastNight5MinHigh);
      return {
        ...pick(s, ["calendarDate", "status"]),
        weeklyAvg: positive(s.weeklyAvg),
        lastNightAvg: positive(s.lastNightAvg),
        ...(fiveMinHigh !== null ? { lastNight5MinHigh: fiveMinHigh } : {}),
        ...(baseline && Object.keys(baseline).length ? { baseline } : {}),
      };
    }),
  };
}

/**
 * Heat/altitude acclimation without the previous-* duplicates.
 * `currentAltitude` carries no unit in the payload and nothing in the
 * repo corroborates one, so its unit is stated as unknown.
 */
function shapeHeatAcclimation(raw: unknown): Rec | undefined {
  if (!isRec(raw)) return undefined;
  const out = pick(raw, [
    "calendarDate",
    "heatAcclimationPercentage",
    "heatTrend",
    "altitudeAcclimation",
    "acclimationPercentage",
    "currentAltitude",
  ]);
  if (num(out.currentAltitude) !== null) out.currentAltitudeUnit = "unknown";
  return Object.keys(out).length ? out : undefined;
}

/**
 * VO2 max entries flattened to the numbers that change, with the precise
 * estimate and Garmin's rounded display value labeled as such (the same
 * precise value can round differently day to day; trend the precise one).
 */
export function shapeVo2Max(raw: unknown): unknown {
  if (!Array.isArray(raw)) return stripNoise(raw);
  return raw.map((entry) => {
    if (!isRec(entry)) return stripNoise(entry);
    const out: Rec = {};
    for (const sport of ["generic", "cycling"] as const) {
      const v = entry[sport];
      if (isRec(v)) {
        // A 0 precise/rounded estimate is missing, not a VO2 max of 0:
        // drop it so the other value (when present) is the fallback
        const precise = num(v.vo2MaxPreciseValue);
        const rounded = num(v.vo2MaxValue);
        const fitnessAge = num(v.fitnessAge);
        out[sport] = {
          ...pick(v, ["calendarDate", "sport"]),
          ...(fitnessAge !== null && fitnessAge > 0 ? { fitnessAge } : {}),
          ...(precise !== null && precise > 0 ? { vo2MaxPrecise: round3(precise) } : {}),
          ...(rounded !== null && rounded > 0 ? { vo2MaxRounded: rounded } : {}),
        };
      } else if (v !== undefined && v !== null) {
        out[sport] = stripNoise(v);
      }
    }
    const heat = shapeHeatAcclimation(entry.heatAltitudeAcclimation);
    if (heat) out.heatAltitudeAcclimation = heat;
    return out;
  });
}

/**
 * Keys that are transport, identity or location noise wherever they nest:
 * any *Id/*Pk/*Uuid/*GUID (accountId, athleteId, primaryDeviceId, …),
 * serial numbers (deviceSerial, …), bare name/owner keys (activityName
 * and other qualified names stay), address/phone keys, *DisplayName,
 * profile images, any *Url/*URL (Garmin URLs embed display names and
 * IDs), account/athlete blocks, tokens, and coordinates under any
 * spelling (latitudeDeg, startLat, endLng, latMax, latitudeMax, lonMin,
 * lat_center, LAT_MAX, coords, coordinates, …), and identity/location
 * spellings (username, user_name, full_name, dateOfBirth, dob,
 * postalCode, city, locationName, …).
 * The lat/lon stems are segment-bounded (a capital, underscore or the
 * end of the key must follow) so lactateThresholdHeartRate,
 * relativeHumidity, longestRun and triathlon survive.
 * Deny-listed recursively, so a nested DTO in an unexpected shape can't
 * leak an ID the top level dropped. This only runs on deny-listed /
 * unrecognized data; allow-listed shapers name the IDs they keep
 * (activityId, workoutId) themselves.
 */
const NOISE_KEY =
  /^(requestUrl|headers|statusCode|errorMessage|successful|recordedDevices|deviceName|fullName|firstName|lastName|givenName|familyName|surname|userName|username|ownerName|birthDate|birthdate|birthday|dateOfBirth|dob|postalCode|postcode|postCode|zipCode|city|cityName|locationName|placeName|phoneNumber|serialNumber|unitNumber|profileNumber|displayname|displayName|name|owner|Name|Owner|user_name|full_name|first_name|last_name|given_name|family_name|date_of_birth|birth_date|postal_code|zip_code|location_name|place_name|NAME|OWNER|USERNAME|USER_NAME|FULL_NAME|FIRST_NAME|LAST_NAME|DATE_OF_BIRTH|BIRTHDATE|BIRTH_DATE|DOB|POSTAL_CODE|ZIP_CODE|CITY|LOCATION_NAME)$|(Id|ID|Pk|PK|Uuid|UUID|uuid|Guid|GUID|guid|DisplayName|Url|URL|url)$|^profileImage|^avatar|^(account|athlete)[A-Z]|^(mac|bluetooth)Address$|MacAddress$|[Tt]oken|[Cc]ookie|[Aa]uthorization|[Pp]assword|[Ss]ecret|^(?:lat|lon|lng|latitude|longitude)(?:Deg|Degrees|InDegrees|Value|Max|Min|Center|Centre|Start|End|Mean|Avg|Average|First|Last|Home|Current|_deg|_degrees|_value|_max|_min|_center|_centre|_start|_end|_mean|_avg)?$|^(?:Lat|Lon|Lng|Latitude|Longitude)(?:Deg|Degrees|InDegrees|Value|Max|Min|Center|Centre|Start|End|Mean|Avg|Average|First|Last|Home|Current)?$|^[a-z][A-Za-z0-9]*?(?:Lat|Lon|Lng|Latitude|Longitude)(?:Deg|Degrees|InDegrees|Value|Max|Min|Center|Centre|Start|End)?$|^(?:[A-Za-z0-9]+_)?(?:LAT|LON|LNG|LATITUDE|LONGITUDE)(?:_(?:DEG|DEGREES|VALUE|MAX|MIN|CENTER|CENTRE|START|END|MEAN|AVG))?$|^(?:[A-Za-z0-9]+_)(?:lat|lon|lng|latitude|longitude)(?:_(?:deg|degrees|value|max|min|center|centre|start|end|mean|avg))?$|^(?:max|min|center|centre|start|end|home|current)_(?:lat|lon|lng|latitude|longitude)$|^(?:MAX|MIN|CENTER|CENTRE|START|END|HOME|CURRENT)_(?:LAT|LON|LNG|LATITUDE|LONGITUDE)$|(?:^|_)city(?:_|$|[A-Z])|City$|(?:^|_)CITY(?:_|$)|(?:^|_)(?:serial|address|phone|coords|coordinates|coordinate)(?:_|$|[A-Z])|(?:Serial|Address|Phone|Coords|Coordinates|Coordinate)(?:$|[A-Z])|(?:^|_)(?:SERIAL|ADDRESS|PHONE|COORDS|COORDINATES|COORDINATE)(?:_|$)/;

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const URL_RE = /https?:\/\/\S+/g;

/** A string with URLs, UUIDs and emails removed; null when nothing is left. */
function stripNoiseString(s: string): string | null {
  const out = s.replace(URL_RE, "").replace(UUID_RE, "").replace(EMAIL_RE, "").trim();
  return out ? out : null;
}

/**
 * Is this object key an ID rather than a field name? Long numeric keys,
 * UUIDs and emails always are; a short numeric key is when its value is
 * a record/array (Garmin keys per-device data by device id, and a short
 * id in a probe/fixture is still an id). A short numeric key with a
 * primitive value (a year count, secs by zone) keeps its meaning.
 */
function isIdKey(k: string, v: unknown): boolean {
  if (/^\d{6,}$/.test(k)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k)) return true;
  if (k.includes("@")) return true;
  return /^\d+$/.test(k) && (isRec(v) || Array.isArray(v));
}

/**
 * Recursively drop transport/identity noise from an unexpected shape.
 * A map keyed by IDs (Garmin keys per-device data by device id) becomes
 * a plain list of its values, so the IDs don't survive as keys; a mixed
 * map keeps its named fields and unkeys the ID entries into `entries`.
 * String values lose any URL/UUID/email they embed.
 */
function stripNoise(value: unknown): unknown {
  if (typeof value === "string") return stripNoiseString(value);
  if (Array.isArray(value))
    return value.map(stripNoise).filter((v) => v !== null && v !== undefined);
  if (isRec(value)) {
    const entries = Object.entries(value).filter(
      ([k, v]) => !NOISE_KEY.test(k) && v !== null && v !== undefined,
    );
    const idEntries = entries.filter(([k, v]) => isIdKey(k, v));
    const named = entries.filter(([k, v]) => !isIdKey(k, v));
    if (idEntries.length > 0 && named.length === 0) return idEntries.map(([, v]) => stripNoise(v));
    const out: Rec = {};
    for (const [k, v] of named) {
      const stripped = stripNoise(v);
      if (stripped !== null && stripped !== undefined) out[k] = stripped;
    }
    if (idEntries.length > 0) {
      const unkeyed = idEntries.map(([, v]) => stripNoise(v));
      if (Array.isArray(out.entries)) out.entries = [...out.entries, ...unkeyed];
      else if (out.entries === undefined) out.entries = unkeyed;
      else out.unkeyedEntries = unkeyed;
    }
    return out;
  }
  return typeof value === "number" && !Number.isInteger(value) ? round3(value) : value;
}

interface Envelope {
  payload?: unknown;
  /** Why this section is unavailable, when Garmin said so or sent nothing. */
  unavailable?: string;
  statusCode?: number;
}

const EMPTY_SECTION =
  "Garmin returned an empty section (successful, but no data); treat as missing, not as an absence of training status";

/**
 * Unwrap one mostRecent* envelope ({requestUrl, statusCode, headers,
 * errorMessage, payload, successful}). A failed envelope — successful
 * false, a null/missing payload, or an errorMessage — is unavailable,
 * never an empty section a reader could mistake for "no training
 * status". Garmin's errorMessage is never passed through verbatim (it
 * can embed request URLs and IDs): the reason is generic, with the
 * statusCode beside it. An array (or other non-object) payload is kept
 * for deny-listed passthrough, not discarded. A successful but empty
 * payload ({}/[]) is unavailable too: empty masks absence. A section
 * Garmin didn't send at all is simply absent.
 */
function unwrapMostRecent(raw: Rec, key: string): Envelope {
  const wrapper = raw[key];
  if (wrapper === undefined || wrapper === null) return {};
  if (Array.isArray(wrapper))
    return wrapper.length ? { payload: wrapper } : { unavailable: EMPTY_SECTION };
  if (!isRec(wrapper))
    return { unavailable: `Garmin sent an unrecognized ${key} section (not an envelope)` };
  const statusCode = num(wrapper.statusCode) ?? undefined;
  const failed =
    wrapper.successful === false ||
    (typeof wrapper.errorMessage === "string" && wrapper.errorMessage.length > 0);
  if (failed || wrapper.payload === null || wrapper.payload === undefined) {
    return {
      unavailable: failed
        ? "Garmin reported this section unavailable"
        : "Garmin sent no payload for this section",
      ...(statusCode !== undefined ? { statusCode } : {}),
    };
  }
  const payload = wrapper.payload;
  if (
    (isRec(payload) && Object.keys(payload).length === 0) ||
    (Array.isArray(payload) && payload.length === 0)
  )
    return { unavailable: EMPTY_SECTION, ...(statusCode !== undefined ? { statusCode } : {}) };
  return { payload };
}

/** Per-device map values (keyed by device id) as a plain list. */
function deviceEntries(map: unknown): Rec[] | null {
  if (!isRec(map)) return null;
  return Object.values(map).filter(isRec);
}

/**
 * Training status without the transport envelopes: Garmin wraps each
 * section in {requestUrl, statusCode, headers, payload} and keys the
 * per-device data by device id, with recorded-device image URLs beside
 * it. What a reader needs is the feedback phrases, the acute/chronic
 * load (ACWR), the load-balance monthly loads against their target
 * ranges, VO2 max and heat acclimation.
 *
 * Failure and emptiness are explicit: a failed or empty-but-successful
 * envelope lands in `unavailableSections` instead of an empty array,
 * and Garmin's error text is never echoed (generic reason + statusCode).
 * A section whose shape isn't the expected one (a Garmin rename, a new
 * section, an array payload) is not dropped either: it passes through
 * deny-listed in `unrecognizedSections`, so a shape change degrades to
 * "more data", never to silent data loss. Entries themselves are
 * deny-listed for the same reason.
 */
export function shapeTrainingStatus(raw: unknown): unknown {
  if (raw === null || raw === undefined)
    return {
      unavailableSections: [
        {
          section: "trainingStatus",
          reason: "Garmin returned no training-status data. Treat as missing, not zero.",
        },
      ],
    };
  if (Array.isArray(raw))
    return raw.length
      ? { unrecognizedSections: { trainingStatus: stripNoise(raw) } }
      : { unavailableSections: [{ section: "trainingStatus", reason: EMPTY_SECTION }] };
  if (!isRec(raw))
    return {
      unavailableSections: [
        { section: "trainingStatus", reason: "Garmin sent an unrecognized training-status shape" },
      ],
    };
  const sections = {
    trainingStatus: unwrapMostRecent(raw, "mostRecentTrainingStatus"),
    trainingLoadBalance: unwrapMostRecent(raw, "mostRecentTrainingLoadBalance"),
    vo2Max: unwrapMostRecent(raw, "mostRecentVO2Max"),
    heatAltitudeAcclimation: unwrapMostRecent(raw, "mostRecentHeatAltitudeAcclimation"),
  };
  const out: Rec = {};
  const unavailable: Rec[] = [];
  const unrecognized: Rec = {};
  const noteUnavailable = (section: string, reason: string, statusCode?: number) =>
    unavailable.push({
      section,
      reason,
      ...(statusCode !== undefined ? { statusCode } : {}),
    });
  for (const [name, env] of Object.entries(sections)) {
    if (env.unavailable) noteUnavailable(name, env.unavailable, env.statusCode);
  }
  // Sections this shaper doesn't know about yet: keep them, deny-listed
  const knownKeys = new Set([
    "mostRecentTrainingStatus",
    "mostRecentTrainingLoadBalance",
    "mostRecentVO2Max",
    "mostRecentHeatAltitudeAcclimation",
  ]);
  for (const [k, v] of Object.entries(raw)) {
    // Transport/identity keys at the top level are noise, not sections
    if (knownKeys.has(k) || NOISE_KEY.test(k) || v === null || v === undefined) continue;
    const env =
      isRec(v) && ("payload" in v || "successful" in v || "errorMessage" in v)
        ? unwrapMostRecent(raw, k)
        : null;
    if (env?.unavailable) {
      noteUnavailable(k, env.unavailable, env.statusCode);
    } else {
      const stripped = stripNoise(env?.payload ?? v);
      const empty =
        stripped === null ||
        stripped === undefined ||
        (isRec(stripped) && Object.keys(stripped).length === 0) ||
        (Array.isArray(stripped) && stripped.length === 0);
      if (empty) noteUnavailable(k, EMPTY_SECTION);
      else unrecognized[k] = stripped;
    }
  }
  const hasPayload = Object.values(sections).some((env) => env.payload !== undefined);
  if (!hasPayload && unavailable.length === 0 && Object.keys(unrecognized).length === 0) {
    // No envelopes at all: an unexpected top-level shape, deny-listed —
    // unless it is itself a failed envelope, or simply empty
    if (raw.successful === false || (typeof raw.errorMessage === "string" && raw.errorMessage)) {
      const statusCode = num(raw.statusCode) ?? undefined;
      return {
        unavailableSections: [
          {
            section: "trainingStatus",
            reason: "Garmin reported this unavailable",
            ...(statusCode !== undefined ? { statusCode } : {}),
          },
        ],
      };
    }
    const stripped = stripNoise(raw);
    if (isRec(stripped) && Object.keys(stripped).length > 0) return stripped;
    return { unavailableSections: [{ section: "trainingStatus", reason: EMPTY_SECTION }] };
  }

  const statusPayload = sections.trainingStatus.payload;
  if (statusPayload !== undefined) {
    if (!isRec(statusPayload)) {
      unrecognized.trainingStatus = stripNoise(statusPayload);
    } else {
      const entries = deviceEntries(statusPayload.latestTrainingStatusData);
      if (entries === null) {
        unrecognized.trainingStatus = stripNoise(statusPayload);
      } else if (entries.length === 0) {
        noteUnavailable("trainingStatus", EMPTY_SECTION);
      } else {
        const shapedEntries = entries.map((entry) => {
          const shaped = stripNoise(entry) as Rec;
          delete shaped.timestamp;
          if (isRec(entry.acuteTrainingLoadDTO)) {
            shaped.acuteTrainingLoad = stripNoise(entry.acuteTrainingLoadDTO);
            delete shaped.acuteTrainingLoadDTO;
          }
          return shaped;
        });
        const nonEmpty = shapedEntries.filter((e) => Object.keys(e).length > 0);
        if (nonEmpty.length === 0) noteUnavailable("trainingStatus", EMPTY_SECTION);
        else out.trainingStatuses = nonEmpty;
        if (typeof statusPayload.lastPrimarySyncDate === "string")
          out.lastPrimarySyncDate = statusPayload.lastPrimarySyncDate;
      }
    }
  }
  const balancePayload = sections.trainingLoadBalance.payload;
  if (balancePayload !== undefined) {
    if (!isRec(balancePayload)) {
      unrecognized.trainingLoadBalance = stripNoise(balancePayload);
    } else {
      const entries = deviceEntries(balancePayload.metricsTrainingLoadBalanceDTOMap);
      if (entries === null) unrecognized.trainingLoadBalance = stripNoise(balancePayload);
      else if (entries.length === 0) noteUnavailable("trainingLoadBalance", EMPTY_SECTION);
      else {
        const shapedEntries = entries
          .map((entry) => stripNoise(entry))
          .filter((e) => isRec(e) && Object.keys(e).length > 0);
        if (shapedEntries.length === 0) noteUnavailable("trainingLoadBalance", EMPTY_SECTION);
        else out.trainingLoadBalance = shapedEntries;
      }
    }
  }
  const vo2Payload = sections.vo2Max.payload;
  const heatPayload = sections.heatAltitudeAcclimation.payload;
  const heatFrom = (payload: unknown, fallback: unknown) => {
    // The VO2 payload carries its own copy: use it when the heat
    // section's copy has nothing readable, rather than reporting the
    // section unavailable beside a value Garmin did send
    const heat = shapeHeatAcclimation(payload) ?? shapeHeatAcclimation(fallback);
    if (heat) {
      out.heatAltitudeAcclimation = heat;
      // The value is present (possibly from the VO2 payload's copy, when
      // the heat envelope itself failed or was empty): an unavailable
      // note beside it would contradict the answer
      for (let i = unavailable.length - 1; i >= 0; i--) {
        if (unavailable[i]!.section === "heatAltitudeAcclimation") unavailable.splice(i, 1);
      }
    } else if (payload !== undefined) {
      const stripped = stripNoise(payload);
      if (isRec(stripped) && Object.keys(stripped).length > 0)
        unrecognized.heatAltitudeAcclimation = stripped;
      else if (Array.isArray(stripped) && stripped.length > 0)
        unrecognized.heatAltitudeAcclimation = stripped;
      else noteUnavailable("heatAltitudeAcclimation", EMPTY_SECTION);
    } else if (
      isRec(fallback) &&
      Object.keys(fallback).length === 0 &&
      !unavailable.some((u) => u.section === "heatAltitudeAcclimation")
    ) {
      noteUnavailable("heatAltitudeAcclimation", EMPTY_SECTION);
    }
  };
  if (vo2Payload !== undefined) {
    if (!isRec(vo2Payload)) {
      unrecognized.vo2Max = stripNoise(vo2Payload);
      heatFrom(heatPayload, undefined);
    } else {
      const [vo2] = shapeVo2Max([vo2Payload]) as Rec[];
      const hasVo2 =
        vo2 && [vo2.generic, vo2.cycling].some((v) => isRec(v) && Object.keys(v).length > 0);
      if (hasVo2) out.vo2Max = pick(vo2, ["generic", "cycling"]);
      else {
        const stripped = stripNoise(vo2Payload);
        // Heat is extracted below (from this payload's copy or the heat
        // section's): don't also duplicate it inside the unrecognized
        // VO2 section, where the two copies could be read as two values
        if (
          isRec(stripped) &&
          (shapeHeatAcclimation(vo2Payload.heatAltitudeAcclimation) ??
            shapeHeatAcclimation(heatPayload))
        )
          delete stripped.heatAltitudeAcclimation;
        const meaningful =
          isRec(stripped) &&
          Object.values(stripped).some((v) => !(isRec(v) && Object.keys(v).length === 0));
        if (meaningful) unrecognized.vo2Max = stripped;
        else noteUnavailable("vo2Max", EMPTY_SECTION);
      }
      heatFrom(heatPayload, vo2Payload.heatAltitudeAcclimation);
    }
  } else if (heatPayload !== undefined) {
    heatFrom(heatPayload, undefined);
  }
  if (unavailable.length) out.unavailableSections = unavailable;
  if (Object.keys(unrecognized).length) out.unrecognizedSections = unrecognized;
  return out;
}

/**
 * Lactate threshold with Garmin's `hearRate` typo fixed. A heart rate of
 * 0 (running, cycling or rowing) means the watch has no estimate,
 * returned as null; a speed of 0 likewise. Garmin does not label the
 * speed unit in this payload and nothing in the repo corroborates one,
 * so `speedUnit`/`rowSpeedUnit` say "unknown" rather than guessing.
 * Profile IDs and version/sequence stamps go. The result is an array
 * (usually one entry), as Garmin sends it.
 */
export function shapeLactateThreshold(raw: unknown): unknown {
  const entries = Array.isArray(raw) ? raw : isRec(raw) ? [raw] : null;
  if (!entries || entries.length === 0)
    return {
      unavailableReason: `Garmin returned no lactate threshold data (${raw === undefined ? "204" : "empty response"}). Treat as missing, not zero.`,
    };
  const positive = (v: unknown) => {
    const n = num(v);
    return n !== null && n > 0 ? n : null;
  };
  return entries.map((entry) => {
    if (!isRec(entry)) return stripNoise(entry);
    const speed = positive(entry.speed);
    const rowSpeed = positive(entry.rowSpeed);
    return {
      ...pick(entry, ["calendarDate"]),
      heartRate: positive(entry.hearRate ?? entry.heartRate),
      speed,
      ...(speed !== null ? { speedUnit: "unknown" } : {}),
      heartRateCycling: positive(entry.heartRateCycling),
      rowSpeed,
      ...(rowSpeed !== null ? { rowSpeedUnit: "unknown" } : {}),
      heartRateRowing: positive(entry.heartRateRowing),
    };
  });
}

/**
 * Configured HR zones with explicit floor/ceiling per zone (ceiling is
 * the next zone's floor − 1; Zone 5's ceiling is the max HR in use).
 * Equal or non-monotonic floors have no ceiling: next-floor−1 would be
 * below the floor, so `ceilingBpm` is null instead of a fabricated
 * range. Garmin exposes no provenance or auto-detect flag for that max
 * HR (resting HR and threshold have one), so the payload says so instead
 * of leaving a reader to assume. Allow-listed: profile/device IDs and
 * anything else Garmin adds beside the zone config do not pass through.
 */
const HR_ZONE_KEYS = ["sport", "trainingMethod", "restingHrAutoUpdateUsed", "changeState"];

export function shapeHeartRateZones(raw: unknown): unknown {
  if (!Array.isArray(raw)) {
    const stripped = stripNoise(raw);
    // An empty object masks absence the way a 204 does; name it
    return isRec(stripped) && Object.keys(stripped).length === 0
      ? {
          unavailableReason:
            "Garmin returned no heart-rate zone configuration (empty response). Treat as missing, not zero.",
        }
      : stripped;
  }
  if (raw.length === 0)
    return {
      unavailableReason:
        "Garmin returned no heart-rate zone configuration (empty response). Treat as missing, not zero.",
    };
  const positive = (v: unknown) => {
    const n = num(v);
    return n !== null && n > 0 ? n : null;
  };
  return raw.map((entry) => {
    if (!isRec(entry)) return stripNoise(entry);
    // A 0 floor is a sentinel for "not configured", kept as an explicit
    // null floor/ceiling rather than a zone starting at 0 bpm
    const floors = [1, 2, 3, 4, 5].map((z) => positive(entry[`zone${z}Floor`]));
    const maxHr = positive(entry.maxHeartRateUsed);
    const zones = floors.map((floor, i) => {
      const next = i < 4 ? floors[i + 1] : null;
      return {
        zone: i + 1,
        floorBpm: floor,
        // Zone 5 runs up to the max HR itself, not one below it
        ceilingBpm:
          floor === null
            ? null
            : i === 4
              ? maxHr !== null && maxHr >= floor
                ? maxHr
                : null
              : next !== null && next !== undefined && next > floor
                ? next - 1
                : null,
      };
    });
    return {
      ...pick(entry, HR_ZONE_KEYS),
      // A 0 "used" heart rate is no estimate, returned as null
      restingHeartRateUsed: positive(entry.restingHeartRateUsed),
      lactateThresholdHeartRateUsed: positive(entry.lactateThresholdHeartRateUsed),
      maxHeartRateUsed: maxHr,
      zones,
      maxHeartRateProvenance: "not exposed by Garmin (no auto-detect flag in the source data)",
    };
  });
}

/**
 * An activity's time in HR zones, with explicit boundaries and the time
 * the zones don't account for. Zone seconds alone can sum far below the
 * activity duration (an easy run mostly below Zone 1); without the
 * remainder a reader renormalizes and fabricates a distribution. The
 * remainder is computed against the activity's timer duration when the
 * caller fetched it, and is null (with the reason) when it didn't. It
 * includes any paused or missing-HR time inside that duration, not only
 * below-Zone-1 running.
 *
 * Missing/invalid zones never fabricate a remainder: no zones at all,
 * all-zero zone seconds (with `hasHrTimeInZones` false, or on their
 * own — Garmin zero-fills zones it didn't record), a negative or
 * non-numeric `secsInZone`, or an insane/duplicate `zoneNumber` all
 * return `belowZone1Seconds` and `totalSecondsInZones` as null with an
 * `unavailableReason`, never the whole duration relabeled as below
 * Zone 1 and never raw invalid values. Zone seconds exceeding the
 * duration are flagged (`zonedSecondsExceedDurationSeconds`) with the
 * remainder null, not silently clamped to zero.
 */
export function shapeActivityHrZones(
  raw: unknown,
  activityDurationSeconds?: number | null,
  unavailableReason?: string,
  opts?: { hasHrTimeInZones?: boolean | null; durationUnavailableReason?: string },
): unknown {
  const duration = num(activityDurationSeconds);
  const durationSeconds = duration !== null && duration >= 0 ? round3(duration) : null;
  const unavailable = (reason: string, zones: Rec[] = []) => ({
    zones,
    totalSecondsInZones: null,
    activityDurationSeconds: durationSeconds,
    belowZone1Seconds: null,
    unavailableReason: reason,
    // Why the secondary details fetch (the duration) degraded, when it
    // did — named beside the zones answer it could not complete
    ...(opts?.durationUnavailableReason
      ? { activityDurationUnavailableReason: opts.durationUnavailableReason }
      : {}),
  });
  const list = Array.isArray(raw) ? raw : [];
  if (list.length === 0 || !list.every(isRec)) {
    return unavailable(
      unavailableReason ??
        (list.length === 0
          ? "Garmin returned no HR time-in-zones for this activity. Treat as missing, not zero; do not read the activity duration as below-Zone-1 time."
          : "Garmin returned invalid HR time-in-zones for this activity (non-record zone entries). Treat as missing, not zero."),
    );
  }
  const seen = new Set<number>();
  for (const z of list) {
    const zoneNumber = num(z.zoneNumber);
    const secs = num(z.secsInZone);
    if (
      zoneNumber === null ||
      !Number.isInteger(zoneNumber) ||
      zoneNumber < 1 ||
      zoneNumber > 10 ||
      seen.has(zoneNumber) ||
      secs === null ||
      secs < 0
    ) {
      return unavailable(
        "Garmin returned invalid HR time-in-zones for this activity (zoneNumber must be a unique integer 1-10 and secsInZone a non-negative number). Treat as missing, not zero; do not renormalize.",
      );
    }
    seen.add(zoneNumber);
  }
  const sorted = [...list].sort((a, b) => (num(a.zoneNumber) ?? 0) - (num(b.zoneNumber) ?? 0));
  const boundary = (v: unknown) => {
    const n = num(v);
    return n !== null && n >= 0 ? n : null;
  };
  const zones = sorted.map((z, i) => {
    const floor = boundary(z.zoneLowBoundary);
    const nextFloor = i + 1 < sorted.length ? boundary(sorted[i + 1]!.zoneLowBoundary) : null;
    return {
      zoneNumber: num(z.zoneNumber),
      secsInZone: round3(num(z.secsInZone)!),
      zoneLowBoundary: floor,
      // The top zone has no ceiling in this payload; the max HR in use
      // lives in get-heart-rate-zones, and session boundaries can differ
      // from current config by a bpm or so. Equal/non-monotonic floors
      // have no ceiling either: next-floor−1 would sit below the floor.
      zoneHighBoundary:
        floor !== null && nextFloor !== null && nextFloor > floor ? nextFloor - 1 : null,
    };
  });
  const totalSecondsInZones = round3(zones.reduce((s, z) => s + z.secsInZone, 0));
  if (totalSecondsInZones === 0) {
    return unavailable(
      unavailableReason ??
        (opts?.hasHrTimeInZones === false
          ? "Garmin recorded no HR time-in-zones for this activity (hasHrTimeInZones is false and every zone is zero). Treat as missing, not zero; do not read the activity duration as below-Zone-1 time."
          : "Garmin returned zero seconds in every HR zone for this activity, which is how it reports zones it did not record. Treat as missing, not zero; do not read the activity duration as below-Zone-1 time."),
      zones,
    );
  }
  const excess =
    durationSeconds !== null && totalSecondsInZones > durationSeconds
      ? round3(totalSecondsInZones - durationSeconds)
      : null;
  const out: Rec = {
    zones,
    totalSecondsInZones,
    activityDurationSeconds: durationSeconds,
    belowZone1Seconds:
      durationSeconds !== null && excess === null
        ? round3(durationSeconds - totalSecondsInZones)
        : null,
  };
  if (excess !== null) out.zonedSecondsExceedDurationSeconds = excess;
  if (unavailableReason) out.unavailableReason = unavailableReason;
  if (opts?.durationUnavailableReason)
    out.activityDurationUnavailableReason = opts.durationUnavailableReason;
  if (excess !== null)
    out.note =
      "Zone seconds exceed the activity timer duration, so below-Zone-1/unzoned time cannot be derived (belowZone1Seconds is null, not zero) and zone shares of the duration would sum past 100%. Report the inconsistency rather than renormalizing.";
  else if (durationSeconds === null)
    out.note =
      "Activity duration unavailable, so below-Zone-1/unzoned time cannot be computed; zone seconds may sum well below the activity duration. Do not renormalize.";
  else
    out.note =
      "belowZone1Seconds is timer duration minus zoned seconds: mostly below-Zone-1 time, plus any paused or missing-HR time. Zone boundaries are the ones recorded for this activity and can differ slightly from current config.";
  return out;
}

/**
 * Activity weather in labeled units. Garmin sends temperatures in
 * Fahrenheit regardless of the account's display units, so they are
 * converted to Celsius. Wind speed carries no unit in the source data
 * and clients disagree about it, so it is passed through raw with the
 * unit stated as unknown rather than asserted. Station coordinates and
 * IDs go.
 */
export function shapeActivityWeather(raw: unknown): unknown {
  if (!isRec(raw)) {
    const stripped = stripNoise(raw);
    const empty =
      stripped === null ||
      stripped === undefined ||
      (isRec(stripped) && Object.keys(stripped).length === 0) ||
      (Array.isArray(stripped) && stripped.length === 0);
    return empty
      ? {
          unavailableReason: `Garmin returned no weather for this activity (${raw === undefined ? "204" : "empty response"}). Treat as missing, not zero.`,
        }
      : stripped;
  }
  const toC = (v: unknown) => {
    const f = num(v);
    return f === null ? undefined : Math.round((((f - 32) * 5) / 9) * 10) / 10;
  };
  const condition = isRec(raw.weatherTypeDTO) ? raw.weatherTypeDTO.desc : undefined;
  const shaped = pick(
    {
      issueDate: raw.issueDate,
      tempC: toC(raw.temp),
      apparentTempC: toC(raw.apparentTemp),
      dewPointC: toC(raw.dewPoint),
      relativeHumidity: raw.relativeHumidity,
      windDirection: raw.windDirection,
      windDirectionCompassPoint: raw.windDirectionCompassPoint,
      windSpeed: raw.windSpeed,
      windSpeedUnit: num(raw.windSpeed) !== null ? "unknown" : undefined,
      windGust: raw.windGust,
      windGustUnit: num(raw.windGust) !== null ? "unknown" : undefined,
      condition: condition === "Unknown" ? undefined : condition,
    },
    [
      "issueDate",
      "tempC",
      "apparentTempC",
      "dewPointC",
      "relativeHumidity",
      "windDirection",
      "windDirectionCompassPoint",
      "windSpeed",
      "windSpeedUnit",
      "windGust",
      "windGustUnit",
      "condition",
    ],
  );
  // {} (or only an "Unknown" condition) masks absence like a 204: name it
  return Object.keys(shaped).length
    ? shaped
    : {
        unavailableReason:
          "Garmin returned no weather for this activity (empty response). Treat as missing, not zero.",
      };
}

/**
 * Progress summary with labeled, converted units. The endpoint is asked
 * for `aggregation=lifetime`: one aggregate row for the whole range, not
 * weekly buckets (no caller-chosen bucketing is verified for this
 * endpoint, so none is offered). Distance arrives in centimetres (the
 * recorded fixture corroborates this); elevation gain (centimetres)
 * and moving duration (milliseconds) follow the same convention in the
 * demo world only, with no recorded corroboration in this repo, so
 * their conversions are labeled `unitSource: "inferred"` rather than
 * asserted. Stats are grouped by parent
 * activity type and include every type present (walking included), which
 * the payload now states.
 */
const PROGRESS_METRICS: Record<string, { unit: string; divisor: number; unitSource: string }> = {
  distance: { unit: "meters", divisor: 100, unitSource: "converted" },
  elevationGain: { unit: "meters", divisor: 100, unitSource: "inferred" },
  duration: { unit: "seconds", divisor: 1000, unitSource: "converted" },
  movingDuration: { unit: "seconds", divisor: 1000, unitSource: "inferred" },
};

export function shapeProgressSummary(
  raw: unknown,
  requested: { startDate: string; endDate: string; metric: string },
): unknown {
  if (!Array.isArray(raw)) return stripNoise(raw);
  const rows = raw.map((row) => {
    if (!isRec(row)) return stripNoise(row);
    const stats: Rec = {};
    if (isRec(row.stats)) {
      for (const [activityType, byMetric] of Object.entries(row.stats)) {
        // Stats are keyed by activity type; an ID-shaped key is not a type
        if (/^\d+$/.test(activityType) || activityType.includes("@")) continue;
        if (!isRec(byMetric)) continue;
        const shaped: Rec = {};
        for (const [metric, values] of Object.entries(byMetric)) {
          if (!isRec(values)) continue;
          const spec = PROGRESS_METRICS[metric];
          const convert = (v: unknown) => {
            const n = num(v);
            return n === null ? undefined : round3(n / (spec?.divisor ?? 1));
          };
          shaped[metric] = pick(
            {
              count: values.count,
              unit: spec?.unit ?? "unknown",
              unitSource: spec?.unitSource ?? "unknown",
              min: convert(values.min),
              max: convert(values.max),
              avg: convert(values.avg),
              sum: convert(values.sum),
            },
            ["count", "unit", "unitSource", "min", "max", "avg", "sum"],
          );
        }
        stats[activityType] = shaped;
      }
    }
    // Garmin's row `date` is unexplained (it is not the range end in the
    // recorded response), so it is dropped rather than misread as one
    return {
      ...pick(row, ["countOfActivities"]),
      stats,
    };
  });
  return {
    aggregation: "lifetime",
    startDate: requested.startDate,
    endDate: requested.endDate,
    metric: requested.metric,
    unit: PROGRESS_METRICS[requested.metric]?.unit ?? "unknown",
    unitSource: PROGRESS_METRICS[requested.metric]?.unitSource ?? "unknown",
    note: "One aggregate for the whole date range (not weekly buckets), grouped by parent activity type; every activity type in the range is included, walking too. elevationGain/movingDuration conversions are inferred (unitSource), not corroborated by a recorded response.",
    rows,
  };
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

/**
 * A month of calendar items without the 50-odd null dive/badge fields.
 * Garmin echoes `month` 0-indexed; the shaped payload echoes the month as
 * requested (1-12). Items from the neighbouring grid days are kept but
 * flagged `inRequestedMonth: false`, and
 * `itemType` separates completed activities from scheduled workouts.
 * Items with no usable date are kept but flagged `dateMissing: true`
 * and counted in `undatedItemCount`, so they aren't silently read as
 * belonging to the requested month. Activity items rename their units
 * into the field names (durationSeconds, distanceMeters,
 * elapsedDurationSeconds, totalAscentMeters, maxSpeedMetersPerSecond —
 * the recorded fixture's magnitudes corroborate seconds/metres/m-per-s
 * for the last three); scheduled items keep duration/distance raw with
 * a unitNote, since nothing corroborates their units. (The week view
 * reads the raw calendar itself; this shaping is for get-calendar.)
 */
export function shapeCalendar(raw: unknown, requested?: { year: number; month: number }): unknown {
  if (!isRec(raw)) return prune(raw);
  const rawMonth = num(raw.month);
  const month = requested?.month ?? (rawMonth !== null ? rawMonth + 1 : undefined);
  const year = requested?.year ?? num(raw.year) ?? undefined;
  const out: Rec = {};
  if (year !== undefined) out.year = year;
  if (month !== undefined) out.month = month;
  const monthPrefix =
    year !== undefined && month !== undefined ? `${year}-${String(month).padStart(2, "0")}-` : null;
  let adjacent = 0;
  let undated = 0;
  out.calendarItems = Array.isArray(raw.calendarItems)
    ? raw.calendarItems.map((item) => {
        if (!isRec(item)) return prune(item);
        const shaped = roundHeartRates(pick(item, CALENDAR_ITEM_KEYS));
        if (typeof item.date === "string" && item.date) {
          if (monthPrefix) {
            shaped.inRequestedMonth = item.date.startsWith(monthPrefix);
            if (!shaped.inRequestedMonth) adjacent++;
          }
        } else {
          shaped.dateMissing = true;
          undated++;
        }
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
          if (typeof shaped.elapsedDuration === "number") {
            shaped.elapsedDurationSeconds = round3(shaped.elapsedDuration);
            delete shaped.elapsedDuration;
          }
          if (typeof shaped.totalAscent === "number") {
            shaped.totalAscentMeters = shaped.totalAscent;
            delete shaped.totalAscent;
          }
          if (typeof shaped.maxSpeed === "number") {
            shaped.maxSpeedMetersPerSecond = shaped.maxSpeed;
            delete shaped.maxSpeed;
          }
        } else if (
          ["duration", "distance", "elapsedDuration", "totalAscent", "maxSpeed"].some(
            (k) => typeof shaped[k] === "number",
          )
        ) {
          shaped.unitNote =
            "duration/distance/elapsedDuration/totalAscent/maxSpeed units are not labeled by Garmin for scheduled items; do not assume seconds or meters";
        }
        return shaped;
      })
    : [];
  if (adjacent > 0) out.adjacentMonthItemCount = adjacent;
  if (undated > 0) out.undatedItemCount = undated;
  // A missing/non-list calendarItems is a shape Garmin didn't promise,
  // not an empty month: say so instead of silently returning []
  if (!Array.isArray(raw.calendarItems))
    out.unavailableReason =
      "Garmin returned a calendar without a calendarItems list (unrecognized shape); calendarItems is empty because nothing could be read, not because the month is empty. Treat as missing, not zero.";
  return out;
}

/**
 * User settings a coach needs: body, units, thresholds, sleep schedule.
 * Exact birth date, weather location and the golf/dive/rowing blocks go.
 * Weight arrives in grams and height in centimetres; both are renamed to
 * carry their unit (weight converted to kg). A lactate threshold heart
 * rate of 0 means no estimate and becomes null; lactateThresholdSpeed
 * has no labeled unit in the payload, so lactateThresholdSpeedUnit
 * says "unknown" (and a 0 speed is null). (The run replay reads
 * the raw settings itself, so it is unaffected by the rename.)
 */
export function shapeUserSettings(raw: unknown): unknown {
  if (!isRec(raw))
    return raw === null || raw === undefined
      ? {
          unavailableReason: `Garmin returned no user settings (${raw === undefined ? "204" : "empty response"}). Treat as missing, not zero.`,
        }
      : prune(raw);
  const out: Rec = {};
  if (isRec(raw.userData)) {
    out.userData = pick(raw.userData, [
      "gender",
      "measurementSystem",
      "handedness",
      "vo2MaxRunning",
      "vo2MaxCycling",
      "intensityMinutesCalcMethod",
      "moderateIntensityMinutesHrZone",
      "vigorousIntensityMinutesHrZone",
      "availableTrainingDays",
      "preferredLongTrainingDays",
      "ftpAutoDetected",
      "thresholdHeartRateAutoDetected",
    ]);
    const userData = out.userData as Rec;
    const weightGrams = num(raw.userData.weight);
    if (weightGrams !== null && weightGrams > 0) userData.weightKg = round3(weightGrams / 1000);
    const heightCm = num(raw.userData.height);
    if (heightCm !== null && heightCm > 0) userData.heightCm = heightCm;
    const ltHr = num(raw.userData.lactateThresholdHeartRate);
    userData.lactateThresholdHeartRate = ltHr !== null && ltHr > 0 ? ltHr : null;
    const ltSpeed = num(raw.userData.lactateThresholdSpeed);
    userData.lactateThresholdSpeed = ltSpeed !== null && ltSpeed > 0 ? ltSpeed : null;
    if (userData.lactateThresholdSpeed !== null) userData.lactateThresholdSpeedUnit = "unknown";
    // A 0 VO2 max in settings is no estimate, not a value
    for (const k of ["vo2MaxRunning", "vo2MaxCycling"] as const) {
      const v = num(raw.userData[k]);
      if (v !== null && v <= 0) delete userData[k];
    }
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
  // {} masks absence the way a 204 does: name it instead of returning
  // an empty object a reader could take for "no settings set"
  if (Object.keys(out).length === 0)
    return {
      unavailableReason:
        "Garmin returned no user settings (empty response). Treat as missing, not zero.",
    };
  return out;
}

/**
 * Fallback labels for the record types corroborated outside Garmin's own
 * type list and outside this repo's demo world: 1K/1 mile/5K/10K run,
 * from Garmin's forum quoting the prtypes API. Only used when the
 * prtypes fetch fails or lacks the type. Demo-sourced entries (half
 * marathon, longest run, most steps) were removed: the demo encodes the
 * same assumptions this table would then "confirm", which is circular.
 * Type 6 (between half marathon 5 and longest run 7 in the demo's list)
 * is likewise left unknown: nothing in the repo, the demo or the
 * recorded fixtures corroborates that it is the marathon, and a gap in
 * a numbering scheme is not evidence. Anything else stays explicitly
 * unknown rather than guessed.
 */
const KNOWN_PR_TYPES: Record<number, { label: string; unit: string }> = {
  1: { label: "1 km run", unit: "seconds" },
  2: { label: "1 mile run", unit: "seconds" },
  3: { label: "5 km run", unit: "seconds" },
  4: { label: "10 km run", unit: "seconds" },
};

/** "pr.label.5k.run" → "5k run"; other keys pass through readable. */
function prLabelFromKey(key: string): string {
  return key
    .replace(/^pr\.label\./, "")
    .replace(/[._]+/g, " ")
    .trim();
}

/**
 * The unit a prtypes key implies, when it implies one unambiguously.
 * This is inference from the key's wording, never a unit Garmin stated,
 * so callers label it as inferred (`unitSource`). Deliberately narrow:
 * step counts are steps, a longest run / explicit distance is metres,
 * and a named race distance (5k, 1 mile, half marathon, marathon) is a
 * time in seconds. Streaks, day counts and other tallies imply no unit
 * here — "longest streak" is not metres and "most runs" is not seconds
 * — so they stay unknown.
 */
function prUnitFromKey(key: string): string {
  const k = key.toLowerCase();
  if (/(streak|consecutive|days?|count|number|total|elevation|calories|points)/.test(k))
    return "unknown";
  if (/(^|[.\s_-])steps?([.\s_-]|$)/.test(k)) return "steps";
  if (/longest[.\s_-]run/.test(k) || /(^|[.\s_-])distance([.\s_-]|$)/.test(k)) return "meters";
  if (
    /(^|[.\s_-])(\d+(\.\d+)?\s?(k|km|mile|miles|mi)|half[.\s_-]marathon|marathon)([.\s_-]|$)/.test(
      k,
    )
  )
    return "seconds";
  return "unknown";
}

interface PrTypeDef {
  label: string;
  labelKey?: string;
  sport?: string;
  unit: string;
}

/** A type id as a number, coercing Garmin's occasional numeric strings. */
function coerceTypeId(v: unknown): number | null {
  const n = num(v);
  if (n !== null) return n;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) return Number(v.trim());
  return null;
}

/** Index a prtypes response by type id, tolerating field-name variants. */
function prTypeDefs(types: unknown): Map<number, PrTypeDef> {
  const defs = new Map<number, PrTypeDef>();
  const list = Array.isArray(types)
    ? types
    : isRec(types) && Array.isArray(types.prTypes)
      ? types.prTypes
      : [];
  for (const t of list) {
    if (!isRec(t)) continue;
    const id = coerceTypeId(t.id ?? t.typeId ?? t.prTypeId);
    if (id === null) continue;
    const key = [t.key, t.labelKey, t.prTypeLabelKey, t.name].find(
      (v): v is string => typeof v === "string" && v.length > 0,
    );
    if (!key) continue;
    const sportRaw = t.sport ?? t.sportType ?? t.activityType;
    const sport =
      typeof sportRaw === "string" && sportRaw
        ? sportRaw
        : isRec(sportRaw)
          ? [sportRaw.sportTypeKey, sportRaw.typeKey, sportRaw.key].find(
              (v): v is string => typeof v === "string" && v.length > 0,
            )
          : undefined;
    defs.set(id, {
      label: prLabelFromKey(key),
      labelKey: key,
      ...(sport ? { sport } : {}),
      unit: prUnitFromKey(key),
    });
  }
  return defs;
}

/**
 * Personal records with a label and a unit for `value`, without the
 * duplicated formatted timestamps. Labels come from Garmin's own prtypes
 * definitions when the caller fetched them (`types`), else the record's
 * own label key, else the corroborated fallback table; a type no source
 * knows keeps its typeId with label/unit explicitly unknown.
 * `labelSource` and `unitSource` are separate because they have
 * different provenance: a label can be Garmin's while its unit is only
 * inferred from the label key's wording (Garmin states no unit), and a
 * fallback unit is an estimate, not Garmin's.
 */
export function shapePersonalRecords(raw: unknown, types?: unknown): unknown {
  if (!Array.isArray(raw)) return stripNoise(raw);
  const defs = prTypeDefs(types);
  return raw.map((r) => {
    if (!isRec(r)) return stripNoise(r);
    const typeId = coerceTypeId(r.typeId);
    const fromGarmin = typeId !== null ? defs.get(typeId) : undefined;
    const ownKey =
      typeof r.prTypeLabelKey === "string" && r.prTypeLabelKey ? r.prTypeLabelKey : undefined;
    const fallback = typeId !== null ? KNOWN_PR_TYPES[typeId] : undefined;
    const label =
      fromGarmin?.label ??
      (ownKey ? prLabelFromKey(ownKey) : undefined) ??
      fallback?.label ??
      "unknown";
    const labelSource = fromGarmin
      ? "garmin-prtypes"
      : ownKey
        ? "garmin-record"
        : fallback
          ? "fallback"
          : "unknown";
    const keyUnit = fromGarmin ? fromGarmin.unit : ownKey ? prUnitFromKey(ownKey) : "unknown";
    const unit = keyUnit !== "unknown" ? keyUnit : (fallback?.unit ?? "unknown");
    const unitSource =
      keyUnit !== "unknown"
        ? "inferred-from-label-key"
        : fallback && unit !== "unknown"
          ? "fallback-estimated"
          : "unknown";
    const activityTypeKey = typeKey(r.activityType);
    // A bare string activityType passes only in the known shape, and
    // only when it looks like a type key — never verbatim, where it
    // could carry a name or URL Garmin put there
    const bareTypeKey =
      typeof r.activityType === "string" && /^[a-z][a-z0-9_]{0,63}$/i.test(r.activityType)
        ? r.activityType
        : undefined;
    const value = num(r.value);
    return {
      ...pick(r, [
        "status",
        "activityId",
        "activityName",
        "activityStartDateTimeLocalFormatted",
        // Records with no activity (activityId 0) carry only this date
        "prStartTimeLocalFormatted",
      ]),
      // A 0 (or negative/non-numeric) value is Garmin's "no record"
      // sentinel, not a 0-second record: explicit null, like the other
      // sentinel zeros
      value: value !== null && value > 0 ? round3(value) : null,
      ...(typeId !== null ? { typeId } : {}),
      // Never the nested activityType object verbatim (it can carry IDs)
      ...(activityTypeKey || bareTypeKey
        ? { activityType: { typeKey: activityTypeKey ?? bareTypeKey } }
        : {}),
      label,
      unit,
      ...((fromGarmin?.labelKey ?? ownKey) ? { labelKey: fromGarmin?.labelKey ?? ownKey } : {}),
      ...(fromGarmin?.sport ? { sport: fromGarmin.sport } : {}),
      labelSource,
      unitSource,
    };
  });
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
