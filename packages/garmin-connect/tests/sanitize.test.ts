import { describe, expect, it } from "vitest";
import { dropPlanItems, sanitizeExchange } from "./live/sanitize.ts";
import { makeSynthesizer } from "./live/synthesize.ts";
import { responseSchemas } from "./schemas.ts";
import { handwrittenSchemas } from "./handwritten-schemas.ts";
import { endpoints, makeContext } from "./live/endpoints.ts";

describe("dropPlanItems", () => {
  it("removes calendar entries a training plan put there", () => {
    const body = {
      year: 2026,
      calendarItems: [
        { id: 1, itemType: "workout", trainingPlanId: 0, date: "2026-10-01" },
        { id: 2, itemType: "workout", trainingPlanId: 41930814, date: "2026-10-02" },
        { id: 3, itemType: "activity", trainingPlanId: null, date: "2026-10-03" },
        { id: 4, itemType: "workout", date: "2026-10-04" },
      ],
    };
    expect(dropPlanItems(body)).toEqual({
      year: 2026,
      calendarItems: [body.calendarItems[0], body.calendarItems[2], body.calendarItems[3]],
    });
  });

  it("passes other responses through", () => {
    const body = { trainingPlanList: [{ trainingPlanId: 7 }] };
    expect(dropPlanItems(body)).toBe(body);
    expect(dropPlanItems(null)).toBeNull();
    expect(dropPlanItems([1, 2])).toEqual([1, 2]);
  });
});

describe("activeTrainingPlans discovery", () => {
  const discover = endpoints.find((e) => e.name === "activeTrainingPlans")!.discover!;

  it("picks the first plan with an ID in each category", () => {
    const ctx = makeContext();
    discover(
      {
        trainingPlanList: [
          { trainingPlanId: null, trainingPlanCategory: "FBT_ADAPTIVE" },
          { trainingPlanId: 11, trainingPlanCategory: "FBT_ADAPTIVE" },
          { trainingPlanCategory: "ITP" },
          { trainingPlanId: 22, trainingPlanCategory: "ITP" },
        ],
      },
      ctx,
    );
    expect(ctx).toMatchObject({ adaptivePlanId: 11, phasedPlanId: 22 });
  });

  it("finds nothing without plans", () => {
    const ctx = makeContext();
    discover({ trainingPlanList: [] }, ctx);
    discover(null, ctx);
    expect(ctx.adaptivePlanId).toBeUndefined();
    expect(ctx.phasedPlanId).toBeUndefined();
  });
});

describe("personalRecordTypes capture drop-in", () => {
  it("is not handwritten, so fixtures:update/schemas:generate can replace it", () => {
    expect(handwrittenSchemas).not.toHaveProperty("personalRecordTypes");
    expect(responseSchemas.personalRecordTypes).toBeDefined();
  });

  it("schema tolerates field-name variants but requires id + label key", () => {
    const schema = responseSchemas.personalRecordTypes!;
    expect(schema.safeParse([{ id: 3, key: "pr.label.5k.run", sport: "RUNNING" }]).success).toBe(
      true,
    );
    expect(
      schema.safeParse([
        { typeId: 3, prTypeLabelKey: "pr.label.5k.run", sportType: { typeKey: "running" } },
      ]).success,
    ).toBe(true);
    expect(schema.safeParse({ prTypes: [{ id: 3, key: "pr.label.5k.run" }] }).success).toBe(true);
    // String type ids are tolerated (the shaper coerces them)
    expect(schema.safeParse([{ id: "3", key: "pr.label.5k.run" }]).success).toBe(true);
    expect(schema.safeParse({ prTypes: [{ id: "3", key: "pr.label.5k.run" }] }).success).toBe(true);
    expect(schema.safeParse([{ sport: "RUNNING" }]).success).toBe(false);
    expect(schema.safeParse([{ id: 3 }]).success).toBe(false);
    // The { prTypes } branch has the same id+label refinement
    expect(schema.safeParse({ prTypes: [{}] }).success).toBe(false);
    expect(schema.safeParse({ prTypes: [{ id: 3 }] }).success).toBe(false);
    expect(schema.safeParse({ prTypes: [{ key: "pr.label.5k.run" }] }).success).toBe(false);
  });

  it("synthesizer leaves the type catalog's ids and keys intact", () => {
    const synthesize = makeSynthesizer(new Set(), { from: 0, to: 1 });
    const body = [{ id: 5, key: "pr.label.half.marathon.run", sport: "RUNNING" }];
    expect(synthesize(body, "personalRecordTypes")).toEqual(body);
  });

  it("synthesizer keeps only id/key/sport fields, never the verbatim body", () => {
    const synthesize = makeSynthesizer(new Set(), { from: 0, to: 1 });
    const body = [
      {
        id: 5,
        key: "pr.label.half.marathon.run",
        sport: { sportTypeKey: "running", userId: 42, displayName: "someone" },
        userProfilePk: 42,
        accountId: 43,
        displayName: "someone",
        profileImageUrl: "https://example.com/a.png",
      },
    ];
    expect(synthesize(body, "personalRecordTypes")).toEqual([
      {
        id: 5,
        key: "pr.label.half.marathon.run",
        sport: { sportTypeKey: "running" },
      },
    ]);
    const wrapped = synthesize({ prTypes: body, userId: 42 }, "personalRecordTypes") as Record<
      string,
      unknown
    >;
    expect(wrapped).toEqual({
      prTypes: [{ id: 5, key: "pr.label.half.marathon.run", sport: { sportTypeKey: "running" } }],
    });
  });

  it("scrubber does not truncate the prtypes catalog at 20 types", () => {
    const types = Array.from({ length: 25 }, (_, i) => ({
      id: i + 1,
      key: `pr.label.type${i + 1}`,
      sport: "RUNNING",
    }));
    const exchange = {
      method: "GET",
      url: "https://connectapi.garmin.com/personalrecord-service/personalrecordtype/prtypes/test-user",
      status: 200,
      body: types,
    };
    const clean = sanitizeExchange(exchange, new Map(), "personalRecordTypes");
    expect(clean.body).toHaveLength(25);
    // Other fixtures keep the cap
    const capped = sanitizeExchange(exchange, new Map(), "activities");
    expect(capped.body).toHaveLength(20);
  });
});
