import { describe, expect, it } from "vitest";
import {
  ACTIVE_FINITE_BURN_SCHEMA_VERSION,
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulationMicrosteps,
  applySimulationCommand,
  createSimulationSnapshot,
  readTrailChronologically,
  validateSimulationSnapshot,
  type ActiveFiniteBurn,
  type SimulationDefinition,
} from ".";
import { replaySimulation } from "../replay";

function definition(overrides: Partial<SimulationDefinition> = {}): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "propulsion-core",
    bodies: [{
      id: "vehicle",
      mass: 1_000,
      radius: 0.01,
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
    }],
    forceModel: {
      gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 },
    },
    collisionPolicy: { type: "pass-through" },
    runtime: {
      ...DEFAULT_SIMULATION_DEFINITION.runtime,
      timestep: 0.1,
      substeps: 1,
    },
    trails: { capacity: 256, sampleEverySteps: 1 },
    ...overrides,
  };
}

function burn(overrides: Partial<ActiveFiniteBurn> = {}): ActiveFiniteBurn {
  return {
    schemaVersion: ACTIVE_FINITE_BURN_SCHEMA_VERSION,
    id: "burn:departure",
    maneuverId: "maneuver:departure",
    executionId: "execution:one",
    bodyId: "vehicle",
    inertialThrust: { x: 20_000, y: 0 },
    effectiveExhaustVelocity: 300 * 9.80665,
    massFlowRate: 20_000 / (300 * 9.80665),
    minimumMass: 700,
    startStep: 0,
    endStepExclusive: 100,
    ...overrides,
  };
}

