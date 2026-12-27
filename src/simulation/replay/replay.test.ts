import { describe, expect, it } from "vitest";
import { DEFAULT_SIMULATION_DEFINITION, createSimulationSnapshot, type SimulationDefinition } from "../core";
import { replaySimulation, verifyReplay } from "./replay";
import { SimulationWorkerRuntime } from "../workers";

function definition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "replay",
    bodies: [
      {
        id: "anchor",
        mass: 100,
        radius: 1,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        fixed: true,
      },
      {
        id: "probe",
        mass: 1,
        radius: 0.1,
        position: { x: 10, y: 0 },
        velocity: { x: 0, y: 3 },
      },
    ],
    forceModel: { gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.01, substeps: 1 },
    events: { ...DEFAULT_SIMULATION_DEFINITION.events, escapeDistance: 1000, captureDistance: 1 },
  };
}

describe("deterministic replay and worker protocol", () => {
  it("replays the same command log to an equivalent final hash", () => {
    const simulation = definition();
    const commands = [
      {
        atStep: 0,
        command: { id: "impulse-a", type: "apply-impulse" as const, bodyId: "probe", impulse: { x: 1, y: 0 } },
      },
      {
        atStep: 3,
        command: { id: "selection-b", type: "set-selection" as const, bodyIds: ["probe"] },
      },
    ];
    const first = replaySimulation(simulation, commands, 10);
    const second = replaySimulation(simulation, commands, 10);
    const verification = verifyReplay(first.hash, simulation, commands, 10);

    expect(second.hash).toBe(first.hash);
    expect(verification.matched).toBe(true);
    expect(first.appliedCommandIds).toEqual(["impulse-a", "selection-b"]);
  });

  it("keeps the synchronous worker runtime in agreement with core state", () => {
    const simulation = definition();
    const worker = new SimulationWorkerRuntime();
    const initialized = worker.handle({ requestId: "init", type: "initialize", definition: simulation });
    expect(initialized.type).toBe("initialized");
    const advanced = worker.handle({ requestId: "advance", type: "advance", operationId: "run", logicalSteps: 10 });
    expect(advanced.type).toBe("advanced");
    if (advanced.type !== "advanced") throw new Error("Expected worker advance response.");
    expect(advanced.snapshot).toEqual(replaySimulation(simulation, [], 10).snapshot);
  });

  it("supports bounded requests, cancellation, and reset", () => {
    const worker = new SimulationWorkerRuntime();
    const simulation = definition();
    worker.handle({ requestId: "init", type: "initialize", definition: simulation });
    expect(worker.handle({ requestId: "cancel", type: "cancel", operationId: "run" }).type).toBe("cancelled");
    expect(worker.handle({ requestId: "advance", type: "advance", operationId: "run", logicalSteps: 1 }).type).toBe("cancelled");
    // A fresh initialization defines a new operation scope, so reusing an ID
    // does not inherit a cancellation from a prior preview.
    worker.handle({ requestId: "reinitialize", type: "initialize", definition: simulation });
    expect(worker.handle({ requestId: "advance-fresh", type: "advance", operationId: "run", logicalSteps: 1 }).type).toBe("advanced");
    expect(worker.handle({ requestId: "reset", type: "reset", definition: simulation }).type).toBe("reset");
    expect(worker.handle({ requestId: "invalid", type: "advance", operationId: "new", logicalSteps: 9999 }).type).toBe("error");
    expect(createSimulationSnapshot(simulation).bodies).toHaveLength(2);
  });
});
