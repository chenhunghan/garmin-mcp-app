import { GarminAuthError, GarminRateLimitError, GarminTokenExpiredError } from "garmin-connect";

/** Stats requests sent at once. */
const BATCH = 4;

/**
 * Lifetime stats for each gear UUID, by UUID, `BATCH` requests at a time.
 * One failed item just has no entry; a 429 stops further batches and keeps
 * what was fetched; an auth/expired-token error is rethrown so the tool can
 * answer with sign-in guidance instead of success without usage.
 */
export async function collectGearStats(
  uuids: readonly string[],
  getStats: (uuid: string) => Promise<unknown>,
): Promise<Map<string, unknown>> {
  const stats = new Map<string, unknown>();
  for (let i = 0; i < uuids.length; i += BATCH) {
    const batch = uuids.slice(i, i + BATCH);
    const results = await Promise.allSettled(batch.map((u) => getStats(u)));
    results.forEach((r, j) => r.status === "fulfilled" && stats.set(batch[j]!, r.value));
    const reasons = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    const auth = reasons.find(
      (e) => e instanceof GarminAuthError || e instanceof GarminTokenExpiredError,
    );
    if (auth) throw auth;
    if (reasons.some((e) => e instanceof GarminRateLimitError)) break;
  }
  return stats;
}
