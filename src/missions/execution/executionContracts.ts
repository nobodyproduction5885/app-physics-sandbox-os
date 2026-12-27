import type {
  SimulationCommand,
  SimulationDefinition,
  SimulationEvent,
  SimulationSnapshot,
} from "../../simulation/core";
import {
  advanceSimulationMicrosteps,
  applySimulationCommand,
  validateSimulationDefinition,
  validateSimulationSnapshot,
} from "../../simulation/core";
import { parseSimulationCommand } from "../../experiments/timeline/timelineDocument";
import { hashCanonical } from "../../simulation/replay";
import { hashTimelineReplay } from "../../experiments/timeline/timelineReplay";

export const MISSION_EXECUTION_INPUT_SCHEMA_VERSION = 1 as const;
export const MISSION_EXECUTION_RESULT_SCHEMA_VERSION = 1 as const;
export const MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION = 1 as const;
export const MISSION_EXECUTION_HASH_VERSION = "mission-control.execution-result/1" as const;
export const MISSION_CHECKPOINT_HASH_VERSION = "mission-control.checkpoint/1" as const;

export const MAX_MISSION_EXECUTION_COMMANDS = 10_000;
export const MAX_MISSION_EXECUTION_EVENTS = 5_000;
export const MAX_MISSION_EXECUTION_MICROSTEPS = 10_000_000;
export const MAX_MISSION_LEDGER_ENTRIES = 10_000;
export const MAX_MISSION_EVIDENCE_ENTRIES = 512;
export const MAX_MISSION_CONSTRAINT_RESULTS = 64;
export const MISSION_EXECUTION_CHUNK_MICROSTEPS = 256;

export interface ScheduledMissionCommand {
  readonly nodeId: string;
  readonly coreStep: number;
  readonly simulationTime: number;
  readonly sequence: number;
  readonly command: SimulationCommand;
}

export interface MissionPredictionEvidence {
  readonly id: string;
  readonly metric: string;
  readonly unitId: string;
  readonly frameId: string;
  readonly bodyIds: readonly string[];
  readonly value: number | null;
  readonly reliability:
    | "exact-discrete-state"
    | "numerical-estimate"
    | "analytical-estimate"
    | "outside-reliable-conditions"
    | "unavailable";
}

export interface MissionConstraintDefinition {
  readonly id: string;
  readonly metric: string;
  readonly unitId: string;
  readonly operator: "less-than" | "less-than-or-equal" | "greater-than" | "greater-than-or-equal";
  readonly threshold: number;
}

export interface MissionExecutionInput {
  readonly schemaVersion: typeof MISSION_EXECUTION_INPUT_SCHEMA_VERSION;
  readonly executionId: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly sourceHash: string;
  readonly unitSystemHash: string;
  readonly compilerVersion: string;
  readonly scheduleHash: string;
  readonly initialDefinition: SimulationDefinition;
  readonly initialSnapshot: SimulationSnapshot;
  readonly initialLogicalStep: number;
  readonly targetCoreStep: number;
  readonly commands: readonly ScheduledMissionCommand[];
  readonly predictions: readonly MissionPredictionEvidence[];
  readonly constraints: readonly MissionConstraintDefinition[];
}

export interface MissionLedgerEntry {
  readonly id: string;
  readonly nodeId: string;
  readonly commandId: string;
  readonly coreStep: number;
  readonly simulationTime: number;
  readonly phase: "instantaneous" | "burn-start" | "burn-stop" | "mission";
}

export interface MissionExecutedMeasurement {
  readonly metric: string;
  readonly unitId: string;
  readonly frameId: string;
  readonly bodyIds: readonly string[];
  readonly value: number | null;
  readonly reliability: MissionPredictionEvidence["reliability"];
}

export interface MissionEvidenceComparison {
  readonly predictionId: string;
  readonly predictionReliability: MissionPredictionEvidence["reliability"];
  readonly executionReliability: MissionExecutedMeasurement["reliability"];
  readonly metric: string;
  readonly unitId: string;
  readonly frameId: string;
  readonly bodyIds: readonly string[];
  readonly predictedValue: number | null;
  readonly executedValue: number | null;
  readonly signedError: number | null;
  readonly absoluteError: number | null;
  readonly relativeError: number | null;
  readonly status: "available" | "unavailable" | "outside-reliable-conditions";
  readonly explanation: string;
}

export interface MissionConstraintResult {
  readonly constraintId: string;
  readonly measurementReliability: MissionExecutedMeasurement["reliability"];
  readonly metric: string;
  readonly unitId: string;
  readonly actualValue: number | null;
  readonly threshold: number;
  readonly satisfied: boolean | null;
  readonly status: "available" | "unavailable" | "outside-reliable-conditions";
}

export type MissionExecutionStatus =
  | "completed"
  | "cancelled"
  | "failed"
  | "infeasible"
  | "numerical-failure";

