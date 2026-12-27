import type { DimensionId } from "../../units/dimensions";
import type { UnitQualifiedScalar } from "../../units/quantity";
import type { UnitDefinition } from "../../units/unitDefinition";
import { hashCanonical } from "../../simulation/replay";
import { hashMissionStudyCustomUnits, hashMissionStudyValues } from "../execution/studyExecutionTrust";
import {
  MAX_UNCERTAINTY_SAMPLES,
  enumerateMissionUncertaintySamples,
  hashMissionUncertaintyDefinition,
  validateMissionUncertaintyDefinition,
  type MissionUncertaintyDefinition,
  type MissionUncertaintySample,
  type UncertaintyValidationResult,
} from "./uncertaintyDefinition";

export const MISSION_UNCERTAINTY_RESULT_SCHEMA_VERSION = 1 as const;
export const MISSION_UNCERTAINTY_RESULT_HASH_VERSION = "mission-control.uncertainty-result/1" as const;
export const MAX_UNCERTAINTY_METRICS_PER_SAMPLE = 128;

export type MissionUncertaintySampleStatus =
  | "completed"
  | "infeasible"
  | "numerical-failure"
  | "failed"
  | "cancelled";

export interface MissionUncertaintyMetric {
  readonly metric: string;
  readonly dimension: DimensionId;
  readonly unitId: string;
  readonly value: number | null;
  readonly reliability:
    | "exact-discrete-state"
    | "numerical-estimate"
    | "outside-reliable-conditions"
    | "unavailable";
}

export interface MissionUncertaintySampleResult {
  readonly sampleIndex: number;
  readonly sampleId: string;
  readonly seedToken: string;
  readonly values: Readonly<Record<string, UnitQualifiedScalar>>;
  readonly status: MissionUncertaintySampleStatus;
  readonly executionId: string;
  readonly preparedScheduleHash: string | null;
  readonly preparedDefinitionHash: string | null;
  readonly preparedInputHash: string | null;
  readonly appliedValuesHash: string | null;
  readonly preparationProofHash: string | null;
  readonly semanticStudyInputHash: string | null;
  readonly executionResultHash: string | null;
  readonly replayHash: string | null;
  readonly metrics: readonly MissionUncertaintyMetric[];
  readonly error: string | null;
  readonly attempts: number;
}

export interface MissionUncertaintyResult {
  readonly schemaVersion: typeof MISSION_UNCERTAINTY_RESULT_SCHEMA_VERSION;
  readonly id: string;
  readonly definitionId: string;
  readonly definitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly customUnitsHash: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly cancelled: boolean;
  readonly samples: readonly MissionUncertaintySampleResult[];
  readonly hashVersion: typeof MISSION_UNCERTAINTY_RESULT_HASH_VERSION;
  readonly resultHash: string;
}

export interface MissionUncertaintyResumePlan {
  readonly compatible: boolean;
  readonly reason: string | null;
  readonly retained: readonly MissionUncertaintySampleResult[];
  readonly pending: readonly MissionUncertaintySample[];
}

export function validateMissionUncertaintyResult(
  value: unknown,
): UncertaintyValidationResult<MissionUncertaintyResult> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "definitionId", "definitionHash", "missionPlanId", "missionDefinitionHash",
    "unitSystemHash", "customUnitsHash", "startedAt", "completedAt", "cancelled", "samples", "hashVersion", "resultHash",
  ])) return failure("Mission uncertainty result contains missing or unknown fields.");
  if (value.schemaVersion !== MISSION_UNCERTAINTY_RESULT_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isIdentifier(value.definitionId) || !isHash(value.definitionHash) || !isIdentifier(value.missionPlanId) ||
      !isHash(value.missionDefinitionHash) || !isHash(value.unitSystemHash) || !isHash(value.customUnitsHash) ||
      !isIsoDate(value.startedAt) ||
      (value.completedAt !== null && !isIsoDate(value.completedAt)) || typeof value.cancelled !== "boolean" ||
      value.hashVersion !== MISSION_UNCERTAINTY_RESULT_HASH_VERSION || !isHash(value.resultHash)) {
    return failure("Mission uncertainty result identity, version, or timestamp is invalid.");
  }
  if (value.completedAt !== null && Date.parse(value.completedAt) < Date.parse(value.startedAt)) {
    return failure("Mission uncertainty completion cannot precede its start.");
  }
  if (!Array.isArray(value.samples) || value.samples.length > MAX_UNCERTAINTY_SAMPLES) {
    return failure(`Mission uncertainty result exceeds ${MAX_UNCERTAINTY_SAMPLES} retained samples.`);
  }
  const samples: MissionUncertaintySampleResult[] = [];
  for (const sample of value.samples) {
    const parsed = validateSampleResult(sample);
    if (!parsed.ok) return parsed;
    samples.push(parsed.value);
  }
  if (!strictlyOrdered(samples.map((sample) => sample.sampleIndex)) ||
      new Set(samples.map((sample) => sample.sampleId)).size !== samples.length) {
    return failure("Mission uncertainty sample results must be uniquely sample-index ordered.");
  }
  const result = cloneMissionUncertaintyResult(value as unknown as MissionUncertaintyResult);
  if (result.resultHash !== hashMissionUncertaintyResult(result)) {
    return failure("Mission uncertainty result hash does not match its scientific contents.");
  }
  return { ok: true, value: result };
}

