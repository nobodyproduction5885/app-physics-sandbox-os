import type { SimulationDefinition, SimulationSnapshot } from "../../simulation/core";
import type { TimelineCheckpoint, TimelineDocument } from "./timelineDocument";
import type {
  TimelineReplayProgress,
  TimelineReplayResult,
  TimelineReplayTarget,
  TimelineReplayVerification
} from "./timelineReplay";
import {
  REPLAY_WORKER_PROTOCOL_VERSION,
  type ReplayWorkerRequest,
  type ReplayWorkerResponse
} from "./replayWorkerProtocol";
import { resourceDiagnostics } from "../../diagnostics/resourceDiagnostics";

export const DEFAULT_REPLAY_WORKER_TIMEOUT_MS = 60_000;

export interface ReplayWorkerPort {
  postMessage(message: ReplayWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<ReplayWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type ReplayWorkerFactory = () => ReplayWorkerPort | null;

export interface ReplayWorkerInitialization {
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
  document: TimelineDocument;
  sessionId: string;
}

interface PendingRequest<T> {
  requestId: string;
  operationId?: string;
  generation: number;
  timer: ReturnType<typeof globalThis.setTimeout>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
  onProgress?: (progress: TimelineReplayProgress) => void;
}

export class ReplayWorkerCancelledError extends Error {
  public constructor(message = "Timeline replay was cancelled.") {
    super(message);
    this.name = "ReplayWorkerCancelledError";
  }
}

export class TimelineReplayWorkerController {
  private worker: ReplayWorkerPort | null = null;
  private initialization: ReplayWorkerInitialization | null = null;
  private initializedGeneration = -1;
  private pending: PendingRequest<unknown> | null = null;
  private generation = 0;
  private sequence = 0;
  private requestStartedAt: number | null = null;

  public constructor(
    private readonly createWorker: ReplayWorkerFactory = createBrowserReplayWorker,
    private readonly timeoutMs = DEFAULT_REPLAY_WORKER_TIMEOUT_MS
  ) {}

  public initialize(input: ReplayWorkerInitialization): Promise<void> {
    this.initialization = clonePlain(input);
    this.hardStop(new ReplayWorkerCancelledError("Replay session was replaced."));
    return this.ensureInitialized();
  }

  public async replay(
    target: TimelineReplayTarget,
    onProgress?: (progress: TimelineReplayProgress) => void
  ): Promise<TimelineReplayResult> {
    await this.ensureInitialized();
    const operationId = this.nextId("operation");
    return this.request<TimelineReplayResult>({
      type: "replay-to-target",
      operationId,
      target,
      ...this.envelope("replay")
    }, operationId, onProgress);
  }

  public async verify(
    checkpoint: TimelineCheckpoint,
    expectedSnapshot?: SimulationSnapshot
  ): Promise<TimelineReplayVerification> {
    await this.ensureInitialized();
    const operationId = this.nextId("operation");
    return this.request<TimelineReplayVerification>({
      type: "verify-checkpoint",
      operationId,
      checkpoint,
      ...(expectedSnapshot ? { expectedSnapshot } : {}),
      ...this.envelope("verify")
    }, operationId);
  }

  public cancel(): void {
    this.hardStop(new ReplayWorkerCancelledError());
  }

  public reset(): void {
    this.initialization = null;
    this.hardStop(new ReplayWorkerCancelledError("Replay Worker was reset."));
  }

  public terminate(): void {
    this.reset();
  }

  public get active(): boolean {
    return this.pending !== null;
  }

  private async ensureInitialized(): Promise<void> {
    if (!this.initialization) throw new Error("Replay Worker has no initialization state.");
    if (this.initializedGeneration === this.generation && this.worker) return;
    this.ensureWorker();
    await this.request<void>({
      type: "initialize",
      definition: this.initialization.definition,
      snapshot: this.initialization.snapshot,
      document: this.initialization.document,
      ...this.envelope("initialize")
    });
    this.initializedGeneration = this.generation;
  }

  private request<T>(
    request: ReplayWorkerRequest,
    operationId?: string,
    onProgress?: (progress: TimelineReplayProgress) => void
  ): Promise<T> {
    if (this.pending) return Promise.reject(new Error("Replay Worker already has an active request."));
    const worker = this.ensureWorker();
    return new Promise<T>((resolve, reject) => {
      const generation = this.generation;
      const timer = globalThis.setTimeout(() => {
        if (this.pending?.requestId !== request.requestId) return;
        this.hardStop(new Error(`Replay Worker exceeded ${this.timeoutMs} ms and was terminated.`));
      }, this.timeoutMs);
      this.pending = {
        requestId: request.requestId,
        operationId,
        generation,
        timer,
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress
      };
      this.requestStartedAt = nowMs();
      if (operationId) resourceDiagnostics.replayRequestDelta(1);
      worker.postMessage(request);
    });
  }

  private handleMessage(response: ReplayWorkerResponse): void {
    const pending = this.pending;
    if (!pending || response.requestId !== pending.requestId ||
      response.generationId !== this.generationId() ||
      response.sessionId !== this.initialization?.sessionId ||
      pending.generation !== this.generation) return;
    if (response.type === "progress") {
      if (response.operationId === pending.operationId) pending.onProgress?.(response.progress);
      return;
    }
    if (response.type === "error") {
      this.finishPending();
      pending.reject(new Error(response.message));
      return;
    }
    if (response.type === "initialized") {
      this.finishPending();
      pending.resolve(undefined);
      return;
    }
    if (response.type === "replayed" && response.operationId === pending.operationId) {
      this.finishPending();
      pending.resolve(response.result);
      return;
    }
    if (response.type === "verified" && response.operationId === pending.operationId) {
      this.finishPending();
      pending.resolve(response.verification);
    }
  }

  private ensureWorker(): ReplayWorkerPort {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    if (!worker) throw new Error("Dedicated replay Worker is unavailable.");
    worker.onmessage = (event) => this.handleMessage(event.data);
    worker.onerror = () => this.hardStop(new Error("Dedicated replay Worker crashed and was terminated."));
    this.worker = worker;
    resourceDiagnostics.workerStarted("replay");
    return worker;
  }

  private hardStop(reason: Error): void {
    this.generation += 1;
    this.initializedGeneration = -1;
    const pending = this.pending;
    this.pending = null;
    if (pending) {
      globalThis.clearTimeout(pending.timer);
      pending.reject(reason);
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
      resourceDiagnostics.workerStopped("replay");
    }
    this.finishDuration(pending?.operationId !== undefined);
  }

  private finishPending(): void {
    if (!this.pending) return;
    const operation = this.pending.operationId !== undefined;
    globalThis.clearTimeout(this.pending.timer);
    this.pending = null;
    this.finishDuration(operation);
  }

  private finishDuration(operation: boolean): void {
    if (!operation) {
      this.requestStartedAt = null;
      return;
    }
    resourceDiagnostics.replayRequestDelta(-1);
    if (this.requestStartedAt !== null) {
      resourceDiagnostics.recordDuration("replay", nowMs() - this.requestStartedAt);
    }
    this.requestStartedAt = null;
  }

  private envelope(kind: string) {
    return {
      protocolVersion: REPLAY_WORKER_PROTOCOL_VERSION,
      requestId: this.nextId(kind),
      generationId: this.generationId(),
      sessionId: this.initialization?.sessionId ?? "uninitialized"
    } as const;
  }

  private generationId(): string {
    return `replay-generation:${this.generation}`;
  }

  private nextId(kind: string): string {
    this.sequence += 1;
    return `replay-worker:${kind}:${this.sequence}`;
  }
}

function createBrowserReplayWorker(): ReplayWorkerPort | null {
  if (typeof Worker === "undefined") return null;
  return new Worker(new URL("./dedicatedReplayWorker.ts", import.meta.url), {
    type: "module"
  }) as unknown as ReplayWorkerPort;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function nowMs(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}
