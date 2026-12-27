import type { DimensionId } from "../../units/dimensions";
import type { UnitQualifiedScalar } from "../../units/quantity";
import type { UnitDefinition } from "../../units/unitDefinition";
import { hashCanonical } from "../../simulation/replay";
import { hashMissionStudyCustomUnits, hashMissionStudyValues } from "../execution/studyExecutionTrust";
import {
  MAX_OPTIMIZATION_CANDIDATES,
  MAX_OPTIMIZATION_CONSTRAINTS,
  MAX_OPTIMIZATION_OBJECTIVES,
  enumerateMissionOptimizationCandidates,
  hashMissionOptimizationDefinition,
  validateMissionOptimizationDefinition,
  type MissionOptimizationCandidate,
  type MissionOptimizationDefinition,
  type OptimizationValidationResult,
} from "./optimizationDefinition";

export const MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION = 1 as const;
export const MISSION_OPTIMIZATION_RESULT_HASH_VERSION = "mission-control.optimization-result/1" as const;

export type MissionOptimizationCandidateStatus =
  | "completed"
  | "infeasible"
  | "numerical-failure"
  | "failed"
  | "cancelled";

export type OptimizationMetricReliability =
  | "exact-discrete-state"
  | "numerical-estimate"
  | "outside-reliable-conditions"
  | "unavailable";

export interface MissionOptimizationObjectiveValue {
  readonly objectiveId: string;
  readonly metric: string;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly value: number | null;
  readonly reliability: OptimizationMetricReliability;
}

export interface MissionOptimizationConstraintValue {
  readonly constraintId: string;
  readonly metric: string;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly actualValue: number | null;
  readonly threshold: number;
  readonly satisfied: boolean | null;
  readonly reliability: OptimizationMetricReliability;
}

export interface MissionOptimizationCandidateResult {
  readonly candidateIndex: number;
  readonly candidateId: string;
  readonly candidateHash: string;
  readonly values: Readonly<Record<string, UnitQualifiedScalar>>;
  readonly status: MissionOptimizationCandidateStatus;
  readonly executionId: string;
  readonly preparedScheduleHash: string | null;
  readonly preparedDefinitionHash: string | null;
  readonly preparedInputHash: string | null;
  readonly appliedValuesHash: string | null;
  readonly preparationProofHash: string | null;
  readonly semanticStudyInputHash: string | null;
  readonly executionResultHash: string | null;
  readonly replayHash: string | null;
  readonly objectives: readonly MissionOptimizationObjectiveValue[];
  readonly constraints: readonly MissionOptimizationConstraintValue[];
  readonly feasible: boolean | null;
  readonly attempts: number;
  readonly error: string | null;
}

export interface MissionOptimizationResult {
  readonly schemaVersion: typeof MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION;
  readonly id: string;
  readonly definitionId: string;
  readonly definitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly customUnitsHash: string;
  readonly algorithmVersion: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly cancelled: boolean;
  readonly totalCandidateCount: number;
  readonly searchCompleteness: "bounded-grid-partial" | "bounded-grid-exhaustive";
  readonly globalOptimalityClaim: false;
  readonly candidates: readonly MissionOptimizationCandidateResult[];
  readonly paretoCandidateIds: readonly string[];
  readonly hashVersion: typeof MISSION_OPTIMIZATION_RESULT_HASH_VERSION;
  readonly resultHash: string;
}

export interface MissionOptimizationResumePlan {
  readonly compatible: boolean;
  readonly reason: string | null;
  readonly retained: readonly MissionOptimizationCandidateResult[];
  readonly pending: readonly MissionOptimizationCandidate[];
}

