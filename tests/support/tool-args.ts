import { loadContext } from "../../packages/garmin-connect/tests/helpers/msw.ts";

const ctx = loadContext();
const [year, month] = ctx.date.split("-").map(Number);

/** Arguments per tool, matching the recorded requests. */
export const toolArgs: Record<string, Record<string, unknown>> = {
  "garmin-check-auth": {},
  "get-steps": { date: ctx.weekAgo, endDate: ctx.date },
  "get-heart-rates": { date: ctx.date },
  "get-sleep": { date: ctx.date },
  "get-stress": { date: ctx.date },
  "get-activities": { start: 0, limit: 20 },
  "get-training-readiness": { date: ctx.date },
  "get-training-status": { date: ctx.date },
  "get-hrv": { startDate: ctx.twoWeeksAgo, endDate: ctx.date },
  "get-body-battery": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-activity-details": { activityId: ctx.activityId },
  "get-activity-splits": { activityId: ctx.activityId },
  "get-activity-hr-zones": { activityId: ctx.activityId },
  "get-vo2-max": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-race-predictions": {},
  "get-user-settings": {},
  // Its 7 and 14 days: trainingContext.json, from bodyBattery.json and hrv.json
  "get-training-context": { date: ctx.date },
  "get-daily-briefing": { date: ctx.date },
  "list-workouts": { start: 0, limit: 5 },
  "get-workout": { workoutId: ctx.workoutId },
  "get-daily-summary": { date: ctx.date },
  "get-respiration": { date: ctx.date },
  "get-spo2": { date: ctx.date },
  "get-intensity-minutes": { date: ctx.date },
  "get-floors": { date: ctx.date },
  "get-resting-heart-rate": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-body-battery-events": { date: ctx.date },
  "get-hydration": { date: ctx.date },
  "get-body-composition": { date: ctx.date },
  "get-weigh-ins": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-weekly-steps": { endDate: ctx.date, weeks: 4 },
  "get-weekly-stress": { endDate: ctx.date, weeks: 4 },
  "get-weekly-intensity-minutes": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-endurance-score": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-hill-score": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-running-tolerance": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-lactate-threshold": {},
  "get-cycling-ftp": {},
  "get-heart-rate-zones": {},
  "get-fitness-age": { date: ctx.date },
  "get-personal-records": {},
  "get-progress-summary": { startDate: ctx.monthAgo, endDate: ctx.date },
  "get-activities-by-date": { startDate: ctx.weekAgo, endDate: ctx.date },
  "get-activity-typed-splits": { activityId: ctx.activityId },
  "get-activity-weather": { activityId: ctx.activityId },
  "get-activity-exercise-sets": { activityId: ctx.activityId },
  "get-activity-chart-data": { activityId: ctx.activityId, maxPoints: 100 },
  "get-activity-gear": { activityId: ctx.activityId },
  "get-activity-types": {},
  "get-devices": {},
  "get-primary-training-device": {},
  "get-last-used-device": {},
  "get-gear": {},
  "get-goals": {},
  "get-training-plans": {},
  // Synthetic fixtures: activeTrainingPlans.json, trainingPlanAdaptive.json
  "get-training-plan": { date: ctx.planDate },
  "get-calendar": { year, month },
  // Synthetic fixtures: week-calendar.json, week-workouts.json
  "show-training-week": { startDate: ctx.date },
  "create-structured-workout": {
    name: "Test intervals",
    sport: "running",
    scheduleDate: "2026-10-05",
    steps: [
      { type: "warmup", duration: { seconds: 600 }, target: { hrZone: 2 } },
      {
        repeat: 4,
        steps: [
          {
            type: "run",
            duration: { meters: 1000 },
            target: { pace: { fast: "4:30", slow: "4:40" } },
          },
          { type: "recovery", duration: { seconds: 90 } },
        ],
      },
      { type: "cooldown", duration: "lap.button" },
    ],
  },
  "show-run-replay": { activityId: ctx.activityId },
  "garmin-get-run-replay": { activityId: ctx.activityId, maxPoints: 100 },
  "garmin-run-map-settings": {},
  "show-performance-dashboard": {
    metrics: ["restingHR", "hrv"],
    range: "4w",
    endDate: ctx.date,
  },
};

const easyRun = {
  workoutName: "Easy",
  sportType: { sportTypeId: 1, sportTypeKey: "running" },
  workoutSegments: [{ segmentOrder: 1, workoutSteps: [] }],
};

/** The other tools a chat or the app can call; there are no recordings for them. */
export const unrecordedToolArgs: Record<string, Record<string, unknown>> = {
  "create-workout": { workout: easyRun },
  "update-workout": { workoutId: 1, workout: easyRun },
  "delete-workout": { workoutId: 1 },
  "schedule-workout": { workoutId: 1, date: "2026-10-05" },
  "unschedule-workout": { scheduleId: 1 },
  "create-course-from-gpx": {
    gpx: '<gpx><trk><name>Loop</name><trkseg><trkpt lat="60.1" lon="24.9"/><trkpt lat="60.2" lon="25"/></trkseg></trk></gpx>',
  },
  "list-courses": {},
  "delete-course": { courseId: 12345 },
  "get-activity-track": { activityId: 9999990001 },
  "garmin-get-run-map": { activityId: 1 },
  "garmin-get-replay-asset": { file: "manifest.json" },
};
