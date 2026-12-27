import type { DimensionId } from "./dimensions";
import { getUnitDefinition, type UnitDefinition, type UnitId } from "./unitDefinition";

export const UNIT_QUALIFIED_VALUE_SCHEMA_VERSION = 1 as const;

export interface UnitQualifiedScalar<D extends DimensionId = DimensionId> {
  readonly schemaVersion: typeof UNIT_QUALIFIED_VALUE_SCHEMA_VERSION;
  readonly value: number;
  readonly dimension: D;
  readonly unitId: UnitId;
}

export interface UnitQualifiedVector2<D extends DimensionId = DimensionId> {
  readonly schemaVersion: typeof UNIT_QUALIFIED_VALUE_SCHEMA_VERSION;
  readonly value: { readonly x: number; readonly y: number };
  readonly dimension: D;
  readonly unitId: UnitId;
}

export interface UnitQualifiedVector3<D extends DimensionId = DimensionId> {
  readonly schemaVersion: typeof UNIT_QUALIFIED_VALUE_SCHEMA_VERSION;
  readonly value: { readonly x: number; readonly y: number; readonly z: number };
  readonly dimension: D;
  readonly unitId: UnitId;
}

export type QuantityValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function unitQualifiedScalar<D extends DimensionId>(
  value: number,
  dimension: D,
  unitId: UnitId
): UnitQualifiedScalar<D> {
  return { schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION, value, dimension, unitId };
}

export function validateUnitQualifiedScalar(
  value: unknown,
  customUnits: readonly UnitDefinition[] = []
): QuantityValidationResult<UnitQualifiedScalar> {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "value", "dimension", "unitId"]) ||
    value.schemaVersion !== UNIT_QUALIFIED_VALUE_SCHEMA_VERSION || !Number.isFinite(value.value) ||
    !isDimensionId(value.dimension) || typeof value.unitId !== "string") {
    return { ok: false, error: "Unit-qualified scalar is malformed or non-finite." };
  }
  const unit = getUnitDefinition(value.unitId, customUnits);
  if (!unit || unit.dimension !== value.dimension) {
    return { ok: false, error: `Unit '${value.unitId}' is unavailable or incompatible with ${value.dimension}.` };
  }
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: normalizeZero(value.value as number),
      dimension: value.dimension,
      unitId: value.unitId
    }
  };
}

export function validateUnitQualifiedVector2(
  value: unknown,
  customUnits: readonly UnitDefinition[] = []
): QuantityValidationResult<UnitQualifiedVector2> {
  const common = validateVectorEnvelope(value, ["x", "y"], customUnits);
  if (!common.ok) return common;
  const vector = (value as { value: Record<string, number> }).value;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: normalizeZero(vector.x), y: normalizeZero(vector.y) },
      dimension: common.dimension,
      unitId: common.unitId
    }
  };
}

export function validateUnitQualifiedVector3(
  value: unknown,
  customUnits: readonly UnitDefinition[] = []
): QuantityValidationResult<UnitQualifiedVector3> {
  const common = validateVectorEnvelope(value, ["x", "y", "z"], customUnits);
  if (!common.ok) return common;
  const vector = (value as { value: Record<string, number> }).value;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: normalizeZero(vector.x), y: normalizeZero(vector.y), z: normalizeZero(vector.z) },
      dimension: common.dimension,
      unitId: common.unitId
    }
  };
}

function validateVectorEnvelope(
  value: unknown,
  componentKeys: readonly string[],
  customUnits: readonly UnitDefinition[]
): { readonly ok: true; readonly dimension: DimensionId; readonly unitId: string } | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "value", "dimension", "unitId"]) ||
    value.schemaVersion !== UNIT_QUALIFIED_VALUE_SCHEMA_VERSION || !isDimensionId(value.dimension) || typeof value.unitId !== "string" ||
    !isRecord(value.value)) {
    return { ok: false, error: "Unit-qualified vector is malformed or non-finite." };
  }
  const vector = value.value;
  if (!hasExactKeys(vector, componentKeys) || componentKeys.some((key) => !Number.isFinite(vector[key]))) {
    return { ok: false, error: "Unit-qualified vector is malformed or non-finite." };
  }
  const unit = getUnitDefinition(value.unitId, customUnits);
  if (!unit || unit.dimension !== value.dimension) {
    return { ok: false, error: `Unit '${value.unitId}' is unavailable or incompatible with ${value.dimension}.` };
  }
  return { ok: true, dimension: value.dimension, unitId: value.unitId };
}

function isDimensionId(value: unknown): value is DimensionId {
  return typeof value === "string" && [
    "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy",
    "momentum", "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density",
    "specific-impulse"
  ].includes(value);
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
