import type { DimensionId } from "../../units/dimensions";
import type { UnitQualifiedScalar } from "../../units/quantity";
import type { UnitDefinition } from "../../units/unitDefinition";
import { hashCanonical } from "../../simulation/replay";
import type { MissionExecutionInput, MissionExecutionResult } from "../execution";
import type { MissionTaskRunner } from "../execution/missionWorkerPool";
import {
  MissionStudyTrustError,
  assertUniqueMissionStudyApplication,
  createLinkedMissionAbortController,
  createMissionStudyApplicationTracker,
  hashMissionStudyValues,
  hashMissionStudyCustomUnits,
  validatePreparedMissionExecution,
  validateReturnedMissionExecution,
} from "../execution/studyExecutionTrust";
import {
  MAX_UNCERTAINTY_VARIABLES,
  hashMissionUncertaintyDefinition,
  validateMissionUncertaintyDefinition,
  type MissionUncertaintyDefinition,
  type MissionUncertaintySample,
  type MissionUncertaintyVariable,
} from "./uncertaintyDefinition";

export const MISSION_SENSITIVITY_SCHEMA_VERSION = 1 as const;
export const MISSION_SENSITIVITY_RESULT_SCHEMA_VERSION = 1 as const;
export const MISSION_SENSITIVITY_ALGORITHM_VERSION = "mission-control.one-at-a-time-central/1" as const;
export const MISSION_SENSITIVITY_RESULT_HASH_VERSION = "mission-control.sensitivity-result/1" as const;

export interface MissionSensitivityDefinition {
  readonly schemaVersion: typeof MISSION_SENSITIVITY_SCHEMA_VERSION;
  readonly id: string;
  readonly uncertaintyDefinitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly metric: string;
  readonly metricDimension: DimensionId;
  readonly metricUnitId: string;
  readonly variableIds: readonly string[];
  readonly algorithmVersion: typeof MISSION_SENSITIVITY_ALGORITHM_VERSION;
  readonly createdAt: string;
}

export interface MissionSensitivityObservation {
  readonly value: number | null;
  readonly reliability: "exact-discrete-state" | "numerical-estimate" | "outside-reliable-conditions" | "unavailable";
}

export interface MissionSensitivityEntry {
  readonly variableId: string;
  readonly inputDimension: DimensionId;
  readonly inputUnitId: string;
  readonly metric: string;
  readonly metricDimension: DimensionId;
  readonly metricUnitId: string;
  readonly lowerInput: number;
  readonly upperInput: number;
  readonly lowerMetric: number | null;
  readonly upperMetric: number | null;
  readonly sensitivity: number | null;
  readonly reliability: MissionSensitivityObservation["reliability"];
  readonly lowerExecutionHash: string | null;
  readonly upperExecutionHash: string | null;
  readonly lowerPreparedScheduleHash: string;
  readonly upperPreparedScheduleHash: string;
  readonly lowerPreparedDefinitionHash: string;
  readonly upperPreparedDefinitionHash: string;
  readonly lowerPreparedInputHash: string;
  readonly upperPreparedInputHash: string;
  readonly lowerAppliedValuesHash: string;
  readonly upperAppliedValuesHash: string;
  readonly lowerPreparationProofHash: string;
  readonly upperPreparationProofHash: string;
  readonly lowerSemanticStudyInputHash: string;
  readonly upperSemanticStudyInputHash: string;
}

export interface MissionSensitivityResult {
  readonly schemaVersion: typeof MISSION_SENSITIVITY_RESULT_SCHEMA_VERSION;
  readonly id: string;
  readonly definitionHash: string;
  readonly uncertaintyDefinitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly customUnitsHash: string;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly cancelled: boolean;
  readonly entries: readonly MissionSensitivityEntry[];
  readonly hashVersion: typeof MISSION_SENSITIVITY_RESULT_HASH_VERSION;
  readonly resultHash: string;
}

