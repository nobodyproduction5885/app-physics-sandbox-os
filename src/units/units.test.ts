import { describe, expect, it } from "vitest";
import {
  ASTRONOMICAL_DISPLAY_PROFILE,
  DIMENSIONS,
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  SI_UNIT_CONTEXT,
  SI_UNIT_SYSTEM,
  UNIT_CONTEXT_SCHEMA_VERSION,
  UNIT_DEFINITION_SCHEMA_VERSION,
  UNIT_DISPLAY_PROFILE_SCHEMA_VERSION,
  UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
  UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
  assessIntegratorSuitability,
  assessScaleReliability,
  assessTimestepResolution,
  canonicalStringify,
  cloneUnitContext,
  convertGravityStrength,
  convertUnitSystemScalar,
  createCustomUnitSystem,
  dimensionForGravityStrength,
  dimensionsEqual,
  formatSimulationScalar,
  parseUnitContextText,
  parseUnitQualifiedScalar,
  serializeUnitContext,
  toSimulationScalar,
  unitContextHash,
  unitQualifiedScalar,
  unitSystemDefinitionHash,
  unitSystemsEquivalent,
  validateCustomUnitDefinitions,
  validateDimensionVector,
  validateUnitContext,
  validateUnitQualifiedScalar,
  type DimensionId,
  type UnitContext,
  type UnitDefinition
} from "./index";

const PROVENANCE = {
  schemaVersion: UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
  kind: "custom" as const,
  source: "Unit test calibration",
  sourceVersion: "1",
  citation: null,
  limitations: []
};

function calibratedContext(
  lengthMetersPerUnit = 1_000,
  massKilogramsPerUnit = 2,
  timeSecondsPerUnit = 10
): UnitContext {
  return {
    schemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
    id: "test.calibrated-context",
    system: {
      schemaVersion: 1,
      id: "test.calibrated-system",
      label: "Test calibrated system",
      kind: "normalized",
      calibration: { kind: "si-scaled", lengthMetersPerUnit, massKilogramsPerUnit, timeSecondsPerUnit },
      provenance: PROVENANCE
    },
    display: SI_UNIT_CONTEXT.display,
    customUnits: []
  };
}

describe("dimension and unit contracts", () => {
  it("defines the supported dimension algebra and generalized gravity strength", () => {
    expect(dimensionsEqual(dimensionForGravityStrength(2), DIMENSIONS["gravitational-strength"])).toBe(true);
    expect(dimensionForGravityStrength(2.5)).toEqual({ length: 3.5, mass: -1, time: -2 });
    expect(validateDimensionVector({ length: 1, mass: 0, time: -1 })).toMatchObject({ ok: true });
    expect(validateDimensionVector({ length: 1, mass: 0, time: -1, extra: 0 })).toMatchObject({ ok: false });
    expect(() => dimensionForGravityStrength(Number.NaN)).toThrow(/finite/i);
  });

  it("strictly validates unit contexts and refuses contradictory SI metadata", () => {
    expect(validateUnitContext(SI_UNIT_CONTEXT)).toMatchObject({ ok: true });
    expect(validateUnitContext({ ...SI_UNIT_CONTEXT, extra: true })).toMatchObject({ ok: false });
    expect(validateUnitContext({
      ...SI_UNIT_CONTEXT,
      system: { ...SI_UNIT_SYSTEM, calibration: { kind: "si-scaled", lengthMetersPerUnit: 2, massKilogramsPerUnit: 1, timeSecondsPerUnit: 1 } }
    })).toMatchObject({ ok: false, error: expect.stringMatching(/exact 1 m/i) });
  });

  it("clones unit contexts with deep mutation isolation", () => {
    const clone = cloneUnitContext(SI_UNIT_CONTEXT);
    expect(clone).toEqual(SI_UNIT_CONTEXT);
    expect(clone).not.toBe(SI_UNIT_CONTEXT);
    expect(clone.system).not.toBe(SI_UNIT_CONTEXT.system);
    expect(clone.system.provenance.limitations).not.toBe(SI_UNIT_CONTEXT.system.provenance.limitations);
    expect(clone.display.units).not.toBe(SI_UNIT_CONTEXT.display.units);
    (clone.system as { label: string }).label = "Mutated clone";
    expect(SI_UNIT_CONTEXT.system.label).toBe("SI meter-kilogram-second");
  });

  it("rejects nonpositive custom scales and unit aliases that shadow built-ins", () => {
    expect(() => createCustomUnitSystem({
      id: "test.invalid",
      label: "Invalid",
      calibration: { kind: "si-scaled", lengthMetersPerUnit: 0, massKilogramsPerUnit: 1, timeSecondsPerUnit: 1 },
      provenance: PROVENANCE
    })).toThrow(/positive finite/i);
    const custom: UnitDefinition = {
      schemaVersion: UNIT_DEFINITION_SCHEMA_VERSION,
      id: "custom.meter-shadow",
      dimension: "length",
      symbol: "m",
      name: "shadow meter",
      aliases: [],
      conversion: { kind: "fixed-si-scale", scaleToSi: 2 }
    };
    expect(validateCustomUnitDefinitions([custom])).toMatchObject({ ok: false, error: expect.stringMatching(/conflicts/i) });
  });

  it("strictly validates dimension-qualified scalar identity", () => {
    expect(validateUnitQualifiedScalar(unitQualifiedScalar(2, "mass", "si.kilogram"))).toMatchObject({ ok: true });
    expect(validateUnitQualifiedScalar({
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: 2,
      dimension: "length",
      unitId: "si.kilogram"
    })).toMatchObject({ ok: false, error: expect.stringMatching(/incompatible/i) });
    expect(validateUnitQualifiedScalar({
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: Number.POSITIVE_INFINITY,
      dimension: "mass",
      unitId: "si.kilogram"
    })).toMatchObject({ ok: false });
  });
});

