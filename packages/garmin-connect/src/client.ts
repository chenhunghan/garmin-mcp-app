import type {
  OAuth1Token,
  OAuth2Token,
  GarminClientConfig,
  LoginResult,
  MfaState,
} from "./types.ts";
import type { SavedTokens, TokenStorage } from "./storage.ts";
import { issuedAt, lazyFileTokenStorage } from "./storage.ts";
import {
  GarminApiError,
  GarminAuthError,
  GarminError,
  GarminNetworkError,
  GarminRateLimitError,
  GarminStorageError,
  GarminTokenExpiredError,
  GarminUnconfirmedError,
} from "./errors.ts";
import { fetchWithin } from "./fetch-within.ts";
import * as sso from "./sso.ts";
import * as oauth from "./oauth.ts";

/**
 * A Garmin course record, as returned by the course import (unsaved,
 * `courseId: null`) and by creating one. Garmin owns the full shape; only
 * the fields callers here rely on are named, the rest passes through.
 */
export type GarminCourse = Record<string, unknown> & {
  courseId?: number | null;
  courseName?: string;
  distanceMeter?: number;
  elevationGainMeter?: number;
  geoPoints?: unknown[];
};

const DEFAULT_DOMAIN = "garmin.com";
const DEFAULT_USER_AGENT = "com.garmin.android.apps.connectmobile";

type Method = "GET" | "POST" | "PUT" | "DELETE";

/** Why Node couldn't connect at all, so nothing was sent. Any later failure can come after Garmin got the request. */
const NOT_CONNECTED = new Set([
  "ENOTFOUND",
  "EAI_AGAIN",
  "ECONNREFUSED",
  "UND_ERR_CONNECT_TIMEOUT",
]);

export class GarminClient {
  private oauth1Token: OAuth1Token | null = null;
  private oauth2Token: OAuth2Token | null = null;
  /** Bumped by every sign-in and logout: a refresh that started before one mustn't save over it */
  private tokenEpoch = 0;
  /** Token storage calls run one at a time, so a logout can't land in the middle of a save */
  private storageQueue: Promise<unknown> = Promise.resolve();
  private storage: TokenStorage;
  private domain: string;
  private userAgent: string;
  private oauthConsumerOverride;
  private pendingMfaState: MfaState | null = null;

  constructor(config?: GarminClientConfig) {
    this.domain = config?.domain ?? DEFAULT_DOMAIN;
    this.userAgent = config?.userAgent ?? DEFAULT_USER_AGENT;
    this.oauthConsumerOverride = config?.oauthConsumer;

    if (config?.storage) {
      this.storage = config.storage;
    } else {
      this.storage = lazyFileTokenStorage(config?.storagePath ?? "~/.garminconnect");
    }
  }

  // ── Authentication ────────────────────────────────────

  async login(email: string, password: string): Promise<LoginResult> {
    const ssoConfig = { domain: this.domain, userAgent: this.userAgent };
    const result = await sso.login(email, password, ssoConfig);

    if (result.status === "needs_mfa") {
      this.pendingMfaState = result.mfaState;
      return { status: "needs_mfa", mfaState: result.mfaState };
    }

    const { oauth1, oauth2 } = await this.exchangeAndSave(result.ticket);
    return { status: "success", oauth1, oauth2 };
  }

  async submitMfa(mfaCode: string, mfaState?: MfaState): Promise<void> {
    const state = mfaState ?? this.pendingMfaState;
    if (!state) throw new GarminAuthError("No pending MFA state");

    const ssoConfig = { domain: this.domain, userAgent: this.userAgent };
    const result = await sso.submitMfa(mfaCode, state, ssoConfig);
    await this.exchangeAndSave(result.ticket);
    this.pendingMfaState = null;
  }