export interface MissionExecutionCheckpoint {
  readonly schemaVersion: typeof MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly sourceHash: string;
  readonly unitSystemHash: string;
  readonly compilerVersion: string;
  readonly scheduleHash: string;
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly logicalStep: number;
  readonly nextCommandIndex: number;
  readonly appliedCommandIds: readonly string[];
  readonly appliedNodeIds: readonly string[];
  readonly events: readonly SimulationEvent[];
  readonly ledger: readonly MissionLedgerEntry[];
  readonly hashVersion: typeof MISSION_CHECKPOINT_HASH_VERSION;
  readonly hash: string;
}

export interface MissionExecutionResult {
  readonly schemaVersion: typeof MISSION_EXECUTION_RESULT_SCHEMA_VERSION;
  readonly id: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly sourceHash: string;
  readonly unitSystemHash: string;
  readonly compilerVersion: string;
  readonly scheduleHash: string;
  readonly status: MissionExecutionStatus;
  readonly startedAt: string;
  readonly completedAt: string | null;
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly logicalStep: number;
  readonly appliedCommandIds: readonly string[];
  readonly appliedNodeIds: readonly string[];
  readonly events: readonly SimulationEvent[];
  readonly ledger: readonly MissionLedgerEntry[];
  readonly evidence: readonly MissionEvidenceComparison[];
  readonly constraints: readonly MissionConstraintResult[];
  readonly checkpoint: MissionExecutionCheckpoint | null;
  readonly error: string | null;
  readonly replayHash: string;
  readonly hashVersion: typeof MISSION_EXECUTION_HASH_VERSION;
  readonly resultHash: string;
}

export interface MissionExecutionProgress {
  readonly executionId: string;
  readonly coreStep: number;
  readonly targetCoreStep: number;
  readonly appliedCommands: number;
  readonly checkpoint: MissionExecutionCheckpoint;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateMissionExecutionInput(value: unknown): ValidationResult<MissionExecutionInput> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "executionId", "missionPlanId", "missionDefinitionHash", "sourceHash",
    "unitSystemHash", "compilerVersion", "scheduleHash", "initialDefinition", "initialSnapshot",
    "initialLogicalStep", "targetCoreStep", "commands", "predictions", "constraints",
  ])) return failure("Mission execution input has invalid keys.");
  if (value.schemaVersion !== MISSION_EXECUTION_INPUT_SCHEMA_VERSION ||
      !isIdentifier(value.executionId) || !isIdentifier(value.missionPlanId) ||
      !isHash(value.missionDefinitionHash) || !isHash(value.sourceHash) ||
      !isHash(value.unitSystemHash) || !isVersion(value.compilerVersion) || !isHash(value.scheduleHash)) {
    return failure("Mission execution identity or version metadata is invalid.");
  }
  if (validateSimulationDefinition(value.initialDefinition).length > 0 ||
      validateSimulationSnapshot(value.initialSnapshot, value.initialDefinition).length > 0) {
    return failure("Mission execution baseline simulation is invalid.");
  }
  const targetCoreStep = value.targetCoreStep;
  if (!safeIntegerBetween(value.initialLogicalStep, 0, Number.MAX_SAFE_INTEGER) ||
      !safeIntegerBetween(targetCoreStep, 0, MAX_MISSION_EXECUTION_MICROSTEPS) ||
      targetCoreStep < (value.initialSnapshot as SimulationSnapshot).step) {
    return failure("Mission execution step bounds are invalid.");
  }
  if (!Array.isArray(value.commands) || value.commands.length > MAX_MISSION_EXECUTION_COMMANDS) {
    return failure("Mission command schedule is invalid.");
  }
  const parsedCommands: ScheduledMissionCommand[] = [];
  for (const candidate of value.commands) {
    const parsed = parseScheduledMissionCommand(candidate);
    if (!parsed.ok) return parsed;
    parsedCommands.push(parsed.value);
  }
  const ordered = orderMissionCommands(parsedCommands);
  if (!sameCommandOrder(parsedCommands, ordered)) {
    return failure("Mission commands must be stored in deterministic schedule order.");
  }
  if (new Set(ordered.map((entry) => entry.command.id)).size !== ordered.length) {
    return failure("Mission command IDs must be unique.");
  }
  if (ordered.some((entry) => entry.coreStep < (value.initialSnapshot as SimulationSnapshot).step ||
      entry.coreStep > targetCoreStep)) return failure("Mission command lies outside the execution range.");
  if (value.scheduleHash !== hashMissionSchedule(ordered)) {
    return failure("Mission schedule hash does not match its authoritative parsed commands.");
  }
  if (!Array.isArray(value.predictions) || value.predictions.length > MAX_MISSION_EVIDENCE_ENTRIES ||
      !value.predictions.every(isPrediction)) return failure("Mission predictions are invalid.");
  if (!Array.isArray(value.constraints) || value.constraints.length > MAX_MISSION_CONSTRAINT_RESULTS ||
      !value.constraints.every(isConstraint)) return failure("Mission constraints are invalid.");
  return {
    ok: true,
    value: cloneExecutionInput({ ...value, commands: ordered } as unknown as MissionExecutionInput),
  };
}

