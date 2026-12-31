import { z } from "zod";

/**
 * Response schemas written by hand, merged over the generated ones in
 * schemas.ts (generate-schemas.ts keeps the merge, so regenerating from a
 * capture can't drop them). Their fixtures are synthetic too: write-fixtures
 * never exports a live capture of these endpoints, because plan names, notes
 * and plain dates would survive the scrubber.
 *
 * Training plans: shapes from public recordings (python-garminconnect,
 * endurancetools/garmin-mcp, pyWhooshConnect), since the capture account
 * follows no plan.
 *
 * Personal-record types are deliberately NOT here: handwritten entries
 * are kept out of fixtures:update and schemas:generate, which would
 * block a live prtypes capture from ever replacing the provisional
 * fixture/schema. That provisional schema lives in schemas.ts instead,
 * where schemas:generate overwrites it from the first capture.
 */
export const handwrittenSchemas: Record<string, z.ZodType> = {
  activeTrainingPlans: z
    .looseObject({
      trainingPlanList: z
        .array(
          z.looseObject({
            trainingPlanId: z.number().nullable(),
            trainingPlanCategory: z.string().nullable(),
            trainingType: z.looseObject({ typeKey: z.string().nullable() }).nullable(),
            trainingSubType: z
              .looseObject({ subTypeKey: z.string().nullable() })
              .nullable()
              .optional(),
            trainingLevel: z.looseObject({ levelKey: z.string().nullable() }).nullable().optional(),
            trainingStatus: z
              .looseObject({ statusKey: z.string().nullable() })
              .nullable()
              .optional(),
            name: z.string().nullable(),
            durationInWeeks: z.number().nullable(),
            avgWeeklyWorkouts: z.number().nullable().optional(),
            startDate: z.string().nullable(),
            endDate: z.string().nullable(),
          }),
        )
        .nullable(),
      searchFilter: z.unknown().optional(),
    })
    .nullable(),
  trainingPlanAdaptive: z
    .looseObject({
      trainingPlanId: z.number().nullable(),
      trainingPlanCategory: z.string().nullable(),
      trainingType: z.looseObject({ typeKey: z.string().nullable() }).nullable(),
      trainingSubType: z.looseObject({ subTypeKey: z.string().nullable() }).nullable().optional(),
      trainingLevel: z.looseObject({ levelKey: z.string().nullable() }).nullable().optional(),
      trainingStatus: z.looseObject({ statusKey: z.string().nullable() }).nullable().optional(),
      name: z.string().nullable(),
      durationInWeeks: z.number().nullable(),
      avgWeeklyWorkouts: z.number().nullable().optional(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      adaptivePlanPhases: z
        .array(
          z.looseObject({
            startDate: z.string().nullable(),
            endDate: z.string().nullable(),
            trainingPhase: z.string().nullable(),
            currentPhase: z.boolean().nullable(),
          }),
        )
        .nullable(),
      taskList: z
        .array(
          z.looseObject({
            weekId: z.number().nullable(),
            dayOfWeekId: z.number().nullable(),
            workoutOrder: z.number().nullable(),
            calendarDate: z.string().nullable(),
            longWkt: z.boolean().nullable().optional(),
            keyWorkout: z.boolean().nullable().optional(),
            taskWorkout: z
              .looseObject({
                workoutId: z.number().nullable(),
                workoutName: z.string().nullable(),
                sportType: z.looseObject({ sportTypeKey: z.string().nullable() }).nullable(),
                scheduledDate: z.string().nullable(),
                estimatedDurationInSecs: z.number().nullable().optional(),
                estimatedDistanceInMeters: z.number().nullable().optional(),
                restDay: z.boolean().nullable(),
                trainingEffectLabel: z.string().nullable().optional(),
                priorityType: z.string().nullable().optional(),
                adaptiveCoachingWorkoutStatus: z.string().nullable().optional(),
              })
              .nullable(),
          }),
        )
        .nullable(),
    })
    .nullable(),
  trainingPlanPhased: z
    .looseObject({
      trainingPlanId: z.number().nullable(),
      trainingPlanCategory: z.string().nullable(),
      trainingType: z.looseObject({ typeKey: z.string().nullable() }).nullable(),
      trainingSubType: z.looseObject({ subTypeKey: z.string().nullable() }).nullable().optional(),
      trainingLevel: z.looseObject({ levelKey: z.string().nullable() }).nullable().optional(),
      trainingStatus: z.looseObject({ statusKey: z.string().nullable() }).nullable().optional(),
      name: z.string().nullable(),
      durationInWeeks: z.number().nullable(),
      avgWeeklyWorkouts: z.number().nullable().optional(),
      startDate: z.string().nullable(),
      endDate: z.string().nullable(),
      baseWeeks: z.number().nullable().optional(),
      buildWeeks: z.number().nullable().optional(),
      peakWeeks: z.number().nullable().optional(),
      weekTypes: z.record(z.string(), z.array(z.number())).nullable().optional(),
      taskList: z
        .array(
          z.looseObject({
            weekId: z.number().nullable(),
            dayOfWeekId: z.number().nullable(),
            workoutOrder: z.number().nullable(),
            calendarDate: z.string().nullable(),
            longWkt: z.boolean().nullable().optional(),
            keyWorkout: z.boolean().nullable().optional(),
            taskWorkout: z
              .looseObject({
                workoutId: z.number().nullable(),
                workoutName: z.string().nullable(),
                sportType: z.looseObject({ sportTypeKey: z.string().nullable() }).nullable(),
                scheduledDate: z.string().nullable(),
                estimatedDurationInSecs: z.number().nullable().optional(),
                estimatedDistanceInMeters: z.number().nullable().optional(),
                restDay: z.boolean().nullable(),
                trainingEffectLabel: z.string().nullable().optional(),
                priorityType: z.string().nullable().optional(),
                adaptiveCoachingWorkoutStatus: z.string().nullable().optional(),
              })
              .nullable(),
          }),
        )
        .nullable(),
    })
    .nullable(),
};