export function validateMissionOptimizationResult(
  value: unknown,
): OptimizationValidationResult<MissionOptimizationResult> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "definitionId", "definitionHash", "missionPlanId", "missionDefinitionHash",
    "unitSystemHash", "customUnitsHash", "algorithmVersion", "startedAt", "completedAt", "cancelled", "searchCompleteness",
    "totalCandidateCount", "globalOptimalityClaim", "candidates", "paretoCandidateIds", "hashVersion", "resultHash",
  ])) return failure("Mission optimization result contains missing or unknown fields.");
  if (value.schemaVersion !== MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isIdentifier(value.definitionId) || !isHash(value.definitionHash) || !isIdentifier(value.missionPlanId) ||
      !isHash(value.missionDefinitionHash) || !isHash(value.unitSystemHash) || !isHash(value.customUnitsHash) ||
      !isText(value.algorithmVersion, 160) ||
      !isIsoDate(value.startedAt) || (value.completedAt !== null && !isIsoDate(value.completedAt)) ||
      typeof value.cancelled !== "boolean" || !safeIntegerBetween(value.totalCandidateCount, 1, MAX_OPTIMIZATION_CANDIDATES) ||
      !["bounded-grid-partial", "bounded-grid-exhaustive"].includes(String(value.searchCompleteness)) ||
      value.globalOptimalityClaim !== false || value.hashVersion !== MISSION_OPTIMIZATION_RESULT_HASH_VERSION ||
      !isHash(value.resultHash)) {
    return failure("Mission optimization result identity, algorithm disclosure, or timestamp is invalid.");
  }
  if (value.completedAt !== null && Date.parse(value.completedAt) < Date.parse(value.startedAt)) {
    return failure("Mission optimization completion cannot precede its start.");
  }
  if (!Array.isArray(value.candidates) || value.candidates.length > MAX_OPTIMIZATION_CANDIDATES) {
    return failure(`Mission optimization exceeds ${MAX_OPTIMIZATION_CANDIDATES} retained candidates.`);
  }
  if ((value.searchCompleteness === "bounded-grid-exhaustive" && value.candidates.length !== value.totalCandidateCount) ||
      (value.searchCompleteness === "bounded-grid-partial" && value.candidates.length >= value.totalCandidateCount)) {
    return failure("Mission optimization search-completeness disclosure contradicts its retained candidate count.");
  }
  const candidates: MissionOptimizationCandidateResult[] = [];
  for (const candidate of value.candidates) {
    const parsed = validateCandidateResult(candidate);
    if (!parsed.ok) return parsed;
    candidates.push(parsed.value);
  }
  if (!strictlyOrdered(candidates.map((candidate) => candidate.candidateIndex)) ||
      !unique(candidates.map((candidate) => candidate.candidateId)) ||
      !unique(candidates.map((candidate) => candidate.candidateHash))) {
    return failure("Mission optimization candidates must have unique index-ordered identities and hashes.");
  }
  if (!Array.isArray(value.paretoCandidateIds) || value.paretoCandidateIds.length > candidates.length ||
      !value.paretoCandidateIds.every(isIdentifier) || !unique(value.paretoCandidateIds) ||
      value.paretoCandidateIds.some((id) => !candidates.some((candidate) => candidate.candidateId === id))) {
    return failure("Mission optimization Pareto candidate references are invalid.");
  }
  const result = cloneMissionOptimizationResult(value as unknown as MissionOptimizationResult);
  if (result.resultHash !== hashMissionOptimizationResult(result)) {
    return failure("Mission optimization result hash does not match its scientific contents.");
  }
  return { ok: true, value: result };
}

export function createMissionOptimizationResumePlan(
  definition: MissionOptimizationDefinition,
  prior: MissionOptimizationResult,
  customUnits: readonly UnitDefinition[] = [],
): MissionOptimizationResumePlan {
  const definitionValidation = validateMissionOptimizationDefinition(definition, customUnits);
  if (!definitionValidation.ok) return incompatible(definitionValidation.error);
  const priorValidation = validateMissionOptimizationResult(prior);
  if (!priorValidation.ok) return incompatible(priorValidation.error);
  const definitionHash = hashMissionOptimizationDefinition(definitionValidation.value, customUnits);
  if (priorValidation.value.definitionId !== definitionValidation.value.id ||
      priorValidation.value.definitionHash !== definitionHash ||
      priorValidation.value.missionPlanId !== definitionValidation.value.missionPlanId ||
      priorValidation.value.missionDefinitionHash !== definitionValidation.value.missionDefinitionHash ||
      priorValidation.value.unitSystemHash !== definitionValidation.value.unitSystemHash ||
      priorValidation.value.customUnitsHash !== hashMissionStudyCustomUnits(customUnits) ||
      priorValidation.value.algorithmVersion !== definitionValidation.value.algorithmVersion) {
    return incompatible("Stored optimization candidates do not match the exact definition and provenance hashes.");
  }
  const expected = enumerateMissionOptimizationCandidates(definitionValidation.value, customUnits);
  const byIndex = new Map(expected.map((candidate) => [candidate.candidateIndex, candidate]));
  for (const retained of priorValidation.value.candidates) {
    const candidate = byIndex.get(retained.candidateIndex);
    if (!candidate || candidate.candidateId !== retained.candidateId ||
        candidate.candidateHash !== retained.candidateHash ||
        hashCanonical(candidate.values) !== hashCanonical(retained.values) ||
        (retained.appliedValuesHash !== null &&
         retained.appliedValuesHash !== hashMissionStudyValues(candidate.values, customUnits))) {
      return incompatible(`Stored optimization candidate '${retained.candidateId}' is incompatible with enumeration.`);
    }
  }
  const terminal = new Set(priorValidation.value.candidates
    .filter((candidate) => candidate.status === "completed" || candidate.status === "infeasible")
    .map((candidate) => candidate.candidateIndex));
  return {
    compatible: true,
    reason: null,
    retained: priorValidation.value.candidates.map(clonePlain),
    pending: expected.filter((candidate) => !terminal.has(candidate.candidateIndex)).map(clonePlain),
  };
}