  /**
   * Signs in with the saved tokens. Call it again before each piece of work
   * when other processes share the storage: it picks up their sign-ins,
   * logouts and refreshes.
   */
  async resume(): Promise<void> {
    this.invalidateActivityTypes();
    const epoch = this.tokenEpoch;
    const saved = await this.serialized(() => this.storage.load());
    if (epoch !== this.tokenEpoch) {
      // Logged out or signed in while loading: that wins over what was loaded
      if (!this.isAuthenticated) throw new GarminAuthError("Signed out while loading tokens");
    } else {
      this.adopt(saved);
      if (!saved) throw new GarminAuthError("No saved tokens found");
    }

    if (this.isOAuth2Expired() || saved?.oauth2 === null) {
      await this.refreshOAuth2();
    }
  }

  get isAuthenticated(): boolean {
    return this.oauth1Token !== null && this.oauth2Token !== null;
  }

  async getAccessToken(): Promise<string> {
    if (!this.oauth2Token || !this.oauth1Token) {
      throw new GarminAuthError("Not authenticated");
    }
    if (this.isOAuth2Expired() && !(await this.reload(this.oauth2Token.access_token))) {
      await this.refreshOAuth2();
    }
    return this.oauth2Token.access_token;
  }

  get tokens(): { oauth1: OAuth1Token | null; oauth2: OAuth2Token | null } {
    return { oauth1: this.oauth1Token, oauth2: this.oauth2Token };
  }

  async logout(): Promise<void> {
    this.tokenEpoch++;
    this.profileIds = null;
    this.invalidateActivityTypes();
    this.oauth1Token = null;
    this.oauth2Token = null;
    await this.serialized(() => this.storage.clear());
  }

  /**
   * This client for one piece of work with several requests: all are made for
   * the account that's signed in now, and refused once that changed. An answer
   * never mixes two accounts, nor does a change meant for one reach the other.
   */
  pinned(): GarminClient {
    const epoch = this.tokenEpoch;
    return Object.create(this, {
      tokens: { value: this.tokens },
      connectapi: {
        value: (path: string, method?: Method, body?: unknown) =>
          this.request(epoch, path, method, body),
      },
      getProfileIds: { value: () => this.getProfileIds(epoch) },
    });
  }

  // ── Garmin Connect API ────────────────────────────────

  async connectapi<T = unknown>(path: string, method?: Method, body?: unknown): Promise<T> {
    return this.request(this.tokenEpoch, path, method, body);
  }

