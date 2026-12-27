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
} from "./executionContracts";
import {
  MISSION_WORKER_PROTOCOL_VERSION,
  type MissionWorkerRequest,
  validateMissionWorkerResponse,
} from "./missionWorkerProtocol";

export const MAX_BROWSER_MISSION_WORKERS = 16;
export const MAX_MISSION_WORKER_TIMEOUT_MS = 3_600_000;

export interface MissionWorkerPort {
  postMessage(message: MissionWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type MissionWorkerFactory = () => MissionWorkerPort | null;

export interface MissionTaskContext {
  readonly taskId: string;
  readonly generationId: string;
  readonly sessionId: string;
  readonly input: MissionExecutionInput;
  readonly resume?: MissionExecutionCheckpoint;
  readonly attempt: number;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly onProgress?: (progress: MissionExecutionProgress) => void;
}

export type MissionTaskRunner = (context: MissionTaskContext) => Promise<MissionExecutionResult>;

export interface MissionWorkerPoolSnapshot {
  readonly configuredWorkers: number;
  readonly liveWorkers: number;
  readonly idleWorkers: number;
  readonly activeTasks: number;
  readonly queuedTasks: number;
  readonly peakActiveTasks: number;
}

export class MissionWorkerTimeoutError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "MissionWorkerTimeoutError";
  }
}

interface ActiveTask {
  readonly requestId: string;
  readonly taskId: string;
  readonly executionId: string;
  readonly generationId: string;
  readonly sessionId: string;
  readonly timer: ReturnType<typeof globalThis.setTimeout>;
  readonly removeAbortListener: () => void;
  readonly resolve: (result: MissionExecutionResult) => void;
  readonly reject: (reason: Error) => void;
  readonly onProgress?: (progress: MissionExecutionProgress) => void;
  readonly input: MissionExecutionInput;
  checkpoint: MissionExecutionCheckpoint | null;
}

export class MissionWorkerController {
  private worker: MissionWorkerPort | null = null;
  private active: ActiveTask | null = null;
  private generation = 0;
  private sequence = 0;
  private terminated = false;

  public constructor(private readonly createWorker: MissionWorkerFactory = createBrowserMissionWorker) {}

  public run(context: MissionTaskContext): Promise<MissionExecutionResult> {
    if (this.terminated) return Promise.reject(new Error("Mission Worker controller is terminated."));
    if (this.active) return Promise.reject(new Error("Mission Worker already has an active task."));
    if (context.signal.aborted) return Promise.reject(abortError());
    if (!Number.isSafeInteger(context.timeoutMs) || context.timeoutMs < 1 ||
        context.timeoutMs > MAX_MISSION_WORKER_TIMEOUT_MS) {
      return Promise.reject(new Error(`Mission Worker timeout must be in [1, ${MAX_MISSION_WORKER_TIMEOUT_MS}].`));
    }
    const input = validateMissionExecutionInput(context.input);
    if (!input.ok) return Promise.reject(new Error(input.error));
    const resume = context.resume === undefined
      ? { ok: true as const, value: undefined }
      : validateMissionExecutionCheckpoint(context.resume, input.value);
    if (!resume.ok) return Promise.reject(new Error(resume.error));
    return new Promise((resolve, reject) => {
      let worker: MissionWorkerPort;
      try {
        worker = this.ensureWorker();
      } catch (error) {
        reject(toError(error, "Dedicated mission Worker startup failed."));
        return;
      }
      const requestId = this.nextId("run");
      const abort = () => this.hardStop(abortError(), true);
      context.signal.addEventListener("abort", abort, { once: true });
      const timer = globalThis.setTimeout(() => {
        this.hardStop(new MissionWorkerTimeoutError(
          `Mission task '${context.taskId}' exceeded ${context.timeoutMs} ms and its Worker was terminated.`,
        ), true);
      }, context.timeoutMs);
      this.active = {
        requestId,
        taskId: context.taskId,
        executionId: input.value.executionId,
        generationId: context.generationId,
        sessionId: context.sessionId,
        timer,
        removeAbortListener: () => context.signal.removeEventListener("abort", abort),
        resolve,
        reject,
        onProgress: context.onProgress,
        input: input.value,
        checkpoint: resume.value ?? null,
      };
      try {
        worker.postMessage({
          protocolVersion: MISSION_WORKER_PROTOCOL_VERSION,
          requestId,
          taskId: context.taskId,
          executionId: input.value.executionId,
          generationId: context.generationId,
          sessionId: context.sessionId,
          type: "run",
          input: input.value,
          ...(resume.value ? { resume: resume.value } : {}),
          attempt: context.attempt,
        });
      } catch (error) {
        this.hardStop(toError(error, "Dedicated mission Worker startup failed."), true);
      }
    });
  }

