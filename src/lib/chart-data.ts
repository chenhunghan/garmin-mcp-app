/**
 * Pure chart-data models shared by the app charts, kept out of the .tsx
 * files so the gap/basis rules are unit-testable without rendering.
 */

const positive = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;

/**
 * One night's HRV, or null for a gap. `weeklyAvg` is never a nightly
 * point: shapeHrv nulls a missing lastNightAvg, and plotting the weekly
 * average in its place would fabricate a nightly reading (and a flat
 * line of weekly values on a watch-off week). Alternate nightly field
 * names from older payloads are still nightly, so they may fill in.
 */
export function nightlyHrvValue(entry: Record<string, unknown>): number | null {
  return positive(entry.lastNightAvg) ?? positive(entry.hrvValue) ?? positive(entry.nightlyAvg);
}

export interface HrZonePoint {
  zone: string;
  zoneNumber: number;
  seconds: number;
  minutes: number;
  zoneLowBoundary: number;
  formatted: string;
  percentage: number;
  /** What `percentage` is a share of: the activity, or only zoned time */
  percentageBasis: "activity" | "zoned time";
}

export interface HrZonesChartModel {
  points: HrZonePoint[];
  /** The total shown in the header, labeled for what it actually is */
  totalSeconds: number;
  totalLabel: "Total" | "Zoned time";
  warning: string | null;
  /** Set when there is nothing honest to plot (missing/invalid zones) */
  unavailable: string | null;
}

interface HrZonesResultLike {
  zones?: Array<{
    zoneNumber?: unknown;
    secsInZone?: unknown;
    zoneLowBoundary?: unknown;
  }>;
  totalSecondsInZones?: number | null;
  activityDurationSeconds?: number | null;
  belowZone1Seconds?: number | null;
  unavailableReason?: string;
}

function formatSecsToMMSS(secs: number): string {
  const totalSecs = Math.round(secs);
  const m = Math.floor(totalSecs / 60);
  const s = totalSecs % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * HR-zones bars with an honest percentage basis. Percentages are of the
 * whole activity only when its duration is known and the zones fit
 * inside it (below-Zone-1 time then shows as its own bar). When the
 * duration is unavailable or the zone seconds exceed it, the zoned
 * total must not be presented as the activity total: the header says
 * "Zoned time", percentages are labeled as of zoned time, and a warning
 * says below-Zone-1 time is unknown. Missing/invalid/all-zero zones are
 * unavailable, never renormalized bars.
 */
export function hrZonesChartModel(result: HrZonesResultLike | null): HrZonesChartModel {
  const unavailable = (reason: string): HrZonesChartModel => ({
    points: [],
    totalSeconds: 0,
    totalLabel: "Zoned time",
    warning: null,
    unavailable: reason,
  });
  const zones = result?.zones ?? [];
  if (!result || zones.length === 0)
    return unavailable(result?.unavailableReason ?? "No HR zone data available for this activity");
  const valid = zones.every(
    (z) =>
      typeof z.zoneNumber === "number" &&
      Number.isInteger(z.zoneNumber) &&
      z.zoneNumber >= 1 &&
      typeof z.secsInZone === "number" &&
      Number.isFinite(z.secsInZone) &&
      z.secsInZone >= 0,
  );
  if (!valid)
    return unavailable(
      result.unavailableReason ?? "Garmin returned invalid HR zone data for this activity",
    );
  const zonedTotal =
    typeof result.totalSecondsInZones === "number" && Number.isFinite(result.totalSecondsInZones)
      ? result.totalSecondsInZones
      : zones.reduce((sum, z) => sum + (z.secsInZone as number), 0);
  if (result.totalSecondsInZones === null || zonedTotal <= 0)
    return unavailable(
      result.unavailableReason ?? "No HR time-in-zones recorded for this activity",
    );

  const duration =
    typeof result.activityDurationSeconds === "number" &&
    Number.isFinite(result.activityDurationSeconds) &&
    result.activityDurationSeconds > 0
      ? result.activityDurationSeconds
      : null;
  const below =
    typeof result.belowZone1Seconds === "number" && result.belowZone1Seconds >= 0
      ? result.belowZone1Seconds
      : null;
  const exceeds = duration !== null && zonedTotal > duration;
  const basis: HrZonePoint["percentageBasis"] =
    duration !== null && !exceeds ? "activity" : "zoned time";
  const total = basis === "activity" ? duration! : zonedTotal;
  const warning = exceeds
    ? "Zone seconds exceed the activity duration in Garmin's data; percentages are of zoned time, not the whole activity."
    : duration === null
      ? "Activity duration unavailable, so below-Zone-1 time is unknown; percentages are of zoned time only, not the whole activity."
      : null;

  const point = (
    zone: string,
    zoneNumber: number,
    seconds: number,
    zoneLowBoundary: number,
  ): HrZonePoint => ({
    zone,
    zoneNumber,
    seconds,
    minutes: seconds / 60,
    zoneLowBoundary,
    formatted: formatSecsToMMSS(seconds),
    percentage: total > 0 ? (seconds / total) * 100 : 0,
    percentageBasis: basis,
  });
  const points: HrZonePoint[] = [
    ...(basis === "activity" && below !== null && below > 0
      ? [point("Below Zone 1", 0, below, 0)]
      : []),
    ...zones.map((z) => {
      const floor = typeof z.zoneLowBoundary === "number" ? z.zoneLowBoundary : 0;
      return point(
        `Zone ${z.zoneNumber} (${floor}+ bpm)`,
        z.zoneNumber as number,
        z.secsInZone as number,
        floor,
      );
    }),
  ];
  return {
    points,
    totalSeconds: total,
    totalLabel: basis === "activity" ? "Total" : "Zoned time",
    warning,
    unavailable: null,
  };
}
