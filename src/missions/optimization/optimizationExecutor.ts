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
  MAX_OPTIMIZATION_WORKERS,
  enumerateMissionOptimizationCandidates,
  hashMissionOptimizationDefinition,
  validateMissionOptimizationDefinition,
  type MissionOptimizationCandidate,
  type MissionOptimizationDefinition,
} from "./optimizationDefinition";
import {
  MISSION_OPTIMIZATION_RESULT_HASH_VERSION,
  MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION,
  createMissionOptimizationResumePlan,
  hashMissionOptimizationResult,
  identifyParetoCandidates,
  orderMissionOptimizationCandidateResults,
  validateMissionOptimizationResult,
  type MissionOptimizationCandidateResult,
  type MissionOptimizationCandidateStatus,
  type MissionOptimizationConstraintValue,
  type MissionOptimizationObjectiveValue,
  type MissionOptimizationResult,
  type OptimizationMetricReliability,
} from "./optimizationResult";

export const MAX_OPTIMIZATION_RUN_RETRIES = 3;

export interface MissionOptimizationObservedMetric {
  readonly metric: string;
  readonly dimension: MissionOptimizationObjectiveValue["dimension"];
  readonly unitId: string;
  readonly value: number | null;
  readonly reliability: OptimizationMetricReliability;
}

export interface MissionOptimizationRunOptions {
  readonly resultId: string;
  readonly generationId: string;
  readonly sessionId: string;
  readonly definition: MissionOptimizationDefinition;
  readonly customUnits?: readonly UnitDefinition[];
  readonly baseInput: MissionExecutionInput;
  readonly prepareInput: (
    baseInput: MissionExecutionInput,
    candidate: MissionOptimizationCandidate,
  ) => MissionExecutionInput;
  readonly runner: MissionTaskRunner;
  readonly workerCount: number;
  readonly timeoutMs: number;
  readonly maxRetries?: number;
  readonly signal?: AbortSignal;
  readonly resume?: MissionOptimizationResult;
  readonly now?: () => string;
  readonly collectMetrics?: (result: MissionExecutionResult) => readonly MissionOptimizationObservedMetric[];
  readonly onPartial?: (result: MissionOptimizationResult) => void | Promise<void>;
}

