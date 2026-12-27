import { describe, expect, it } from "vitest";
import { unitQualifiedScalar } from "../../units/quantity";
import type { UnitDefinition } from "../../units/unitDefinition";
import {
  MISSION_UNCERTAINTY_SCHEMA_VERSION,
  MISSION_UNCERTAINTY_SEED_ALGORITHM,
  enumerateMissionUncertaintySamples,
  hashMissionUncertaintyDefinition,
  validateMissionUncertaintyDefinition,
  type MissionUncertaintyDefinition,
} from "./uncertaintyDefinition";

const now = "2026-08-16T00:00:00.000Z";

export function uncertaintyFixture(seed = "seed:mission-53"): MissionUncertaintyDefinition {
  return {
    schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
    id: "uncertainty:departure",
    missionPlanId: "mission:departure",
    missionDefinitionHash: "fnv1a32:mission",
    unitSystemHash: "fnv1a32:units",
    seed,
    seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
    sampleCount: 64,
    variables: [
      {
        id: "velocity-x",
        target: { kind: "body-state", bodyId: "vehicle", component: "velocity-x" },
        dimension: "velocity",
        unitId: "simulation.velocity-unit",
        distribution: {
          kind: "uniform",
          minimum: unitQualifiedScalar(-0.2, "velocity", "simulation.velocity-unit"),
          maximum: unitQualifiedScalar(0.2, "velocity", "simulation.velocity-unit"),
        },
      },
      {
        id: "burn-direction",
        target: { kind: "maneuver", nodeId: "burn:one", component: "direction" },
        dimension: "angle",
        unitId: "angle.degree",
        distribution: {
          kind: "truncated-normal",
          mean: unitQualifiedScalar(0, "angle", "angle.degree"),
          standardDeviation: unitQualifiedScalar(2, "angle", "angle.degree"),
          minimum: unitQualifiedScalar(-5, "angle", "angle.degree"),
          maximum: unitQualifiedScalar(5, "angle", "angle.degree"),
        },
      },
      {
        id: "vehicle-mass",
        target: { kind: "body-state", bodyId: "vehicle", component: "mass" },
        dimension: "mass",
        unitId: "simulation.mass-unit",
        distribution: {
          kind: "bounded-discrete",
          values: [900, 1_000, 1_100].map((value) =>
            unitQualifiedScalar(value, "mass", "simulation.mass-unit")),
        },
      },
    ],
    createdAt: now,
  };
}

describe("seeded mission uncertainty", () => {
  it("enumerates bounded samples deterministically with stable sample identity", () => {
    const definition = uncertaintyFixture();
    expect(validateMissionUncertaintyDefinition(definition).ok).toBe(true);
    const first = enumerateMissionUncertaintySamples(definition);
    const second = enumerateMissionUncertaintySamples(structuredClone(definition));
    expect(first).toEqual(second);
    expect(first).toHaveLength(64);
    expect(new Set(first.map((sample) => sample.sampleId)).size).toBe(64);
    expect(first.every((sample) => sample.values["velocity-x"].value >= -0.2 &&
      sample.values["velocity-x"].value <= 0.2)).toBe(true);
    expect(first.every((sample) => sample.values["burn-direction"].value >= -5 &&
      sample.values["burn-direction"].value <= 5)).toBe(true);
    expect(first.every((sample) => [900, 1_000, 1_100].includes(sample.values["vehicle-mass"].value))).toBe(true);
  });

  it("binds samples and hashes to the declared seed", () => {
    const first = uncertaintyFixture("seed:first");
    const second = uncertaintyFixture("seed:second");
    expect(hashMissionUncertaintyDefinition(first)).not.toBe(hashMissionUncertaintyDefinition(second));
    expect(enumerateMissionUncertaintySamples(first).map((sample) => sample.seedToken))
      .not.toEqual(enumerateMissionUncertaintySamples(second).map((sample) => sample.seedToken));
  });

  it("rejects dimension and unit contradictions before enumeration", () => {
    const invalid = structuredClone(uncertaintyFixture()) as MissionUncertaintyDefinition & {
      variables: Array<{ unitId: string }>;
    };
    invalid.variables[0].unitId = "si.kilogram";
    expect(validateMissionUncertaintyDefinition(invalid)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unit|incompatible/i),
    });
  });

  it("binds complete validated custom-unit definitions into hashes and sample identities", () => {
    const firstUnit = customVelocityUnit(2);
    const secondUnit = customVelocityUnit(3);
    const definition = uncertaintyFixture();
    const customDefinition: MissionUncertaintyDefinition = {
      ...definition,
      variables: [{
        id: "custom-velocity",
        target: { kind: "body-state", bodyId: "vehicle", component: "velocity-x" },
        dimension: "velocity",
        unitId: firstUnit.id,
        distribution: {
          kind: "uniform",
          minimum: unitQualifiedScalar(-1, "velocity", firstUnit.id),
          maximum: unitQualifiedScalar(1, "velocity", firstUnit.id),
        },
      }],
    };
    expect(validateMissionUncertaintyDefinition(customDefinition, [firstUnit])).toMatchObject({ ok: true });
    expect(() => hashMissionUncertaintyDefinition(customDefinition)).toThrow(/unit/i);
    expect(hashMissionUncertaintyDefinition(customDefinition, [firstUnit]))
      .not.toBe(hashMissionUncertaintyDefinition(customDefinition, [secondUnit]));
    expect(enumerateMissionUncertaintySamples(customDefinition, [firstUnit])[0].sampleId)
      .not.toBe(enumerateMissionUncertaintySamples(customDefinition, [secondUnit])[0].sampleId);
  });
});

function customVelocityUnit(scaleToSi: number): UnitDefinition {
  return {
    schemaVersion: 1,
    id: "custom.velocity-unit",
    dimension: "velocity",
    symbol: "cv",
    name: "custom velocity",
    aliases: [],
    conversion: { kind: "fixed-si-scale", scaleToSi },
  };
}
