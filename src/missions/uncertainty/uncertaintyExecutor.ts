import type { MissionExecutionInput, MissionExecutionResult } from "../execution";
import type { MissionTaskRunner } from "../execution/missionWorkerPool";
import type { UnitDefinition } from "../../units/unitDefinition";
import {
  MissionStudyTrustError,
  assertStablePreparedMissionExecution,
  assertMissionStudyApplicationHashes,
  assertUniqueMissionStudyApplication,
  createLinkedMissionAbortController,
  createMissionStudyApplicationTracker,
  validatePreparedMissionExecution,
  validateReturnedMissionExecution,
  hashMissionStudyCustomUnits,
  hashMissionStudyValues,
  type PreparedMissionExecution,
} from "../execution/studyExecutionTrust";
import {
  MISSION_UNCERTAINTY_RESULT_HASH_VERSION,
  MISSION_UNCERTAINTY_RESULT_SCHEMA_VERSION,
  createMissionUncertaintyResumePlan,
  hashMissionUncertaintyResult,
  orderMissionUncertaintySampleResults,
  validateMissionUncertaintyResult,
  type MissionUncertaintyMetric,
  type MissionUncertaintyResult,
  type MissionUncertaintySampleResult,
  type MissionUncertaintySampleStatus,
} from "./uncertaintyResult";
import {
  enumerateMissionUncertaintySamples,
  hashMissionUncertaintyDefinition,
  validateMissionUncertaintyDefinition,
  type MissionUncertaintyDefinition,
  type MissionUncertaintySample,
} from "./uncertaintyDefinition";

export const MAX_UNCERTAINTY_RUN_RETRIES = 3;
export const MAX_UNCERTAINTY_RUN_WORKERS = 16;

export interface MissionUncertaintyRunOptions {
  readonly resultId: string;
  readonly generationId: string;
  readonly sessionId: string;
  readonly definition: MissionUncertaintyDefinition;
  readonly customUnits?: readonly UnitDefinition[];
  readonly baseInput: MissionExecutionInput;
  readonly prepareInput: (
    baseInput: MissionExecutionInput,
    sample: MissionUncertaintySample,
  ) => MissionExecutionInput;
  readonly runner: MissionTaskRunner;
  readonly workerCount: number;
  readonly timeoutMs: number;
  readonly maxRetries?: number;
  readonly signal?: AbortSignal;
  readonly resume?: MissionUncertaintyResult;
  readonly now?: () => string;
  readonly collectMetrics?: (result: MissionExecutionResult) => readonly MissionUncertaintyMetric[];
  readonly onPartial?: (result: MissionUncertaintyResult) => void | Promise<void>;
}

export async function runMissionUncertainty(
  options: MissionUncertaintyRunOptions,
): Promise<MissionUncertaintyResult> {
  const customUnits = options.customUnits ?? [];
  const validation = validateMissionUncertaintyDefinition(options.definition, customUnits);
  if (!validation.ok) throw new Error(validation.error);
  const definition = validation.value;
  assertRunOptions(options, definition);
  const definitionHash = hashMissionUncertaintyDefinition(definition, customUnits);
  const allSamples = enumerateMissionUncertaintySamples(definition, customUnits);
  const applicationTracker = createMissionStudyApplicationTracker();
  const allowBaselineEquivalent = new Set(allSamples.map((sample) =>
    hashMissionStudyValues(sample.values, customUnits))).size > 1;
  let retained: MissionUncertaintySampleResult[] = [];
  let pending = allSamples;
  if (options.resume) {
    const resume = createMissionUncertaintyResumePlan(definition, options.resume, customUnits);
    if (!resume.compatible) throw new Error(resume.reason ?? "Mission uncertainty resume data is incompatible.");
    retained = [...resume.retained];
    pending = [...resume.pending];
  }
  for (const sample of retained) {
    if (sample.appliedValuesHash !== null && sample.semanticStudyInputHash !== null) {
      assertMissionStudyApplicationHashes(applicationTracker, sample.appliedValuesHash, sample.semanticStudyInputHash);
    }
  }
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = options.resume?.startedAt ?? now();
  const results = new Map(retained.map((sample) => [sample.sampleIndex, sample]));
  const linkedAbort = createLinkedMissionAbortController(options.signal);
  const signal = linkedAbort.controller.signal;
  const maxRetries = options.maxRetries ?? 0;
  let nextIndex = 0;

  const runNext = async (): Promise<void> => {
    while (!signal.aborted) {
      const queueIndex = nextIndex;
      nextIndex += 1;
      const sample = pending[queueIndex];
      if (!sample) return;
      const sampleResult = await runSample(
        options, definition, sample, maxRetries, signal, applicationTracker, allowBaselineEquivalent,
      );
      results.set(sample.sampleIndex, sampleResult);
      await publishPartial(options, buildResult(
        options.resultId,
        definition,
        definitionHash,
        customUnits,
        startedAt,
        null,
        signal.aborted,
        [...results.values()],
      ));
    }
  };

  const workers = Array.from(
    { length: Math.min(options.workerCount, Math.max(1, pending.length)) },
    () => runNext(),
  );
  try {
    await Promise.all(workers);
  } catch (error) {
    linkedAbort.controller.abort(error);
    await Promise.allSettled(workers);
    throw error;
  } finally {
    linkedAbort.dispose();
  }
  const completedAt = signal.aborted ? null : now();
  return buildResult(
    options.resultId,
    definition,
    definitionHash,
    customUnits,
    startedAt,
    completedAt,
    signal.aborted,
    [...results.values()],
  );
}

