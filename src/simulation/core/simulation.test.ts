import { describe, expect, it } from "vitest";
import {
  advanceSimulation,
  applySimulationCommand,
  createSimulationSnapshot,
  DEFAULT_SIMULATION_DEFINITION,
  planSimulationFrame,
  readTrailChronologically,
  type SimulationBody,
  type SimulationDefinition,
} from ".";
import { RK4_DEFINITION, VELOCITY_VERLET_DEFINITION } from "../integrators";

const primary: SimulationBody = {
  id: "primary",
  mass: 1000,
  radius: 0.1,
  position: { x: -0.00999000999001, y: 0 },
  velocity: { x: 0, y: -0.00999500374688 },
};

const secondary: SimulationBody = {
  id: "secondary",
  mass: 1,
  radius: 0.1,
  position: { x: 9.99000999001, y: 0 },
  velocity: { x: 0, y: 9.99500374688 },
};

function definition(
  bodies: readonly SimulationBody[],
  overrides: Partial<SimulationDefinition> = {},
): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "test-system",
    bodies,
    forceModel: {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    },
    collisionPolicy: { type: "pass-through" },
    integrator: VELOCITY_VERLET_DEFINITION,
    runtime: {
      ...DEFAULT_SIMULATION_DEFINITION.runtime,
      timestep: 0.002,
      substeps: 1,
    },
    events: {
      ...DEFAULT_SIMULATION_DEFINITION.events,
      escapeDistance: 1_000_000,
      captureDistance: 0.2,
    },
    trails: { capacity: 4, sampleEverySteps: 1 },
    ...overrides,
  };
}

describe("Simulation core", () => {
  it("keeps a two-body orbit finite with bounded trails", () => {
    const simulation = definition([primary, secondary]);
    const initial = createSimulationSnapshot(simulation);
    const result = advanceSimulation(initial, simulation, 2_000);

    expect(result.snapshot.time).toBeCloseTo(4, 10);
    expect(result.snapshot.metrics.energyDrift).toBeLessThan(0.001);
    expect(result.snapshot.metrics.momentumDrift).toBeLessThan(1e-8);
    for (const trail of Object.values(result.snapshot.trails)) {
      expect(trail.size).toBe(4);
      expect(trail.points).toHaveLength(4);
      expect(readTrailChronologically(trail)).toHaveLength(4);
    }
  });

  it("uses a selectable RK4 reference integrator deterministically", () => {
    const simulation = definition([primary, secondary], { integrator: RK4_DEFINITION });
    const first = advanceSimulation(createSimulationSnapshot(simulation), simulation, 100);
    const second = advanceSimulation(createSimulationSnapshot(simulation), simulation, 100);

    expect(first.snapshot).toEqual(second.snapshot);
    expect(first.snapshot.metrics.energyDrift).toBeLessThan(1e-7);
  });

  it("seeds resumed time, step, and initial trail timestamps", () => {
    const simulation = definition([primary, secondary]);
    const resumed = createSimulationSnapshot(simulation, ["secondary"], {
      time: 125,
      step: 500,
    });

    expect(resumed.time).toBe(125);
    expect(resumed.step).toBe(500);
    expect(resumed.selectedBodyIds).toEqual(["secondary"]);
    for (const trail of Object.values(resumed.trails)) {
      expect(readTrailChronologically(trail)).toMatchObject([{ time: 125 }]);
    }

    const advanced = advanceSimulation(resumed, simulation, 1);
    expect(advanced.snapshot.time).toBeGreaterThan(125);
    expect(advanced.snapshot.step).toBe(501);
  });

  it("applies impulses as momentum changes, creates an event, and rebases drift", () => {
    const simulation = definition([primary, secondary]);
    const advanced = advanceSimulation(createSimulationSnapshot(simulation, ["secondary"]), simulation, 10);
    const advancedBody = advanced.snapshot.bodies.find((candidate) => candidate.id === "secondary");
    const result = applySimulationCommand(simulation, advanced.snapshot, {
      id: "impulse-1",
      type: "apply-impulse",
      bodyId: "secondary",
      impulse: { x: 2, y: 0 },
    });
    const body = result.snapshot.bodies.find((candidate) => candidate.id === "secondary");

    expect(advancedBody).toBeDefined();
    expect(body?.velocity.x).toBeCloseTo((advancedBody?.velocity.x ?? 0) + 2);
    expect(result.events).toMatchObject([{
      type: "impulse",
      involvedBodyIds: ["secondary"],
      simulationTime: advanced.snapshot.time,
    }]);
    expect(result.snapshot.time).toBe(advanced.snapshot.time);
    expect(result.snapshot.step).toBe(advanced.snapshot.step);
    expect(result.snapshot.metrics.energyDrift).toBe(0);
    expect(result.snapshot.metrics.conservation).toEqual(result.snapshot.metrics.baseline);
    expect(result.snapshot.selectedBodyIds).toEqual(["secondary"]);
  });

  it("marks explicitly dissipative collision policies as non-conservative", () => {
    const inelastic = definition([primary, secondary], {
      collisionPolicy: { type: "inelastic" },
    });
    const snapshot = createSimulationSnapshot(inelastic);

    expect(snapshot.metrics.conservationExpected).toBe(false);
  });

  it("rejects invalid definitions and invalid resume seeds rather than producing a non-finite state", () => {
    const invalid = definition([{ ...primary, mass: 0 }]);
    expect(() => createSimulationSnapshot(invalid)).toThrow(/mass/);

    const simulation = definition([primary, secondary]);
    expect(() => createSimulationSnapshot(simulation, [], { time: -1 })).toThrow(/snapshot.time/);
    expect(() => createSimulationSnapshot(simulation, [], { step: 1.5 })).toThrow(/snapshot.step/);
  });

  it("plans bounded real-time catch-up independently of render cadence", () => {
    const simulation = definition([primary, secondary], {
      runtime: {
        ...DEFAULT_SIMULATION_DEFINITION.runtime,
        timestep: 0.01,
        substeps: 1,
        maxStepsPerFrame: 3,
        maxCatchUpSeconds: 0.1,
      },
    });
    const plan = planSimulationFrame(0, 1, 1, simulation);
    expect(plan.steps).toBe(3);
    expect(plan.discardedSeconds).toBeGreaterThan(0);
  });
});
