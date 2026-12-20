import { describe, expect, it, vi } from "vitest";
import {
  GarminApiError,
  GarminAuthError,
  GarminRateLimitError,
  GarminTokenExpiredError,
} from "garmin-connect";
import { collectGearStats } from "../src/lib/gear-stats.ts";

const uuids = ["a", "b", "c", "d", "e", "f"];

describe("collectGearStats", () => {
  it("fetches every UUID, four at a time, keyed by UUID", async () => {
    let inFlight = 0;
    let most = 0;
    const getStats = vi.fn(async (u: string) => {
      most = Math.max(most, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return { totalActivities: u.charCodeAt(0) };
    });
    const stats = await collectGearStats(uuids, getStats);
    expect(getStats).toHaveBeenCalledTimes(6);
    expect(most).toBe(4);
    expect([...stats.keys()]).toEqual(uuids);
    expect(stats.get("c")).toEqual({ totalActivities: 99 });
  });

  it("leaves a failed item out and keeps the rest", async () => {
    const stats = await collectGearStats(uuids, async (u) => {
      if (u === "b") throw new GarminApiError(500, "Server Error");
      return { u };
    });
    expect([...stats.keys()]).toEqual(["a", "c", "d", "e", "f"]);
  });

  it("stops after a rate-limited batch and keeps what it fetched", async () => {
    const getStats = vi.fn(async (u: string) => {
      if (u === "c") throw new GarminRateLimitError();
      return { u };
    });
    const stats = await collectGearStats(uuids, getStats);
    expect(getStats).toHaveBeenCalledTimes(4); // the second batch is never sent
    expect([...stats.keys()]).toEqual(["a", "b", "d"]);
  });

  it.each([new GarminAuthError("signed out"), new GarminTokenExpiredError("expired")])(
    "rethrows %s so the tool asks the user to sign in",
    async (err) => {
      await expect(
        collectGearStats(uuids, async (u) => {
          if (u === "a") throw err;
          return {};
        }),
      ).rejects.toBe(err);
    },
  );

  it("sends nothing for no UUIDs", async () => {
    const getStats = vi.fn();
    expect((await collectGearStats([], getStats)).size).toBe(0);
    expect(getStats).not.toHaveBeenCalled();
  });
});
