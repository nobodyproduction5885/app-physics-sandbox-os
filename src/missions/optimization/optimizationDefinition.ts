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
import type { UncertaintyTarget } from "../uncertainty/uncertaintyDefinition";

export const MISSION_OPTIMIZATION_SCHEMA_VERSION = 1 as const;
export const MISSION_OPTIMIZATION_HASH_VERSION = "mission-control.optimization-definition/1" as const;
export const MISSION_OPTIMIZATION_ALGORITHM_VERSION = "mission-control.bounded-grid/1" as const;
export const MAX_OPTIMIZATION_VARIABLES = 8;
export const MAX_OPTIMIZATION_OBJECTIVES = 8;
export const MAX_OPTIMIZATION_CONSTRAINTS = 16;
export const MAX_OPTIMIZATION_CANDIDATES = 4_096;
export const MAX_OPTIMIZATION_WORKERS = 16;

export interface MissionDecisionVariable {
  readonly id: string;
  readonly target: UncertaintyTarget;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly minimum: UnitQualifiedScalar;
  readonly maximum: UnitQualifiedScalar;
  readonly steps: number;
}

export interface MissionOptimizationObjective {
  readonly id: string;
  readonly metric: string;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly direction: "minimize" | "maximize";
}

export interface MissionOptimizationConstraint {
  readonly id: string;
  readonly metric: string;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly operator: "less-than-or-equal" | "greater-than-or-equal";
  readonly threshold: UnitQualifiedScalar;
}

export interface MissionOptimizationDefinition {
  readonly schemaVersion: typeof MISSION_OPTIMIZATION_SCHEMA_VERSION;
  readonly id: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly algorithm: "bounded-grid";
  readonly algorithmVersion: typeof MISSION_OPTIMIZATION_ALGORITHM_VERSION;
  readonly variables: readonly MissionDecisionVariable[];
  readonly objectives: readonly MissionOptimizationObjective[];
  readonly constraints: readonly MissionOptimizationConstraint[];
  readonly maximumCandidates: number;
  readonly createdAt: string;
}

export interface MissionOptimizationCandidate {
  readonly candidateIndex: number;
  readonly candidateId: string;
  readonly values: Readonly<Record<string, UnitQualifiedScalar>>;
  readonly candidateHash: string;
}

export type OptimizationValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateMissionOptimizationDefinition(
  value: unknown,
  customUnits: readonly UnitDefinition[] = [],
): OptimizationValidationResult<MissionOptimizationDefinition> {
  const unitValidation = validateCustomUnitDefinitions(customUnits);
  if (!unitValidation.ok) return failure(`Mission optimization custom units are invalid: ${unitValidation.error}`);
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "missionPlanId", "missionDefinitionHash", "unitSystemHash", "algorithm",
    "algorithmVersion", "variables", "objectives", "constraints", "maximumCandidates", "createdAt",
  ])) return failure("Mission optimization definition contains missing or unknown fields.");
  if (value.schemaVersion !== MISSION_OPTIMIZATION_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isIdentifier(value.missionPlanId) || !isHash(value.missionDefinitionHash) || !isHash(value.unitSystemHash) ||
      value.algorithm !== "bounded-grid" || value.algorithmVersion !== MISSION_OPTIMIZATION_ALGORITHM_VERSION ||
      !safeIntegerBetween(value.maximumCandidates, 1, MAX_OPTIMIZATION_CANDIDATES) || !isIsoDate(value.createdAt)) {
    return failure("Mission optimization identity, algorithm, bounds, or timestamp is invalid.");
  }
  const variables = validateArray(value.variables, 1, MAX_OPTIMIZATION_VARIABLES,
    (entry) => validateDecisionVariable(entry, unitValidation.value));
  if (!variables.ok) return variables;
  const objectives = validateArray(value.objectives, 1, MAX_OPTIMIZATION_OBJECTIVES, validateObjective);
  if (!objectives.ok) return objectives;
  const constraints = validateArray(value.constraints, 0, MAX_OPTIMIZATION_CONSTRAINTS,
    (entry) => validateConstraint(entry, unitValidation.value));
  if (!constraints.ok) return constraints;
  if (!unique(variables.value.map((entry) => entry.id)) || !unique(variables.value.map(targetIdentity)) ||
      !unique(objectives.value.map((entry) => entry.id)) || !unique(constraints.value.map((entry) => entry.id))) {
    return failure("Optimization variable targets, variable ids, objective ids, and constraint ids must be unique.");
  }
  const candidateCount = variables.value.reduce((count, variable) => count * variable.steps, 1);
  if (!Number.isSafeInteger(candidateCount) || candidateCount > value.maximumCandidates) {
    return failure(`Optimization grid has ${candidateCount} candidates but its declared bound is ${value.maximumCandidates}.`);
  }
  return {
    ok: true,
    value: {
      schemaVersion: MISSION_OPTIMIZATION_SCHEMA_VERSION,
      id: value.id,
      missionPlanId: value.missionPlanId,
      missionDefinitionHash: value.missionDefinitionHash,
      unitSystemHash: value.unitSystemHash,
      algorithm: "bounded-grid",
      algorithmVersion: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
      variables: variables.value,
      objectives: objectives.value,
      constraints: constraints.value,
      maximumCandidates: value.maximumCandidates,
      createdAt: value.createdAt,
    },
  };
}