export function validateMissionExecutionCheckpoint(
  value: unknown,
  input?: MissionExecutionInput,
): ValidationResult<MissionExecutionCheckpoint> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "missionPlanId", "missionDefinitionHash", "sourceHash", "unitSystemHash",
    "compilerVersion", "scheduleHash", "definition", "snapshot", "logicalStep", "nextCommandIndex",
    "appliedCommandIds", "appliedNodeIds", "events", "ledger", "hashVersion", "hash",
  ])) return failure("Mission checkpoint has invalid keys.");
  if (value.schemaVersion !== MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION ||
      !isIdentifier(value.missionPlanId) || !isHash(value.missionDefinitionHash) ||
      !isHash(value.sourceHash) || !isHash(value.unitSystemHash) || !isVersion(value.compilerVersion) ||
      !isHash(value.scheduleHash) || value.hashVersion !== MISSION_CHECKPOINT_HASH_VERSION || !isHash(value.hash)) {
    return failure("Mission checkpoint metadata is invalid.");
  }
  if (validateSimulationDefinition(value.definition).length > 0 ||
      validateSimulationSnapshot(value.snapshot, value.definition).length > 0) {
    return failure("Mission checkpoint simulation state is invalid.");
  }
  if (!safeIntegerBetween(value.logicalStep, 0, Number.MAX_SAFE_INTEGER) ||
      !safeIntegerBetween(value.nextCommandIndex, 0, MAX_MISSION_EXECUTION_COMMANDS) ||
      !isUniqueIdentifierArray(value.appliedCommandIds, MAX_MISSION_EXECUTION_COMMANDS) ||
      !isUniqueIdentifierArray(value.appliedNodeIds, MAX_MISSION_EXECUTION_COMMANDS) ||
      !Array.isArray(value.events) || value.events.length > MAX_MISSION_EXECUTION_EVENTS ||
      !value.events.every(isSimulationEvent) || !Array.isArray(value.ledger) ||
      value.ledger.length > MAX_MISSION_LEDGER_ENTRIES || !value.ledger.every(isLedgerEntry)) {
    return failure("Mission checkpoint retained evidence is invalid.");
  }
  if ((value.appliedCommandIds as readonly string[]).length !== value.nextCommandIndex) {
    return failure("Mission checkpoint command cursor does not match its applied-command prefix.");
  }
  const checkpoint = cloneCheckpoint(value as unknown as MissionExecutionCheckpoint);
  if (checkpoint.hash !== hashMissionCheckpoint(checkpoint)) {
    return failure("Mission checkpoint hash does not match its contents.");
  }
  if (input) {
    const validatedInput = validateMissionExecutionInput(input);
    if (!validatedInput.ok || !checkpointMatchesInput(checkpoint, validatedInput.value)) {
      return failure("Mission checkpoint does not match the current execution definition.");
    }
    const replayError = verifyRetainedMissionState(checkpoint, validatedInput.value);
    if (replayError !== null) return failure(`Mission checkpoint replay verification failed: ${replayError}`);
  }
  return { ok: true, value: checkpoint };
}

