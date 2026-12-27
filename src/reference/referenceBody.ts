import type { DimensionId } from "../units/dimensions";
import {
  validateUnitQualifiedScalar,
  type UnitQualifiedScalar
} from "../units/quantity";
import type { UnitDefinition } from "../units/unitDefinition";
import { validateReferenceEpoch, validateReferenceFrame, type ReferenceEpoch, type ReferenceFrameDefinition } from "./frame";
import { validateReferenceProvenance, type ReferenceProvenance } from "./provenance";

export const REFERENCE_VALUE_SCHEMA_VERSION = 1 as const;
export const REFERENCE_BODY_SCHEMA_VERSION = 1 as const;
export const MAX_REFERENCE_BODY_LIMITATIONS = 16;
export const MAX_REFERENCE_BODY_PROVENANCE = 16;

export interface ReferenceValue<D extends DimensionId = DimensionId> {
  readonly schemaVersion: typeof REFERENCE_VALUE_SCHEMA_VERSION;
  readonly quantity: UnitQualifiedScalar<D>;
  readonly uncertainty: UnitQualifiedScalar<D> | null;
  readonly status: "nominal-exact" | "measured" | "estimated" | "derived";
  readonly provenanceId: string;
  readonly limitations: readonly string[];
}

export interface ReferenceBodyDefinition {
  readonly schemaVersion: typeof REFERENCE_BODY_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly naifId: number | null;
  readonly classification: "star" | "planet" | "moon" | "dwarf-planet" | "asteroid" | "custom";
  readonly builtIn: boolean;
  readonly frame: ReferenceFrameDefinition;
  readonly epoch: ReferenceEpoch;
  readonly gravitationalParameter: ReferenceValue<"gravitational-parameter">;
  readonly mass: ReferenceValue<"mass"> | null;
  readonly meanRadius: ReferenceValue<"length"> | null;
  readonly equatorialRadius: ReferenceValue<"length"> | null;
  readonly polarRadius: ReferenceValue<"length"> | null;
  readonly provenance: readonly ReferenceProvenance[];
  readonly limitations: readonly string[];
}

export function validateReferenceValue<D extends DimensionId>(
  value: unknown,
  expectedDimension: D,
  customUnits: readonly UnitDefinition[] = []
): { readonly ok: true; readonly value: ReferenceValue<D> } | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "quantity", "uncertainty", "status", "provenanceId", "limitations"]) ||
    value.schemaVersion !== REFERENCE_VALUE_SCHEMA_VERSION || !["nominal-exact", "measured", "estimated", "derived"].includes(String(value.status)) ||
    !isIdentifier(value.provenanceId) || !Array.isArray(value.limitations) || value.limitations.length > MAX_REFERENCE_BODY_LIMITATIONS ||
    value.limitations.some((item) => !isText(item, 1_024))) {
    return { ok: false, error: "Reference value is malformed or exceeds its bounds." };
  }
  const quantity = validateUnitQualifiedScalar(value.quantity, customUnits);
  if (!quantity.ok || quantity.value.dimension !== expectedDimension || quantity.value.value <= 0) {
    return { ok: false, error: `Reference value must be a positive finite ${expectedDimension} quantity.` };
  }
  let uncertainty: UnitQualifiedScalar<D> | null = null;
  if (value.uncertainty !== null) {
    const parsed = validateUnitQualifiedScalar(value.uncertainty, customUnits);
    if (!parsed.ok || parsed.value.dimension !== expectedDimension || parsed.value.unitId !== quantity.value.unitId || parsed.value.value < 0) {
      return { ok: false, error: "Reference uncertainty must be nonnegative and use the value's dimension and unit." };
    }
    uncertainty = parsed.value as UnitQualifiedScalar<D>;
  }
  if (value.status === "nominal-exact" && uncertainty !== null) {
    return { ok: false, error: "A nominal exact conversion constant cannot carry measurement uncertainty." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: REFERENCE_VALUE_SCHEMA_VERSION,
      quantity: quantity.value as UnitQualifiedScalar<D>,
      uncertainty,
      status: value.status as ReferenceValue["status"],
      provenanceId: value.provenanceId,
      limitations: [...value.limitations] as string[]
    }
  };
}