  private async request<T>(
    epoch: number,
    path: string,
    method: Method = "GET",
    body?: unknown,
  ): Promise<T> {
    const send = (token: string) => {
      if (epoch !== this.tokenEpoch) {
        throw new GarminAuthError("The sign-in changed while the request was running");
      }
      return this.makeApiRequest(path, method, body, token);
    };
    const accessToken = await this.getAccessToken();
    let resp = await send(accessToken);

    if (resp.status === 401 && (await this.reload(accessToken))) {
      resp = await send(this.oauth2Token!.access_token);
    }
    if (resp.status === 401) {
      // Discard the rejected response body before retrying.
      await resp.body?.cancel().catch(() => undefined);
      await this.refreshOAuth2();
      resp = await send(this.oauth2Token!.access_token);
      if (resp.status === 401) {
        await resp.body?.cancel().catch(() => undefined);
        throw new GarminTokenExpiredError("Token rejected after refresh");
      }
    }

    if (resp.status === 429) {
      const detail = await readErrorDetail(resp);
      throw new GarminRateLimitError(detail ? `Rate limit exceeded: ${detail}` : undefined);
    }
    const change = method !== "GET";
    if (!resp.ok) {
      const failed = new GarminApiError(resp.status, resp.statusText, await readErrorDetail(resp));
      // A 4xx refuses the change; a 5xx, or a gateway's 408, can also come after it was made
      const unclear = resp.status >= 500 || resp.status === 408;
      throw change && unclear ? new GarminUnconfirmedError(failed.message) : failed;
    }

    if (resp.status === 204 || resp.headers.get("content-length") === "0") {
      return undefined as T;
    }
    let text: string;
    try {
      text = await resp.text();
    } catch (err) {
      // A stream/read failure is a network failure, not a non-JSON body;
      // for a change it also leaves the outcome unconfirmed.
      if (change) throw new GarminUnconfirmedError("its answer couldn't be read");
      const reason = err instanceof Error ? err.message : String(err);
      throw new GarminNetworkError(
        `Reading Garmin's response for ${method} ${path} failed: ${reason}`,
      );
    }
    // Chunked responses carry no content-length, so an empty (or
    // whitespace-only) 200 reaches here; it means "no content", like a 204.
    if (!text.trim()) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      // A change whose answer can't be read may still have been made;
      // a read is told as before (the SyntaxError), so it can be asked again.
      if (change) throw new GarminUnconfirmedError("its answer couldn't be read");
      throw err;
    }
  }

  // ── API Methods (date format: "YYYY-MM-DD") ──────────

  async getUserProfile(): Promise<unknown> {
    return this.connectapi("/userprofile-service/socialProfile");
  }

  async getFullName(): Promise<string> {
    const profile = (await this.connectapi("/userprofile-service/socialProfile")) as Record<
      string,
      unknown
    >;
    return (profile.displayName as string) ?? (profile.fullName as string) ?? "Unknown";
  }

  async getUserSummary(date: string): Promise<unknown> {
    return this.connectapi(`/usersummary-service/usersummary/daily?calendarDate=${date}`);
  }

  async getSteps(date: string, endDate?: string): Promise<unknown> {
    return this.connectapi(`/usersummary-service/stats/steps/daily/${date}/${endDate ?? date}`);
  }

  async getHeartRates(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/dailyHeartRate?date=${date}`);
  }

  async getSleepData(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/dailySleepData?date=${date}`);
  }

  async getStressData(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/dailyStress/${date}`);
  }

  async getBodyComposition(date: string): Promise<unknown> {
    return this.connectapi(`/weight-service/weight/dateRange?startDate=${date}&endDate=${date}`);
  }

  async getActivities(start = 0, limit = 20): Promise<unknown> {
    return this.connectapi(
      `/activitylist-service/activities/search/activities?start=${start}&limit=${limit}`,
    );
  }

  async getActivityDetails(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}`);
  }

  // ── Recovery & Readiness ─────────────────────────────

  async getTrainingReadiness(date: string): Promise<unknown> {
    return this.connectapi(`/metrics-service/metrics/trainingreadiness/${date}`);
  }

  async getTrainingStatus(date: string): Promise<unknown> {
    return this.connectapi(`/mobile-gateway/usersummary/trainingstatus/latest/${date}`);
  }

  async getHrvData(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/hrv-service/hrv/daily/${startDate}/${endDate}`);
  }

  async getBodyBattery(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(
      `/wellness-service/wellness/bodyBattery/reports/daily?startDate=${startDate}&endDate=${endDate}`,
    );
  }

  // ── Activity Deep Dive ──────────────────────────────

  async getActivitySplits(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}/splits`);
  }

  async getActivityHrZones(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}/hrTimeInZones`);
  }

  // ── Fitness Benchmarks ──────────────────────────────

  async getVo2Max(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/metrics-service/metrics/maxmet/daily/${startDate}/${endDate}`);
  }

  async getRacePredictions(): Promise<unknown> {
    const { displayName } = await this.getProfileIds();
    return this.connectapi(`/metrics-service/metrics/racepredictions/latest/${displayName}`);
  }

  async getUserSettings(): Promise<unknown> {
    return this.connectapi("/userprofile-service/userprofile/user-settings");
  }

  async getHydrationData(date: string): Promise<unknown> {
    return this.connectapi(`/usersummary-service/usersummary/hydration/daily/${date}`);
  }

  async getDeviceLastUsed(): Promise<unknown> {
    return this.connectapi("/device-service/deviceservice/mylastused");
  }

  // ── Daily Wellness ──────────────────────────────────

  async getRespiration(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/daily/respiration/${date}`);
  }

  async getSpo2(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/daily/spo2/${date}`);
  }

  async getIntensityMinutes(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/daily/im/${date}`);
  }

  async getFloors(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/floorsChartData/daily/${date}`);
  }

  async getRestingHeartRate(startDate: string, endDate?: string): Promise<unknown> {
    const { displayName } = await this.getProfileIds();
    return this.connectapi(
      `/userstats-service/wellness/daily/${displayName}?fromDate=${startDate}&untilDate=${endDate ?? startDate}&metricId=60`,
    );
  }

  async getBodyBatteryEvents(date: string): Promise<unknown> {
    return this.connectapi(`/wellness-service/wellness/bodyBattery/events/${date}`);
  }

  async getWeighIns(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/weight-service/weight/range/${startDate}/${endDate}?includeAll=true`);
  }

  // ── Weekly Trends ───────────────────────────────────

  async getWeeklySteps(endDate: string, weeks = 12): Promise<unknown> {
    return this.connectapi(`/usersummary-service/stats/steps/weekly/${endDate}/${weeks}`);
  }

  async getWeeklyStress(endDate: string, weeks = 12): Promise<unknown> {
    return this.connectapi(`/usersummary-service/stats/stress/weekly/${endDate}/${weeks}`);
  }

  async getWeeklyIntensityMinutes(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/usersummary-service/stats/im/weekly/${startDate}/${endDate}`);
  }

  // ── Long-range series (see series.ts for paging) ────

  /**
   * Nightly sleep stats (score, duration, stages, overnight HRV) per day.
   * Garmin rejects ranges over 28 days (400).
   */
  async getSleepStats(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/sleep-service/stats/sleep/daily/${startDate}/${endDate}`);
  }

  /** Average stress per day. Max 28 days per request. */
  async getDailyStressStats(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(`/usersummary-service/stats/stress/daily/${startDate}/${endDate}`);
  }

  /**
   * Training status history: one row per day (despite the path) with acute
   * load and its optimal range, per device. A year fits in one request.
   */
  async getTrainingStatusRange(startDate: string, endDate: string): Promise<unknown> {
    return this.connectapi(
      `/mobile-gateway/usersummary/trainingstatus/weekly/${startDate}/${endDate}`,
    );
  }

  // ── Performance Metrics ─────────────────────────────

  async getEnduranceScore(startDate: string, endDate?: string): Promise<unknown> {
    if (!endDate) {
      return this.connectapi(`/metrics-service/metrics/endurancescore?calendarDate=${startDate}`);
    }
    return this.connectapi(
      `/metrics-service/metrics/endurancescore/stats?startDate=${startDate}&endDate=${endDate}&aggregation=weekly`,
    );
  }

  async getHillScore(startDate: string, endDate?: string): Promise<unknown> {
    if (!endDate) {
      return this.connectapi(`/metrics-service/metrics/hillscore?calendarDate=${startDate}`);
    }
    return this.connectapi(
      `/metrics-service/metrics/hillscore/stats?startDate=${startDate}&endDate=${endDate}&aggregation=weekly`,
    );
  }

  async getRunningTolerance(
    startDate: string,
    endDate: string,
    aggregation: "daily" | "weekly" = "weekly",
  ): Promise<unknown> {
    return this.connectapi(
      `/metrics-service/metrics/runningtolerance/stats?startDate=${startDate}&endDate=${endDate}&aggregation=${aggregation}`,
    );
  }

  async getLactateThreshold(): Promise<unknown> {
    return this.connectapi("/biometric-service/biometric/latestLactateThreshold");
  }

  async getCyclingFtp(): Promise<unknown> {
    return this.connectapi("/biometric-service/biometric/latestFunctionalThresholdPower/CYCLING");
  }

  async getHeartRateZones(): Promise<unknown> {
    return this.connectapi("/biometric-service/heartRateZones");
  }

  async getFitnessAge(date: string): Promise<unknown> {
    return this.connectapi(`/fitnessage-service/fitnessage/${date}`);
  }

  async getPersonalRecords(): Promise<unknown> {
    const { displayName } = await this.getProfileIds();
    return this.connectapi(`/personalrecord-service/personalrecord/prs/${displayName}`);
  }

  async getProgressSummary(
    startDate: string,
    endDate: string,
    metric = "distance",
  ): Promise<unknown> {
    return this.connectapi(
      `/fitnessstats-service/activity?startDate=${startDate}&endDate=${endDate}&aggregation=lifetime&groupByParentActivityType=true&metric=${metric}`,
    );
  }

  // ── Activities (extended) ───────────────────────────

  async getActivitiesByDate(
    startDate: string,
    endDate?: string,
    activityType?: string,
    start = 0,
    limit = 20,
  ): Promise<unknown> {
    const params = new URLSearchParams({
      startDate,
      start: String(start),
      limit: String(limit),
    });
    if (endDate) params.set("endDate", endDate);
    if (activityType) params.set("activityType", activityType);
    return this.connectapi(`/activitylist-service/activities/search/activities?${params}`);
  }

  async getActivityChartDetails(
    activityId: string | number,
    maxChartSize = 2000,
  ): Promise<unknown> {
    return this.connectapi(
      `/activity-service/activity/${activityId}/details?maxChartSize=${maxChartSize}&maxPolylineSize=0`,
    );
  }

  async getActivityTypedSplits(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}/typedsplits`);
  }

  async getActivityWeather(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}/weather`);
  }

  async getActivityExerciseSets(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/activity-service/activity/${activityId}/exerciseSets`);
  }

  async getActivityGear(activityId: string | number): Promise<unknown> {
    return this.connectapi(`/gear-service/gear/filterGear?activityId=${activityId}`);
  }

  async getActivityTypes(): Promise<unknown> {
    // The catalogue is effectively static; cache it for the session (course
    // tools resolve type IDs and label list results from it). The promise
    // itself is cached so concurrent callers share one fetch, but only a
    // non-empty array stays cached: an empty or malformed catalogue must
    // not poison the session, and a failed fetch must be retryable.
    if (!this.activityTypesPromise) {
      const generation = this.activityTypesGeneration;
      const promise: Promise<unknown> = this.connectapi("/activity-service/activity/activityTypes");
      this.activityTypesPromise = promise;
      // Attached before any caller awaits, so an uncacheable result (or a
      // failure) is evicted before the next call can see it.
      promise.then(
        (result) => {
          if (!Array.isArray(result) || result.length === 0) {
            this.clearActivityTypesPromise(promise, generation);
          }
        },
        () => this.clearActivityTypesPromise(promise, generation),
      );
    }
    const result = await this.activityTypesPromise;
    // A copy, so a caller mutating the array cannot corrupt the cache.
    return Array.isArray(result) ? [...result] : result;
  }

  // ── Devices, Gear, Goals & Plans ────────────────────

  async getDevices(): Promise<unknown> {
    return this.connectapi("/device-service/deviceregistration/devices");
  }

  async getPrimaryTrainingDevice(): Promise<unknown> {
    return this.connectapi("/web-gateway/device-info/primary-training-device");
  }

  async getGear(): Promise<unknown> {
    const { profileId } = await this.getProfileIds();
    return this.connectapi(`/gear-service/gear/filterGear?userProfilePk=${profileId}`);
  }

  /** Lifetime use of one gear item: `totalDistance` (meters) and `totalActivities`. */
  async getGearStats(gearUuid: string): Promise<unknown> {
    return this.connectapi(`/gear-service/gear/stats/${encodeURIComponent(gearUuid)}`);
  }

  async getGoals(status: "active" | "future" | "past" = "active"): Promise<unknown> {
    return this.connectapi(
      `/goal-service/goal/goals?status=${status}&start=1&limit=30&sortOrder=asc`,
    );
  }

  async getTrainingPlans(): Promise<unknown> {
    return this.connectapi("/trainingplan-service/trainingplan/plans");
  }

  /** Training plans active on a date: `{ trainingPlanList }` (empty without a plan). */
  async getActiveTrainingPlans(date: string): Promise<unknown> {
    return this.connectapi(`/trainingplan-service/trainingplan/active-plans?startDate=${date}`);
  }

  /** An adaptive plan (Garmin Coach, `trainingPlanCategory: "FBT_ADAPTIVE"`) with phases and tasks. */
  async getAdaptiveTrainingPlan(planId: string | number): Promise<unknown> {
    return this.connectapi(`/trainingplan-service/trainingplan/fbt-adaptive/${planId}`);
  }

  /** Any other plan (e.g. `"ITP"`) with its tasks. */
  async getPhasedTrainingPlan(planId: string | number): Promise<unknown> {
    return this.connectapi(`/trainingplan-service/trainingplan/phased/${planId}`);
  }

  /** Calendar for a month (1-12), including scheduled workouts. */
  async getCalendar(year: number, month: number): Promise<unknown> {
    return this.connectapi(`/calendar-service/year/${year}/month/${month - 1}`);
  }

  // ── Workouts ──────────────────────────────────────────

  async getWorkouts(start = 0, limit = 20): Promise<unknown> {
    return this.connectapi(`/workout-service/workouts?start=${start}&limit=${limit}`);
  }

  async getWorkout(workoutId: string | number): Promise<unknown> {
    return this.connectapi(`/workout-service/workout/${workoutId}`);
  }

  async createWorkout(workout: Record<string, unknown>): Promise<unknown> {
    return this.connectapi("/workout-service/workout", "POST", workout);
  }

  async updateWorkout(
    workoutId: string | number,
    workout: Record<string, unknown>,
  ): Promise<unknown> {
    return this.connectapi(`/workout-service/workout/${workoutId}`, "PUT", workout);
  }

  async deleteWorkout(workoutId: string | number): Promise<unknown> {
    return this.connectapi(`/workout-service/workout/${workoutId}`, "DELETE");
  }

  async scheduleWorkout(workoutId: string | number, date: string): Promise<unknown> {
    return this.connectapi(`/workout-service/schedule/${workoutId}`, "POST", { date });
  }

  /**
   * Remove one scheduled instance from the calendar; the workout itself is kept.
   * `scheduleId` is the calendar entry's ID (`workoutScheduleId` from
   * scheduleWorkout, `id` of a calendar workout item), not the workout's ID.
   */
  async unscheduleWorkout(scheduleId: string | number): Promise<unknown> {
    return this.connectapi(`/workout-service/schedule/${scheduleId}`, "DELETE");
  }

  // ── Courses ───────────────────────────────────────────

  /**
   * Parse a GPX track into an unsaved course (`courseId: null`, resampled
   * `geoPoints`). Saves nothing; pass the result (with name/activity/privacy
   * overlaid) to createCourse to persist it.
   */
  async importCourseGpx(gpxText: string): Promise<GarminCourse> {
    const form = new FormData();
    form.append("file", new Blob([gpxText], { type: "application/gpx+xml" }), "course.gpx");
    return this.connectapi<GarminCourse>("/course-service/course/import", "POST", form);
  }

  /** Save a course record (e.g. an importCourseGpx result with fields overlaid). */
  async createCourse(course: Record<string, unknown>): Promise<GarminCourse> {
    return this.connectapi<GarminCourse>("/course-service/course", "POST", course);
  }

  /** Every saved course, as `{ coursesForUser: [...] }` (an envelope, not a bare array). */
  async getCourses(): Promise<unknown> {
    return this.connectapi("/web-gateway/course/owner/");
  }

  /** Delete a saved course. Irreversible. */
  async deleteCourse(courseId: number): Promise<unknown> {
    if (!Number.isSafeInteger(courseId) || courseId <= 0) {
      throw new GarminError(`Invalid courseId ${String(courseId)}: expected a positive integer`);
    }
    return this.connectapi(
      `/course-service/course/${encodeURIComponent(String(courseId))}`,
      "DELETE",
    );
  }

  // ── Private ───────────────────────────────────────────

  private profileIds: { displayName: string; profileId: number } | null = null;
  private activityTypesPromise: Promise<unknown> | null = null;
  /**
   * Bumped whenever the session identity changes (logout, login, resume),
   * so a fetch that was in flight across the change cannot repopulate —
   * or clear — the new session's cache when it settles.
   */
  private activityTypesGeneration = 0;

  private invalidateActivityTypes(): void {
    this.activityTypesGeneration++;
    this.activityTypesPromise = null;
  }

  private clearActivityTypesPromise(promise: Promise<unknown>, generation: number): void {
    if (generation === this.activityTypesGeneration && this.activityTypesPromise === promise) {
      this.activityTypesPromise = null;
    }
  }

  /** displayName and numeric profile ID, needed in some endpoint paths. */
  private async getProfileIds(
    epoch = this.tokenEpoch,
  ): Promise<{ displayName: string; profileId: number }> {
    if (this.profileIds) return this.profileIds;
    const path = "/userprofile-service/socialProfile";
    const profile = await this.request<Record<string, unknown>>(epoch, path);
    const ids = {
      displayName: profile.displayName as string,
      profileId: profile.profileId as number,
    };
    // Not for the account that signed in meanwhile
    if (epoch === this.tokenEpoch) this.profileIds = ids;
    return ids;
  }

  private async exchangeAndSave(
    ticket: string,
  ): Promise<{ oauth1: OAuth1Token; oauth2: OAuth2Token }> {
    const consumer = await oauth.getConsumer(this.oauthConsumerOverride);
    const oauth1 = await oauth.getOAuth1Token(ticket, this.domain, consumer);
    const oauth2 = await oauth.exchangeOAuth2(oauth1, consumer);
    // Published together once Garmin answered, so a refresh that started
    // during the sign-in sees the change and drops its result
    this.tokenEpoch++;
    this.profileIds = null;
    this.invalidateActivityTypes();
    this.oauth1Token = oauth1;
    this.oauth2Token = oauth2;
    await this.serialized(() => this.storage.save(oauth1, oauth2));
    return { oauth1, oauth2 };
  }

  private serialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.storageQueue.then(task);
    this.storageQueue = run.catch(() => undefined);
    return run;
  }

  private isOAuth2Expired(): boolean {
    if (!this.oauth2Token) return true;
    const now = Math.floor(Date.now() / 1000);
    return now >= this.oauth2Token.expires_at - 60;
  }

  /** Takes over what's saved, except a token older than this client's own (which it couldn't save). */
  private adopt(saved: SavedTokens | null): void {
    if (saved?.oauth1.oauth_token === this.oauth1Token?.oauth_token) {
      const [theirs, ours] = [saved?.oauth2, this.oauth2Token];
      if (theirs && !(ours && issuedAt(ours) > issuedAt(theirs))) this.oauth2Token = theirs;
      return;
    }
    // Another sign-in, or none: a refresh of the old one that's still running is dropped
    if (this.oauth1Token) this.tokenEpoch++;
    this.profileIds = null;
    this.oauth1Token = saved?.oauth1 ?? null;
    this.oauth2Token = saved?.oauth2 ?? null;
  }

  /**
   * Before a refresh, for a storage that other processes change too: true when
   * it has a token to use instead of `used`.
   */
  private async reload(used: string): Promise<boolean> {
    if (!this.storage.saveRefreshed) return false;
    const epoch = this.tokenEpoch;
    const saved = await this.serialized(() => this.storage.load()).catch(() => undefined);
    if (saved !== undefined && epoch === this.tokenEpoch) this.adopt(saved);
    if (!this.oauth1Token) throw new GarminAuthError("Signed out while the request was running");
    return !this.isOAuth2Expired() && this.oauth2Token?.access_token !== used;
  }

  private async refreshOAuth2(): Promise<void> {
    const oauth1 = this.oauth1Token;
    if (!oauth1) throw new GarminTokenExpiredError();
    const replaced = this.oauth2Token;
    const epoch = this.tokenEpoch;
    const consumer = await oauth.getConsumer(this.oauthConsumerOverride);
    const oauth2 = await oauth.exchangeOAuth2(oauth1, consumer);
    // Checked in the queue: a logout or sign-in queued before this save wins
    await this.serialized(async () => {
      // Logged out or signed in meanwhile: that wins, and this token is dropped
      if (epoch !== this.tokenEpoch) return;
      this.oauth2Token = oauth2;
      try {
        if (this.storage.saveRefreshed) {
          const saved = await this.storage.saveRefreshed(oauth1, oauth2, replaced);
          // Unless this client logged out while it was being saved
          if (epoch === this.tokenEpoch) this.adopt(saved);
        } else {
          await this.storage.save(oauth1, oauth2);
        }
      } catch (err) {
        // Couldn't be saved: this client still has it, the next one gets its own
        if (err instanceof GarminStorageError) return;
        // The storage refused: signed out or switched accounts elsewhere, so this
        // client stops using the account (its storage is left as it is)
        if (err instanceof GarminAuthError && epoch === this.tokenEpoch) {
          this.tokenEpoch++;
          this.profileIds = null;
          this.oauth1Token = null;
          this.oauth2Token = null;
        }
        throw err;
      }
    });
    // A logout during the refresh, even while its token was being saved, wins
    if (!this.oauth2Token) throw new GarminAuthError("Signed out while the request was running");
  }

  private async makeApiRequest(
    path: string,
    method: string,
    body: unknown,
    accessToken: string,
  ): Promise<Response> {
    const url = `https://connectapi.${this.domain}/${path.replace(/^\//, "")}`;
    // FormData goes as multipart; fetch sets its Content-Type (with boundary)
    const isForm = body instanceof FormData;
    try {
      return await fetchWithin(30_000, url, {
        method,
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": this.userAgent,
          ...(body && !isForm ? { "Content-Type": "application/json" } : {}),
        },
        body: isForm ? body : body ? JSON.stringify(body) : undefined,
      });
    } catch (err) {
      const failed = GarminNetworkError.fromFetchError(err, url);
      const { code } = ((err as Error).cause ?? {}) as { code?: string };
      if (method === "GET" || NOT_CONNECTED.has(code ?? "")) throw failed;
      throw new GarminUnconfirmedError(failed.message);
    }
  }
}