export interface MissionSensitivityRunOptions {
  readonly resultId: string;
  readonly generationId: string;
  readonly sessionId: string;
  readonly definition: MissionSensitivityDefinition;
  readonly uncertainty: MissionUncertaintyDefinition;
  readonly customUnits?: readonly UnitDefinition[];
  readonly baseInput: MissionExecutionInput;
  readonly prepareInput: (baseInput: MissionExecutionInput, sample: MissionUncertaintySample) => MissionExecutionInput;
  readonly collectMetric: (result: MissionExecutionResult) => MissionSensitivityObservation;
  readonly runner: MissionTaskRunner;
  readonly workerCount: number;
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly now?: () => string;
  readonly onPartial?: (result: MissionSensitivityResult) => void | Promise<void>;
}

export function validateMissionSensitivityDefinition(
  value: unknown,
  uncertainty: MissionUncertaintyDefinition,
  customUnits: readonly UnitDefinition[] = [],
): { readonly ok: true; readonly value: MissionSensitivityDefinition } | { readonly ok: false; readonly error: string } {
  const uncertaintyValidation = validateMissionUncertaintyDefinition(uncertainty, customUnits);
  if (!uncertaintyValidation.ok) return uncertaintyValidation;
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "uncertaintyDefinitionHash", "missionPlanId", "missionDefinitionHash",
    "unitSystemHash", "metric", "metricDimension", "metricUnitId", "variableIds", "algorithmVersion", "createdAt",
  ]) || value.schemaVersion !== MISSION_SENSITIVITY_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isHash(value.uncertaintyDefinitionHash) || !isIdentifier(value.missionPlanId) ||
      !isHash(value.missionDefinitionHash) || !isHash(value.unitSystemHash) || !isIdentifier(value.metric) ||
      !isDimensionId(value.metricDimension) || !isIdentifier(value.metricUnitId) ||
      !Array.isArray(value.variableIds) || value.variableIds.length === 0 ||
      value.variableIds.length > MAX_UNCERTAINTY_VARIABLES || !value.variableIds.every(isIdentifier) ||
      new Set(value.variableIds).size !== value.variableIds.length ||
      value.algorithmVersion !== MISSION_SENSITIVITY_ALGORITHM_VERSION || !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Mission sensitivity definition is invalid or contains unknown fields." };
  }
  if (value.uncertaintyDefinitionHash !== hashMissionUncertaintyDefinition(uncertaintyValidation.value, customUnits) ||
      value.missionPlanId !== uncertaintyValidation.value.missionPlanId ||
      value.missionDefinitionHash !== uncertaintyValidation.value.missionDefinitionHash ||
      value.unitSystemHash !== uncertaintyValidation.value.unitSystemHash ||
      value.variableIds.some((id) => !uncertaintyValidation.value.variables.some((variable) => variable.id === id))) {
    return { ok: false, error: "Mission sensitivity definition does not match its uncertainty source and variable set." };
  }
  return { ok: true, value: clonePlain(value as unknown as MissionSensitivityDefinition) };
}

