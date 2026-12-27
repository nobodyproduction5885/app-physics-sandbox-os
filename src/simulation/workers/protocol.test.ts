import { describe, expect, it } from "vitest";
import {
  ACTIVE_FINITE_BURN_SCHEMA_VERSION,
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulation,
  applySimulationCommand,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../core";
import { SimulationWorkerRuntime } from "./protocol";

function definition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "worker-protocol-test",
    bodies: [
      {
        id: "primary",
        mass: 500,
        radius: 3,
        fixed: true,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 }
      },
      {
        id: "orbiter",
        mass: 1,
        radius: 1,
        position: { x: 20, y: 0 },
        velocity: { x: 0, y: 5 }
      }
    ],
    forceModel: {
      gravity: { kind: "gravity", strength: 0.1, exponent: 2, softening: 0 }
    },
    collisionPolicy: { type: "pass-through" }
  };
}

describe("SimulationWorkerRuntime", () => {
  it("matches synchronous deterministic stepping", () => {
    const simulation = definition();
    const runtime = new SimulationWorkerRuntime();
    const initialized = runtime.handle({
      requestId: "initialize",
      type: "initialize",
      definition: simulation
    });
    expect(initialized.type).toBe("initialized");

    const advanced = runtime.handle({
      requestId: "advance",
      type: "advance",
      operationId: "run",
      logicalSteps: 24
    });
    expect(advanced.type).toBe("advanced");
    if (advanced.type !== "advanced") throw new Error("expected worker advance response");

    const expected = advanceSimulation(
      createSimulationSnapshot(simulation),
      simulation,
      24
    );
    expect(advanced.snapshot).toEqual(expected.snapshot);
    expect(advanced.events).toEqual(expected.events);
  });

  it("honors cancellation without mutating the stored snapshot", () => {
    const runtime = new SimulationWorkerRuntime();
    const simulation = definition();
    runtime.handle({ requestId: "initialize", type: "initialize", definition: simulation });
    const cancelled = runtime.handle({
      requestId: "cancel",
      type: "cancel",
      operationId: "burst"
    });
    expect(cancelled).toMatchObject({ type: "cancelled", operationId: "burst" });
    const response = runtime.handle({
      requestId: "advance",
      type: "advance",
      operationId: "burst",
      logicalSteps: 12
    });
    expect(response).toMatchObject({ type: "cancelled", operationId: "burst" });
  });

  it("does not carry a cancelled operation into a later initialization", () => {
    const runtime = new SimulationWorkerRuntime();
    const simulation = definition();
    runtime.handle({ requestId: "initialize-1", type: "initialize", definition: simulation });
    runtime.handle({ requestId: "cancel", type: "cancel", operationId: "reused-operation" });

    const cancelled = runtime.handle({
      requestId: "advance-cancelled",
      type: "advance",
      operationId: "reused-operation",
      logicalSteps: 1
    });
    expect(cancelled).toMatchObject({ type: "cancelled", operationId: "reused-operation" });

    runtime.handle({ requestId: "initialize-2", type: "initialize", definition: simulation });
    const advanced = runtime.handle({
      requestId: "advance-restarted",
      type: "advance",
      operationId: "reused-operation",
      logicalSteps: 1
    });
    expect(advanced.type).toBe("advanced");
  });

  it("rejects malformed reset state atomically and retains the valid Worker session", () => {
    const runtime = new SimulationWorkerRuntime();
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    runtime.handle({ requestId: "initialize-valid", type: "initialize", definition: simulation, snapshot: initial });
    const malformed = structuredClone(initial) as unknown as { schemaVersion: number };
    malformed.schemaVersion = 99;
    const reset = runtime.handle({
      requestId: "reset-malformed",
      type: "reset",
      definition: simulation,
      snapshot: malformed as typeof initial,
    });
    expect(reset).toMatchObject({ type: "error", code: "simulation-failure" });

    const advanced = runtime.handle({
      requestId: "advance-after-rejection",
      type: "advance",
      operationId: "after-rejection",
      logicalSteps: 1,
    });
    expect(advanced.type).toBe("advanced");
    if (advanced.type !== "advanced") throw new Error("expected retained Worker session");
    expect(advanced.snapshot.step).toBe(initial.step + simulation.runtime.substeps);
  });

  it("matches synchronous finite-burn mass flow, events, and retained core state", () => {
    const simulation = definition();
    const command = {
      id: "command:worker-burn",
      type: "start-finite-burn" as const,
      burn: {
        schemaVersion: ACTIVE_FINITE_BURN_SCHEMA_VERSION,
        id: "burn:worker",
        maneuverId: "maneuver:worker",
        executionId: "execution:worker",
        bodyId: "orbiter",
        inertialThrust: { x: 0.1, y: 0 },
        effectiveExhaustVelocity: 10,
        massFlowRate: 0.01,
        minimumMass: 0.8,
        startStep: 0,
        endStepExclusive: 10,
      },
    };
    const runtime = new SimulationWorkerRuntime();
    runtime.handle({ requestId: "initialize-burn", type: "initialize", definition: simulation });
    const applied = runtime.handle({ requestId: "start-burn", type: "command", command });
    expect(applied.type).toBe("command-applied");
    const worker = runtime.handle({
      requestId: "advance-burn",
      type: "advance",
      operationId: "burn-run",
      logicalSteps: 10,
    });
    expect(worker.type).toBe("advanced");
    if (worker.type !== "advanced") throw new Error("expected Worker burn response");

    const syncStart = applySimulationCommand(
      simulation,
      createSimulationSnapshot(simulation),
      command,
    );
    const sync = advanceSimulation(syncStart.snapshot, simulation, 10);
    expect(worker.snapshot).toEqual(sync.snapshot);
    expect(worker.events).toEqual(sync.events);
    expect(worker.snapshot.activeFiniteBurns).toEqual([]);
  });
});