export async function runMissionOptimization(
  options: MissionOptimizationRunOptions,
): Promise<MissionOptimizationResult> {
  const customUnits = options.customUnits ?? [];
  const validation = validateMissionOptimizationDefinition(options.definition, customUnits);
  if (!validation.ok) throw new Error(validation.error);
  const definition = validation.value;
  assertRunOptions(options, definition);
  const definitionHash = hashMissionOptimizationDefinition(definition, customUnits);
  const allCandidates = enumerateMissionOptimizationCandidates(definition, customUnits);
  const applicationTracker = createMissionStudyApplicationTracker();
  const allowBaselineEquivalent = new Set(allCandidates.map((candidate) =>
    hashMissionStudyValues(candidate.values, customUnits))).size > 1;
  let retained: MissionOptimizationCandidateResult[] = [];
  let pending = allCandidates;
  if (options.resume) {
    const resume = createMissionOptimizationResumePlan(definition, options.resume, customUnits);
    if (!resume.compatible) throw new Error(resume.reason ?? "Mission optimization resume data is incompatible.");
    retained = [...resume.retained];
    pending = [...resume.pending];
  }
  for (const candidate of retained) {
    if (candidate.appliedValuesHash !== null && candidate.semanticStudyInputHash !== null) {
      assertMissionStudyApplicationHashes(
        applicationTracker,
        candidate.appliedValuesHash,
        candidate.semanticStudyInputHash,
      );
    }
  }
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = options.resume?.startedAt ?? now();
  const results = new Map(retained.map((candidate) => [candidate.candidateIndex, candidate]));
  const linkedAbort = createLinkedMissionAbortController(options.signal);
  const signal = linkedAbort.controller.signal;
  const maxRetries = options.maxRetries ?? 0;
  let nextIndex = 0;

  const runNext = async (): Promise<void> => {
    while (!signal.aborted) {
      const queueIndex = nextIndex;
      nextIndex += 1;
      const candidate = pending[queueIndex];
      if (!candidate) return;
      const candidateResult = await runCandidate(
        options, definition, candidate, maxRetries, signal, applicationTracker, allowBaselineEquivalent,
      );
      results.set(candidate.candidateIndex, candidateResult);
      if (results.size < allCandidates.length) {
        await options.onPartial?.(buildResult(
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
  return buildResult(
    options.resultId,
    definition,
    definitionHash,
    customUnits,
    startedAt,
    signal.aborted ? null : now(),
    signal.aborted,
    [...results.values()],
  );
}

async function runCandidate(
  options: MissionOptimizationRunOptions,
  definition: MissionOptimizationDefinition,
  candidate: MissionOptimizationCandidate,
  maxRetries: number,
  signal: AbortSignal,
  applicationTracker: ReturnType<typeof createMissionStudyApplicationTracker>,
  allowBaselineEquivalent: boolean,
): Promise<MissionOptimizationCandidateResult> {
  let attempts = 0;
  let lastError: string | null = null;
  let prepared: PreparedMissionExecution | null = null;
  while (attempts <= maxRetries && !signal.aborted) {
    attempts += 1;
    try {
      const current = validatePreparedMissionExecution(
        options.prepareInput(options.baseInput, candidate),
        {
          missionPlanId: definition.missionPlanId,
          missionDefinitionHash: definition.missionDefinitionHash,
          unitSystemHash: definition.unitSystemHash,
          studyDefinitionHash: hashMissionOptimizationDefinition(definition, options.customUnits ?? []),
          studyItemId: candidate.candidateId,
          baseInput: options.baseInput,
          appliedValues: candidate.values,
          customUnits: options.customUnits,
          allowBaselineEquivalent,
        },
      );
      assertUniqueMissionStudyApplication(applicationTracker, current);
      assertStablePreparedMissionExecution(prepared, current);
      prepared ??= current;
      const returned = await options.runner({
        taskId: `${options.resultId}:candidate:${candidate.candidateIndex}`,
        generationId: options.generationId,
        sessionId: options.sessionId,
        input: current.input,
        attempt: attempts,
        timeoutMs: options.timeoutMs,
        signal,
      });
      const execution = validateReturnedMissionExecution(returned, current);
      try {
        return candidateFromExecution(definition, candidate, execution, current, attempts, options.collectMetrics);
      } catch (error) {
        throw new MissionStudyTrustError(`Mission optimization metric callback returned invalid evidence: ${errorMessage(error)}`);
      }
    } catch (error) {
      if (error instanceof MissionStudyTrustError) throw error;
      lastError = errorMessage(error);
      if (signal.aborted || isAbortError(error)) break;
    }
  }
  return {
    candidateIndex: candidate.candidateIndex,
    candidateId: candidate.candidateId,
    candidateHash: candidate.candidateHash,
    values: candidate.values,
    status: signal.aborted ? "cancelled" : "failed",
    executionId: prepared?.input.executionId ?? `${options.resultId}:execution:${candidate.candidateIndex}`,
    preparedScheduleHash: prepared?.preparedScheduleHash ?? null,
    preparedDefinitionHash: prepared?.preparedDefinitionHash ?? null,
    preparedInputHash: prepared?.preparedInputHash ?? null,
    appliedValuesHash: prepared?.appliedValuesHash ?? null,
    preparationProofHash: prepared?.preparationProofHash ?? null,
    semanticStudyInputHash: prepared?.semanticStudyInputHash ?? null,
    executionResultHash: null,
    replayHash: null,
    objectives: [],
    constraints: [],
    feasible: null,
    attempts: Math.max(1, attempts),
    error: signal.aborted ? "Mission optimization was cancelled." : lastError,
  };
}

function candidateFromExecution(
  definition: MissionOptimizationDefinition,
  candidate: MissionOptimizationCandidate,
  execution: MissionExecutionResult,
  prepared: PreparedMissionExecution,
  attempts: number,
  collectMetrics?: (result: MissionExecutionResult) => readonly MissionOptimizationObservedMetric[],
): MissionOptimizationCandidateResult {
  const observed = collectMetrics?.(execution) ?? defaultMetrics(execution);
  const objectives = definition.objectives.map((objective): MissionOptimizationObjectiveValue => {
    const match = observed.find((metric) => metric.metric === objective.metric &&
      metric.dimension === objective.dimension && metric.unitId === objective.unitId);
    return {
      objectiveId: objective.id,
      metric: objective.metric,
      dimension: objective.dimension,
      unitId: objective.unitId,
      value: match?.value ?? null,
      reliability: match?.reliability ?? "unavailable",
    };
  });
  const constraints = definition.constraints.map((constraint): MissionOptimizationConstraintValue => {
    const match = observed.find((metric) => metric.metric === constraint.metric &&
      metric.dimension === constraint.dimension && metric.unitId === constraint.unitId);
    const reliable = match && (match.reliability === "exact-discrete-state" ||
      match.reliability === "numerical-estimate") && match.value !== null;
    const satisfied = reliable
      ? constraint.operator === "less-than-or-equal"
        ? match.value! <= constraint.threshold.value
        : match.value! >= constraint.threshold.value
      : null;
    return {
      constraintId: constraint.id,
      metric: constraint.metric,
      dimension: constraint.dimension,
      unitId: constraint.unitId,
      actualValue: match?.value ?? null,
      threshold: constraint.threshold.value,
      satisfied,
      reliability: match?.reliability ?? "unavailable",
    };
  });
  const feasible = constraints.some((constraint) => constraint.satisfied === null)
    ? null
    : constraints.every((constraint) => constraint.satisfied === true);
  const status = optimizationStatus(execution, feasible);
  return {
    candidateIndex: candidate.candidateIndex,
    candidateId: candidate.candidateId,
    candidateHash: candidate.candidateHash,
    values: candidate.values,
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
    objectives,
    constraints,
    feasible,
    attempts,
    error: execution.error,
  };
}

function optimizationStatus(
  execution: MissionExecutionResult,
  feasible: boolean | null,
): MissionOptimizationCandidateStatus {
  if (execution.status === "cancelled") return "cancelled";
  if (execution.status === "numerical-failure") return "numerical-failure";
  if (execution.status === "failed") return "failed";
  if (execution.status === "infeasible" || feasible === false) return "infeasible";
  return "completed";
}

function defaultMetrics(execution: MissionExecutionResult): MissionOptimizationObservedMetric[] {
  const driftReliability: OptimizationMetricReliability = execution.snapshot.metrics.conservationExpected
    ? "numerical-estimate"
    : "outside-reliable-conditions";
  return [
    {
      metric: "final-time",
      dimension: "time",
      unitId: "simulation.time-unit",
      value: execution.snapshot.time,
      reliability: "exact-discrete-state",
    },
    {
      metric: "energy-drift",
      dimension: "dimensionless",
      unitId: "unit.dimensionless.one",
      value: execution.snapshot.metrics.energyDrift,
      reliability: driftReliability,
    },
  ];
}

function buildResult(
  id: string,
  definition: MissionOptimizationDefinition,
  definitionHash: string,
  customUnits: readonly UnitDefinition[],
  startedAt: string,
  completedAt: string | null,
  cancelled: boolean,
  candidates: readonly MissionOptimizationCandidateResult[],
): MissionOptimizationResult {
  const ordered = orderMissionOptimizationCandidateResults(candidates);
  const withoutHash = {
    schemaVersion: MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION,
    id,
    definitionId: definition.id,
    definitionHash,
    missionPlanId: definition.missionPlanId,
    missionDefinitionHash: definition.missionDefinitionHash,
    unitSystemHash: definition.unitSystemHash,
    customUnitsHash: hashMissionStudyCustomUnits(customUnits),
    algorithmVersion: definition.algorithmVersion,
    startedAt,
    completedAt,
    cancelled,
    totalCandidateCount: definition.variables.reduce((count, variable) => count * variable.steps, 1),
    searchCompleteness: completedAt === null ? "bounded-grid-partial" as const : "bounded-grid-exhaustive" as const,
    globalOptimalityClaim: false as const,
    candidates: ordered,
    paretoCandidateIds: identifyParetoCandidates(definition, ordered, customUnits),
    hashVersion: MISSION_OPTIMIZATION_RESULT_HASH_VERSION,
  };
  const result: MissionOptimizationResult = {
    ...withoutHash,
    resultHash: hashMissionOptimizationResult(withoutHash),
  };
  const validation = validateMissionOptimizationResult(result);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function assertRunOptions(
  options: MissionOptimizationRunOptions,
  definition: MissionOptimizationDefinition,
): void {
  if (!Number.isSafeInteger(options.workerCount) || options.workerCount < 1 ||
      options.workerCount > MAX_OPTIMIZATION_WORKERS) {
    throw new Error(`Mission optimization Worker count must be in [1, ${MAX_OPTIMIZATION_WORKERS}].`);
  }
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1 || options.timeoutMs > 3_600_000) {
    throw new Error("Mission optimization timeout must be a safe integer in [1, 3600000].");
  }
  const retries = options.maxRetries ?? 0;
  if (!Number.isSafeInteger(retries) || retries < 0 || retries > MAX_OPTIMIZATION_RUN_RETRIES) {
    throw new Error(`Mission optimization retries must be in [0, ${MAX_OPTIMIZATION_RUN_RETRIES}].`);
  }
  if (options.baseInput.missionPlanId !== definition.missionPlanId ||
      options.baseInput.missionDefinitionHash !== definition.missionDefinitionHash ||
      options.baseInput.unitSystemHash !== definition.unitSystemHash) {
    throw new Error("Mission optimization baseline does not match the definition provenance hashes.");
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "Mission optimization candidate failed.")).slice(0, 2_000);
}
