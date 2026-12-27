import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  type SimulationDefinition,
} from "./core";
import {
  MAX_PRECISION_STUDY_LOGICAL_STEPS,
  runPrecisionStudy,
} from "./precisionStudy";

function canonicalOrbitDefinition(): SimulationDefinition {
  const centralMass = 1_000;
  const orbitRadius = 10;
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "precision-study-canonical-orbit",
    bodies: [
      {
        id: "primary",
        mass: centralMass,
        radius: 0.01,
        fixed: true,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
      },
      {
        id: "satellite",
        mass: 1,
        radius: 0.01,
        position: { x: orbitRadius, y: 0 },
        velocity: { x: 0, y: Math.sqrt(centralMass / orbitRadius) },
      },
    ],
    forceModel: {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    },
    collisionPolicy: { type: "pass-through" },
    runtime: {
      ...DEFAULT_SIMULATION_DEFINITION.runtime,
      timestep: 0.016,
      substeps: 1,
    },
    events: {
      ...DEFAULT_SIMULATION_DEFINITION.events,
      captureDistance: 0.001,
      escapeDistance: 1_000,
      numericalDriftTolerance: 1,
      maxTrackedPairs: 8,
    },
  };
}

describe("Scenario E precision study", () => {
  it("compares four deterministic branches from an unchanged captured baseline", () => {
    const baseline = canonicalOrbitDefinition();
    const before = structuredClone(baseline);

    const first = runPrecisionStudy(baseline, { duration: 4, coarseTimestep: 0.04 });
    const second = runPrecisionStudy(baseline, { duration: 4, coarseTimestep: 0.04 });

    expect(baseline).toEqual(before);
    expect(first).toEqual(second);
    expect(first.branches.map((branch) => branch.id)).toEqual([
      "velocity-verlet-coarse",
      "velocity-verlet-fine",
      "rk4-coarse",
      "rk4-fine",
    ]);
    for (const branch of first.branches) {
      expect(branch.completedDuration).toBeCloseTo(4, 12);
    }
    expect(first.referenceBranchId).toBe("rk4-fine");
    expect(first.branches.find((branch) => branch.id === "rk4-fine")?.finalPositionRmsSeparation).toBe(0);
  });

  it("reports measured final-state separation and an honest non-conservative caveat", () => {
    const result = runPrecisionStudy(canonicalOrbitDefinition(), {
      duration: 4,
      coarseTimestep: 0.04,
    });
    const verletCoarse = result.branches.find((branch) => branch.id === "velocity-verlet-coarse");
    const verletFine = result.branches.find((branch) => branch.id === "velocity-verlet-fine");
    const rk4Coarse = result.branches.find((branch) => branch.id === "rk4-coarse");

    expect(verletCoarse?.finalPositionRmsSeparation).not.toBeNull();
    expect(verletFine?.finalPositionRmsSeparation).not.toBeNull();
    expect(rk4Coarse?.finalPositionRmsSeparation).not.toBeNull();
    expect(verletFine?.finalPositionRmsSeparation ?? Infinity).toBeLessThan(
      verletCoarse?.finalPositionRmsSeparation ?? -Infinity,
    );
    expect(rk4Coarse?.finalPositionRmsSeparation ?? Infinity).toBeLessThan(
      verletCoarse?.finalPositionRmsSeparation ?? -Infinity,
    );
    expect(result.branches.every((branch) => Number.isFinite(branch.energyDrift))).toBe(true);
    expect(result.conservationExpected).toBe(false);
    expect(result.assessment.status).toBe("non-conservative");
    expect(result.assessment.message).toMatch(/relative ΔE is a state change/i);
  });

  it("rejects configurations that would exceed the bounded analysis budget", () => {
    expect(() =>
      runPrecisionStudy(canonicalOrbitDefinition(), { duration: 4, coarseTimestep: 0.005 }),
    ).toThrow(MAX_PRECISION_STUDY_LOGICAL_STEPS.toLocaleString());
  });
});