/**
 * Garmin's error detail from a non-2xx body: the `message`/`error` field when
 * the body is JSON, otherwise the raw text — bounded, so an HTML error page
 * cannot flood the result. Undefined when there is no usable body.
 */
async function readErrorDetail(resp: Response): Promise<string | undefined> {
  let text: string;
  try {
    text = (await readBodyBounded(resp, 8192)).trim();
  } catch {
    return undefined;
  }
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object") {
      const fields = parsed as Record<string, unknown>;
      for (const key of ["message", "error", "errorMessage"]) {
        const value = fields[key];
        if (typeof value === "string" && value.trim()) return value.trim().slice(0, 500);
        if (value && typeof value === "object") {
          const nested = (value as Record<string, unknown>).message;
          if (typeof nested === "string" && nested.trim()) return nested.trim().slice(0, 500);
        }
      }
    }
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return text.slice(0, 500);
}

/** Read at most `maxBytes` of a response body, cancelling the rest. */
async function readBodyBounded(resp: Response, maxBytes: number): Promise<string> {
  if (!resp.body) return (await resp.text()).slice(0, maxBytes);
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let read = 0;
  let truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // Decode only the bounded prefix: a single huge chunk must not be
    // decoded whole just to slice the result down afterwards.
    const take = value.subarray(0, maxBytes - read);
    read += take.byteLength;
    text += decoder.decode(take, { stream: true });
    if (take.byteLength < value.byteLength || read >= maxBytes) {
      truncated = take.byteLength < value.byteLength;
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  if (!truncated) text += decoder.decode();
  return text.slice(0, maxBytes);
}
