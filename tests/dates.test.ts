import { afterEach, describe, expect, it } from "vitest";
import { daysUpTo, formatDate, pagesUpTo, parseDate } from "../src/lib/dates.ts";

const TZ = process.env.TZ;
afterEach(() => {
  if (TZ === undefined) delete process.env.TZ;
  else process.env.TZ = TZ;
});

/** Days from 1 January 1970, to check that dates follow each other */
const dayNumber = (d: string) => Date.parse(d) / 86_400_000;

// Santiago changes its clocks at midnight, so that day has no 00:00
describe.each(["Europe/Helsinki", "Asia/Taipei", "America/Santiago"])("days in %s", (zone) => {
  it("ends on the day asked for and leaves none out, on every date of three years", () => {
    process.env.TZ = zone;
    for (let d = new Date(2026, 0, 1, 12); d.getFullYear() < 2029; d.setDate(d.getDate() + 1)) {
      const end = parseDate(formatDate(d));
      for (const n of [7, 14, 30]) {
        const days = daysUpTo(end, n);
        expect(days.at(-1)).toBe(formatDate(d));
        expect(days.map(dayNumber)).toEqual(days.map((_, i) => dayNumber(days[0]!) + i));

        // In pages: the same days, none twice, and no more pages than needed
        const pages = pagesUpTo(end, n, 28);
        expect(pages).toHaveLength(Math.ceil(n / 28));
        const paged = pages.flatMap(([first, last]) =>
          daysUpTo(parseDate(last), dayNumber(last) - dayNumber(first) + 1),
        );
        expect(paged).toEqual(days);
      }
    }
  });
});
