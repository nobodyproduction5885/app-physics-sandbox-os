import type {
  SimulationDefinition,
  SimulationEvent,
  SimulationSnapshot
} from "../core";
import {
  MAX_WORKER_LOGICAL_STEPS_PER_REQUEST,
  type WorkerRequest,
  type WorkerResponse
} from "./protocol";

/**
 * Live playback intentionally uses small worker batches. The viewport's fixed
 * timestep scheduler already limits a normal animation frame to eight logical
 * steps; retaining that boundary keeps pause/reset cancellation responsive even
 * when a simulation contains many bodies.
 */
export const MAX_INTERACTIVE_WORKER_STEPS = 8;

export interface SimulationWorkerPort {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type SimulationWorkerFactory = () => SimulationWorkerPort | null;

export interface LiveWorkerAdvanceRequest {
  /** Changes whenever the live store's core-backed state is replaced. */
  readonly revision: number;
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly logicalSteps: number;
  /**
   * Applies an accepted worker response and returns the revision it produced.
   * Returning null means the response was stale and must not seed another run.
   */
  readonly onAdvanced: (
    snapshot: SimulationSnapshot,
    events: readonly SimulationEvent[],
    logicalSteps: number,
    revision: number
  ) => number | null;
  /** A protocol/simulation error is not silently re-run on the main thread. */
  readonly onFailure: (message: string, revision: number) => void;
  /**
   * The only synchronous fallback boundary: the platform could not provide a
   * working dedicated Worker (missing API, constructor failure, or load error).
   */
  readonly onUnavailable: (logicalSteps: number, revision: number) => void;
}

interface ActiveRequest {
  readonly request: LiveWorkerAdvanceRequest;
  readonly requestId: string;
  readonly operationId?: string;
  readonly kind: "initialize" | "advance";
  readonly generation: number;
}

/**
 * Serializes live orbital advancement through one dedicated Worker.
 *
 * It deliberately owns no React or Zustand state. The host supplies an opaque
 * revision and is the sole authority that can apply a returned snapshot. This
 * prevents a late worker response from overwriting a paused/reset/edited scene.
 */
export class LiveWorkerTransport {
  private worker: SimulationWorkerPort | null | undefined;
  private active: ActiveRequest | null = null;
  private workerRevision: number | null = null;
  private queuedLogicalSteps = 0;
  private generation = 0;
  private sequence = 0;

  public constructor(
    private readonly createWorker: SimulationWorkerFactory = createBrowserWorker
  ) {}

  /**
   * Starts or queues a deterministic advance. Returns false only when a
   * dedicated Worker is unavailable and the caller should use its explicit
   * synchronous fallback.
   */
  public advance(request: LiveWorkerAdvanceRequest): boolean {
    const logicalSteps = sanitizeLogicalSteps(request.logicalSteps);
    if (logicalSteps === 0) return true;

    const worker = this.ensureWorker();
    if (!worker) return false;

    const normalized = { ...request, logicalSteps };
    if (this.active) {
      if (this.active.request.revision === normalized.revision) {
        this.queuedLogicalSteps += normalized.logicalSteps;
        return true;
      }
      this.cancelActiveOperation();
      this.queuedLogicalSteps = 0;
    }

    const initialRequest = nextBatch(normalized);
    this.queuedLogicalSteps = normalized.logicalSteps - initialRequest.logicalSteps;

    if (this.workerRevision === initialRequest.revision) {
      this.postAdvance(initialRequest);
    } else {
      this.postInitialization(initialRequest);
    }
    return true;
  }

  /**
   * Invalidates queued work and makes any in-flight response stale. A browser
   * worker cannot preempt a message already executing, so the generation guard
   * is the final correctness boundary until it observes the cancellation.
   */
  public cancel(): void {
    this.generation += 1;
    this.queuedLogicalSteps = 0;
    this.workerRevision = null;
    this.cancelActiveOperation();
  }

  /** Test-only cleanup hook for isolated transport instances. */
  public terminate(): void {
    this.cancel();
    this.worker?.terminate();
    this.worker = undefined;
  }

  private ensureWorker(): SimulationWorkerPort | null {
    if (this.worker !== undefined) return this.worker;

    try {
      const worker = this.createWorker();
      if (!worker) {
        this.worker = null;
        return null;
      }
      worker.onmessage = (event) => this.handleMessage(event.data);
      worker.onerror = () => this.handleUnavailableWorker();
      this.worker = worker;
      return worker;
    } catch {
      this.worker = null;
      return null;
    }
  }