export function identifyParetoCandidates(
  definition: MissionOptimizationDefinition,
  candidates: readonly MissionOptimizationCandidateResult[],
  customUnits: readonly UnitDefinition[] = [],
): string[] {
  const validation = validateMissionOptimizationDefinition(definition, customUnits);
  if (!validation.ok) throw new Error(validation.error);
  const eligible = candidates.filter((candidate) => candidate.status === "completed" && candidate.feasible === true &&
    candidate.objectives.length === validation.value.objectives.length && candidate.objectives.every((objective) =>
      objective.value !== null && (objective.reliability === "exact-discrete-state" ||
        objective.reliability === "numerical-estimate")));
  return eligible.filter((candidate) => !eligible.some((other) =>
    other.candidateId !== candidate.candidateId && dominates(validation.value, other, candidate)))
    .sort((left, right) => left.candidateIndex - right.candidateIndex)
    .map((candidate) => candidate.candidateId);
}

export function hashMissionOptimizationResult(
  result: Omit<MissionOptimizationResult, "resultHash"> & { readonly resultHash?: string },
): string {
  return hashCanonical({
    version: MISSION_OPTIMIZATION_RESULT_HASH_VERSION,
    schemaVersion: result.schemaVersion,
    id: result.id,
    definitionId: result.definitionId,
    definitionHash: result.definitionHash,
    missionPlanId: result.missionPlanId,
    missionDefinitionHash: result.missionDefinitionHash,
    unitSystemHash: result.unitSystemHash,
    customUnitsHash: result.customUnitsHash,
    algorithmVersion: result.algorithmVersion,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    cancelled: result.cancelled,
    totalCandidateCount: result.totalCandidateCount,
    searchCompleteness: result.searchCompleteness,
    globalOptimalityClaim: result.globalOptimalityClaim,
    candidates: orderMissionOptimizationCandidateResults(result.candidates),
    paretoCandidateIds: result.paretoCandidateIds,
    hashVersion: result.hashVersion,
  });
}

export function orderMissionOptimizationCandidateResults(
  candidates: readonly MissionOptimizationCandidateResult[],
): MissionOptimizationCandidateResult[] {
  return [...candidates].map(clonePlain).sort((left, right) =>
    left.candidateIndex - right.candidateIndex || left.candidateId.localeCompare(right.candidateId));
}

export function cloneMissionOptimizationResult(result: MissionOptimizationResult): MissionOptimizationResult {
  return clonePlain(result);
}

function validateCandidateResult(value: unknown): OptimizationValidationResult<MissionOptimizationCandidateResult> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "candidateIndex", "candidateId", "candidateHash", "values", "status", "executionId",
    "preparedScheduleHash", "preparedDefinitionHash", "preparedInputHash", "appliedValuesHash",
    "preparationProofHash", "semanticStudyInputHash", "executionResultHash", "replayHash", "objectives",
    "constraints", "feasible", "attempts", "error",
  ]) || !safeIntegerBetween(value.candidateIndex, 0, MAX_OPTIMIZATION_CANDIDATES - 1) ||
      !isIdentifier(value.candidateId) || !isHash(value.candidateHash) || !isRecord(value.values) ||
      Object.keys(value.values).length > 8 || !Object.entries(value.values).every(([id, scalar]) =>
        isIdentifier(id) && isUnitQualifiedScalar(scalar)) || !isCandidateStatus(value.status) ||
      !isIdentifier(value.executionId) ||
      (value.preparedScheduleHash !== null && !isHash(value.preparedScheduleHash)) ||
      (value.preparedDefinitionHash !== null && !isHash(value.preparedDefinitionHash)) ||
      (value.preparedInputHash !== null && !isHash(value.preparedInputHash)) ||
      (value.appliedValuesHash !== null && !isHash(value.appliedValuesHash)) ||
      (value.preparationProofHash !== null && !isHash(value.preparationProofHash)) ||
      (value.semanticStudyInputHash !== null && !isHash(value.semanticStudyInputHash)) ||
      (value.executionResultHash !== null && !isHash(value.executionResultHash)) ||
      (value.replayHash !== null && !isHash(value.replayHash)) || !Array.isArray(value.objectives) ||
      value.objectives.length > MAX_OPTIMIZATION_OBJECTIVES || !value.objectives.every(isObjectiveValue) ||
      !Array.isArray(value.constraints) || value.constraints.length > MAX_OPTIMIZATION_CONSTRAINTS ||
      !value.constraints.every(isConstraintValue) || (value.feasible !== null && typeof value.feasible !== "boolean") ||
      !safeIntegerBetween(value.attempts, 1, 4) || (value.error !== null && !isText(value.error, 2_000))) {
    return failure("Mission optimization candidate result is invalid or exceeds its bounds.");
  }
  const requiresExecutionEvidence = value.status === "completed" || value.status === "infeasible" ||
    value.status === "numerical-failure";
  const preparationFields = [
    value.preparedScheduleHash,
    value.preparedDefinitionHash,
    value.preparedInputHash,
    value.appliedValuesHash,
    value.preparationProofHash,
    value.semanticStudyInputHash,
  ];
  if (preparationFields.some((entry) => entry !== null) && preparationFields.some((entry) => entry === null)) {
    return failure("Mission optimization preparation provenance must be wholly present or wholly absent.");
  }
  if (value.replayHash !== null && value.executionResultHash === null) {
    return failure("Mission optimization replay provenance requires an execution-result hash.");
  }
  if ((value.executionResultHash !== null || requiresExecutionEvidence) &&
      (value.preparedScheduleHash === null || value.preparedDefinitionHash === null ||
       value.preparedInputHash === null || value.appliedValuesHash === null ||
       value.preparationProofHash === null || value.semanticStudyInputHash === null ||
       value.executionResultHash === null || value.replayHash === null)) {
    return failure("Mission optimization scientific terminal evidence requires prepared-input, applied-value, execution, and replay provenance.");
  }
  return { ok: true, value: clonePlain(value as unknown as MissionOptimizationCandidateResult) };
}