export function createMissionUncertaintyResumePlan(
  definition: MissionUncertaintyDefinition,
  prior: MissionUncertaintyResult,
  customUnits: readonly UnitDefinition[] = [],
): MissionUncertaintyResumePlan {
  const definitionValidation = validateMissionUncertaintyDefinition(definition, customUnits);
  if (!definitionValidation.ok) return incompatible(definitionValidation.error);
  const priorValidation = validateMissionUncertaintyResult(prior);
  if (!priorValidation.ok) return incompatible(priorValidation.error);
  const definitionHash = hashMissionUncertaintyDefinition(definitionValidation.value, customUnits);
  if (priorValidation.value.definitionId !== definitionValidation.value.id ||
      priorValidation.value.definitionHash !== definitionHash ||
      priorValidation.value.missionPlanId !== definitionValidation.value.missionPlanId ||
      priorValidation.value.missionDefinitionHash !== definitionValidation.value.missionDefinitionHash ||
      priorValidation.value.unitSystemHash !== definitionValidation.value.unitSystemHash ||
      priorValidation.value.customUnitsHash !== hashMissionStudyCustomUnits(customUnits)) {
    return incompatible("Stored uncertainty samples do not match the exact current definition and provenance hashes.");
  }
  const expected = enumerateMissionUncertaintySamples(definitionValidation.value, customUnits);
  const expectedByIndex = new Map(expected.map((sample) => [sample.sampleIndex, sample]));
  for (const retained of priorValidation.value.samples) {
    const sample = expectedByIndex.get(retained.sampleIndex);
    if (!sample || sample.sampleId !== retained.sampleId || sample.seedToken !== retained.seedToken ||
        hashCanonical(sample.values) !== hashCanonical(retained.values) ||
        (retained.appliedValuesHash !== null &&
         retained.appliedValuesHash !== hashMissionStudyValues(sample.values, customUnits))) {
      return incompatible(`Stored uncertainty sample '${retained.sampleId}' is incompatible with deterministic enumeration.`);
    }
  }
  const completed = new Set(priorValidation.value.samples
    .filter((sample) => sample.status === "completed" || sample.status === "infeasible")
    .map((sample) => sample.sampleIndex));
  return {
    compatible: true,
    reason: null,
    retained: priorValidation.value.samples.map(clonePlain),
    pending: expected.filter((sample) => !completed.has(sample.sampleIndex)).map(clonePlain),
  };
}

export function hashMissionUncertaintyResult(
  result: Omit<MissionUncertaintyResult, "resultHash"> & { readonly resultHash?: string },
): string {
  return hashCanonical({
    version: MISSION_UNCERTAINTY_RESULT_HASH_VERSION,
    schemaVersion: result.schemaVersion,
    id: result.id,
    definitionId: result.definitionId,
    definitionHash: result.definitionHash,
    missionPlanId: result.missionPlanId,
    missionDefinitionHash: result.missionDefinitionHash,
    unitSystemHash: result.unitSystemHash,
    customUnitsHash: result.customUnitsHash,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    cancelled: result.cancelled,
    samples: orderMissionUncertaintySampleResults(result.samples).map((sample) => ({
      sampleIndex: sample.sampleIndex,
      sampleId: sample.sampleId,
      seedToken: sample.seedToken,
      values: sample.values,
      status: sample.status,
      executionId: sample.executionId,
      preparedScheduleHash: sample.preparedScheduleHash,
      preparedDefinitionHash: sample.preparedDefinitionHash,
      preparedInputHash: sample.preparedInputHash,
      appliedValuesHash: sample.appliedValuesHash,
      preparationProofHash: sample.preparationProofHash,
      semanticStudyInputHash: sample.semanticStudyInputHash,
      executionResultHash: sample.executionResultHash,
      replayHash: sample.replayHash,
      metrics: sample.metrics,
      error: sample.error,
      attempts: sample.attempts,
    })),
    hashVersion: result.hashVersion,
  });
}