  private postInitialization(request: LiveWorkerAdvanceRequest): void {
    const worker = this.worker;
    if (!worker) return;
    const requestId = this.nextId("initialize");
    const active: ActiveRequest = {
      request,
      requestId,
      kind: "initialize",
      generation: this.generation
    };
    this.active = active;
    worker.postMessage({
      requestId,
      type: "initialize",
      definition: request.definition,
      snapshot: request.snapshot
    });
  }

  private postAdvance(request: LiveWorkerAdvanceRequest): void {
    const worker = this.worker;
    if (!worker) return;
    const requestId = this.nextId("advance");
    const operationId = this.nextId("operation");
    const active: ActiveRequest = {
      request,
      requestId,
      operationId,
      kind: "advance",
      generation: this.generation
    };
    this.active = active;
    worker.postMessage({
      requestId,
      type: "advance",
      operationId,
      logicalSteps: request.logicalSteps
    });
  }

  private handleMessage(response: WorkerResponse): void {
    const active = this.active;
    if (!active || active.requestId !== response.requestId) return;
    if (active.generation !== this.generation) return;

    if (response.type === "error") {
      this.active = null;
      this.queuedLogicalSteps = 0;
      active.request.onFailure(response.message, active.request.revision);
      return;
    }

    if (active.kind === "initialize" && response.type === "initialized") {
      this.workerRevision = active.request.revision;
      this.postAdvance(active.request);
      return;
    }

    if (active.kind === "advance" && response.type === "advanced") {
      this.active = null;
      const nextRevision = active.request.onAdvanced(
        response.snapshot,
        response.events,
        active.request.logicalSteps,
        active.request.revision
      );

      if (nextRevision === null || active.generation !== this.generation) {
        this.workerRevision = null;
        this.queuedLogicalSteps = 0;
        return;
      }

      this.workerRevision = nextRevision;
      this.advanceQueuedWork(active.request, response.snapshot, nextRevision);
      return;
    }

    // A cancellation response is normally ignored because `cancel()` clears
    // the active request immediately. Treat an unexpected response as stale.
    this.active = null;
  }

  private advanceQueuedWork(
    previous: LiveWorkerAdvanceRequest,
    snapshot: SimulationSnapshot,
    revision: number
  ): void {
    if (this.queuedLogicalSteps <= 0) return;
    const logicalSteps = Math.min(
      MAX_INTERACTIVE_WORKER_STEPS,
      this.queuedLogicalSteps
    );
    this.queuedLogicalSteps -= logicalSteps;
    this.postAdvance({
      ...previous,
      revision,
      snapshot,
      logicalSteps
    });
  }

  private cancelActiveOperation(): void {
    const active = this.active;
    this.active = null;
    if (!active?.operationId || !this.worker) return;
    this.worker.postMessage({
      requestId: this.nextId("cancel"),
      type: "cancel",
      operationId: active.operationId
    });
  }

  private handleUnavailableWorker(): void {
    const active = this.active;
    const pendingSteps = this.queuedLogicalSteps;
    this.active = null;
    this.queuedLogicalSteps = 0;
    this.workerRevision = null;
    this.worker?.terminate();
    this.worker = null;

    if (!active || active.generation !== this.generation) return;
    active.request.onUnavailable(
      active.request.logicalSteps + pendingSteps,
      active.request.revision
    );
  }

  private nextId(kind: string): string {
    this.sequence += 1;
    return `live-worker:${kind}:${this.sequence}`;
  }
}

/** A shared browser transport for the interactive universe store. */
export const liveWorkerTransport = new LiveWorkerTransport();

function createBrowserWorker(): SimulationWorkerPort | null {
  if (typeof Worker === "undefined") return null;
  return new Worker(new URL("./dedicatedWorker.ts", import.meta.url), {
    type: "module"
  }) as unknown as SimulationWorkerPort;
}

function sanitizeLogicalSteps(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(
    MAX_WORKER_LOGICAL_STEPS_PER_REQUEST,
    Math.max(0, Math.floor(value))
  );
}

function nextBatch(request: LiveWorkerAdvanceRequest): LiveWorkerAdvanceRequest {
  const logicalSteps = Math.min(MAX_INTERACTIVE_WORKER_STEPS, request.logicalSteps);
  return { ...request, logicalSteps };
}