export function validateMissionExecutionResult(
  value: unknown,
  input?: MissionExecutionInput,
): ValidationResult<MissionExecutionResult> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "missionPlanId", "missionDefinitionHash", "sourceHash", "unitSystemHash",
    "compilerVersion", "scheduleHash", "status", "startedAt", "completedAt", "definition", "snapshot",
    "logicalStep", "appliedCommandIds", "appliedNodeIds", "events", "ledger", "evidence", "constraints",
    "checkpoint", "error", "replayHash", "hashVersion", "resultHash",
  ])) return failure("Mission execution result has invalid keys.");
  if (value.schemaVersion !== MISSION_EXECUTION_RESULT_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isIdentifier(value.missionPlanId) || !isHash(value.missionDefinitionHash) || !isHash(value.sourceHash) ||
      !isHash(value.unitSystemHash) || !isVersion(value.compilerVersion) || !isHash(value.scheduleHash) ||
      !isExecutionStatus(value.status) || !isIsoDate(value.startedAt) ||
      (value.completedAt !== null && !isIsoDate(value.completedAt)) ||
      (value.error !== null && !isText(value.error, 2_000)) || !isHash(value.replayHash) ||
      value.hashVersion !== MISSION_EXECUTION_HASH_VERSION || !isHash(value.resultHash)) {
    return failure("Mission execution result metadata is invalid.");
  }
  if (validateSimulationDefinition(value.definition).length > 0 ||
      validateSimulationSnapshot(value.snapshot, value.definition).length > 0 ||
      !safeIntegerBetween(value.logicalStep, 0, Number.MAX_SAFE_INTEGER) ||
      !isUniqueIdentifierArray(value.appliedCommandIds, MAX_MISSION_EXECUTION_COMMANDS) ||
      !isUniqueIdentifierArray(value.appliedNodeIds, MAX_MISSION_EXECUTION_COMMANDS) ||
      !Array.isArray(value.events) || value.events.length > MAX_MISSION_EXECUTION_EVENTS ||
      !value.events.every(isSimulationEvent) || !Array.isArray(value.ledger) ||
      value.ledger.length > MAX_MISSION_LEDGER_ENTRIES || !value.ledger.every(isLedgerEntry) ||
      !Array.isArray(value.evidence) || value.evidence.length > MAX_MISSION_EVIDENCE_ENTRIES ||
      !value.evidence.every(isEvidenceComparison) || !Array.isArray(value.constraints) ||
      value.constraints.length > MAX_MISSION_CONSTRAINT_RESULTS || !value.constraints.every(isConstraintResult)) {
    return failure("Mission execution result scientific evidence is invalid.");
  }
  if (value.checkpoint !== null) {
    const checkpoint = validateMissionExecutionCheckpoint(value.checkpoint);
    if (!checkpoint.ok) return failure(`Mission execution result checkpoint is invalid: ${checkpoint.error}`);
    if (!checkpointMatchesResult(checkpoint.value, value as unknown as MissionExecutionResult)) {
      return failure("Mission execution result checkpoint does not match its enclosing result authority or state.");
    }
  }
  const result = cloneExecutionResult(value as unknown as MissionExecutionResult);
  if (result.replayHash !== hashTimelineReplay(result.definition, result.snapshot)) {
    return failure("Mission execution replay hash does not match its retained definition and snapshot.");
  }
  if (result.status === "completed") {
    if (result.completedAt === null || result.error !== null || result.checkpoint !== null) {
      return failure("Completed mission execution result has contradictory terminal metadata.");
    }
  } else if (result.checkpoint === null) {
    return failure("Incomplete mission execution result must retain its resumable checkpoint.");
  }
  if (result.resultHash !== hashMissionExecutionResult(result)) {
    return failure("Mission execution result hash does not match its contents.");
  }
  if (input) {
    const validatedInput = validateMissionExecutionInput(input);
    if (!validatedInput.ok || !executionResultMatchesInput(result, validatedInput.value)) {
      return failure("Mission execution result does not match its requested execution definition.");
    }
    const replayError = verifyRetainedMissionState({
      definition: result.definition,
      snapshot: result.snapshot,
      logicalStep: result.logicalStep,
      nextCommandIndex: result.appliedCommandIds.length,
      appliedCommandIds: result.appliedCommandIds,
      appliedNodeIds: result.appliedNodeIds,
      events: result.events,
      ledger: result.ledger,
    }, validatedInput.value);
    if (replayError !== null) return failure(`Mission execution result replay verification failed: ${replayError}`);
  }
  return { ok: true, value: result };
}

export function validateMissionExecutionProgress(
  value: unknown,
  input?: MissionExecutionInput,
): ValidationResult<MissionExecutionProgress> {
  if (!isRecord(value) || !hasExactKeys(value, [
    "executionId", "coreStep", "targetCoreStep", "appliedCommands", "checkpoint",
  ]) || !isIdentifier(value.executionId) ||
      !safeIntegerBetween(value.coreStep, 0, MAX_MISSION_EXECUTION_MICROSTEPS) ||
      !safeIntegerBetween(value.targetCoreStep, 0, MAX_MISSION_EXECUTION_MICROSTEPS) ||
      !safeIntegerBetween(value.appliedCommands, 0, MAX_MISSION_EXECUTION_COMMANDS)) {
    return failure("Mission execution progress envelope is invalid.");
  }
  const checkpoint = validateMissionExecutionCheckpoint(value.checkpoint, input);
  if (!checkpoint.ok) return failure(`Mission execution progress checkpoint is invalid: ${checkpoint.error}`);
  if (checkpoint.value.snapshot.step !== value.coreStep ||
      checkpoint.value.appliedCommandIds.length !== value.appliedCommands || value.coreStep > value.targetCoreStep) {
    return failure("Mission execution progress contradicts its checkpoint.");
  }
  if (input && (value.executionId !== input.executionId || value.targetCoreStep !== input.targetCoreStep)) {
    return failure("Mission execution progress does not match its requested execution.");
  }
  return {
    ok: true,
    value: {
      executionId: value.executionId,
      coreStep: value.coreStep,
      targetCoreStep: value.targetCoreStep,
      appliedCommands: value.appliedCommands,
      checkpoint: checkpoint.value,
    },
  };
}

export function orderMissionCommands(commands: readonly ScheduledMissionCommand[]): ScheduledMissionCommand[] {
  return [...commands].map(cloneScheduledCommand).sort((left, right) =>
    left.coreStep - right.coreStep || left.sequence - right.sequence || left.command.id.localeCompare(right.command.id));
}

