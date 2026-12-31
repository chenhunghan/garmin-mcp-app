export { GarminClient, type GarminCourse } from "./client.ts";

export { computeKmSplits, type KmSplit } from "./splits.ts";
export {
  buildWorkout,
  estimateSteps,
  parsePace,
  paceToSpeed,
  type WorkoutSpec,
  type WorkoutSpecStep,
  type SimpleStep,
  type RepeatStep,
  type StepKind,
  type StepDuration,
  type StepTarget,
  type WorkoutSport,
  type GarminWorkout,
  type GarminStep,
} from "./workout-builder.ts";
export {
  METRICS,
  METRIC_KEYS,
  SeriesFetcher,
  addDays,
  clean,
  fetchMetricSeries,
  isMetricKey,
  metricRequests,
  normalize,
  pagesBackwards,
  seriesRange,
  summarizeSeries,
  toWeekly,
  type Granularity,
  type MetricInfo,
  type MetricKey,
  type MetricSeries,
  type SeriesPoint,
  type SeriesRange,
  type SeriesSummary,
  type TrendDirection,
} from "./series.ts";
export type { SavedTokens, TokenStorage } from "./storage.ts";

export type {
  OAuth1Token,
  OAuth2Token,
  GarminClientConfig,
  LoginResult,
  MfaState,
  OAuthConsumer,
} from "./types.ts";

export {
  GarminError,
  GarminAuthError,
  GarminApiError,
  GarminMfaRequiredError,
  GarminRateLimitError,
  GarminRefusedError,
  GarminNetworkError,
  GarminStorageError,
  GarminTokenExpiredError,
  GarminUnconfirmedError,
} from "./errors.ts";
