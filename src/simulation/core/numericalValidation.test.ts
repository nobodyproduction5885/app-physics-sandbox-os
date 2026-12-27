import { describe, expect, it } from "vitest";
import { replaySimulation } from "../replay";
import { RK4_DEFINITION, VELOCITY_VERLET_DEFINITION } from "../integrators";
import {
  advanceSimulation,
  createSimulationSnapshot,
  DEFAULT_SIMULATION_DEFINITION,
  type SimulationBody,
  type SimulationDefinition,
} from ".";

const CENTRAL_MASS = 1_000;
const ORBIT_RADIUS = 10;
const CIRCULAR_SPEED = Math.sqrt(CENTRAL_MASS / ORBIT_RADIUS);
const ORBIT_DURATION = 6;

function orbitDefinition(
  timestep: number,
  integrator = VELOCITY_VERLET_DEFINITION,
): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: `canonical-orbit-${integrator.id}-${timestep}`,
    bodies: [
      {
        id: "primary",
        mass: CENTRAL_MASS,
        radius: 0.01,
        fixed: true,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
      },
      {
        id: "satellite",
        mass: 1,
        radius: 0.01,
        position: { x: ORBIT_RADIUS, y: 0 },
        velocity: { x: 0, y: CIRCULAR_SPEED },
      },
    ],
    forceModel: {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    },
    collisionPolicy: { type: "pass-through" },
    integrator,
    runtime: {
      ...DEFAULT_SIMULATION_DEFINITION.runtime,
      timestep,
      substeps: 1,
    },
    events: {
      ...DEFAULT_SIMULATION_DEFINITION.events,
      captureDistance: 0.001,
      escapeDistance: 1_000,
      numericalDriftTolerance: 1,
      maxTrackedPairs: 8,
    },
    trails: { capacity: 4, sampleEverySteps: 1 },
  };
}

function advanceCanonicalOrbit(timestep: number, integrator = VELOCITY_VERLET_DEFINITION) {
  const definition = orbitDefinition(timestep, integrator);
  return advanceSimulation(
    createSimulationSnapshot(definition),
    definition,
    Math.round(ORBIT_DURATION / timestep),
  ).snapshot;
}

function satellitePositionError(snapshot: ReturnType<typeof advanceCanonicalOrbit>): number {
  const satellite = snapshot.bodies.find((body) => body.id === "satellite");
  if (!satellite) throw new Error("Canonical satellite is missing.");
  const expected = {
    x: ORBIT_RADIUS * Math.cos(snapshot.time),
    y: ORBIT_RADIUS * Math.sin(snapshot.time),
  };
  return Math.hypot(satellite.position.x - expected.x, satellite.position.y - expected.y);
}

function barycentricCircularBodies(): readonly SimulationBody[] {
  const satelliteMass = 1;
  const totalMass = CENTRAL_MASS + satelliteMass;
  const relativeSpeed = Math.sqrt(totalMass / ORBIT_RADIUS);
  return [
    {
      id: "primary",
      mass: CENTRAL_MASS,
      radius: 0.01,
      position: { x: -(satelliteMass / totalMass) * ORBIT_RADIUS, y: 0 },
      velocity: { x: 0, y: -(satelliteMass / totalMass) * relativeSpeed },
    },
    {
      id: "satellite",
      mass: satelliteMass,
      radius: 0.01,
      position: { x: (CENTRAL_MASS / totalMass) * ORBIT_RADIUS, y: 0 },
      velocity: { x: 0, y: (CENTRAL_MASS / totalMass) * relativeSpeed },
    },
  ];
}

function conservativeBinaryDefinition(): SimulationDefinition {
  return {
    ...orbitDefinition(0.002),
    id: "barycentric-conservative-binary",
    bodies: barycentricCircularBodies(),
  };
}

describe("numerical orbital validation", () => {
  it("keeps a canonical circular orbit at the analytic radius", () => {
    const snapshot = advanceCanonicalOrbit(0.005);
    const satellite = snapshot.bodies.find((body) => body.id === "satellite");
    if (!satellite) throw new Error("Canonical satellite is missing.");

    expect(snapshot.time).toBeCloseTo(ORBIT_DURATION, 12);
    expect(Math.hypot(satellite.position.x, satellite.position.y)).toBeCloseTo(ORBIT_RADIUS, 3);
    expect(satellitePositionError(snapshot)).toBeLessThan(0.01);
  });

  it("reduces global orbital error when the Verlet timestep is halved", () => {
    const coarseError = satellitePositionError(advanceCanonicalOrbit(0.04));
    const fineError = satellitePositionError(advanceCanonicalOrbit(0.02));

    expect(fineError).toBeLessThan(coarseError);
    expect(fineError).toBeLessThan(coarseError * 0.35);
  });

  it("gives the fourth-order reference integrator a smaller coarse-step orbital error", () => {
    const verletError = satellitePositionError(advanceCanonicalOrbit(0.04));
    const rk4Error = satellitePositionError(advanceCanonicalOrbit(0.04, RK4_DEFINITION));

    expect(rk4Error).toBeLessThan(verletError);
    expect(rk4Error).toBeLessThan(verletError * 0.1);
  });

  it("conserves energy, linear momentum, and angular momentum for a free binary", () => {
    const definition = conservativeBinaryDefinition();
    const snapshot = advanceSimulation(createSimulationSnapshot(definition), definition, 5_000).snapshot;

    expect(snapshot.metrics.conservationExpected).toBe(true);
    expect(snapshot.metrics.energyDrift).toBeLessThan(0.00001);
    expect(snapshot.metrics.momentumDrift).toBeLessThan(1e-9);
    expect(snapshot.metrics.angularMomentumDrift).toBeLessThan(1e-9);
  });

  it("keeps collision-event evidence stable when the same scenario is replayed", () => {
    const definition: SimulationDefinition = {
      ...orbitDefinition(0.01),
      id: "ordered-collision-evidence",
      bodies: [
        {
          id: "zeta",
          mass: 1,
          radius: 1,
          position: { x: -0.5, y: 0 },
          velocity: { x: 1, y: 0 },
        },
        {
          id: "alpha",
          mass: 1,
          radius: 1,
          position: { x: 0.5, y: 0 },
          velocity: { x: -1, y: 0 },
        },
      ],
      forceModel: {
        gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 },
      },
    };
    const direct = advanceSimulation(createSimulationSnapshot(definition), definition, 1);
    const replayed = replaySimulation(definition, [], 1);

    expect(direct.events).toHaveLength(1);
    expect(direct.events[0]).toMatchObject({
      type: "collision",
      involvedBodyIds: ["alpha", "zeta"],
    });
    expect(direct.events.map((event) => event.id)).toEqual(
      [...direct.events.map((event) => event.id)].sort(),
    );
    expect(replayed.events).toEqual(direct.events);
    expect(replayed.snapshot).toEqual(direct.snapshot);
  });
});
