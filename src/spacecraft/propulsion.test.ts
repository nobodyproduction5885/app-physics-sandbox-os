import { describe, expect, it } from "vitest";
import {
  STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED,
  availableDeltaV,
  effectiveExhaustVelocity,
  evaluateRocketEquation,
  propellantRequiredForDeltaV,
} from "./rocketEquation";
import { evaluateFiniteBurn, massFlowRate } from "./massFlow";
import { LEGACY_NORMALIZED_UNIT_CONTEXT, SI_UNIT_CONTEXT, unitContextHash, unitQualifiedScalar } from "../units";
import { resolveSpacecraftPropulsion } from "./validation";

function siDefinitions() {
  const spacecraft = {
    schemaVersion: 1 as const,
    id: "craft-1",
    bodyId: "vehicle",
    label: "Reference craft",
    unitContextHash: unitContextHash(SI_UNIT_CONTEXT),
    engineId: "engine-1",
    dryMass: unitQualifiedScalar(600, "mass", "si.kilogram"),
    payloadMass: unitQualifiedScalar(100, "mass", "si.kilogram"),
    propellantMass: unitQualifiedScalar(300, "mass", "si.kilogram"),
    wetMass: unitQualifiedScalar(1_000, "mass", "si.kilogram"),
    minimumReservePropellant: unitQualifiedScalar(10, "mass", "si.kilogram"),
  };
  const engine = {
    schemaVersion: 1 as const,
    id: "engine-1",
    label: "Reference engine",
    maximumThrust: unitQualifiedScalar(20_000, "force", "si.newton"),
    specificImpulse: unitQualifiedScalar(300, "specific-impulse", "si.second-specific-impulse"),
    minimumThrottle: 0.1,
    maximumContinuousBurnDuration: unitQualifiedScalar(1_000, "time", "si.second"),
  };
  return { spacecraft, engine };
}