export async function runMissionSensitivity(options: MissionSensitivityRunOptions): Promise<MissionSensitivityResult> {
  const validation = validateMissionSensitivityDefinition(
    options.definition,
    options.uncertainty,
    options.customUnits ?? [],
  );
  if (!validation.ok) throw new Error(validation.error);
  if (!Number.isSafeInteger(options.workerCount) || options.workerCount < 1 || options.workerCount > 16 ||
      !Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 3_600_000) {
    throw new Error("Mission sensitivity Worker count or timeout is outside its bounded range.");
  }
  if (options.baseInput.missionPlanId !== validation.value.missionPlanId ||
      options.baseInput.missionDefinitionHash !== validation.value.missionDefinitionHash ||
      options.baseInput.unitSystemHash !== validation.value.unitSystemHash) {
    throw new Error("Mission sensitivity baseline does not match its provenance hashes.");
  }
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const definitionHash = hashMissionSensitivityDefinition(validation.value);
  const variables = validation.value.variableIds.map((id) =>
    options.uncertainty.variables.find((variable) => variable.id === id)!);
  const completed = new Map<string, MissionSensitivityEntry>();
  const linkedAbort = createLinkedMissionAbortController(options.signal);
  const signal = linkedAbort.controller.signal;
  let cursor = 0;

  const runNext = async (): Promise<void> => {
    while (!signal.aborted) {
      const variable = variables[cursor];
      cursor += 1;
      if (!variable) return;
      let entry: MissionSensitivityEntry;
      try {
        entry = await runVariable(options, definitionHash, variable, signal);
      } catch (error) {
        if (signal.aborted || isAbortError(error)) return;
        throw error;
      }
      completed.set(variable.id, entry);
      await options.onPartial?.(buildSensitivityResult(
        options.resultId,
        validation.value,
        definitionHash,
        options.customUnits ?? [],
        startedAt,
        null,
        signal.aborted,
        variables.flatMap((candidate) => completed.get(candidate.id) ?? []),
      ));
    }
  };
  const workers = Array.from({ length: Math.min(options.workerCount, variables.length) }, () => runNext());
  try {
    await Promise.all(workers);
  } catch (error) {
    linkedAbort.controller.abort(error);
    await Promise.allSettled(workers);
    throw error;
  } finally {
    linkedAbort.dispose();
  }
  return buildSensitivityResult(
    options.resultId,
    validation.value,
    definitionHash,
    options.customUnits ?? [],
    startedAt,
    signal.aborted ? null : now(),
    signal.aborted,
    variables.flatMap((candidate) => completed.get(candidate.id) ?? []),
  );
}

export function hashMissionSensitivityDefinition(definition: MissionSensitivityDefinition): string {
  return hashCanonical({
    version: MISSION_SENSITIVITY_ALGORITHM_VERSION,
    uncertaintyDefinitionHash: definition.uncertaintyDefinitionHash,
    missionPlanId: definition.missionPlanId,
    missionDefinitionHash: definition.missionDefinitionHash,
    unitSystemHash: definition.unitSystemHash,
    metric: definition.metric,
    metricDimension: definition.metricDimension,
    metricUnitId: definition.metricUnitId,
    variableIds: definition.variableIds,
  });
}

export function hashMissionSensitivityResult(
  result: Omit<MissionSensitivityResult, "resultHash"> & { readonly resultHash?: string },
): string {
  return hashCanonical({
    version: MISSION_SENSITIVITY_RESULT_HASH_VERSION,
    schemaVersion: result.schemaVersion,
    id: result.id,
    definitionHash: result.definitionHash,
    uncertaintyDefinitionHash: result.uncertaintyDefinitionHash,
    missionPlanId: result.missionPlanId,
    missionDefinitionHash: result.missionDefinitionHash,
    unitSystemHash: result.unitSystemHash,
    customUnitsHash: result.customUnitsHash,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    cancelled: result.cancelled,
    entries: result.entries,
    hashVersion: result.hashVersion,
  });
}

