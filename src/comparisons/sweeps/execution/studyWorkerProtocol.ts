import type { SweepRunnerOutput } from "../parameterSweep";
import type { StudyDefinition, StudySample } from "../model/studyDefinition";
import type { ExperimentDocument } from "../../../experiments/model/experimentDocument";
import { runStudyCoreSample } from "./studyCoreRunner";
import type { StudyTaskContext } from "./studyExecutor";

export const STUDY_WORKER_PROTOCOL_VERSION = 1 as const;

interface StudyWorkerEnvelope {
  protocolVersion: typeof STUDY_WORKER_PROTOCOL_VERSION;
  requestId: string;
  taskId: string;
  generationId: string;
  sessionId: string;
}

export interface StudyWorkerRunRequest extends StudyWorkerEnvelope {
  type: "run-sample";
  definition: StudyDefinition;
  sample: StudySample;
  experiment: ExperimentDocument;
  attempt: number;
}

export interface StudyWorkerCancelRequest extends StudyWorkerEnvelope {
  type: "cancel";
}

export interface StudyWorkerResetRequest extends StudyWorkerEnvelope {
  type: "reset";
}

export type StudyWorkerRequest =
  | StudyWorkerRunRequest
  | StudyWorkerCancelRequest
  | StudyWorkerResetRequest;

export type StudyWorkerResponse =
  | (StudyWorkerEnvelope & { type: "completed"; output: SweepRunnerOutput })
  | (StudyWorkerEnvelope & { type: "cancelled" })
  | (StudyWorkerEnvelope & { type: "reset-complete" })
  | (StudyWorkerEnvelope & { type: "error"; message: string });

export class StudyWorkerRuntime {
  private active = new Map<string, AbortController>();

  public async handle(
    request: StudyWorkerRequest,
    emit: (response: StudyWorkerResponse) => void
  ): Promise<void> {
    const envelope = responseEnvelope(request);
    if (request.type === "cancel") {
      this.active.get(request.taskId)?.abort("cancelled");
      emit({ ...envelope, type: "cancelled" });
      return;
    }
    if (request.type === "reset") {
      for (const controller of this.active.values()) controller.abort("reset");
      this.active.clear();
      emit({ ...envelope, type: "reset-complete" });
      return;
    }
    const controller = new AbortController();
    this.active.set(request.taskId, controller);
    try {
      const context: StudyTaskContext = {
        definition: request.definition,
        sample: request.sample,
        experiment: request.experiment,
        attempt: request.attempt,
        generationId: request.generationId,
        sessionId: request.sessionId,
        signal: controller.signal
      };
      const output = await runStudyCoreSample(context);
      if (controller.signal.aborted) {
        emit({ ...envelope, type: "cancelled" });
      } else {
        emit({ ...envelope, type: "completed", output });
      }
    } catch (error) {
      emit({
        ...envelope,
        type: controller.signal.aborted ? "cancelled" : "error",
        ...(controller.signal.aborted
          ? {}
          : { message: error instanceof Error ? error.message : String(error) })
      } as StudyWorkerResponse);
    } finally {
      this.active.delete(request.taskId);
    }
  }
}

function responseEnvelope(request: StudyWorkerRequest): StudyWorkerEnvelope {
  return {
    protocolVersion: STUDY_WORKER_PROTOCOL_VERSION,
    requestId: request.requestId,
    taskId: request.taskId,
    generationId: request.generationId,
    sessionId: request.sessionId
  };
}
