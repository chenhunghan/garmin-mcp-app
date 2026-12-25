import { describe, expect, it } from "vitest";
import { bodyBatteryHigh } from "../src/lib/body-battery.ts";
import { shapeBodyBattery } from "../src/lib/shape.ts";

/** A day as the tools answer it to a view */
const day = (raw: Record<string, unknown>) =>
  (shapeBodyBattery([{ date: "2026-12-20", ...raw }]) as Record<string, unknown>[])[0];

describe("bodyBatteryHigh", () => {
  it("is the day's highest level, not the points gained", () => {
    const readings = [24, 90, 96, 71, 41].map((level, i) => [
      1_766_188_800_000 + i * 180_000,
      level,
    ]);
    expect(
      bodyBatteryHigh(day({ charged: 89, drained: 72, bodyBatteryValuesArray: readings })),
    ).toBe(96);
  });

  it("is missing, not 0, on a day without readings", () => {
    expect(bodyBatteryHigh(day({ charged: 0, bodyBatteryValuesArray: [] }))).toBeNull();
    expect(
      bodyBatteryHigh(day({ bodyBatteryValuesArray: [[1_766_188_800_000, null]] })),
    ).toBeNull();
    expect(bodyBatteryHigh(day({ charged: 12 }))).toBeNull();
    expect(bodyBatteryHigh(undefined)).toBeNull();
  });
});
