import { executeMission } from "./missionExecutor";
import type {
  MissionExecutionCheckpoint,
  MissionExecutionInput,
  MissionExecutionProgress,
  MissionExecutionResult,
} from "./executionContracts";
import {
  validateMissionExecutionCheckpoint,
  validateMissionExecutionInput,
  validateMissionExecutionProgress,
  validateMissionExecutionResult,
  type ValidationResult,
} from "./executionContracts";

export const MISSION_WORKER_PROTOCOL_VERSION = 1 as const;

interface MissionWorkerEnvelope {
  readonly protocolVersion: typeof MISSION_WORKER_PROTOCOL_VERSION;
  readonly requestId: string;
  readonly taskId: string;
  readonly executionId: string;
  readonly generationId: string;
  readonly sessionId: string;
}

export interface MissionWorkerRunRequest extends MissionWorkerEnvelope {
  readonly type: "run";
  readonly input: MissionExecutionInput;
  readonly resume?: MissionExecutionCheckpoint;
  readonly attempt: number;
}

export interface MissionWorkerCancelRequest extends MissionWorkerEnvelope {
  readonly type: "cancel";
}

export interface MissionWorkerResetRequest extends MissionWorkerEnvelope {
  readonly type: "reset";
}

export type MissionWorkerRequest = MissionWorkerRunRequest | MissionWorkerCancelRequest | MissionWorkerResetRequest;

export type MissionWorkerResponse =
  | (MissionWorkerEnvelope & { readonly type: "progress"; readonly progress: MissionExecutionProgress })
  | (MissionWorkerEnvelope & { readonly type: "completed"; readonly result: MissionExecutionResult })
  | (MissionWorkerEnvelope & { readonly type: "cancelled"; readonly checkpoint: MissionExecutionCheckpoint | null })
  | (MissionWorkerEnvelope & { readonly type: "reset-complete" })
  | (MissionWorkerEnvelope & { readonly type: "error"; readonly message: string });

export function validateMissionWorkerRequest(value: unknown): ValidationResult<MissionWorkerRequest> {
  const envelope = validateEnvelope(value);
  if (!envelope.ok || !isRecord(value) || typeof value.type !== "string") {
    return invalidRequest(envelope.ok ? "Mission Worker request type is invalid." : envelope.error);
  }
  if (value.type === "cancel" || value.type === "reset") {
    if (!hasExactKeys(value, [...ENVELOPE_KEYS, "type"])) {
      return invalidRequest(`Mission Worker ${value.type} request contains missing or unknown fields.`);
    }
    return { ok: true, value: { ...envelope.value, type: value.type } };
  }
  if (value.type !== "run" ||
      (!hasExactKeys(value, [...ENVELOPE_KEYS, "type", "input", "attempt"]) &&
       !hasExactKeys(value, [...ENVELOPE_KEYS, "type", "input", "resume", "attempt"])) ||
      !safeInteger(value.attempt, 0, 1_000)) {
    return invalidRequest("Mission Worker run request contains missing, unknown, or invalid fields.");
  }
  const input = validateMissionExecutionInput(value.input);
  if (!input.ok || input.value.executionId !== envelope.value.executionId) {
    return invalidRequest(input.ok ? "Mission Worker request execution id contradicts its input." : input.error);
  }
  let resume: MissionExecutionCheckpoint | undefined;
  if (Object.prototype.hasOwnProperty.call(value, "resume")) {
    const checkpoint = validateMissionExecutionCheckpoint(value.resume, input.value);
    if (!checkpoint.ok) return invalidRequest(checkpoint.error);
    resume = checkpoint.value;
  }
  return {
    ok: true,
    value: {
      ...envelope.value,
      type: "run",
      input: input.value,
      ...(resume ? { resume } : {}),
      attempt: value.attempt,
    },
  };
}

export function validateMissionWorkerResponse(value: unknown): ValidationResult<MissionWorkerResponse> {
  const envelope = validateEnvelope(value);
  if (!envelope.ok || !isRecord(value) || typeof value.type !== "string") {
    return invalidRequest(envelope.ok ? "Mission Worker response type is invalid." : envelope.error);
  }
  if (value.type === "reset-complete" && hasExactKeys(value, [...ENVELOPE_KEYS, "type"])) {
    return { ok: true, value: { ...envelope.value, type: "reset-complete" } };
  }
  if (value.type === "error" && hasExactKeys(value, [...ENVELOPE_KEYS, "type", "message"]) &&
      boundedText(value.message, 2_000, false)) {
    return { ok: true, value: { ...envelope.value, type: "error", message: value.message } };
  }
  if (value.type === "progress" && hasExactKeys(value, [...ENVELOPE_KEYS, "type", "progress"])) {
    const progress = validateMissionExecutionProgress(value.progress);
    if (!progress.ok || progress.value.executionId !== envelope.value.executionId) {
      return invalidRequest(progress.ok ? "Mission Worker progress execution id contradicts its envelope." : progress.error);
    }
    return { ok: true, value: { ...envelope.value, type: "progress", progress: progress.value } };
  }
  if (value.type === "completed" && hasExactKeys(value, [...ENVELOPE_KEYS, "type", "result"])) {
    const result = validateMissionExecutionResult(value.result);
    if (!result.ok || result.value.id !== envelope.value.executionId) {
      return invalidRequest(result.ok ? "Mission Worker result execution id contradicts its envelope." : result.error);
    }
    return { ok: true, value: { ...envelope.value, type: "completed", result: result.value } };
  }
  if (value.type === "cancelled" && hasExactKeys(value, [...ENVELOPE_KEYS, "type", "checkpoint"])) {
    if (value.checkpoint === null) return { ok: true, value: { ...envelope.value, type: "cancelled", checkpoint: null } };
    const checkpoint = validateMissionExecutionCheckpoint(value.checkpoint);
    if (!checkpoint.ok) return invalidRequest(checkpoint.error);
    return { ok: true, value: { ...envelope.value, type: "cancelled", checkpoint: checkpoint.value } };
  }
  return invalidRequest("Mission Worker response contains an unsupported type, missing fields, or unknown fields.");
}

