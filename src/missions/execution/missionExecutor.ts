import { hashTimelineReplay } from "../../experiments/timeline/timelineReplay";
import {
  MISSION_EXECUTION_HASH_VERSION,
  MISSION_EXECUTION_RESULT_SCHEMA_VERSION,
  cloneExecutionResult,
  hashMissionExecutionResult,
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionExecutedMeasurement,
  type MissionExecutionCheckpoint,
  type MissionExecutionInput,
  type MissionExecutionProgress,
  type MissionExecutionResult,
  type MissionExecutionStatus,
} from "./executionContracts";
import { MissionExecutionMachine } from "./missionExecutionMachine";
import {
  compareMissionEvidence,
  defaultMissionMeasurements,
  evaluateMissionConstraints,
} from "./missionEvidence";

export interface MissionExecutorOptions {
  readonly signal?: AbortSignal;
  readonly resume?: MissionExecutionCheckpoint;
  readonly now?: () => string;
  readonly onProgress?: (progress: MissionExecutionProgress) => void;
  readonly yieldControl?: () => Promise<void>;
  readonly collectMeasurements?: (
    checkpoint: MissionExecutionCheckpoint,
  ) => readonly MissionExecutedMeasurement[];
}

export async function executeMission(
  input: MissionExecutionInput,
  options: MissionExecutorOptions = {},
): Promise<MissionExecutionResult> {
  return executeMissionInternal(input, options, true);
}

export function executeMissionSynchronously(
  input: MissionExecutionInput,
  options: Omit<MissionExecutorOptions, "yieldControl"> = {},
): MissionExecutionResult {
  const validation = validateMissionExecutionInput(input);
  if (!validation.ok) throw new Error(validation.error);
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const machine = new MissionExecutionMachine(validation.value, options.resume);
  let status: MissionExecutionStatus = "completed";
  let error: string | null = null;
  try {
    while (machine.currentStatus === "running") {
      if (options.signal?.aborted) {
        status = "cancelled";
        break;
      }
      const chunk = machine.advanceChunk();
      options.onProgress?.(progress(validation.value, chunk.checkpoint));
    }
    if (status !== "cancelled" && machine.currentStatus === "numerical-failure") {
      status = "numerical-failure";
      error = "The deterministic core could not advance to the requested mission cursor.";
    }
  } catch (reason) {
    status = "failed";
    error = errorMessage(reason);
  }
  return buildResult(validation.value, machine.createCheckpoint(), status, startedAt, now(), error, options);
}

async function executeMissionInternal(
  input: MissionExecutionInput,
  options: MissionExecutorOptions,
  cooperative: boolean,
): Promise<MissionExecutionResult> {
  const validation = validateMissionExecutionInput(input);
  if (!validation.ok) throw new Error(validation.error);
  const now = options.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const machine = new MissionExecutionMachine(validation.value, options.resume);
  const yieldControl = options.yieldControl ?? defaultYieldControl;
  let status: MissionExecutionStatus = "completed";
  let error: string | null = null;
  try {
    while (machine.currentStatus === "running") {
      if (options.signal?.aborted) {
        status = "cancelled";
        break;
      }
      const chunk = machine.advanceChunk();
      options.onProgress?.(progress(validation.value, chunk.checkpoint));
      if (cooperative && machine.currentStatus === "running") await yieldControl();
    }
    if (status !== "cancelled" && machine.currentStatus === "numerical-failure") {
      status = "numerical-failure";
      error = "The deterministic core could not advance to the requested mission cursor.";
    }
  } catch (reason) {
    status = "failed";
    error = errorMessage(reason);
  }
  return buildResult(validation.value, machine.createCheckpoint(), status, startedAt, now(), error, options);
}

function buildResult(
  input: MissionExecutionInput,
  checkpoint: MissionExecutionCheckpoint,
  status: MissionExecutionStatus,
  startedAt: string,
  completedAt: string,
  error: string | null,
  options: Pick<MissionExecutorOptions, "collectMeasurements">,
): MissionExecutionResult {
  const measurements = options.collectMeasurements?.(checkpoint) ?? defaultMissionMeasurements(checkpoint.snapshot);
  const evidence = compareMissionEvidence(input.predictions, measurements);
  const constraints = evaluateMissionConstraints(input.constraints, measurements);
  const replayHash = hashTimelineReplay(checkpoint.definition, checkpoint.snapshot);
  const withoutHash = {
    schemaVersion: MISSION_EXECUTION_RESULT_SCHEMA_VERSION,
    id: input.executionId,
    missionPlanId: input.missionPlanId,
    missionDefinitionHash: input.missionDefinitionHash,
    sourceHash: input.sourceHash,
    unitSystemHash: input.unitSystemHash,
    compilerVersion: input.compilerVersion,
    scheduleHash: input.scheduleHash,
    status,
    startedAt,
    completedAt: status === "completed" || status === "failed" || status === "numerical-failure"
      ? completedAt
      : null,
    definition: checkpoint.definition,
    snapshot: checkpoint.snapshot,
    logicalStep: checkpoint.logicalStep,
    appliedCommandIds: checkpoint.appliedCommandIds,
    appliedNodeIds: checkpoint.appliedNodeIds,
    events: checkpoint.events,
    ledger: checkpoint.ledger,
    evidence,
    constraints,
    checkpoint: status === "completed" ? null : checkpoint,
    error,
    replayHash,
    hashVersion: MISSION_EXECUTION_HASH_VERSION,
  } as const;
  const result: MissionExecutionResult = {
    ...withoutHash,
    resultHash: hashMissionExecutionResult(withoutHash),
  };
  const validation = validateMissionExecutionResult(result);
  if (!validation.ok) throw new Error(validation.error);
  return cloneExecutionResult(validation.value);
}

function progress(input: MissionExecutionInput, checkpoint: MissionExecutionCheckpoint): MissionExecutionProgress {
  return {
    executionId: input.executionId,
    coreStep: checkpoint.snapshot.step,
    targetCoreStep: input.targetCoreStep,
    appliedCommands: checkpoint.appliedCommandIds.length,
    checkpoint,
  };
}

function defaultYieldControl(): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, 0));
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "Mission execution failed.")).slice(0, 2_000);
}
