import type { DimensionId } from "../../units/dimensions";
import {
  validateUnitQualifiedScalar,
  type UnitQualifiedScalar,
} from "../../units/quantity";
import {
  validateCustomUnitDefinitions,
  type UnitDefinition,
} from "../../units/unitDefinition";
import { hashCanonical } from "../../simulation/replay";

export const MISSION_UNCERTAINTY_SCHEMA_VERSION = 1 as const;
export const MISSION_UNCERTAINTY_SEED_ALGORITHM = "mission-control.counter-fnv1a32/1" as const;
export const MISSION_UNCERTAINTY_HASH_VERSION = "mission-control.uncertainty-definition/1" as const;
export const MAX_UNCERTAINTY_VARIABLES = 32;
export const MAX_UNCERTAINTY_SAMPLES = 1_024;
export const MAX_DISCRETE_VALUES = 64;

export type UncertaintyTarget =
  | {
      readonly kind: "body-state";
      readonly bodyId: string;
      readonly component: "position-x" | "position-y" | "velocity-x" | "velocity-y" | "mass";
    }
  | {
      readonly kind: "maneuver";
      readonly nodeId: string;
      readonly component: "timing" | "magnitude" | "direction";
    };

export type BoundedUncertaintyDistribution =
  | { readonly kind: "fixed"; readonly value: UnitQualifiedScalar }
  | {
      readonly kind: "uniform";
      readonly minimum: UnitQualifiedScalar;
      readonly maximum: UnitQualifiedScalar;
    }
  | {
      readonly kind: "truncated-normal";
      readonly mean: UnitQualifiedScalar;
      readonly standardDeviation: UnitQualifiedScalar;
      readonly minimum: UnitQualifiedScalar;
      readonly maximum: UnitQualifiedScalar;
    }
  | { readonly kind: "bounded-discrete"; readonly values: readonly UnitQualifiedScalar[] };

export interface MissionUncertaintyVariable {
  readonly id: string;
  readonly target: UncertaintyTarget;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly distribution: BoundedUncertaintyDistribution;
}

export interface MissionUncertaintyDefinition {
  readonly schemaVersion: typeof MISSION_UNCERTAINTY_SCHEMA_VERSION;
  readonly id: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly seed: string;
  readonly seedAlgorithm: typeof MISSION_UNCERTAINTY_SEED_ALGORITHM;
  readonly sampleCount: number;
  readonly variables: readonly MissionUncertaintyVariable[];
  readonly createdAt: string;
}

export interface MissionUncertaintySample {
  readonly sampleIndex: number;
  readonly sampleId: string;
  readonly values: Readonly<Record<string, UnitQualifiedScalar>>;
  readonly seedToken: string;
}

export type UncertaintyValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateMissionUncertaintyDefinition(
  value: unknown,
  customUnits: readonly UnitDefinition[] = [],
): UncertaintyValidationResult<MissionUncertaintyDefinition> {
  const unitValidation = validateCustomUnitDefinitions(customUnits);
  if (!unitValidation.ok) return failure(`Mission uncertainty custom units are invalid: ${unitValidation.error}`);
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "missionPlanId", "missionDefinitionHash", "unitSystemHash", "seed",
    "seedAlgorithm", "sampleCount", "variables", "createdAt",
  ])) return failure("Mission uncertainty definition contains missing or unknown fields.");
  if (value.schemaVersion !== MISSION_UNCERTAINTY_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isIdentifier(value.missionPlanId) || !isHash(value.missionDefinitionHash) ||
      !isHash(value.unitSystemHash) || !isSeed(value.seed) ||
      value.seedAlgorithm !== MISSION_UNCERTAINTY_SEED_ALGORITHM || !isIsoDate(value.createdAt)) {
    return failure("Mission uncertainty identity, seed, version, or timestamp is invalid.");
  }
  if (!safeIntegerBetween(value.sampleCount, 1, MAX_UNCERTAINTY_SAMPLES) ||
      !Array.isArray(value.variables) || value.variables.length === 0 ||
      value.variables.length > MAX_UNCERTAINTY_VARIABLES) {
    return failure(`Mission uncertainty requires 1-${MAX_UNCERTAINTY_VARIABLES} variables and 1-${MAX_UNCERTAINTY_SAMPLES} samples.`);
  }
  const variables: MissionUncertaintyVariable[] = [];
  for (const variable of value.variables) {
    const parsed = validateUncertaintyVariable(variable, unitValidation.value);
    if (!parsed.ok) return parsed;
    variables.push(parsed.value);
  }
  if (new Set(variables.map((variable) => variable.id)).size !== variables.length) {
    return failure("Mission uncertainty variable ids must be unique.");
  }
  if (new Set(variables.map(targetIdentity)).size !== variables.length) {
    return failure("Mission uncertainty variables cannot target the same scientific input twice.");
  }
  return {
    ok: true,
    value: {
      schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
      id: value.id,
      missionPlanId: value.missionPlanId,
      missionDefinitionHash: value.missionDefinitionHash,
      unitSystemHash: value.unitSystemHash,
      seed: value.seed,
      seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
      sampleCount: value.sampleCount,
      variables,
      createdAt: value.createdAt,
    },
  };
}

