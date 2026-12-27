import type { SimulationDefinition, SimulationSnapshot } from "../../simulation/core";
import {
  replayTimeline,
  verifyTimelineCheckpoint,
  type TimelineReplayProgress,
  type TimelineReplayResult,
  type TimelineReplayTarget,
  type TimelineReplayVerification
} from "./timelineReplay";
import type { TimelineCheckpoint, TimelineDocument } from "./timelineDocument";

export const REPLAY_WORKER_PROTOCOL_VERSION = 1 as const;

interface ReplayWorkerEnvelope {
  protocolVersion: typeof REPLAY_WORKER_PROTOCOL_VERSION;
  requestId: string;
  generationId: string;
  sessionId: string;
}

export interface ReplayWorkerInitializeRequest extends ReplayWorkerEnvelope {
  type: "initialize";
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
  document: TimelineDocument;
}

export interface ReplayWorkerReplayRequest extends ReplayWorkerEnvelope {
  type: "replay-to-target";
  operationId: string;
  target: TimelineReplayTarget;
}

export interface ReplayWorkerVerifyRequest extends ReplayWorkerEnvelope {
  type: "verify-checkpoint";
  operationId: string;
  checkpoint: TimelineCheckpoint;
  expectedSnapshot?: SimulationSnapshot;
}

export interface ReplayWorkerCancelRequest extends ReplayWorkerEnvelope {
  type: "cancel";
  operationId: string;
}

export interface ReplayWorkerResetRequest extends ReplayWorkerEnvelope {
  type: "reset";
}

export type ReplayWorkerRequest =
  | ReplayWorkerInitializeRequest
  | ReplayWorkerReplayRequest
  | ReplayWorkerVerifyRequest
  | ReplayWorkerCancelRequest
  | ReplayWorkerResetRequest;

export type ReplayWorkerResponse =
  | (ReplayWorkerEnvelope & { type: "initialized" })
  | (ReplayWorkerEnvelope & { type: "progress"; operationId: string; progress: TimelineReplayProgress })
  | (ReplayWorkerEnvelope & { type: "replayed"; operationId: string; result: TimelineReplayResult })
  | (ReplayWorkerEnvelope & { type: "verified"; operationId: string; verification: TimelineReplayVerification })
  | (ReplayWorkerEnvelope & { type: "cancelled"; operationId: string })
  | (ReplayWorkerEnvelope & { type: "reset-complete" })
  | (ReplayWorkerEnvelope & { type: "error"; operationId?: string; message: string });

interface ReplayWorkerBaseline {
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
  document: TimelineDocument;
}

export class ReplayWorkerRuntime {
  private baseline: ReplayWorkerBaseline | null = null;
  private cancelledOperations = new Set<string>();

  public handle(
    request: ReplayWorkerRequest,
    emit: (response: ReplayWorkerResponse) => void
  ): void {
    const envelope = responseEnvelope(request);
    try {
      switch (request.type) {
        case "initialize":
          this.baseline = clonePlain({
            definition: request.definition,
            snapshot: request.snapshot,
            document: request.document
          });
          this.cancelledOperations.clear();
          emit({ ...envelope, type: "initialized" });
          return;
        case "reset":
          this.baseline = null;
          this.cancelledOperations.clear();
          emit({ ...envelope, type: "reset-complete" });
          return;
        case "cancel":
          this.cancelledOperations.add(request.operationId);
          emit({ ...envelope, type: "cancelled", operationId: request.operationId });
          return;
        case "replay-to-target": {
          const baseline = this.requireBaseline();
          const result = replayTimeline(
            baseline.definition,
            baseline.snapshot,
            baseline.document,
            request.target,
            {
              signal: cancellationSignal(this.cancelledOperations, request.operationId),
              onProgress: (progress) => emit({
                ...envelope,
                type: "progress",
                operationId: request.operationId,
                progress
              })
            }
          );
          emit({ ...envelope, type: "replayed", operationId: request.operationId, result });
          return;
        }
        case "verify-checkpoint": {
          const baseline = this.requireBaseline();
          const verification = verifyTimelineCheckpoint(
            baseline.definition,
            baseline.snapshot,
            baseline.document,
            request.checkpoint,
            request.expectedSnapshot,
            { signal: cancellationSignal(this.cancelledOperations, request.operationId) }
          );
          emit({ ...envelope, type: "verified", operationId: request.operationId, verification });
          return;
        }
      }
    } catch (error) {
      emit({
        ...envelope,
        type: "error",
        ...(request.type === "replay-to-target" || request.type === "verify-checkpoint"
          ? { operationId: request.operationId }
          : {}),
        message: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private requireBaseline(): ReplayWorkerBaseline {
    if (!this.baseline) throw new Error("Replay Worker must be initialized before replay.");
    return this.baseline;
  }
}

function responseEnvelope(request: ReplayWorkerRequest): ReplayWorkerEnvelope {
  return {
    protocolVersion: REPLAY_WORKER_PROTOCOL_VERSION,
    requestId: request.requestId,
    generationId: request.generationId,
    sessionId: request.sessionId
  };
}

function cancellationSignal(cancelled: Set<string>, operationId: string): AbortSignal {
  return {
    get aborted() { return cancelled.has(operationId); },
    reason: undefined,
    onabort: null,
    throwIfAborted() {
      if (cancelled.has(operationId)) throw new DOMException("Replay cancelled.", "AbortError");
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true; }
  } as AbortSignal;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