export class MissionWorkerRuntime {
  private readonly active = new Map<string, { controller: AbortController; checkpoint: MissionExecutionCheckpoint | null }>();

  public async handle(requestValue: unknown, emit: (response: MissionWorkerResponse) => void): Promise<void> {
    const validation = validateMissionWorkerRequest(requestValue);
    if (!validation.ok) {
      emit({ ...fallbackEnvelope(requestValue), type: "error", message: validation.error.slice(0, 2_000) });
      return;
    }
    const request = validation.value;
    const envelope = responseEnvelope(request);
    if (request.type === "cancel") {
      const active = this.active.get(request.taskId);
      active?.controller.abort("cancelled");
      emit({ ...envelope, type: "cancelled", checkpoint: active?.checkpoint ?? null });
      return;
    }
    if (request.type === "reset") {
      for (const active of this.active.values()) active.controller.abort("reset");
      this.active.clear();
      emit({ ...envelope, type: "reset-complete" });
      return;
    }
    const controller = new AbortController();
    const state = { controller, checkpoint: request.resume ?? null };
    this.active.set(request.taskId, state);
    try {
      const result = await executeMission(request.input, {
        signal: controller.signal,
        resume: request.resume,
        onProgress: (progress) => {
          state.checkpoint = progress.checkpoint;
          emit({ ...envelope, type: "progress", progress });
        },
      });
      if (controller.signal.aborted || result.status === "cancelled") {
        emit({ ...envelope, type: "cancelled", checkpoint: result.checkpoint ?? state.checkpoint });
      } else {
        emit({ ...envelope, type: "completed", result });
      }
    } catch (error) {
      emit({
        ...envelope,
        type: controller.signal.aborted ? "cancelled" : "error",
        ...(controller.signal.aborted ? { checkpoint: state.checkpoint } : { message: errorMessage(error) }),
      } as MissionWorkerResponse);
    } finally {
      this.active.delete(request.taskId);
    }
  }
}

const ENVELOPE_KEYS = [
  "protocolVersion", "requestId", "taskId", "executionId", "generationId", "sessionId",
] as const;

function validateEnvelope(value: unknown): ValidationResult<MissionWorkerEnvelope> {
  if (!isRecord(value) || value.protocolVersion !== MISSION_WORKER_PROTOCOL_VERSION ||
      !identifier(value.requestId) || !identifier(value.taskId) || !identifier(value.executionId) ||
      !identifier(value.generationId) || !identifier(value.sessionId)) {
    return invalidRequest("Mission Worker protocol version or envelope identity is invalid.");
  }
  return {
    ok: true,
    value: {
      protocolVersion: MISSION_WORKER_PROTOCOL_VERSION,
      requestId: value.requestId,
      taskId: value.taskId,
      executionId: value.executionId,
      generationId: value.generationId,
      sessionId: value.sessionId,
    },
  };
}

function fallbackEnvelope(value: unknown): MissionWorkerEnvelope {
  const record = isRecord(value) ? value : {};
  return {
    protocolVersion: MISSION_WORKER_PROTOCOL_VERSION,
    requestId: identifier(record.requestId) ? record.requestId : "mission-worker:invalid-request",
    taskId: identifier(record.taskId) ? record.taskId : "mission-task:invalid",
    executionId: identifier(record.executionId) ? record.executionId : "mission-execution:invalid",
    generationId: identifier(record.generationId) ? record.generationId : "mission-generation:invalid",
    sessionId: identifier(record.sessionId) ? record.sessionId : "mission-session:invalid",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/u.test(value);
}

function safeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function boundedText(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function invalidRequest<T>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

function responseEnvelope(request: MissionWorkerRequest): MissionWorkerEnvelope {
  return {
    protocolVersion: MISSION_WORKER_PROTOCOL_VERSION,
    requestId: request.requestId,
    taskId: request.taskId,
    executionId: request.executionId,
    generationId: request.generationId,
    sessionId: request.sessionId,
  };
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error ?? "Mission Worker failed.")).slice(0, 2_000);
}
