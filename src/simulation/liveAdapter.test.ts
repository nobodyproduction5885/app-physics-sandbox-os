import { describe, expect, it } from "vitest";
import { presets } from "../physics/presets";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot,
  highestRetainedCoreEventStep,
  toCoreMicrostep
} from "./liveAdapter";

describe("live simulation snapshot seeding", () => {
  it("maps visible logical steps to safe core microsteps and preserves time and selection", () => {
    const preset = presets["circular-two-body"];
    const definition = createLiveSimulationDefinition(preset.bodies ?? [], {
      ...preset.params,
      substeps: 2
    });
    const selectedBodyId = definition.bodies[1]?.id ?? null;

    const snapshot = createSeededLiveSimulationSnapshot(definition, {
      simulationTime: 125,
      logicalStepCount: 500,
      selectedBodyId
    });

    expect(snapshot.time).toBe(125);
    expect(snapshot.step).toBe(1_000);
    expect(snapshot.selectedBodyIds).toEqual(selectedBodyId ? [selectedBodyId] : []);
    expect(
      Object.values(snapshot.trails).flatMap((trail) =>
        trail.points.filter((point) => point !== null).map((point) => point.time)
      )
    ).toEqual(expect.arrayContaining([125]));
  });

  it("rejects invalid or unsafe logical-to-core step mappings", () => {
    expect(() => toCoreMicrostep(-1, 1)).toThrow(/non-negative safe integer/);
    expect(() => toCoreMicrostep(1, 0)).toThrow(/positive safe integer/);
    expect(() => toCoreMicrostep(Number.MAX_SAFE_INTEGER, 2)).toThrow(
      /core microstep/
    );
  });

  it("preserves an in-memory core step and floors reload seeds at retained core events", () => {
    const preset = presets["circular-two-body"];
    const definition = createLiveSimulationDefinition(preset.bodies ?? [], {
      ...preset.params,
      substeps: 1
    });
    const retainedFloor = highestRetainedCoreEventStep([
      { id: "live-command-99-impulse" },
      { id: "event:v2:750:collision:1-a-1-b" },
      { id: "event:v2:not-a-step:collision:1-a-1-b" }
    ]);

    expect(retainedFloor).toBe(750);
    expect(
      createSeededLiveSimulationSnapshot(definition, {
        simulationTime: 125,
        logicalStepCount: 500,
        selectedBodyId: null,
        minimumCoreStep: retainedFloor
      }).step
    ).toBe(750);
    expect(
      createSeededLiveSimulationSnapshot(definition, {
        simulationTime: 125,
        logicalStepCount: 500,
        selectedBodyId: null,
        coreStep: 900,
        minimumCoreStep: retainedFloor
      }).step
    ).toBe(900);
  });
});