  public cancel(): void {
    this.hardStop(abortError(), true);
  }

  public terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.hardStop(abortError("Mission Worker was terminated."), false);
  }

  public get busy(): boolean { return this.active !== null; }
  public get live(): boolean { return this.worker !== null; }

  private handleMessage(value: unknown): void {
    const parsed = validateMissionWorkerResponse(value);
    if (!parsed.ok) {
      this.hardStop(new Error(`Dedicated mission Worker returned a malformed response: ${parsed.error}`), true);
      return;
    }
    const response = parsed.value;
    const active = this.active;
    if (!active || response.requestId !== active.requestId || response.taskId !== active.taskId ||
        response.executionId !== active.executionId || response.generationId !== active.generationId ||
        response.sessionId !== active.sessionId) return;
    if (response.type === "progress") {
      const progress = validateMissionExecutionProgress(response.progress, active.input);
      if (!progress.ok) {
        this.hardStop(new Error(`Dedicated mission Worker returned invalid progress: ${progress.error}`), true);
        return;
      }
      active.checkpoint = progress.value.checkpoint;
      active.onProgress?.(progress.value);
      return;
    }
    if (response.type === "completed") {
      const result = validateMissionExecutionResult(response.result, active.input);
      if (!result.ok) {
        this.hardStop(new Error(`Dedicated mission Worker returned an invalid result: ${result.error}`), true);
        return;
      }
      this.finishTask();
      active.resolve(result.value);
      return;
    }
    if (response.type === "cancelled") {
      if (response.checkpoint !== null) {
        const checkpoint = validateMissionExecutionCheckpoint(response.checkpoint, active.input);
        if (!checkpoint.ok) {
          this.hardStop(new Error(`Dedicated mission Worker returned an invalid cancellation checkpoint: ${checkpoint.error}`), true);
          return;
        }
        active.checkpoint = checkpoint.value;
      }
      this.hardStop(abortError(), true);
      return;
    }
    if (response.type === "error") {
      this.finishTask();
      active.reject(new Error(response.message));
      return;
    }
    this.hardStop(new Error(`Dedicated mission Worker returned unexpected '${response.type}' while a run was active.`), true);
  }

  private ensureWorker(): MissionWorkerPort {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    if (!worker) throw new Error("Dedicated mission Worker is unavailable.");
    worker.onmessage = (event) => this.handleMessage(event.data);
    worker.onerror = () => this.hardStop(new Error("Dedicated mission Worker crashed and was terminated."), true);
    this.worker = worker;
    return worker;
  }

  private finishTask(): void {
    const active = this.active;
    if (!active) return;
    this.active = null;
    globalThis.clearTimeout(active.timer);
    active.removeAbortListener();
  }

  private hardStop(reason: Error, replaceable: boolean): void {
    this.generation += 1;
    const active = this.active;
    this.active = null;
    if (active) {
      globalThis.clearTimeout(active.timer);
      active.removeAbortListener();
      active.reject(reason);
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
    }
    if (!replaceable) this.generation = Number.MAX_SAFE_INTEGER;
  }

  private nextId(kind: string): string {
    this.sequence += 1;
    return `mission-worker:${kind}:${this.generation}:${this.sequence}`;
  }
}