describe("pure unit conversion", () => {
  it("converts every declared coherent dimension between calibrated and SI systems", () => {
    const context = calibratedContext();
    const expectedScales: Partial<Record<DimensionId, number>> = {
      length: 1_000,
      mass: 2,
      time: 10,
      velocity: 100,
      acceleration: 10,
      force: 20,
      energy: 20_000,
      momentum: 200,
      "angular-momentum": 200_000,
      "gravitational-parameter": 10_000_000,
      "gravitational-strength": 5_000_000,
      "mass-flow": 0.2,
      density: 2e-9,
      "specific-impulse": 10
    };
    for (const [dimension, scale] of Object.entries(expectedScales) as [DimensionId, number][]) {
      const toSi = convertUnitSystemScalar(1, dimension, context.system, SI_UNIT_SYSTEM);
      expect(toSi).toMatchObject({ ok: true });
      if (!toSi.ok) continue;
      expect(relativeError(toSi.value, scale)).toBeLessThanOrEqual(128 * Number.EPSILON);
      const roundTrip = convertUnitSystemScalar(toSi.value, dimension, SI_UNIT_SYSTEM, context.system);
      expect(roundTrip).toMatchObject({ ok: true });
      if (roundTrip.ok) expect(relativeError(roundTrip.value, 1)).toBeLessThanOrEqual(128 * Number.EPSILON);
    }
  });

  it("uses L^(p+1) M^-1 T^-2 for generalized gravity scaling", () => {
    const context = calibratedContext();
    expect(convertGravityStrength(1, 2, context.system, SI_UNIT_SYSTEM)).toEqual({ ok: true, value: 5_000_000 });
    expect(convertGravityStrength(1, 3, context.system, SI_UNIT_SYSTEM)).toEqual({ ok: true, value: 5_000_000_000 });
  });

  it("converts explicit SI quantities to scalar simulation units without wrappers in the hot path", () => {
    const converted = toSimulationScalar(unitQualifiedScalar(2_000, "length", "si.meter"), calibratedContext());
    expect(converted).toEqual({ ok: true, value: 2 });
  });

  it("never fabricates a physical calibration for migrated normalized data", () => {
    const converted = toSimulationScalar(unitQualifiedScalar(1, "length", "si.meter"), LEGACY_NORMALIZED_UNIT_CONTEXT);
    expect(converted).toMatchObject({ ok: false, code: "uncalibrated-unit-system", error: expect.stringMatching(/uncalibrated/i) });
    expect(convertUnitSystemScalar(1, "length", LEGACY_NORMALIZED_UNIT_CONTEXT.system, LEGACY_NORMALIZED_UNIT_CONTEXT.system))
      .toEqual({ ok: true, value: 1 });
  });

  it("rejects conversion overflow instead of persisting Infinity", () => {
    const context = calibratedContext(Number.MAX_VALUE, 1, 1);
    expect(convertUnitSystemScalar(Number.MAX_VALUE, "length", context.system, SI_UNIT_SYSTEM)).toMatchObject({ ok: false, code: "overflow" });
  });
});

