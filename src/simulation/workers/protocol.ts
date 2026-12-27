import {
  advanceSimulation,
  applySimulationCommand,
  createSimulationSnapshot,
} from "../core/simulation";
import type {
  SimulationCommand,
  SimulationDefinition,
  SimulationEvent,
  SimulationSnapshot,
} from "../core/contracts";
import {
  assertValidSimulationDefinition,
  SimulationValidationError,
  validateSimulationSnapshot,
} from "../core/validation";

export const MAX_WORKER_LOGICAL_STEPS_PER_REQUEST = 512;

export type WorkerRequest =
  | {
      readonly requestId: string;
      readonly type: "initialize";
      readonly definition: SimulationDefinition;
      readonly snapshot?: SimulationSnapshot;
    }
  | {
      readonly requestId: string;
      readonly type: "advance";
      readonly operationId: string;
      readonly logicalSteps: number;
    }
  | {
      readonly requestId: string;
      readonly type: "command";
      readonly command: SimulationCommand;
    }
  | {
      readonly requestId: string;
      readonly type: "reset";
      readonly definition: SimulationDefinition;
      readonly snapshot?: SimulationSnapshot;
    }
  | {
      readonly requestId: string;
      readonly type: "cancel";
      readonly operationId: string;
    };

export type WorkerResponse =
  | {
      readonly requestId: string;
      readonly type: "initialized" | "reset";
      readonly definition: SimulationDefinition;
      readonly snapshot: SimulationSnapshot;
    }
  | {
      readonly requestId: string;
      readonly type: "advanced";
      readonly operationId: string;
      readonly snapshot: SimulationSnapshot;
      readonly events: readonly SimulationEvent[];
    }
  | {
      readonly requestId: string;
      readonly type: "command-applied";
      readonly definition: SimulationDefinition;
      readonly snapshot: SimulationSnapshot;
      readonly events: readonly SimulationEvent[];
    }
  | {
      readonly requestId: string;
      readonly type: "cancelled";
      readonly operationId: string;
    }
  | {
      readonly requestId: string;
      readonly type: "error";
      readonly code: "not-initialized" | "invalid-request" | "simulation-failure";
      readonly message: string;
    };

function errorResponse(
  requestId: string,
  code: Extract<WorkerResponse, { type: "error" }>["code"],
  error: unknown,
): WorkerResponse {
  return {
    requestId,
    type: "error",
    code,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Host-independent worker state machine. Browser message handlers can bind it
 * directly; tests can exercise identical behavior without a DOM Worker.
 */
export class SimulationWorkerRuntime {
  private definition: SimulationDefinition | undefined;
  private snapshot: SimulationSnapshot | undefined;
  private readonly cancelledOperationIds = new Set<string>();

  public handle(request: WorkerRequest): WorkerResponse {
    try {
      switch (request.type) {
        case "initialize":
          // An initialize request starts a new operation boundary. A prior
          // cancellation must not suppress the next initialized run, even if
          // the caller deliberately reuses an operation identifier.
          this.cancelledOperationIds.clear();
          return this.initialize(request, "initialized");
        case "reset":
          this.cancelledOperationIds.clear();
          return this.initialize(request, "reset");
        case "cancel":
          this.cancelledOperationIds.add(request.operationId);
          return { requestId: request.requestId, type: "cancelled", operationId: request.operationId };
        case "command":
          return this.command(request);
        case "advance":
          return this.advance(request);
        default: {
          const exhaustive: never = request;
          return errorResponse("unknown", "invalid-request", exhaustive);
        }
      }
    } catch (error) {
      return errorResponse(request.requestId, "simulation-failure", error);
    }
  }

  public isCancelled(operationId: string): boolean {
    return this.cancelledOperationIds.has(operationId);
  }

  private initialize(
    request: Extract<WorkerRequest, { type: "initialize" | "reset" }>,
    type: "initialized" | "reset",
  ): WorkerResponse {
    assertValidSimulationDefinition(request.definition);
    const candidateSnapshot = request.snapshot ?? createSimulationSnapshot(request.definition);
    const snapshotIssues = validateSimulationSnapshot(candidateSnapshot, request.definition);
    if (snapshotIssues.length > 0) throw new SimulationValidationError(snapshotIssues);
    this.definition = request.definition;
    this.snapshot = candidateSnapshot;
    return {
      requestId: request.requestId,
      type,
      definition: this.definition,
      snapshot: this.snapshot,
    };
  }

  private command(request: Extract<WorkerRequest, { type: "command" }>): WorkerResponse {
    if (!this.definition || !this.snapshot) {
      return errorResponse(request.requestId, "not-initialized", "Initialize the worker before sending commands.");
    }
    const result = applySimulationCommand(this.definition, this.snapshot, request.command);
    this.definition = result.definition;
    this.snapshot = result.snapshot;
    return {
      requestId: request.requestId,
      type: "command-applied",
      definition: this.definition,
      snapshot: this.snapshot,
      events: result.events,
    };
  }

  private advance(request: Extract<WorkerRequest, { type: "advance" }>): WorkerResponse {
    if (!this.definition || !this.snapshot) {
      return errorResponse(request.requestId, "not-initialized", "Initialize the worker before advancing.");
    }
    if (
      !Number.isInteger(request.logicalSteps) ||
      request.logicalSteps < 0 ||
      request.logicalSteps > MAX_WORKER_LOGICAL_STEPS_PER_REQUEST
    ) {
      return errorResponse(
        request.requestId,
        "invalid-request",
        `logicalSteps must be an integer from 0 to ${MAX_WORKER_LOGICAL_STEPS_PER_REQUEST}.`,
      );
    }
    // Consume the cancellation when it is observed so the operation ID cannot
    // leak into a later request if a caller reuses it.
    if (this.cancelledOperationIds.delete(request.operationId)) {
      return { requestId: request.requestId, type: "cancelled", operationId: request.operationId };
    }
    const result = advanceSimulation(this.snapshot, this.definition, request.logicalSteps);
    this.snapshot = result.snapshot;
    return {
      requestId: request.requestId,
      type: "advanced",
      operationId: request.operationId,
      snapshot: this.snapshot,
      events: result.events,
    };
  }
}

export type WorkerPostMessage = (response: WorkerResponse) => void;

/** Returns a browser-worker-compatible message callback without using the DOM. */
export function createWorkerMessageHandler(
  postMessage: WorkerPostMessage,
  runtime = new SimulationWorkerRuntime(),
): (event: Pick<MessageEvent<WorkerRequest>, "data">) => void {
  return (event) => postMessage(runtime.handle(event.data));
}