export function enumerateMissionUncertaintySamples(
  definition: MissionUncertaintyDefinition,
  customUnits: readonly UnitDefinition[] = [],
): MissionUncertaintySample[] {
  const validation = validateMissionUncertaintyDefinition(definition, customUnits);
  if (!validation.ok) throw new Error(validation.error);
  const definitionHash = hashMissionUncertaintyDefinition(validation.value, customUnits);
  return Array.from({ length: validation.value.sampleCount }, (_, sampleIndex) => {
    const values = Object.fromEntries(validation.value.variables.map((variable) => [
      variable.id,
      sampleDistribution(validation.value, definitionHash, sampleIndex, variable),
    ]));
    return {
      sampleIndex,
      sampleId: `uncertainty-sample:${definitionHash.slice(-16)}:${sampleIndex}`,
      values: Object.freeze(values),
      seedToken: hashCanonical({
        algorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
        definitionHash,
        sampleIndex,
      }),
    };
  });
}

export function hashMissionUncertaintyDefinition(
  definition: MissionUncertaintyDefinition,
  customUnits: readonly UnitDefinition[] = [],
): string {
  const unitValidation = validateCustomUnitDefinitions(customUnits);
  if (!unitValidation.ok) throw new Error(`Mission uncertainty custom units are invalid: ${unitValidation.error}`);
  const validation = validateMissionUncertaintyDefinition(definition, unitValidation.value);
  if (!validation.ok) throw new Error(validation.error);
  return hashCanonical({
    version: MISSION_UNCERTAINTY_HASH_VERSION,
    missionPlanId: validation.value.missionPlanId,
    missionDefinitionHash: validation.value.missionDefinitionHash,
    unitSystemHash: validation.value.unitSystemHash,
    seed: validation.value.seed,
    seedAlgorithm: validation.value.seedAlgorithm,
    sampleCount: validation.value.sampleCount,
    variables: validation.value.variables,
    customUnits: unitValidation.value,
  });
}

export function cloneMissionUncertaintyDefinition(
  definition: MissionUncertaintyDefinition,
): MissionUncertaintyDefinition {
  return clonePlain(definition);
}

function validateUncertaintyVariable(
  value: unknown,
  customUnits: readonly UnitDefinition[],
): UncertaintyValidationResult<MissionUncertaintyVariable> {
  if (!isRecord(value) || !hasExactKeys(value, ["id", "target", "dimension", "unitId", "distribution"]) ||
      !isIdentifier(value.id) || !isDimensionId(value.dimension) || !isIdentifier(value.unitId)) {
    return failure("Mission uncertainty variable metadata is invalid.");
  }
  const target = validateTarget(value.target);
  if (!target.ok) return target;
  const distribution = validateDistribution(value.distribution, value.dimension, value.unitId, customUnits);
  if (!distribution.ok) return distribution;
  if (!targetDimensionMatches(target.value, value.dimension)) {
    return failure(`Uncertainty target '${value.id}' is incompatible with dimension '${value.dimension}'.`);
  }
  return {
    ok: true,
    value: {
      id: value.id,
      target: target.value,
      dimension: value.dimension,
      unitId: value.unitId,
      distribution: distribution.value,
    },
  };
}