export function hashMissionSchedule(commands: readonly ScheduledMissionCommand[]): string {
  return hashCanonical({
    version: "mission-control.schedule/1",
    commands: orderMissionCommands(commands),
  });
}

export function hashMissionCheckpoint(checkpoint: Omit<MissionExecutionCheckpoint, "hash"> & { readonly hash?: string }): string {
  return hashCanonical({
    version: MISSION_CHECKPOINT_HASH_VERSION,
    schemaVersion: checkpoint.schemaVersion,
    missionPlanId: checkpoint.missionPlanId,
    missionDefinitionHash: checkpoint.missionDefinitionHash,
    sourceHash: checkpoint.sourceHash,
    unitSystemHash: checkpoint.unitSystemHash,
    compilerVersion: checkpoint.compilerVersion,
    scheduleHash: checkpoint.scheduleHash,
    definition: checkpoint.definition,
    snapshot: checkpoint.snapshot,
    logicalStep: checkpoint.logicalStep,
    nextCommandIndex: checkpoint.nextCommandIndex,
    appliedCommandIds: checkpoint.appliedCommandIds,
    appliedNodeIds: checkpoint.appliedNodeIds,
    events: checkpoint.events,
    ledger: checkpoint.ledger,
    hashVersion: checkpoint.hashVersion,
  });
}

export function hashMissionExecutionResult(result: Omit<MissionExecutionResult, "resultHash"> & { readonly resultHash?: string }): string {
  return hashCanonical({
    version: MISSION_EXECUTION_HASH_VERSION,
    schemaVersion: result.schemaVersion,
    id: result.id,
    missionPlanId: result.missionPlanId,
    missionDefinitionHash: result.missionDefinitionHash,
    sourceHash: result.sourceHash,
    unitSystemHash: result.unitSystemHash,
    compilerVersion: result.compilerVersion,
    scheduleHash: result.scheduleHash,
    status: result.status,
    startedAt: result.startedAt,
    completedAt: result.completedAt,
    definition: result.definition,
    snapshot: result.snapshot,
    logicalStep: result.logicalStep,
    appliedCommandIds: result.appliedCommandIds,
    appliedNodeIds: result.appliedNodeIds,
    events: result.events,
    ledger: result.ledger,
    evidence: result.evidence,
    constraints: result.constraints,
    checkpoint: result.checkpoint,
    error: result.error,
    replayHash: result.replayHash,
    hashVersion: result.hashVersion,
  });
}

function checkpointMatchesResult(
  checkpoint: MissionExecutionCheckpoint,
  result: MissionExecutionResult,
): boolean {
  return checkpoint.missionPlanId === result.missionPlanId &&
    checkpoint.missionDefinitionHash === result.missionDefinitionHash &&
    checkpoint.sourceHash === result.sourceHash &&
    checkpoint.unitSystemHash === result.unitSystemHash &&
    checkpoint.compilerVersion === result.compilerVersion &&
    checkpoint.scheduleHash === result.scheduleHash &&
    sameCanonical(checkpoint.definition, result.definition, "enclosed-definition") &&
    sameCanonical(checkpoint.snapshot, result.snapshot, "enclosed-snapshot") &&
    checkpoint.logicalStep === result.logicalStep &&
    sameStringArray(checkpoint.appliedCommandIds, result.appliedCommandIds) &&
    sameStringArray(checkpoint.appliedNodeIds, result.appliedNodeIds) &&
    sameCanonical(checkpoint.events, result.events, "enclosed-events") &&
    sameCanonical(checkpoint.ledger, result.ledger, "enclosed-ledger");
}

export function cloneExecutionInput(input: MissionExecutionInput): MissionExecutionInput {
  return structuredCloneSafe(input);
}

export function cloneCheckpoint(checkpoint: MissionExecutionCheckpoint): MissionExecutionCheckpoint {
  return structuredCloneSafe(checkpoint);
}

export function cloneExecutionResult(result: MissionExecutionResult): MissionExecutionResult {
  return structuredCloneSafe(result);
}

function checkpointMatchesInput(checkpoint: MissionExecutionCheckpoint, input: MissionExecutionInput): boolean {
  return checkpoint.missionPlanId === input.missionPlanId &&
    checkpoint.missionDefinitionHash === input.missionDefinitionHash &&
    checkpoint.sourceHash === input.sourceHash && checkpoint.unitSystemHash === input.unitSystemHash &&
    checkpoint.compilerVersion === input.compilerVersion && checkpoint.scheduleHash === input.scheduleHash &&
    checkpoint.nextCommandIndex <= input.commands.length && checkpoint.snapshot.step <= input.targetCoreStep;
}