interface QueuedTask {
  readonly context: MissionTaskContext;
  readonly resolve: (result: MissionExecutionResult) => void;
  readonly reject: (reason: Error) => void;
  readonly removeAbortListener: () => void;
}

export class BrowserMissionWorkerPool {
  private readonly slots: Array<{ controller: MissionWorkerController; busy: boolean; assignment: number }>;
  private readonly queue: QueuedTask[] = [];
  private peakActiveTasks = 0;
  private disposed = false;

  public readonly runner: MissionTaskRunner = (context) => this.enqueue(context);

  public constructor(workerCount: number, factory: MissionWorkerFactory = createBrowserMissionWorker) {
    const count = normalizeMissionWorkerCount(workerCount);
    this.slots = Array.from({ length: count }, () => ({
      controller: new MissionWorkerController(factory),
      busy: false,
      assignment: 0,
    }));
  }

  public snapshot(): MissionWorkerPoolSnapshot {
    const activeTasks = this.slots.filter((slot) => slot.busy).length;
    const liveWorkers = this.slots.filter((slot) => slot.controller.live).length;
    return {
      configuredWorkers: this.slots.length,
      liveWorkers,
      idleWorkers: this.slots.filter((slot) => slot.controller.live && !slot.busy).length,
      activeTasks,
      queuedTasks: this.queue.length,
      peakActiveTasks: this.peakActiveTasks,
    };
  }

  public cancelAll(): void {
    const reason = abortError("Mission Worker pool was cancelled.");
    for (const queued of this.queue.splice(0)) {
      queued.removeAbortListener();
      queued.reject(reason);
    }
    for (const slot of this.slots) {
      slot.assignment += 1;
      slot.controller.cancel();
      slot.busy = false;
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelAll();
    for (const slot of this.slots) slot.controller.terminate();
  }

  private enqueue(context: MissionTaskContext): Promise<MissionExecutionResult> {
    if (this.disposed) return Promise.reject(new Error("Mission Worker pool is disposed."));
    if (context.signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.queue.findIndex((entry) => entry.context === context);
        if (index < 0) return;
        const [queued] = this.queue.splice(index, 1);
        queued.removeAbortListener();
        queued.reject(abortError());
      };
      context.signal.addEventListener("abort", abort, { once: true });
      this.queue.push({
        context,
        resolve,
        reject,
        removeAbortListener: () => context.signal.removeEventListener("abort", abort),
      });
      this.dispatch();
    });
  }

  private dispatch(): void {
    if (this.disposed) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const task = this.queue.shift();
      if (!task) return;
      task.removeAbortListener();
      slot.busy = true;
      const assignment = ++slot.assignment;
      this.peakActiveTasks = Math.max(this.peakActiveTasks, this.slots.filter((entry) => entry.busy).length);
      let pending: Promise<MissionExecutionResult>;
      try {
        pending = slot.controller.run(task.context);
      } catch (error) {
        pending = Promise.reject(toError(error, "Dedicated mission Worker startup failed."));
      }
      void pending.then(task.resolve, task.reject).finally(() => {
        if (slot.assignment !== assignment) return;
        slot.busy = false;
        this.dispatch();
      });
    }
  }
}

export function normalizeMissionWorkerCount(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_BROWSER_MISSION_WORKERS, Math.floor(value)));
}

export function maximumHardwareAwareMissionWorkers(): number {
  const hardware = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency;
  return Math.max(1, Math.min(MAX_BROWSER_MISSION_WORKERS, Math.floor((hardware || 4) - 1) || 1));
}

function createBrowserMissionWorker(): MissionWorkerPort | null {
  if (typeof Worker === "undefined") return null;
  return new Worker(new URL("./dedicatedMissionWorker.ts", import.meta.url), { type: "module" }) as unknown as MissionWorkerPort;
}

function abortError(message = "Mission task was cancelled."): DOMException {
  return new DOMException(message, "AbortError");
}

function toError(error: unknown, fallback: string): Error {
  return error instanceof Error ? error : new Error(fallback);
}