describe("parsing, formatting, and canonical identity", () => {
  it("parses scientific notation with explicit dimension-aware suffixes", () => {
    expect(parseUnitQualifiedScalar("1.25e3 km", "length", SI_UNIT_CONTEXT)).toEqual({
      ok: true,
      value: unitQualifiedScalar(1_250, "length", "si.kilometer")
    });
    expect(parseUnitQualifiedScalar("5 s", "specific-impulse", SI_UNIT_CONTEXT)).toMatchObject({
      ok: true,
      value: { unitId: "si.second-specific-impulse" }
    });
    expect(parseUnitQualifiedScalar("12", "length", SI_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/explicit unit/i) });
    expect(parseUnitQualifiedScalar("1,25 km", "length", SI_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/decimal separator/i) });
  });

  it("uses actual astronomical display units without changing scalar persistence", () => {
    const astronomical: UnitContext = {
      ...SI_UNIT_CONTEXT,
      id: "si.astronomical-display-context",
      display: { ...ASTRONOMICAL_DISPLAY_PROFILE, schemaVersion: UNIT_DISPLAY_PROFILE_SCHEMA_VERSION }
    };
    expect(formatSimulationScalar(149_597_870_700, "length", astronomical)).toMatchObject({ ok: true, text: "1 AU", rounded: false });
    expect(formatSimulationScalar(1, "length", LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({ ok: true, text: "1 LU" });
  });

  it("serializes deterministically, normalizes negative zero, and hashes with explicit versions", () => {
    const text = serializeUnitContext(SI_UNIT_CONTEXT);
    expect(parseUnitContextText(text)).toEqual({ ok: true, value: SI_UNIT_CONTEXT });
    expect(canonicalStringify({ z: -0, a: 1 })).toBe('{"a":1,"z":0}');
    expect(unitSystemDefinitionHash(SI_UNIT_SYSTEM)).toMatch(/^mission-control\.unit-system\/1:fnv1a32:[0-9a-f]{8}$/u);
    expect(unitContextHash(SI_UNIT_CONTEXT)).toMatch(/^mission-control\.unit-context\/1:fnv1a32:[0-9a-f]{8}$/u);
    expect(unitSystemsEquivalent(SI_UNIT_SYSTEM, { ...SI_UNIT_SYSTEM })).toBe(true);
    expect(parseUnitContextText(text.replace('"schemaVersion":1', '"schemaVersion":2'))).toMatchObject({ ok: false });
  });
});

describe("scientific warning gates", () => {
  it("uses named scale, timestep, and integrator thresholds", () => {
    expect(assessScaleReliability({ maximumMagnitude: 1e15, minimumMeaningfulScale: 1 })).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "scale-dynamic-range", severity: "outside-reliable-conditions" })
    ]));
    expect(assessTimestepResolution({ timestep: 1, substeps: 1, characteristicPeriod: 10 })).toMatchObject({
      code: "timestep-resolution", severity: "outside-reliable-conditions", threshold: 20
    });
    expect(assessTimestepResolution({ timestep: 0.001, substeps: 1, characteristicPeriod: 10 })).toBeNull();
    expect(assessIntegratorSuitability({ integratorId: "rk4", conservationExpected: true, simulatedDuration: 11, characteristicPeriod: 1 }))
      .toMatchObject({ code: "integrator-long-horizon", threshold: 10 });
    expect(assessIntegratorSuitability({ integratorId: "velocity-verlet", conservationExpected: true, simulatedDuration: 100, characteristicPeriod: 1 }))
      .toBeNull();
  });
});

function relativeError(actual: number, expected: number): number {
  if (actual === expected) return 0;
  return Math.abs(actual - expected) / Math.max(Math.abs(actual), Math.abs(expected));
}