function runVariable(
  options: MissionSensitivityRunOptions,
  definitionHash: string,
  variable: MissionUncertaintyVariable,
  signal: AbortSignal,
): Promise<MissionSensitivityEntry> {
  const [lowerInput, upperInput] = sensitivityBounds(variable);
  const baseline = Object.fromEntries(options.uncertainty.variables.map((candidate) => [
    candidate.id,
    representativeValue(candidate),
  ]));
  const makeSample = (side: "lower" | "upper", scalar: UnitQualifiedScalar): MissionUncertaintySample => ({
    sampleIndex: side === "lower" ? 0 : 1,
    sampleId: `sensitivity:${definitionHash.slice(-12)}:${variable.id}:${side}`,
    seedToken: hashCanonical({ definitionHash, variableId: variable.id, side }),
    values: Object.freeze({ ...clonePlain(baseline), [variable.id]: clonePlain(scalar) }),
  });
  const applicationTracker = createMissionStudyApplicationTracker();
  const sensitivitySamples = [makeSample("lower", lowerInput), makeSample("upper", upperInput)];
  const allowBaselineEquivalent = new Set(sensitivitySamples.map((sample) =>
    hashMissionStudyValues(sample.values, options.customUnits ?? []))).size > 1;
  const execute = async (side: "lower" | "upper", scalar: UnitQualifiedScalar): Promise<{
    observation: MissionSensitivityObservation;
    hash: string | null;
    scheduleHash: string;
    definitionHash: string;
    inputHash: string;
    appliedValuesHash: string;
    preparationProofHash: string;
    semanticStudyInputHash: string;
  }> => {
    const sample = makeSample(side, scalar);
    const prepared = validatePreparedMissionExecution(
      options.prepareInput(options.baseInput, sample),
      {
        missionPlanId: options.definition.missionPlanId,
        missionDefinitionHash: options.definition.missionDefinitionHash,
        unitSystemHash: options.definition.unitSystemHash,
        studyDefinitionHash: definitionHash,
        studyItemId: sample.sampleId,
        baseInput: options.baseInput,
        appliedValues: sample.values,
        customUnits: options.customUnits,
        allowBaselineEquivalent,
      },
    );
    assertUniqueMissionStudyApplication(applicationTracker, prepared);
    const returned = await options.runner({
      taskId: `${options.resultId}:${variable.id}:${side}`,
      generationId: options.generationId,
      sessionId: options.sessionId,
      input: prepared.input,
      attempt: 1,
      timeoutMs: options.timeoutMs,
      signal,
    });
    const result = validateReturnedMissionExecution(returned, prepared);
    let observation: MissionSensitivityObservation;
    try {
      observation = validateSensitivityObservation(options.collectMetric(result));
    } catch (error) {
      throw new MissionStudyTrustError(`Mission sensitivity metric callback returned invalid evidence: ${errorMessage(error)}`);
    }
    return {
      observation,
      hash: result.resultHash,
      scheduleHash: prepared.preparedScheduleHash,
      definitionHash: prepared.preparedDefinitionHash,
      inputHash: prepared.preparedInputHash,
      appliedValuesHash: prepared.appliedValuesHash,
      preparationProofHash: prepared.preparationProofHash,
      semanticStudyInputHash: prepared.semanticStudyInputHash,
    };
  };
  return Promise.all([execute("lower", lowerInput), execute("upper", upperInput)]).then(([lower, upper]) => {
    const reliable = isReliable(lower.observation) && isReliable(upper.observation);
    const width = upperInput.value - lowerInput.value;
    const sensitivity = reliable && width !== 0
      ? (upper.observation.value! - lower.observation.value!) / width
      : null;
    return {
      variableId: variable.id,
      inputDimension: variable.dimension,
      inputUnitId: variable.unitId,
      metric: options.definition.metric,
      metricDimension: options.definition.metricDimension,
      metricUnitId: options.definition.metricUnitId,
      lowerInput: lowerInput.value,
      upperInput: upperInput.value,
      lowerMetric: lower.observation.value,
      upperMetric: upper.observation.value,
      sensitivity,
      reliability: reliable ? "numerical-estimate" : combinedReliability(lower.observation, upper.observation),
      lowerExecutionHash: lower.hash,
      upperExecutionHash: upper.hash,
      lowerPreparedScheduleHash: lower.scheduleHash,
      upperPreparedScheduleHash: upper.scheduleHash,
      lowerPreparedDefinitionHash: lower.definitionHash,
      upperPreparedDefinitionHash: upper.definitionHash,
      lowerPreparedInputHash: lower.inputHash,
      upperPreparedInputHash: upper.inputHash,
      lowerAppliedValuesHash: lower.appliedValuesHash,
      upperAppliedValuesHash: upper.appliedValuesHash,
      lowerPreparationProofHash: lower.preparationProofHash,
      upperPreparationProofHash: upper.preparationProofHash,
      lowerSemanticStudyInputHash: lower.semanticStudyInputHash,
      upperSemanticStudyInputHash: upper.semanticStudyInputHash,
    };
  });
}