async function runSample(
  options: MissionUncertaintyRunOptions,
  definition: MissionUncertaintyDefinition,
  sample: MissionUncertaintySample,
  maxRetries: number,
  signal: AbortSignal,
  applicationTracker: ReturnType<typeof createMissionStudyApplicationTracker>,
  allowBaselineEquivalent: boolean,
): Promise<MissionUncertaintySampleResult> {
  let attempts = 0;
  let lastError: string | null = null;
  let prepared: PreparedMissionExecution | null = null;
  while (attempts <= maxRetries && !signal.aborted) {
    attempts += 1;
    try {
      const candidate = validatePreparedMissionExecution(
        options.prepareInput(options.baseInput, sample),
        {
          missionPlanId: definition.missionPlanId,
          missionDefinitionHash: definition.missionDefinitionHash,
          unitSystemHash: definition.unitSystemHash,
          studyDefinitionHash: hashMissionUncertaintyDefinition(definition, options.customUnits ?? []),
          studyItemId: sample.sampleId,
          baseInput: options.baseInput,
          appliedValues: sample.values,
          customUnits: options.customUnits,
          allowBaselineEquivalent,
        },
      );
      assertUniqueMissionStudyApplication(applicationTracker, candidate);
      assertStablePreparedMissionExecution(prepared, candidate);
      prepared ??= candidate;
      const returned = await options.runner({
        taskId: `${options.resultId}:sample:${sample.sampleIndex}`,
        generationId: options.generationId,
        sessionId: options.sessionId,
        input: candidate.input,
        attempt: attempts,
        timeoutMs: options.timeoutMs,
        signal,
      });
      const execution = validateReturnedMissionExecution(returned, candidate);
      try {
        return sampleResultFromExecution(sample, execution, candidate, attempts, options.collectMetrics);
      } catch (error) {
        throw new MissionStudyTrustError(`Mission uncertainty metric callback returned invalid evidence: ${errorMessage(error)}`);
      }
    } catch (error) {
      if (error instanceof MissionStudyTrustError) throw error;
      lastError = errorMessage(error);
      if (signal.aborted || isAbortError(error)) break;
    }
  }
  return {
    sampleIndex: sample.sampleIndex,
    sampleId: sample.sampleId,
    seedToken: sample.seedToken,
    values: sample.values,
    status: signal.aborted ? "cancelled" : "failed",
    executionId: prepared?.input.executionId ?? `${options.resultId}:execution:${sample.sampleIndex}`,
    preparedScheduleHash: prepared?.preparedScheduleHash ?? null,
    preparedDefinitionHash: prepared?.preparedDefinitionHash ?? null,
    preparedInputHash: prepared?.preparedInputHash ?? null,
    appliedValuesHash: prepared?.appliedValuesHash ?? null,
    preparationProofHash: prepared?.preparationProofHash ?? null,
    semanticStudyInputHash: prepared?.semanticStudyInputHash ?? null,
    executionResultHash: null,
    replayHash: null,
    metrics: [],
    error: signal.aborted ? "Mission uncertainty run was cancelled." : lastError,
    attempts: Math.max(1, attempts),
  };
}

function sampleResultFromExecution(
  sample: MissionUncertaintySample,
  execution: MissionExecutionResult,
  prepared: PreparedMissionExecution,
  attempts: number,
  collectMetrics?: (result: MissionExecutionResult) => readonly MissionUncertaintyMetric[],
): MissionUncertaintySampleResult {
  const status = uncertaintyStatus(execution);
  const metrics = collectMetrics?.(execution) ?? defaultMetrics(execution);
  return {
    sampleIndex: sample.sampleIndex,
    sampleId: sample.sampleId,
    seedToken: sample.seedToken,
    values: sample.values,
    status,
    executionId: execution.id,
    preparedScheduleHash: prepared.preparedScheduleHash,
    preparedDefinitionHash: prepared.preparedDefinitionHash,
    preparedInputHash: prepared.preparedInputHash,
    appliedValuesHash: prepared.appliedValuesHash,
    preparationProofHash: prepared.preparationProofHash,
    semanticStudyInputHash: prepared.semanticStudyInputHash,
    executionResultHash: execution.resultHash,
    replayHash: execution.replayHash,
    metrics: metrics.map((metric) => ({ ...metric })),
    error: execution.error,
    attempts,
  };
}

