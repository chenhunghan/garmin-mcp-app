/**
 * Local calendar dates. Garmin dates (YYYY-MM-DD) are the user's local days;
 * toISOString() would print UTC and land on the previous day east of UTC.
 */
export function formatDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Parse YYYY-MM-DD as local midnight (new Date("YYYY-MM-DD") would be UTC). */
export function parseDate(s: string): Date {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

/** The n days up to and including `end`, oldest first. */
export function daysUpTo(end: Date, n: number): string[] {
  return Array.from({ length: n }, (_, i) =>
    formatDate(new Date(end.getFullYear(), end.getMonth(), end.getDate() - n + 1 + i)),
  );
}

/** The same days as [first, last] pages of at most `size` days, for tools that take a range. */
export function pagesUpTo(end: Date, n: number, size: number): [string, string][] {
  const days = daysUpTo(end, n);
  const pages: [string, string][] = [];
  for (let i = 0; i < n; i += size) pages.push([days[i]!, days[Math.min(i + size, n) - 1]!]);
  return pages;
}