describe("pure-core propulsive commands", () => {
  it("applies velocity and propellant mass as one atomic replay command", () => {
    const model = definition();
    const initial = createSimulationSnapshot(model);
    const result = applySimulationCommand(model, initial, {
      id: "command:impulse",
      type: "apply-propulsive-impulse",
      bodyId: "vehicle",
      deltaVelocity: { x: 1, y: -2 },
      postBurnMass: 900,
      effectiveExhaustVelocity: Math.sqrt(5) / Math.log(1_000 / 900),
      minimumMass: 700,
      maneuverId: "maneuver:impulse",
      executionId: "execution:one",
    });

    expect(result.snapshot.bodies[0]).toMatchObject({
      mass: 900,
      velocity: { x: 1, y: -2 },
    });
    expect(result.snapshot.metrics.energyDrift).toBe(0);
    expect(result.events).toMatchObject([{
      type: "impulse",
      measurements: { deltaVelocity: Math.sqrt(5), propellantUsed: 100 },
    }]);
    expect(() => applySimulationCommand(model, initial, {
      id: "command:invalid-impulse",
      type: "apply-propulsive-impulse",
      bodyId: "vehicle",
      deltaVelocity: { x: 1, y: 0 },
      postBurnMass: 1_001,
      effectiveExhaustVelocity: 10,
      minimumMass: 700,
      maneuverId: "maneuver:impulse",
      executionId: "execution:one",
    })).toThrow(/postBurnMass/);
    expect(() => applySimulationCommand(model, initial, {
      id: "command:free-impulse",
      type: "apply-propulsive-impulse",
      bodyId: "vehicle",
      deltaVelocity: { x: 1, y: 0 },
      postBurnMass: 1_000,
      effectiveExhaustVelocity: 10,
      minimumMass: 700,
      maneuverId: "maneuver:impulse",
      executionId: "execution:one",
    })).toThrow(/ideal rocket equation/);
  });

  it("persists deterministic mass flow through pause and completes at an exclusive core step", () => {
    const model = definition();
    expect(() => applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:forged-burn",
      type: "start-finite-burn",
      burn: burn({ massFlowRate: 0.000_001 }),
    })).toThrow(/thrust magnitude divided by effective exhaust velocity/);
    expect(() => applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:tiny-forged-burn",
      type: "start-finite-burn",
      burn: burn({
        inertialThrust: { x: 1e-20, y: 0 },
        effectiveExhaustVelocity: 1,
        massFlowRate: 1e-11,
      }),
    })).toThrow(/thrust magnitude divided by effective exhaust velocity/);
    const started = applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:start-burn",
      type: "start-finite-burn",
      burn: burn(),
    });
    expect(started.snapshot.activeFiniteBurns).toHaveLength(1);
    expect(started.snapshot.metrics.conservationExpected).toBe(false);

    const paused = advanceSimulationMicrosteps(started.snapshot, model, 50);
    expect(paused.snapshot.step).toBe(50);
    expect(paused.snapshot.activeFiniteBurns).toHaveLength(1);
    expect(validateSimulationSnapshot(paused.snapshot, model)).toEqual([]);

    const recovered = structuredClone(paused.snapshot);
    const completed = advanceSimulationMicrosteps(recovered, model, 50);
    const vehicle = completed.snapshot.bodies[0];
    const expectedMass = 1_000 - (20_000 / (300 * 9.80665)) * 10;
    const idealDeltaVelocity = 300 * 9.80665 * Math.log(1_000 / expectedMass);
    expect(vehicle.mass).toBeCloseTo(expectedMass, 10);
    expect(vehicle.velocity.x).toBeCloseTo(idealDeltaVelocity, 4);
    expect(completed.snapshot.activeFiniteBurns).toEqual([]);
    expect(completed.snapshot.metrics.energyDrift).toBe(0);
    expect(completed.events.at(-1)).toMatchObject({ type: "finite-burn-complete" });
    expect(completed.events.at(-1)?.simulationTime).toBeCloseTo(10, 12);
    expect(readTrailChronologically(completed.snapshot.trails.vehicle).at(-1)?.time).toBeCloseTo(10, 12);
  });

  it("keeps an active burn through pass-through overlap records without breaking chronology", () => {
    const model = definition({
      bodies: [
        ...definition().bodies,
        {
          id: "overlap",
          mass: 10,
          radius: 0.01,
          position: { x: 0.015, y: 0 },
          velocity: { x: 0, y: 0 },
        },
      ],
      collisionPolicy: { type: "pass-through" },
    });
    const started = applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:start-pass-through-burn",
      type: "start-finite-burn",
      burn: burn({
        id: "burn:pass-through",
        inertialThrust: { x: 1, y: 0 },
        massFlowRate: 1 / (300 * 9.80665),
        endStepExclusive: 3,
      }),
    });
    const first = advanceSimulationMicrosteps(started.snapshot, model, 1);

    expect(first.snapshot.activeFiniteBurns).toHaveLength(1);
    expect(first.events).toContainEqual(expect.objectContaining({
      type: "collision",
      simulationTime: 0.1,
    }));
    expect(first.events).not.toContainEqual(expect.objectContaining({ type: "finite-burn-terminated" }));
    expect(first.snapshot.bodies.find((body) => body.id === "vehicle")?.mass).toBeLessThan(1_000);
    expect(readTrailChronologically(first.snapshot.trails.vehicle).at(-1)?.time).toBeCloseTo(0.1, 12);

    const completed = advanceSimulationMicrosteps(first.snapshot, model, 2);
    expect(completed.snapshot.activeFiniteBurns).toEqual([]);
    const completion = completed.events.find((event) => event.type === "finite-burn-complete");
    expect(completion).toBeDefined();
    expect(completion?.simulationTime).toBeCloseTo(0.3, 12);
    const eventTimes = [...first.events, ...completed.events].map((event) => event.simulationTime);
    expect(eventTimes).toEqual([...eventTimes].sort((left, right) => left - right));
    const trailTimes = readTrailChronologically(completed.snapshot.trails.vehicle)
      .map((point) => point.time);
    expect(trailTimes).toEqual([...trailTimes].sort((left, right) => left - right));
    expect(trailTimes.at(-1)).toBeCloseTo(0.3, 12);
  });

  it("terminates an active burn when a destructive merge materially changes its surviving body", () => {
    const model = definition({
      bodies: [
        ...definition().bodies,
        {
          id: "z-overlap",
          mass: 10,
          radius: 0.01,
          position: { x: 0.015, y: 0 },
          velocity: { x: 0, y: 0 },
        },
      ],
      collisionPolicy: { type: "merge", survivor: "lowest-id" },
    });
    const started = applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:start-merge-burn",
      type: "start-finite-burn",
      burn: burn({
        id: "burn:merge",
        inertialThrust: { x: 1, y: 0 },
        massFlowRate: 1 / (300 * 9.80665),
        endStepExclusive: 10,
      }),
    });
    const result = advanceSimulationMicrosteps(started.snapshot, model, 1);

    expect(result.snapshot.bodies.map((body) => body.id)).toEqual(["vehicle"]);
    expect(result.snapshot.activeFiniteBurns).toEqual([]);
    expect(result.events).toContainEqual(expect.objectContaining({
      type: "collision",
      simulationTime: 0.1,
    }));
    expect(result.events).toContainEqual(expect.objectContaining({
      type: "finite-burn-terminated",
      simulationTime: 0.1,
      involvedBodyIds: ["vehicle"],
    }));
    expect(result.events.every((event) => event.simulationTime >= started.snapshot.time)).toBe(true);
    expect(readTrailChronologically(result.snapshot.trails.vehicle).at(-1)?.time).toBeCloseTo(0.1, 12);
  });

  it("stops at the mass floor and supports explicit cancellation without time rollback", () => {
    const model = definition({
      runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 1, substeps: 1 },
    });
    const exhausting = applySimulationCommand(model, createSimulationSnapshot(model), {
      id: "command:start-exhausting",
      type: "start-finite-burn",
      burn: burn({
        id: "burn:exhausting",
        effectiveExhaustVelocity: 2_000,
        massFlowRate: 10,
        minimumMass: 995,
        endStepExclusive: 10,
      }),
    });
    const exhausted = advanceSimulationMicrosteps(exhausting.snapshot, model, 1);
    expect(exhausted.snapshot.bodies[0].mass).toBe(995);
    expect(exhausted.snapshot.activeFiniteBurns).toEqual([]);
    expect(exhausted.events).toContainEqual(expect.objectContaining({ type: "finite-burn-exhausted" }));

    const cancellable = applySimulationCommand(model, createSimulationSnapshot(model, [], {
      time: 125,
      step: 500,
    }), {
      id: "command:start-cancellable",
      type: "start-finite-burn",
      burn: burn({ id: "burn:cancellable", startStep: 500, endStepExclusive: 510 }),
    });
    const cancelled = applySimulationCommand(model, cancellable.snapshot, {
      id: "command:cancel-burn",
      type: "stop-finite-burn",
      burnId: "burn:cancellable",
      bodyId: "vehicle",
      maneuverId: "maneuver:departure",
      executionId: "execution:one",
      reason: "cancelled",
    });
    expect(cancelled.snapshot.time).toBe(125);
    expect(cancelled.snapshot.step).toBe(500);
    expect(cancelled.snapshot.activeFiniteBurns).toEqual([]);
    expect(cancelled.events).toMatchObject([{
      type: "finite-burn-cancelled",
      simulationTime: 125,
    }]);
  });

  it("replays a finite burn from one boundary command with the exact final hash state", () => {
    const model = definition();
    const command = {
      id: "command:replay-burn",
      type: "start-finite-burn" as const,
      burn: burn({ id: "burn:replay" }),
    };
    const initial = createSimulationSnapshot(model);
    const directStart = applySimulationCommand(model, initial, command);
    const direct = advanceSimulationMicrosteps(directStart.snapshot, model, 100);
    const replay = replaySimulation(model, [{ command, atStep: 0 }], 100, initial);

    expect(replay.snapshot).toEqual(direct.snapshot);
    expect(replay.events).toEqual([...directStart.events, ...direct.events]);
    expect(replay.appliedCommandIds).toEqual([command.id]);
  });
});
