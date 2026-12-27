import { describe, expect, it } from "vitest";
import { DEFAULT_SIMULATION_DEFINITION } from "./defaults";
import { createSimulationSnapshot } from "./simulation";
import {
  MAX_PERSISTED_CATCH_UP_SECONDS,
  MAX_PERSISTED_STEPS_PER_FRAME,
  MAX_PERSISTED_SUBSTEPS,
  validateSimulationDefinition,
  validateSimulationSnapshot
} from "./validation";

function definition() {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "strict-validation",
    bodies: [
      { id: "B", mass: 10, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } },
      { id: "a", mass: 1, radius: 0.1, position: { x: 5, y: 0 }, velocity: { x: 0, y: 1 } }
    ]
  };
}

describe("strict persisted simulation validators", () => {
  it("accepts detector pair keys in the same locale-independent order used by the producer", () => {
    const model = definition();
    const snapshot = structuredClone(createSimulationSnapshot(model)) as unknown as Record<string, unknown>;
    const detector = snapshot.eventDetectorState as Record<string, unknown>;
    snapshot.eventDetectorState = {
      ...detector,
      pairs: { "B\u0000a": { distance: 5, radialVelocity: 0 } }
    };
    expect(validateSimulationSnapshot(snapshot, model)).toEqual([]);
  });

  it("rejects partially filled trail rings whose head or occupied prefix is contradictory", () => {
    const model = definition();
    const invalidHead = structuredClone(createSimulationSnapshot(model)) as unknown as { trails: Record<string, { head: number }> };
    invalidHead.trails.B.head = 0;
    expect(validateSimulationSnapshot(invalidHead, model)).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: expect.stringMatching(/trails.*head/) })])
    );

    const invalidLayout = structuredClone(createSimulationSnapshot(model)) as unknown as { trails: Record<string, { points: Array<unknown | null> }> };
    invalidLayout.trails.B.points[1] = invalidLayout.trails.B.points[0];
    invalidLayout.trails.B.points[0] = null;
    expect(validateSimulationSnapshot(invalidLayout, model)).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: expect.stringMatching(/trails.*points/) })])
    );
  });

  it.each([
    ["substeps", MAX_PERSISTED_SUBSTEPS + 1],
    ["maxStepsPerFrame", MAX_PERSISTED_STEPS_PER_FRAME + 1],
    ["maxCatchUpSeconds", MAX_PERSISTED_CATCH_UP_SECONDS + 1]
  ] as const)("rejects persisted runtime %s above its resource bound", (field, value) => {
    const model = definition();
    model.runtime = { ...model.runtime, [field]: value };
    expect(validateSimulationDefinition(model)).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: `runtime.${field}` })])
    );
  });
});