function executionResultMatchesInput(result: MissionExecutionResult, input: MissionExecutionInput): boolean {
  if (result.id !== input.executionId || result.missionPlanId !== input.missionPlanId ||
      result.missionDefinitionHash !== input.missionDefinitionHash || result.sourceHash !== input.sourceHash ||
      result.unitSystemHash !== input.unitSystemHash || result.compilerVersion !== input.compilerVersion ||
      result.scheduleHash !== input.scheduleHash || result.snapshot.step > input.targetCoreStep) return false;
  if (result.status === "completed") {
    return result.completedAt !== null && result.error === null && result.checkpoint === null &&
      result.snapshot.step === input.targetCoreStep && result.appliedCommandIds.length === input.commands.length;
  }
  return result.checkpoint !== null;
}

interface RetainedMissionState {
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly logicalStep: number;
  readonly nextCommandIndex: number;
  readonly appliedCommandIds: readonly string[];
  readonly appliedNodeIds: readonly string[];
  readonly events: readonly SimulationEvent[];
  readonly ledger: readonly MissionLedgerEntry[];
}

function verifyRetainedMissionState(state: RetainedMissionState, input: MissionExecutionInput): string | null {
  if (state.snapshot.step < input.initialSnapshot.step || state.snapshot.step > input.targetCoreStep ||
      state.nextCommandIndex > input.commands.length) return "cursor lies outside the requested baseline and target.";
  let definition = structuredCloneSafe(input.initialDefinition);
  let snapshot = structuredCloneSafe(input.initialSnapshot);
  let logicalStep = input.initialLogicalStep;
  let nextCommandIndex = 0;
  const commandIds: string[] = [];
  const nodeIds: string[] = [];
  const events: SimulationEvent[] = [];
  const eventIds = new Set<string>();
  const ledger: MissionLedgerEntry[] = [];

  const appendEvents = (incoming: readonly SimulationEvent[]): string | null => {
    for (const event of incoming) {
      if (eventIds.has(event.id)) return `event '${event.id}' is duplicated.`;
      eventIds.add(event.id);
      events.push(structuredCloneSafe(event));
    }
    if (events.length > MAX_MISSION_EXECUTION_EVENTS) {
      events.splice(0, events.length - MAX_MISSION_EXECUTION_EVENTS);
      eventIds.clear();
      for (const event of events) eventIds.add(event.id);
    }
    return null;
  };
  const applyPrefixAtCursor = (): string | null => {
    while (nextCommandIndex < state.nextCommandIndex &&
           input.commands[nextCommandIndex]?.coreStep === snapshot.step) {
      const scheduled = input.commands[nextCommandIndex];
      const tolerance = Math.max(1e-12, Math.abs(scheduled.simulationTime) * Number.EPSILON * 32);
      if (Math.abs(scheduled.simulationTime - snapshot.time) > tolerance) {
        return `command '${scheduled.command.id}' time does not match the replay cursor.`;
      }
      const applied = applySimulationCommand(definition, snapshot, scheduled.command);
      definition = applied.definition;
      snapshot = applied.snapshot;
      const eventError = appendEvents(applied.events);
      if (eventError) return eventError;
      commandIds.push(scheduled.command.id);
      if (!nodeIds.includes(scheduled.nodeId)) nodeIds.push(scheduled.nodeId);
      ledger.push({
        id: `mission-ledger:${scheduled.command.id}`,
        nodeId: scheduled.nodeId,
        commandId: scheduled.command.id,
        coreStep: snapshot.step,
        simulationTime: snapshot.time,
        phase: phaseForScheduledCommand(scheduled),
      });
      nextCommandIndex += 1;
    }
    return null;
  };

  try {
    while (snapshot.step < state.snapshot.step) {
      const commandError = applyPrefixAtCursor();
      if (commandError) return commandError;
      const next = input.commands[nextCommandIndex];
      if (next && next.coreStep <= snapshot.step) return "applied-command prefix ends before a command behind the replay cursor.";
      const before = snapshot.step;
      const advanced = advanceSimulationMicrosteps(snapshot, definition, 1);
      if (advanced.snapshot.step <= before) return "core did not advance during deterministic checkpoint replay.";
      snapshot = advanced.snapshot;
      const eventError = appendEvents(advanced.events);
      if (eventError) return eventError;
      if (snapshot.step % definition.runtime.substeps === 0) logicalStep += 1;
    }
    const commandError = applyPrefixAtCursor();
    if (commandError) return commandError;
  } catch (error) {
    return error instanceof Error ? error.message : "deterministic checkpoint replay failed.";
  }
  if (nextCommandIndex !== state.nextCommandIndex) return "command cursor cannot be reached at the retained core step.";
  const next = input.commands[nextCommandIndex];
  const appliedAtCursor = nextCommandIndex > 0 && input.commands[nextCommandIndex - 1].coreStep === snapshot.step;
  if (next && (next.coreStep < snapshot.step || (appliedAtCursor && next.coreStep === snapshot.step))) {
    return "command cursor contains a partial same-step schedule group.";
  }
  if (logicalStep !== state.logicalStep) return "logical step does not match deterministic replay.";
  if (!sameStringArray(commandIds, state.appliedCommandIds) || !sameStringArray(nodeIds, state.appliedNodeIds)) {
    return "applied command or node IDs do not match the exact schedule prefix.";
  }
  if (!sameCanonical(definition, state.definition, "definition") ||
      !sameCanonical(snapshot, state.snapshot, "snapshot") ||
      !sameCanonical(events, state.events, "events") || !sameCanonical(ledger, state.ledger, "ledger")) {
    return "definition, snapshot, events, or ledger do not match deterministic baseline replay.";
  }
  return null;
}