export function enumerateMissionOptimizationCandidates(
  definition: MissionOptimizationDefinition,
  customUnits: readonly UnitDefinition[] = [],
): MissionOptimizationCandidate[] {
  const validation = validateMissionOptimizationDefinition(definition, customUnits);
  if (!validation.ok) throw new Error(validation.error);
  const candidates: MissionOptimizationCandidate[] = [];
  const valueSets = validation.value.variables.map(enumerateVariableValues);
  const visit = (variableIndex: number, values: Record<string, UnitQualifiedScalar>): void => {
    if (variableIndex === validation.value.variables.length) {
      const candidateIndex = candidates.length;
      const candidateValues = Object.freeze(clonePlain(values));
      const candidateHash = hashCanonical({
        version: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
        definitionHash: hashMissionOptimizationDefinition(validation.value, customUnits),
        candidateIndex,
        values: candidateValues,
      });
      candidates.push({
        candidateIndex,
        candidateId: `optimization-candidate:${candidateHash.slice(-16)}:${candidateIndex}`,
        values: candidateValues,
        candidateHash,
      });
      return;
    }
    const variable = validation.value.variables[variableIndex];
    for (const scalar of valueSets[variableIndex]) {
      values[variable.id] = scalar;
      visit(variableIndex + 1, values);
    }
    delete values[variable.id];
  };
  visit(0, {});
  return candidates;
}

export function hashMissionOptimizationDefinition(
  definition: MissionOptimizationDefinition,
  customUnits: readonly UnitDefinition[] = [],
): string {
  const unitValidation = validateCustomUnitDefinitions(customUnits);
  if (!unitValidation.ok) throw new Error(`Mission optimization custom units are invalid: ${unitValidation.error}`);
  const validation = validateMissionOptimizationDefinition(definition, unitValidation.value);
  if (!validation.ok) throw new Error(validation.error);
  return hashCanonical({
    version: MISSION_OPTIMIZATION_HASH_VERSION,
    missionPlanId: validation.value.missionPlanId,
    missionDefinitionHash: validation.value.missionDefinitionHash,
    unitSystemHash: validation.value.unitSystemHash,
    algorithm: validation.value.algorithm,
    algorithmVersion: validation.value.algorithmVersion,
    variables: validation.value.variables,
    objectives: validation.value.objectives,
    constraints: validation.value.constraints,
    maximumCandidates: validation.value.maximumCandidates,
    customUnits: unitValidation.value,
  });
}

export function cloneMissionOptimizationDefinition(
  definition: MissionOptimizationDefinition,
): MissionOptimizationDefinition {
  return clonePlain(definition);
}

function validateDecisionVariable(
  value: unknown,
  customUnits: readonly UnitDefinition[],
): OptimizationValidationResult<MissionDecisionVariable> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "id", "target", "dimension", "unitId", "minimum", "maximum", "steps",
  ]) || !isIdentifier(value.id) || !isDimensionId(value.dimension) || !isIdentifier(value.unitId) ||
      !safeIntegerBetween(value.steps, 1, MAX_OPTIMIZATION_CANDIDATES)) {
    return failure("Mission decision variable metadata is invalid.");
  }
  const target = validateTarget(value.target);
  if (!target.ok) return target;
  if (!targetDimensionMatches(target.value, value.dimension)) {
    return failure(`Decision target '${value.id}' is incompatible with dimension '${value.dimension}'.`);
  }
  const minimum = validateScalar(value.minimum, value.dimension, value.unitId, customUnits);
  const maximum = validateScalar(value.maximum, value.dimension, value.unitId, customUnits);
  if (!minimum.ok) return minimum;
  if (!maximum.ok) return maximum;
  if (maximum.value.value < minimum.value.value) return failure("Decision-variable maximum cannot precede minimum.");
  return {
    ok: true,
    value: {
      id: value.id,
      target: target.value,
      dimension: value.dimension,
      unitId: value.unitId,
      minimum: minimum.value,
      maximum: maximum.value,
      steps: value.steps,
    },
  };
}

