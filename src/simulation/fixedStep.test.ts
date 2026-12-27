import { describe, expect, it } from "vitest";
import { consumeFixedSteps } from "./fixedStep";

describe("consumeFixedSteps", () => {
  it("produces equivalent simulation steps across different render cadences", () => {
    let sixtyHzAccumulator = 0;
    let oneFortyFourHzAccumulator = 0;
    let sixtyHzSteps = 0;
    let oneFortyFourHzSteps = 0;

    for (let frame = 0; frame < 60; frame++) {
      const result = consumeFixedSteps(sixtyHzAccumulator, 1 / 60, 1 / 120, 1);
      sixtyHzAccumulator = result.accumulatorSeconds;
      sixtyHzSteps += result.steps;
    }

    for (let frame = 0; frame < 144; frame++) {
      const result = consumeFixedSteps(
        oneFortyFourHzAccumulator,
        1 / 144,
        1 / 120,
        1
      );
      oneFortyFourHzAccumulator = result.accumulatorSeconds;
      oneFortyFourHzSteps += result.steps;
    }

    expect(sixtyHzSteps).toBe(120);
    expect(oneFortyFourHzSteps).toBe(120);
  });

  it("scales simulated time without changing the fixed step size", () => {
    const normal = consumeFixedSteps(0, 0.1, 0.01, 1, 20);
    const doubleSpeed = consumeFixedSteps(0, 0.1, 0.01, 2, 20);

    expect(normal.steps).toBe(10);
    expect(doubleSpeed.steps).toBe(20);
  });

  it("bounds catch-up work after a long frame", () => {
    const result = consumeFixedSteps(0, 10, 0.01, 1, 8, 0.25);

    expect(result.steps).toBe(8);
    expect(result.accumulatorSeconds).toBeLessThan(0.01);
    expect(result.discardedSeconds).toBeGreaterThan(0);
  });

  it("does not advance for paused playback speed", () => {
    const result = consumeFixedSteps(0, 0.5, 0.01, 0);

    expect(result.steps).toBe(0);
    expect(result.accumulatorSeconds).toBe(0);
  });
});