function uncertaintyStatus(execution: MissionExecutionResult): MissionUncertaintySampleStatus {
  switch (execution.status) {
    case "completed": return "completed";
    case "infeasible": return "infeasible";
    case "numerical-failure": return "numerical-failure";
    case "cancelled": return "cancelled";
    default: return "failed";
  }
}

function defaultMetrics(execution: MissionExecutionResult): MissionUncertaintyMetric[] {
  return [
    metric("final-time", "time", "simulation.time-unit", execution.snapshot.time, "exact-discrete-state"),
    metric("energy-drift", "dimensionless", "unit.dimensionless.one",
      execution.snapshot.metrics.energyDrift, driftReliability(execution)),
    metric("momentum-drift", "dimensionless", "unit.dimensionless.one",
      execution.snapshot.metrics.momentumDrift, driftReliability(execution)),
    metric("angular-momentum-drift", "dimensionless", "unit.dimensionless.one",
      execution.snapshot.metrics.angularMomentumDrift, driftReliability(execution)),
  ];
}

function driftReliability(execution: MissionExecutionResult): MissionUncertaintyMetric["reliability"] {
  return execution.snapshot.metrics.conservationExpected
    ? "numerical-estimate"
    : "outside-reliable-conditions";
}

function metric(
  name: string,
  dimension: MissionUncertaintyMetric["dimension"],
  unitId: string,
  value: number,
  reliability: MissionUncertaintyMetric["reliability"],
): MissionUncertaintyMetric {
  return { metric: name, dimension, unitId, value: Number.isFinite(value) ? value : null, reliability };
}

function buildResult(
  id: string,
  definition: MissionUncertaintyDefinition,
  definitionHash: string,
  customUnits: readonly UnitDefinition[],
  startedAt: string,
  completedAt: string | null,
  cancelled: boolean,
  samples: readonly MissionUncertaintySampleResult[],
): MissionUncertaintyResult {
  const withoutHash = {
    schemaVersion: MISSION_UNCERTAINTY_RESULT_SCHEMA_VERSION,
    id,
    definitionId: definition.id,
    definitionHash,
    missionPlanId: definition.missionPlanId,
    missionDefinitionHash: definition.missionDefinitionHash,
    unitSystemHash: definition.unitSystemHash,
    customUnitsHash: hashMissionStudyCustomUnits(customUnits),
    startedAt,
    completedAt,
    cancelled,
    samples: orderMissionUncertaintySampleResults(samples),
    hashVersion: MISSION_UNCERTAINTY_RESULT_HASH_VERSION,
  } as const;
  const result: MissionUncertaintyResult = {
    ...withoutHash,
    resultHash: hashMissionUncertaintyResult(withoutHash),
  };
  const validation = validateMissionUncertaintyResult(result);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

async function publishPartial(
  options: Pick<MissionUncertaintyRunOptions, "onPartial">,
  result: MissionUncertaintyResult,
): Promise<void> {
  await options.onPartial?.(result);
}

function assertRunOptions(
  options: MissionUncertaintyRunOptions,
  definition: MissionUncertaintyDefinition,
): void {
  if (!Number.isSafeInteger(options.workerCount) || options.workerCount < 1 ||
      options.workerCount > MAX_UNCERTAINTY_RUN_WORKERS) {
    throw new Error(`Mission uncertainty Worker count must be in [1, ${MAX_UNCERTAINTY_RUN_WORKERS}].`);
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 3_600_000) {
    throw new Error("Mission uncertainty task timeout must be a safe integer in [1, 3600000].");
  }
  const maxRetries = options.maxRetries ?? 0;
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_UNCERTAINTY_RUN_RETRIES) {
    throw new Error(`Mission uncertainty retries must be in [0, ${MAX_UNCERTAINTY_RUN_RETRIES}].`);
  }
  if (options.baseInput.missionPlanId !== definition.missionPlanId ||
      options.baseInput.missionDefinitionHash !== definition.missionDefinitionHash ||
      options.baseInput.unitSystemHash !== definition.unitSystemHash) {
    throw new Error("Mission uncertainty baseline does not match the definition provenance hashes.");
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "Mission uncertainty sample failed.")).slice(0, 2_000);
}