function validateObjective(value: unknown): OptimizationValidationResult<MissionOptimizationObjective> {
  if (!isRecord(value) || !hasExactKeys(value, ["id", "metric", "dimension", "unitId", "direction"]) ||
      !isIdentifier(value.id) || !isIdentifier(value.metric) || !isDimensionId(value.dimension) ||
      !isIdentifier(value.unitId) || !["minimize", "maximize"].includes(String(value.direction))) {
    return failure("Mission optimization objective is invalid.");
  }
  return { ok: true, value: value as unknown as MissionOptimizationObjective };
}

function validateConstraint(
  value: unknown,
  customUnits: readonly UnitDefinition[],
): OptimizationValidationResult<MissionOptimizationConstraint> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "id", "metric", "dimension", "unitId", "operator", "threshold",
  ]) || !isIdentifier(value.id) || !isIdentifier(value.metric) || !isDimensionId(value.dimension) ||
      !isIdentifier(value.unitId) || !["less-than-or-equal", "greater-than-or-equal"].includes(String(value.operator))) {
    return failure("Mission optimization constraint is invalid.");
  }
  const threshold = validateScalar(value.threshold, value.dimension, value.unitId, customUnits);
  if (!threshold.ok) return threshold;
  return {
    ok: true,
    value: {
      id: value.id,
      metric: value.metric,
      dimension: value.dimension,
      unitId: value.unitId,
      operator: value.operator as MissionOptimizationConstraint["operator"],
      threshold: threshold.value,
    },
  };
}

function validateScalar(
  value: unknown,
  dimension: DimensionId,
  unitId: string,
  customUnits: readonly UnitDefinition[],
): OptimizationValidationResult<UnitQualifiedScalar> {
  const parsed = validateUnitQualifiedScalar(value, customUnits);
  if (!parsed.ok) return parsed;
  if (parsed.value.dimension !== dimension || parsed.value.unitId !== unitId) {
    return failure(`Optimization scalar must use exact dimension '${dimension}' and unit '${unitId}'.`);
  }
  return parsed;
}

function validateTarget(value: unknown): OptimizationValidationResult<UncertaintyTarget> {
  if (!isRecord(value) || typeof value.kind !== "string") return failure("Decision-variable target is invalid.");
  if (value.kind === "body-state" && hasExactKeys(value, ["kind", "bodyId", "component"]) &&
      isIdentifier(value.bodyId) &&
      ["position-x", "position-y", "velocity-x", "velocity-y", "mass"].includes(String(value.component))) {
    return { ok: true, value: value as unknown as UncertaintyTarget };
  }
  if (value.kind === "maneuver" && hasExactKeys(value, ["kind", "nodeId", "component"]) &&
      isIdentifier(value.nodeId) && ["timing", "magnitude", "direction"].includes(String(value.component))) {
    return { ok: true, value: value as unknown as UncertaintyTarget };
  }
  return failure("Decision-variable target is unsupported or contains unknown fields.");
}

function enumerateVariableValues(variable: MissionDecisionVariable): UnitQualifiedScalar[] {
  if (variable.steps === 1) return [clonePlain(variable.minimum)];
  const span = variable.maximum.value - variable.minimum.value;
  return Array.from({ length: variable.steps }, (_, index) => ({
    schemaVersion: 1,
    value: variable.minimum.value + span * index / (variable.steps - 1),
    dimension: variable.dimension,
    unitId: variable.unitId,
  }));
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

function targetIdentity(variable: MissionDecisionVariable): string {
  return variable.target.kind === "body-state"
    ? `body:${variable.target.bodyId}:${variable.target.component}`
    : `maneuver:${variable.target.nodeId}:${variable.target.component}`;
}

function validateArray<T>(
  value: unknown,
  minimum: number,
  maximum: number,
  validator: (entry: unknown) => OptimizationValidationResult<T>,
): OptimizationValidationResult<T[]> {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) {
    return failure(`Optimization collection must contain ${minimum}-${maximum} entries.`);
  }
  const result: T[] = [];
  for (const entry of value) {
    const parsed = validator(entry);
    if (!parsed.ok) return parsed;
    result.push(parsed.value);
  }
  return { ok: true, value: result };
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function isDimensionId(value: unknown): value is DimensionId {
  return typeof value === "string" && [
    "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy",
    "momentum", "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density",
    "specific-impulse",
  ].includes(value);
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

function failure<T>(error: string): OptimizationValidationResult<T> {
  return { ok: false, error };
}