export function validateReferenceBody(
  value: unknown,
  customUnits: readonly UnitDefinition[] = []
): { readonly ok: true; readonly value: ReferenceBodyDefinition } | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "name", "naifId", "classification", "builtIn", "frame", "epoch", "gravitationalParameter", "mass",
    "meanRadius", "equatorialRadius", "polarRadius", "provenance", "limitations"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== REFERENCE_BODY_SCHEMA_VERSION || !isIdentifier(value.id) ||
    !isText(value.name, 160) || (value.naifId !== null && (!Number.isSafeInteger(value.naifId) || Math.abs(value.naifId as number) > 1_000_000_000)) ||
    !["star", "planet", "moon", "dwarf-planet", "asteroid", "custom"].includes(String(value.classification)) ||
    typeof value.builtIn !== "boolean" || !Array.isArray(value.provenance) || value.provenance.length === 0 ||
    value.provenance.length > MAX_REFERENCE_BODY_PROVENANCE || !Array.isArray(value.limitations) ||
    value.limitations.length > MAX_REFERENCE_BODY_LIMITATIONS || value.limitations.some((item) => !isText(item, 1_024))) {
    return { ok: false, error: "Reference body is malformed or exceeds its bounds." };
  }
  const frame = validateReferenceFrame(value.frame);
  if (!frame.ok) return frame;
  const epoch = validateReferenceEpoch(value.epoch);
  if (!epoch.ok) return epoch;
  const provenance: ReferenceProvenance[] = [];
  for (const candidate of value.provenance) {
    const parsed = validateReferenceProvenance(candidate);
    if (!parsed.ok) return parsed;
    provenance.push(parsed.value);
  }
  if (new Set(provenance.map((item) => item.id)).size !== provenance.length) {
    return { ok: false, error: "Reference provenance ids must be unique." };
  }
  const gravitationalParameter = validateReferenceValue(value.gravitationalParameter, "gravitational-parameter", customUnits);
  if (!gravitationalParameter.ok) return gravitationalParameter;
  const mass = validateOptionalValue(value.mass, "mass", customUnits);
  if (!mass.ok) return mass;
  const meanRadius = validateOptionalValue(value.meanRadius, "length", customUnits);
  if (!meanRadius.ok) return meanRadius;
  const equatorialRadius = validateOptionalValue(value.equatorialRadius, "length", customUnits);
  if (!equatorialRadius.ok) return equatorialRadius;
  const polarRadius = validateOptionalValue(value.polarRadius, "length", customUnits);
  if (!polarRadius.ok) return polarRadius;
  const sourceIds = new Set(provenance.map((item) => item.id));
  for (const item of [gravitationalParameter.value, mass.value, meanRadius.value, equatorialRadius.value, polarRadius.value]) {
    if (item !== null && !sourceIds.has(item.provenanceId)) {
      return { ok: false, error: "Every reference value must cite provenance embedded in the same body record." };
    }
  }
  return {
    ok: true,
    value: {
      schemaVersion: REFERENCE_BODY_SCHEMA_VERSION,
      id: value.id,
      name: value.name,
      naifId: value.naifId as number | null,
      classification: value.classification as ReferenceBodyDefinition["classification"],
      builtIn: value.builtIn,
      frame: frame.value,
      epoch: epoch.value,
      gravitationalParameter: gravitationalParameter.value,
      mass: mass.value,
      meanRadius: meanRadius.value,
      equatorialRadius: equatorialRadius.value,
      polarRadius: polarRadius.value,
      provenance,
      limitations: [...value.limitations] as string[]
    }
  };
}

function validateOptionalValue<D extends "mass" | "length">(
  value: unknown,
  dimension: D,
  customUnits: readonly UnitDefinition[]
): { readonly ok: true; readonly value: ReferenceValue<D> | null } | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  return validateReferenceValue(value, dimension, customUnits);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-z0-9][a-z0-9._:-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
