/** What the charts write next to the data: paces, times and dates. */
import { describe, expect, it } from "vitest";
import { formatPace as activityPace } from "../src/activities-chart.tsx";
import { formatDuration as stepDuration, intensityHint } from "../src/components/workout-steps.tsx";
import { formatPace as plannerPace } from "../src/run-planner.tsx";
import { formatDuration as sleepDuration } from "../src/sleep-chart.tsx";
import { formatTime as splitTime } from "../src/splits-chart.tsx";

describe("paces and times", () => {
  // 4:00/km as Garmin keeps it, in m/s
  const speed = 4.167;

  it("round before they're split into minutes and seconds", () => {
    expect(activityPace(speed)).toBe("4:00 /km");
    expect(plannerPace(speed)).toBe("4:00 /km");
    expect(splitTime(1000 / speed)).toBe("4:00");
    expect(splitTime(3599.8)).toBe("1:00:00");
    expect(stepDuration(3599.8)).toBe("1:00:00");
    expect(sleepDuration(28_785)).toBe("8h 0m");
  });

  it("show a planned pace as planned", () => {
    const step = {
      stepType: { stepTypeKey: "interval" },
      targetType: { workoutTargetTypeKey: "pace.zone" },
      targetValueOne: 1000 / 250,
      targetValueTwo: 1000 / 240,
    };
    expect(intensityHint([step])).toBe("4:00/km – 4:10/km");
  });

  it("never have 60 seconds or minutes, and stay right in between", () => {
    for (let s = 1; s < 20_000; s += Math.PI / 4) {
      const whole = Math.round(s);
      const [h, m, sec] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
      const ss = String(sec).padStart(2, "0");
      const time = h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
      expect(splitTime(s)).toBe(time);
      expect(stepDuration(s)).toBe(time);
      expect(activityPace(1000 / s)).toBe(`${h * 60 + m}:${ss} /km`);
      expect(plannerPace(1000 / s)).toBe(`${h * 60 + m}:${ss} /km`);
      const mins = Math.round(s / 60);
      expect(sleepDuration(s)).toBe(`${Math.floor(mins / 60)}h ${mins % 60}m`);
    }
  });
});
