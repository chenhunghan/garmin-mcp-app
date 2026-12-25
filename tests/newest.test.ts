import { describe, expect, it } from "vitest";
import { newestOnly } from "../src/lib/newest.ts";

describe("newestOnly", () => {
  /** A chart that asks for a range, with answers that arrive when the test says so */
  function chart() {
    const begin = newestOnly();
    const shown: string[] = [];
    const answers: Record<string, () => void> = {};
    const pick = async (range: string) => {
      const isNewest = begin();
      await new Promise<void>((resolve) => (answers[range] = resolve));
      if (isNewest()) shown.push(range);
    };
    return { pick, shown, answer: async (range: string) => (answers[range]!(), await null) };
  }

  it("drops the answer for an earlier range that arrives last", async () => {
    const c = chart();
    void c.pick("30 days");
    void c.pick("7 days");
    await c.answer("7 days");
    await c.answer("30 days");
    expect(c.shown).toEqual(["7 days"]);
  });

  it("keeps each chart's requests apart", async () => {
    const [a, b] = [chart(), chart()];
    void a.pick("30 days");
    void b.pick("7 days");
    await a.answer("30 days");
    expect(a.shown).toEqual(["30 days"]);
  });
});