export function orderMissionUncertaintySampleResults(
  samples: readonly MissionUncertaintySampleResult[],
): MissionUncertaintySampleResult[] {
  return [...samples].map(clonePlain).sort((left, right) =>
    left.sampleIndex - right.sampleIndex || left.sampleId.localeCompare(right.sampleId));
}

export function cloneMissionUncertaintyResult(result: MissionUncertaintyResult): MissionUncertaintyResult {
  return clonePlain(result);
}

function validateSampleResult(value: unknown): UncertaintyValidationResult<MissionUncertaintySampleResult> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "sampleIndex", "sampleId", "seedToken", "values", "status", "executionId", "executionResultHash",
    "preparedScheduleHash", "preparedDefinitionHash", "preparedInputHash", "appliedValuesHash",
    "preparationProofHash", "semanticStudyInputHash", "replayHash", "metrics", "error", "attempts",
  ]) || !safeIntegerBetween(value.sampleIndex, 0, MAX_UNCERTAINTY_SAMPLES - 1) ||
      !isIdentifier(value.sampleId) || !isHash(value.seedToken) || !isRecord(value.values) ||
      Object.keys(value.values).length > 32 || !Object.entries(value.values).every(([id, scalar]) =>
        isIdentifier(id) && validateUnitQualifiedScalarShape(scalar)) ||
      !isSampleStatus(value.status) || !isIdentifier(value.executionId) ||
      (value.preparedScheduleHash !== null && !isHash(value.preparedScheduleHash)) ||
      (value.preparedDefinitionHash !== null && !isHash(value.preparedDefinitionHash)) ||
      (value.preparedInputHash !== null && !isHash(value.preparedInputHash)) ||
      (value.appliedValuesHash !== null && !isHash(value.appliedValuesHash)) ||
      (value.preparationProofHash !== null && !isHash(value.preparationProofHash)) ||
      (value.semanticStudyInputHash !== null && !isHash(value.semanticStudyInputHash)) ||
      (value.executionResultHash !== null && !isHash(value.executionResultHash)) ||
      (value.replayHash !== null && !isHash(value.replayHash)) || !Array.isArray(value.metrics) ||
      value.metrics.length > MAX_UNCERTAINTY_METRICS_PER_SAMPLE || !value.metrics.every(isMetric) ||
      (value.error !== null && !isText(value.error, 2_000)) || !safeIntegerBetween(value.attempts, 1, 4)) {
    return failure("Mission uncertainty sample result is invalid or exceeds its bounds.");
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
    return failure("Mission uncertainty preparation provenance must be wholly present or wholly absent.");
  }
  if (value.replayHash !== null && value.executionResultHash === null) {
    return failure("Mission uncertainty replay provenance requires an execution-result hash.");
  }
  if ((value.executionResultHash !== null || requiresExecutionEvidence) &&
      (value.preparedScheduleHash === null || value.preparedDefinitionHash === null ||
       value.preparedInputHash === null || value.appliedValuesHash === null ||
       value.preparationProofHash === null || value.semanticStudyInputHash === null ||
       value.executionResultHash === null || value.replayHash === null)) {
    return failure("Mission uncertainty scientific terminal evidence requires prepared-input, applied-value, execution, and replay provenance.");
  }
  return { ok: true, value: clonePlain(value as unknown as MissionUncertaintySampleResult) };
}

function isMetric(value: unknown): value is MissionUncertaintyMetric {
  return isRecord(value) && hasExactKeys(value, ["metric", "dimension", "unitId", "value", "reliability"]) &&
    isIdentifier(value.metric) && isDimensionId(value.dimension) && isIdentifier(value.unitId) &&
    (value.value === null || isFiniteNumber(value.value)) &&
    ["exact-discrete-state", "numerical-estimate", "outside-reliable-conditions", "unavailable"]
      .includes(String(value.reliability));
}

function validateUnitQualifiedScalarShape(value: unknown): value is UnitQualifiedScalar {
  return isRecord(value) && hasExactKeys(value, ["schemaVersion", "value", "dimension", "unitId"]) &&
    value.schemaVersion === 1 && isFiniteNumber(value.value) && isDimensionId(value.dimension) && isIdentifier(value.unitId);
}

function isSampleStatus(value: unknown): value is MissionUncertaintySampleStatus {
  return ["completed", "infeasible", "numerical-failure", "failed", "cancelled"].includes(String(value));
}

function incompatible(reason: string): MissionUncertaintyResumePlan {
  return { compatible: false, reason, retained: [], pending: [] };
}

function strictlyOrdered(values: readonly number[]): boolean {
  return values.every((value, index) => index === 0 || value > values[index - 1]);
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
  return typeof value === "string" && value.length <= maximum;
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

function failure<T>(error: string): UncertaintyValidationResult<T> {
  return { ok: false, error };
}