describe("spacecraft propulsion evidence", () => {
  it("uses the exact standard-gravity convention and the ideal rocket equation", () => {
    expect(STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED).toBe(9.80665);
    expect(effectiveExhaustVelocity(300)).toBeCloseTo(2_941.995, 12);
    expect(availableDeltaV({ initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 700 }, 300))
      .toBeCloseTo(1_049.335901693031, 10);
    expect(propellantRequiredForDeltaV(1_000, 1_000, 300))
      .toBeCloseTo(288.16234365927596, 10);
  });

  it("classifies infeasible impulses without clamping to the available propellant", () => {
    const result = evaluateRocketEquation({
      masses: { initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 700 },
      specificImpulseSeconds: 300,
      requestedDeltaVMetresPerSecond: 2_000,
    });
    expect(result).toMatchObject({
      status: "infeasible",
      propellantRequiredKilograms: null,
      finalMassKilograms: null,
    });
  });

  it("handles the exact empty-propellant and exact-boundary cases", () => {
    expect(evaluateRocketEquation({
      masses: { initialMassKilograms: 700, dryAndPayloadMassKilograms: 700 },
      specificImpulseSeconds: 300,
      requestedDeltaVMetresPerSecond: 0,
    })).toMatchObject({ status: "available", propellantRequiredKilograms: 0, finalMassKilograms: 700 });

    const maximum = availableDeltaV({ initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 700 }, 300);
    expect(evaluateRocketEquation({
      masses: { initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 700 },
      specificImpulseSeconds: 300,
      requestedDeltaVMetresPerSecond: maximum,
    })).toMatchObject({ status: "available", propellantRequiredKilograms: 300, finalMassKilograms: 700 });
  });

  it("matches the constant-thrust mass-flow reference", () => {
    expect(massFlowRate(20_000, 1, 300)).toBeCloseTo(6.798108086519522, 12);
    const result = evaluateFiniteBurn({
      masses: { initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 700 },
      thrustNewtons: 20_000,
      throttle: 1,
      specificImpulseSeconds: 300,
      durationSeconds: 10,
    });
    expect(result.status).toBe("available");
    expect(result.finalMassKilograms).toBeCloseTo(932.0189191348047, 10);
    expect(result.idealDeltaVMetresPerSecond).toBeCloseTo(207.12281742421885, 10);
  });

  it("rejects invalid domains and reports finite-burn exhaustion before mutation", () => {
    expect(() => effectiveExhaustVelocity(0)).toThrow(/greater than zero/i);
    expect(() => propellantRequiredForDeltaV(1_000, -1, 300)).toThrow(/non-negative/i);
    expect(() => massFlowRate(20_000, 0, 300)).toThrow(/throttle/i);
    expect(evaluateFiniteBurn({
      masses: { initialMassKilograms: 1_000, dryAndPayloadMassKilograms: 990 },
      thrustNewtons: 20_000,
      throttle: 1,
      specificImpulseSeconds: 300,
      durationSeconds: 10,
    })).toMatchObject({ status: "infeasible", finalMassKilograms: null });
  });

  it("strictly resolves a unit-qualified spacecraft, engine, and body binding", () => {
    const { spacecraft, engine } = siDefinitions();
    expect(resolveSpacecraftPropulsion(spacecraft, engine, SI_UNIT_CONTEXT, {
      id: "vehicle", mass: 1_000, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 },
    })).toMatchObject({
      ok: true,
      value: {
        dryAndPayloadMass: 710,
        maximumThrust: 20_000,
        specificImpulseSimulationTime: 300,
        standardGravity: 9.80665,
        minimumThrottle: 0.1,
        maximumContinuousBurnDuration: 1_000,
      },
    });
  });

  it("rejects wet-mass contradictions and uncalibrated SI propulsion conversion", () => {
    const { spacecraft, engine } = siDefinitions();
    expect(resolveSpacecraftPropulsion({ ...spacecraft, wetMass: unitQualifiedScalar(999, "mass", "si.kilogram") }, engine, SI_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/wetMass/i) });
    const normalizedSpacecraft = {
      ...spacecraft,
      unitContextHash: unitContextHash(LEGACY_NORMALIZED_UNIT_CONTEXT),
      dryMass: unitQualifiedScalar(600, "mass", "simulation.mass-unit"),
      payloadMass: unitQualifiedScalar(100, "mass", "simulation.mass-unit"),
      propellantMass: unitQualifiedScalar(300, "mass", "simulation.mass-unit"),
      wetMass: unitQualifiedScalar(1_000, "mass", "simulation.mass-unit"),
      minimumReservePropellant: unitQualifiedScalar(10, "mass", "simulation.mass-unit"),
    };
    const normalizedEngine = {
      ...engine,
      maximumThrust: unitQualifiedScalar(20, "force", "simulation.force-unit"),
      specificImpulse: unitQualifiedScalar(300, "specific-impulse", "simulation.specific-impulse-unit"),
      maximumContinuousBurnDuration: unitQualifiedScalar(1_000, "time", "simulation.time-unit"),
    };
    expect(resolveSpacecraftPropulsion(normalizedSpacecraft, normalizedEngine, LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/uncalibrated/i),
    });
  });

  it("rejects orders-of-magnitude wet-mass contradictions at tiny positive scales", () => {
    const { spacecraft, engine } = siDefinitions();
    const tinyMassSpacecraft = {
      ...spacecraft,
      dryMass: unitQualifiedScalar(1e-15, "mass", "si.kilogram"),
      payloadMass: unitQualifiedScalar(1e-15, "mass", "si.kilogram"),
      propellantMass: unitQualifiedScalar(1e-15, "mass", "si.kilogram"),
      wetMass: unitQualifiedScalar(1e-12, "mass", "si.kilogram"),
      minimumReservePropellant: unitQualifiedScalar(0, "mass", "si.kilogram"),
    };

    expect(resolveSpacecraftPropulsion(tinyMassSpacecraft, engine, SI_UNIT_CONTEXT)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/wetMass/i),
    });
  });
});