function isObjectiveValue(value: unknown): value is MissionOptimizationObjectiveValue {
  return isRecord(value) && hasExactKeys(value, [
    "objectiveId", "metric", "dimension", "unitId", "value", "reliability",
  ]) && isIdentifier(value.objectiveId) && isIdentifier(value.metric) && isDimensionId(value.dimension) &&
    isIdentifier(value.unitId) && (value.value === null || isFiniteNumber(value.value)) && isReliability(value.reliability);
}

function isConstraintValue(value: unknown): value is MissionOptimizationConstraintValue {
  return isRecord(value) && hasExactKeys(value, [
    "constraintId", "metric", "dimension", "unitId", "actualValue", "threshold", "satisfied", "reliability",
  ]) && isIdentifier(value.constraintId) && isIdentifier(value.metric) && isDimensionId(value.dimension) &&
    isIdentifier(value.unitId) && (value.actualValue === null || isFiniteNumber(value.actualValue)) &&
    isFiniteNumber(value.threshold) && (value.satisfied === null || typeof value.satisfied === "boolean") &&
    isReliability(value.reliability);
}

function dominates(
  definition: MissionOptimizationDefinition,
  left: MissionOptimizationCandidateResult,
  right: MissionOptimizationCandidateResult,
): boolean {
  let strictlyBetter = false;
  for (const objectiveDefinition of definition.objectives) {
    const leftValue = left.objectives.find((entry) => entry.objectiveId === objectiveDefinition.id);
    const rightValue = right.objectives.find((entry) => entry.objectiveId === objectiveDefinition.id);
    if (!leftValue || !rightValue || leftValue.value === null || rightValue.value === null ||
        leftValue.metric !== objectiveDefinition.metric || rightValue.metric !== objectiveDefinition.metric ||
        leftValue.dimension !== objectiveDefinition.dimension || rightValue.dimension !== objectiveDefinition.dimension ||
        leftValue.unitId !== objectiveDefinition.unitId || rightValue.unitId !== objectiveDefinition.unitId) return false;
    const comparison = objectiveDefinition.direction === "minimize"
      ? leftValue.value - rightValue.value
      : rightValue.value - leftValue.value;
    if (comparison > 0) return false;
    if (comparison < 0) strictlyBetter = true;
  }
  return strictlyBetter;
}

function incompatible(reason: string): MissionOptimizationResumePlan {
  return { compatible: false, reason, retained: [], pending: [] };
}

function strictlyOrdered(values: readonly number[]): boolean {
  return values.every((value, index) => index === 0 || value > values[index - 1]);
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function isCandidateStatus(value: unknown): value is MissionOptimizationCandidateStatus {
  return ["completed", "infeasible", "numerical-failure", "failed", "cancelled"].includes(String(value));
}

function isReliability(value: unknown): value is OptimizationMetricReliability {
  return ["exact-discrete-state", "numerical-estimate", "outside-reliable-conditions", "unavailable"]
    .includes(String(value));
}

function isUnitQualifiedScalar(value: unknown): value is UnitQualifiedScalar {
  return isRecord(value) && hasExactKeys(value, ["schemaVersion", "value", "dimension", "unitId"]) &&
    value.schemaVersion === 1 && isFiniteNumber(value.value) && isDimensionId(value.dimension) && isIdentifier(value.unitId);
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

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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
