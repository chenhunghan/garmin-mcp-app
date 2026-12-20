import { describe, expect, it } from "vitest";
import { dropPlanItems } from "./live/sanitize.ts";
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