function validateTarget(value: unknown): UncertaintyValidationResult<UncertaintyTarget> {
  if (!isRecord(value) || typeof value.kind !== "string") return failure("Uncertainty target is invalid.");
  if (value.kind === "body-state" && hasExactKeys(value, ["kind", "bodyId", "component"]) &&
      isIdentifier(value.bodyId) &&
      ["position-x", "position-y", "velocity-x", "velocity-y", "mass"].includes(String(value.component))) {
    return { ok: true, value: value as unknown as UncertaintyTarget };
  }
  if (value.kind === "maneuver" && hasExactKeys(value, ["kind", "nodeId", "component"]) &&
      isIdentifier(value.nodeId) && ["timing", "magnitude", "direction"].includes(String(value.component))) {
    return { ok: true, value: value as unknown as UncertaintyTarget };
  }
  return failure("Uncertainty target is unsupported or contains unknown fields.");
}

function validateDistribution(
  value: unknown,
  dimension: DimensionId,
  unitId: string,
  customUnits: readonly UnitDefinition[],
): UncertaintyValidationResult<BoundedUncertaintyDistribution> {
  if (!isRecord(value) || typeof value.kind !== "string") return failure("Uncertainty distribution is invalid.");
  if (value.kind === "fixed" && hasExactKeys(value, ["kind", "value"])) {
    const scalar = validateScalar(value.value, dimension, unitId, customUnits);
    return scalar.ok ? { ok: true, value: { kind: "fixed", value: scalar.value } } : scalar;
  }
  if (value.kind === "uniform" && hasExactKeys(value, ["kind", "minimum", "maximum"])) {
    const minimum = validateScalar(value.minimum, dimension, unitId, customUnits);
    const maximum = validateScalar(value.maximum, dimension, unitId, customUnits);
    if (!minimum.ok) return minimum;
    if (!maximum.ok) return maximum;
    if (maximum.value.value < minimum.value.value) return failure("Uniform uncertainty maximum cannot precede minimum.");
    return { ok: true, value: { kind: "uniform", minimum: minimum.value, maximum: maximum.value } };
  }
  if (value.kind === "truncated-normal" && hasExactKeys(value, [
    "kind", "mean", "standardDeviation", "minimum", "maximum",
  ])) {
    const mean = validateScalar(value.mean, dimension, unitId, customUnits);
    const deviation = validateScalar(value.standardDeviation, dimension, unitId, customUnits);
    const minimum = validateScalar(value.minimum, dimension, unitId, customUnits);
    const maximum = validateScalar(value.maximum, dimension, unitId, customUnits);
    if (!mean.ok) return mean;
    if (!deviation.ok) return deviation;
    if (!minimum.ok) return minimum;
    if (!maximum.ok) return maximum;
    if (deviation.value.value <= 0 || maximum.value.value < minimum.value.value) {
      return failure("Truncated-normal uncertainty requires positive deviation and ordered finite bounds.");
    }
    return {
      ok: true,
      value: {
        kind: "truncated-normal",
        mean: mean.value,
        standardDeviation: deviation.value,
        minimum: minimum.value,
        maximum: maximum.value,
      },
    };
  }
  if (value.kind === "bounded-discrete" && hasExactKeys(value, ["kind", "values"]) &&
      Array.isArray(value.values) && value.values.length > 0 && value.values.length <= MAX_DISCRETE_VALUES) {
    const values: UnitQualifiedScalar[] = [];
    for (const candidate of value.values) {
      const parsed = validateScalar(candidate, dimension, unitId, customUnits);
      if (!parsed.ok) return parsed;
      values.push(parsed.value);
    }
    return { ok: true, value: { kind: "bounded-discrete", values } };
  }
  return failure("Uncertainty distribution is unsupported, unbounded, or contains unknown fields.");
}

function validateScalar(
  value: unknown,
  dimension: DimensionId,
  unitId: string,
  customUnits: readonly UnitDefinition[],
): UncertaintyValidationResult<UnitQualifiedScalar> {
  const parsed = validateUnitQualifiedScalar(value, customUnits);
  if (!parsed.ok) return parsed;
  if (parsed.value.dimension !== dimension || parsed.value.unitId !== unitId) {
    return failure(`Uncertainty scalar must use exact dimension '${dimension}' and unit '${unitId}'.`);
  }
  return parsed;
}