function validateSensitivityObservation(value: unknown): MissionSensitivityObservation {
  if (!isRecord(value) || !hasExactKeys(value, ["value", "reliability"]) ||
      (value.value !== null && (typeof value.value !== "number" || !Number.isFinite(value.value))) ||
      !["exact-discrete-state", "numerical-estimate", "outside-reliable-conditions", "unavailable"]
        .includes(String(value.reliability))) {
    throw new Error("Mission sensitivity observation is invalid.");
  }
  return value as unknown as MissionSensitivityObservation;
}

function sensitivityBounds(variable: MissionUncertaintyVariable): [UnitQualifiedScalar, UnitQualifiedScalar] {
  switch (variable.distribution.kind) {
    case "fixed": return [clonePlain(variable.distribution.value), clonePlain(variable.distribution.value)];
    case "uniform": return [clonePlain(variable.distribution.minimum), clonePlain(variable.distribution.maximum)];
    case "truncated-normal": return [clonePlain(variable.distribution.minimum), clonePlain(variable.distribution.maximum)];
    case "bounded-discrete": {
      const ordered = [...variable.distribution.values].sort((left, right) => left.value - right.value);
      return [clonePlain(ordered[0]), clonePlain(ordered[ordered.length - 1])];
    }
  }
}

function representativeValue(variable: MissionUncertaintyVariable): UnitQualifiedScalar {
  switch (variable.distribution.kind) {
    case "fixed": return clonePlain(variable.distribution.value);
    case "uniform": return scalarLike(variable, (variable.distribution.minimum.value + variable.distribution.maximum.value) / 2);
    case "truncated-normal": return scalarLike(variable, Math.min(variable.distribution.maximum.value,
      Math.max(variable.distribution.minimum.value, variable.distribution.mean.value)));
    case "bounded-discrete": {
      const ordered = [...variable.distribution.values].sort((left, right) => left.value - right.value);
      return clonePlain(ordered[Math.floor((ordered.length - 1) / 2)]);
    }
  }
}

function scalarLike(variable: MissionUncertaintyVariable, value: number): UnitQualifiedScalar {
  return { schemaVersion: 1, value, dimension: variable.dimension, unitId: variable.unitId };
}

function buildSensitivityResult(
  id: string,
  definition: MissionSensitivityDefinition,
  definitionHash: string,
  customUnits: readonly UnitDefinition[],
  startedAt: string,
  completedAt: string | null,
  cancelled: boolean,
  entries: readonly MissionSensitivityEntry[],
): MissionSensitivityResult {
  const withoutHash = {
    schemaVersion: MISSION_SENSITIVITY_RESULT_SCHEMA_VERSION,
    id,
    definitionHash,
    uncertaintyDefinitionHash: definition.uncertaintyDefinitionHash,
    missionPlanId: definition.missionPlanId,
    missionDefinitionHash: definition.missionDefinitionHash,
    unitSystemHash: definition.unitSystemHash,
    customUnitsHash: hashMissionStudyCustomUnits(customUnits),
    startedAt,
    completedAt,
    cancelled,
    entries: entries.map(clonePlain),
    hashVersion: MISSION_SENSITIVITY_RESULT_HASH_VERSION,
  } as const;
  return { ...withoutHash, resultHash: hashMissionSensitivityResult(withoutHash) };
}

function isReliable(observation: MissionSensitivityObservation): boolean {
  return observation.value !== null && Number.isFinite(observation.value) &&
    (observation.reliability === "exact-discrete-state" || observation.reliability === "numerical-estimate");
}

function combinedReliability(
  left: MissionSensitivityObservation,
  right: MissionSensitivityObservation,
): MissionSensitivityObservation["reliability"] {
  return left.reliability === "outside-reliable-conditions" || right.reliability === "outside-reliable-conditions"
    ? "outside-reliable-conditions"
    : "unavailable";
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

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "Mission sensitivity execution failed.")).slice(0, 2_000);
}
