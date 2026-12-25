/**
 * A day's highest Body Battery level, from the readings ([time, level]) in Garmin's daily
 * report. The report's `charged` isn't a level: it's the points gained that day.
 */
export function bodyBatteryHigh(day: Record<string, unknown> | undefined): number | null {
  const readings = day?.bodyBatteryValuesArray;
  const levels = (Array.isArray(readings) ? readings : [])
    .map((r: unknown) => (Array.isArray(r) ? r[1] : null))
    .filter((v): v is number => typeof v === "number");
  return levels.length ? Math.max(...levels) : null;
}