function sampleDistribution(
  definition: MissionUncertaintyDefinition,
  definitionHash: string,
  sampleIndex: number,
  variable: MissionUncertaintyVariable,
): UnitQualifiedScalar {
  const distribution = variable.distribution;
  let value: number;
  switch (distribution.kind) {
    case "fixed":
      value = distribution.value.value;
      break;
    case "uniform": {
      const unit = counterUniform(definition, definitionHash, sampleIndex, variable.id, 0);
      value = distribution.minimum.value + unit * (distribution.maximum.value - distribution.minimum.value);
      break;
    }
    case "bounded-discrete": {
      const unit = counterUniform(definition, definitionHash, sampleIndex, variable.id, 0);
      const index = Math.min(distribution.values.length - 1, Math.floor(unit * distribution.values.length));
      value = distribution.values[index].value;
      break;
    }
    case "truncated-normal": {
      const lower = normalCdf((distribution.minimum.value - distribution.mean.value) / distribution.standardDeviation.value);
      const upper = normalCdf((distribution.maximum.value - distribution.mean.value) / distribution.standardDeviation.value);
      const unit = counterUniform(definition, definitionHash, sampleIndex, variable.id, 0);
      const probability = lower + unit * (upper - lower);
      const z = inverseNormalCdf(Math.min(1 - Number.EPSILON, Math.max(Number.EPSILON, probability)));
      value = Math.min(distribution.maximum.value, Math.max(
        distribution.minimum.value,
        distribution.mean.value + z * distribution.standardDeviation.value,
      ));
      break;
    }
  }
  return {
    schemaVersion: 1,
    value: Object.is(value, -0) ? 0 : value,
    dimension: variable.dimension,
    unitId: variable.unitId,
  };
}

function counterUniform(
  definition: MissionUncertaintyDefinition,
  definitionHash: string,
  sampleIndex: number,
  variableId: string,
  drawIndex: number,
): number {
  const token = `${definition.seed}\u0000${definitionHash}\u0000${sampleIndex}\u0000${variableId}\u0000${drawIndex}`;
  return fnv1a32(token) / 0x1_0000_0000;
}

// Abramowitz-Stegun 7.1.26; error is below 1.5e-7 for the CDF used by bounded sampling.
function normalCdf(value: number): number {
  const absolute = Math.abs(value);
  const t = 1 / (1 + 0.2316419 * absolute);
  const density = 0.3989422804014327 * Math.exp(-0.5 * absolute * absolute);
  const tail = density * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 +
    t * (-1.821255978 + t * 1.330274429))));
  return value >= 0 ? 1 - tail : tail;
}

// Peter J. Acklam's inverse-normal rational approximation, used only after bounded CDF interpolation.
function inverseNormalCdf(probability: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269,
    -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866,
    66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  if (probability < 0.02425) {
    const q = Math.sqrt(-2 * Math.log(probability));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (probability > 0.97575) return -inverseNormalCdf(1 - probability);
  const q = probability - 0.5;
  const r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
    (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

function targetDimensionMatches(target: UncertaintyTarget, dimension: DimensionId): boolean {
  if (target.kind === "maneuver") {
    if (target.component === "timing") return dimension === "time";
    if (target.component === "direction") return dimension === "angle";
    return dimension === "velocity" || dimension === "force";
  }
  if (target.component === "mass") return dimension === "mass";
  if (target.component.startsWith("position")) return dimension === "length";
  return dimension === "velocity";
}

function targetIdentity(variable: MissionUncertaintyVariable): string {
  const target = variable.target;
  return target.kind === "body-state"
    ? `body:${target.bodyId}:${target.component}`
    : `maneuver:${target.nodeId}:${target.component}`;
}

function isDimensionId(value: unknown): value is DimensionId {
  return typeof value === "string" && [
    "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy",
    "momentum", "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density",
    "specific-impulse",
  ].includes(value);
}

function fnv1a32(value: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}

function isHash(value: unknown): value is string {
  return isIdentifier(value);
}

function isSeed(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function failure<T>(error: string): UncertaintyValidationResult<T> {
  return { ok: false, error };
}