function phaseForScheduledCommand(command: ScheduledMissionCommand): MissionLedgerEntry["phase"] {
  switch (command.command.type) {
    case "apply-propulsive-impulse": return "instantaneous";
    case "start-finite-burn": return "burn-start";
    case "stop-finite-burn": return "burn-stop";
    default: return "mission";
  }
}

function sameCanonical(left: unknown, right: unknown, kind: string): boolean {
  return hashCanonical({ version: `mission-control.checkpoint-${kind}/1`, value: left }) ===
    hashCanonical({ version: `mission-control.checkpoint-${kind}/1`, value: right });
}

function sameStringArray(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function cloneScheduledCommand(entry: ScheduledMissionCommand): ScheduledMissionCommand {
  return structuredCloneSafe(entry);
}

function sameCommandOrder(left: readonly ScheduledMissionCommand[], right: readonly ScheduledMissionCommand[]): boolean {
  return left.every((entry, index) => entry.command.id === right[index]?.command.id &&
    entry.coreStep === right[index]?.coreStep && entry.sequence === right[index]?.sequence);
}

function parseScheduledMissionCommand(value: unknown): ValidationResult<ScheduledMissionCommand> {
  if (!isRecord(value) || !hasExactKeys(value, ["nodeId", "coreStep", "simulationTime", "sequence", "command"]) ||
      !isIdentifier(value.nodeId) || !safeIntegerBetween(value.coreStep, 0, MAX_MISSION_EXECUTION_MICROSTEPS) ||
      !finiteBetween(value.simulationTime, 0, 1e15) || !safeIntegerBetween(value.sequence, 0, Number.MAX_SAFE_INTEGER)) {
    return failure("Mission scheduled command envelope is invalid.");
  }
  const command = parseSimulationCommand(value.command);
  if (!command.ok) return failure(command.error);
  return {
    ok: true,
    value: {
      nodeId: value.nodeId,
      coreStep: value.coreStep,
      simulationTime: value.simulationTime,
      sequence: value.sequence,
      command: command.value,
    },
  };
}

function isPrediction(value: unknown): value is MissionPredictionEvidence {
  return isRecord(value) && hasExactKeys(value, ["id", "metric", "unitId", "frameId", "bodyIds", "value", "reliability"]) &&
    isIdentifier(value.id) && isIdentifier(value.metric) && isIdentifier(value.unitId) && isIdentifier(value.frameId) &&
    isUniqueIdentifierArray(value.bodyIds, 16) && (value.value === null || isFiniteNumber(value.value)) &&
    isReliability(value.reliability);
}

function isConstraint(value: unknown): value is MissionConstraintDefinition {
  return isRecord(value) && hasExactKeys(value, ["id", "metric", "unitId", "operator", "threshold"]) &&
    isIdentifier(value.id) && isIdentifier(value.metric) && isIdentifier(value.unitId) && isFiniteNumber(value.threshold) &&
    ["less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal"].includes(String(value.operator));
}

function isSimulationEvent(value: unknown): value is SimulationEvent {
  return isRecord(value) && hasExactKeys(value, [
    "id", "type", "simulationTime", "involvedBodyIds", "measurements", "explanation", "source",
  ]) && isIdentifier(value.id) && isSimulationEventType(value.type) &&
    finiteBetween(value.simulationTime, 0, 1e15) &&
    isUniqueIdentifierArray(value.involvedBodyIds, 64) && isRecord(value.measurements) &&
    Object.keys(value.measurements).length <= 128 &&
    Object.entries(value.measurements).every(([key, entry]) => isIdentifier(key) && isFiniteNumber(entry)) &&
    isText(value.explanation, 2_000) &&
    ["orbital-lab.events/1", "orbital-lab.commands/1"].includes(String(value.source));
}

function isSimulationEventType(value: unknown): boolean {
  return [
    "collision", "merge", "closest-approach", "periapsis", "apoapsis", "escape", "capture",
    "body-creation", "body-deletion", "impulse", "finite-burn-start", "finite-burn-complete",
    "finite-burn-exhausted", "finite-burn-cancelled", "finite-burn-terminated", "challenge-success",
    "challenge-failure", "simulation-instability", "numerical-tolerance-violation",
  ].includes(String(value));
}

function isLedgerEntry(value: unknown): value is MissionLedgerEntry {
  return isRecord(value) && hasExactKeys(value, ["id", "nodeId", "commandId", "coreStep", "simulationTime", "phase"]) &&
    isIdentifier(value.id) && isIdentifier(value.nodeId) && isIdentifier(value.commandId) &&
    safeIntegerBetween(value.coreStep, 0, MAX_MISSION_EXECUTION_MICROSTEPS) && finiteBetween(value.simulationTime, 0, 1e15) &&
    ["instantaneous", "burn-start", "burn-stop", "mission"].includes(String(value.phase));
}

function isEvidenceComparison(value: unknown): value is MissionEvidenceComparison {
  if (!isRecord(value)) return false;
  if (!(hasExactKeys(value, [
    "predictionId", "predictionReliability", "executionReliability", "metric", "unitId", "frameId", "bodyIds", "predictedValue", "executedValue",
    "signedError", "absoluteError", "relativeError", "status", "explanation",
  ]) && isIdentifier(value.predictionId) && isIdentifier(value.metric) && isIdentifier(value.unitId) &&
    isIdentifier(value.frameId) && isUniqueIdentifierArray(value.bodyIds, 16) &&
    [value.predictedValue, value.executedValue, value.signedError, value.absoluteError, value.relativeError]
      .every((entry) => entry === null || isFiniteNumber(entry)) &&
    isReliability(value.predictionReliability) && isReliability(value.executionReliability) &&
    ["available", "unavailable", "outside-reliable-conditions"].includes(String(value.status)) &&
    isText(value.explanation, 2_000))) return false;

  const comparison = value as unknown as MissionEvidenceComparison;
  const noDerivedErrors = comparison.signedError === null && comparison.absoluteError === null && comparison.relativeError === null;
  if (comparison.status === "available") {
    if (comparison.predictedValue === null || comparison.executedValue === null || comparison.signedError === null || comparison.absoluteError === null ||
        ["unavailable", "outside-reliable-conditions"].includes(comparison.predictionReliability) ||
        !["exact-discrete-state", "numerical-estimate"].includes(comparison.executionReliability)) return false;
    const expectedSigned = comparison.executedValue - comparison.predictedValue;
    const expectedRelative = comparison.predictedValue === 0 ? null : Math.abs(expectedSigned / comparison.predictedValue);
    return comparison.signedError === expectedSigned && comparison.absoluteError === Math.abs(expectedSigned) &&
      comparison.relativeError === expectedRelative;
  }
  if (!noDerivedErrors) return false;
  if (comparison.status === "outside-reliable-conditions") {
    return comparison.predictionReliability === "outside-reliable-conditions" ||
      comparison.executionReliability === "outside-reliable-conditions";
  }
  const comparablePrediction = !["unavailable", "outside-reliable-conditions"].includes(comparison.predictionReliability);
  const comparableExecution = ["exact-discrete-state", "numerical-estimate"].includes(comparison.executionReliability);
  return comparison.predictedValue === null || comparison.executedValue === null || !comparablePrediction || !comparableExecution;
}

function isConstraintResult(value: unknown): value is MissionConstraintResult {
  if (!isRecord(value)) return false;
  if (!(hasExactKeys(value, [
    "constraintId", "measurementReliability", "metric", "unitId", "actualValue", "threshold", "satisfied", "status",
  ]) && isIdentifier(value.constraintId) && isIdentifier(value.metric) && isIdentifier(value.unitId) &&
    (value.actualValue === null || isFiniteNumber(value.actualValue)) && isFiniteNumber(value.threshold) &&
    (value.satisfied === null || typeof value.satisfied === "boolean") &&
    isReliability(value.measurementReliability) &&
    ["available", "unavailable", "outside-reliable-conditions"].includes(String(value.status)))) return false;
  const result = value as unknown as MissionConstraintResult;
  if (result.status === "available") {
    return result.actualValue !== null && typeof result.satisfied === "boolean" &&
      !["unavailable", "outside-reliable-conditions"].includes(result.measurementReliability);
  }
  if (result.satisfied !== null) return false;
  if (result.status === "outside-reliable-conditions") {
    return result.actualValue !== null && result.measurementReliability === "outside-reliable-conditions";
  }
  return result.actualValue === null || result.measurementReliability === "unavailable";
}

function isReliability(value: unknown): value is MissionPredictionEvidence["reliability"] {
  return ["exact-discrete-state", "numerical-estimate", "analytical-estimate", "outside-reliable-conditions", "unavailable"]
    .includes(String(value));
}

function isExecutionStatus(value: unknown): value is MissionExecutionStatus {
  return ["completed", "cancelled", "failed", "infeasible", "numerical-failure"].includes(String(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value).sort();
  return keys.length === expected.length && keys.every((key, index) => key === [...expected].sort()[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160;
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return isFiniteNumber(value) && value >= minimum && value <= maximum;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isUniqueIdentifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(isIdentifier) && new Set(value).size === value.length;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function structuredCloneSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function failure<T>(error: string): ValidationResult<T> {
  return { ok: false, error };
}
