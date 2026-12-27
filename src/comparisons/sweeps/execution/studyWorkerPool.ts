import type { SweepRunnerOutput } from "../parameterSweep";
import type { StudyTaskContext, StudyTaskRunner } from "./studyExecutor";
import {
  STUDY_WORKER_PROTOCOL_VERSION,
  type StudyWorkerRequest,
  type StudyWorkerResponse
} from "./studyWorkerProtocol";
import { resourceDiagnostics } from "../../../diagnostics/resourceDiagnostics";

export const MAX_BROWSER_STUDY_WORKERS = 16;

export interface StudyWorkerPort {
  postMessage(message: StudyWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<StudyWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type StudyWorkerFactory = () => StudyWorkerPort | null;

export class StudyWorkerTimeoutError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "StudyWorkerTimeoutError";
  }
}

interface ActiveStudyTask {
  requestId: string;
  taskId: string;
  generationId: string;
  sessionId: string;
  timer: ReturnType<typeof globalThis.setTimeout>;
  removeAbortListener: () => void;
  resolve: (output: SweepRunnerOutput) => void;
  reject: (reason: Error) => void;
  startedAt: number;
}

export class StudyWorkerController {
  private worker: StudyWorkerPort | null = null;
  private activeTask: ActiveStudyTask | null = null;
  private generation = 0;
  private sequence = 0;
  private terminated = false;

  public constructor(private readonly createWorker: StudyWorkerFactory = createBrowserStudyWorker) {}

  public run(context: StudyTaskContext): Promise<SweepRunnerOutput> {
    if (this.terminated) return Promise.reject(new Error("Study Worker controller is terminated."));
    if (this.activeTask) return Promise.reject(new Error("Study Worker is already running a sample."));
    if (context.signal.aborted) return Promise.reject(abortError());
    return new Promise<SweepRunnerOutput>((resolve, reject) => {
      let worker: StudyWorkerPort;
      try {
        worker = this.ensureWorker();
      } catch (error) {
        reject(error instanceof Error ? error : new Error("Dedicated study Worker startup failed."));
        return;
      }
      const requestId = this.nextId("run");
      const taskId = context.sample.sampleId;
      const abort = () => this.hardStop(abortError(), true);
      context.signal.addEventListener("abort", abort, { once: true });
      const timer = globalThis.setTimeout(() => {
        this.hardStop(
          new StudyWorkerTimeoutError(`Study sample '${taskId}' exceeded ${context.definition.timeoutMs} ms and its Worker was terminated.`),
          true
        );
      }, context.definition.timeoutMs);
      this.activeTask = {
        requestId,
        taskId,
        generationId: context.generationId,
        sessionId: context.sessionId,
        timer,
        removeAbortListener: () => context.signal.removeEventListener("abort", abort),
        resolve,
        reject,
        startedAt: nowMs()
      };
      resourceDiagnostics.studyTaskDelta(1);
      try {
        worker.postMessage({
          protocolVersion: STUDY_WORKER_PROTOCOL_VERSION,
          requestId,
          taskId,
          generationId: context.generationId,
          sessionId: context.sessionId,
          type: "run-sample",
          definition: context.definition,
          sample: context.sample,
          experiment: context.experiment,
          attempt: context.attempt
        });
      } catch (error) {
        this.hardStop(error instanceof Error ? error : new Error("Dedicated study Worker startup failed."), true);
      }
    });
  }

  public cancel(): void {
    this.hardStop(abortError(), true);
  }

  public terminate(): void {
    this.terminated = true;
    this.hardStop(abortError("Study Worker was terminated."), false);
  }

  public get busy(): boolean {
    return this.activeTask !== null;
  }

  public get live(): boolean {
    return this.worker !== null;
  }

  private handleMessage(response: StudyWorkerResponse): void {
    const active = this.activeTask;
    if (!active || response.requestId !== active.requestId ||
      response.taskId !== active.taskId || response.generationId !== active.generationId ||
      response.sessionId !== active.sessionId) return;
    if (response.type === "completed") {
      this.finishTask();
      active.resolve(response.output);
    } else if (response.type === "cancelled") {
      this.hardStop(abortError(), true);
    } else if (response.type === "error") {
      this.finishTask();
      active.reject(new Error(response.message));
    }
  }

  private ensureWorker(): StudyWorkerPort {
    if (this.worker) return this.worker;
    const worker = this.createWorker();
    if (!worker) throw new Error("Dedicated study Worker is unavailable.");
    worker.onmessage = (event) => this.handleMessage(event.data);
    worker.onerror = () => this.hardStop(new Error("Dedicated study Worker crashed and was terminated."), true);
    this.worker = worker;
    resourceDiagnostics.workerStarted("study");
    return worker;
  }

  private hardStop(reason: Error, replaceable: boolean): void {
    this.generation += 1;
    const active = this.activeTask;
    this.activeTask = null;
    if (active) {
      globalThis.clearTimeout(active.timer);
      active.removeAbortListener();
      active.reject(reason);
      resourceDiagnostics.studyTaskDelta(-1);
      resourceDiagnostics.recordDuration("study", nowMs() - active.startedAt);
    }
    if (this.worker) {
      this.worker.onmessage = null;
      this.worker.onerror = null;
      this.worker.terminate();
      this.worker = null;
      resourceDiagnostics.workerStopped("study");
    }
    if (!replaceable) this.generation = Number.MAX_SAFE_INTEGER;
  }

  private finishTask(): void {
    const active = this.activeTask;
    if (!active) return;
    globalThis.clearTimeout(active.timer);
    active.removeAbortListener();
    this.activeTask = null;
    resourceDiagnostics.studyTaskDelta(-1);
    resourceDiagnostics.recordDuration("study", nowMs() - active.startedAt);
  }

  private nextId(kind: string): string {
    this.sequence += 1;
    return `study-worker:${kind}:${this.generation}:${this.sequence}`;
  }
}

interface QueuedTask {
  context: StudyTaskContext;
  resolve: (output: SweepRunnerOutput) => void;
  reject: (reason: Error) => void;
  removeAbortListener: () => void;
}

export interface StudyWorkerPoolSnapshot {
  configuredWorkers: number;
  liveWorkers: number;
  idleWorkers: number;
  activeTasks: number;
  queuedTasks: number;
  peakActiveTasks: number;
}

export class BrowserStudyWorkerPool {
  private readonly slots: Array<{ controller: StudyWorkerController; busy: boolean; assignment: number }>;
  private readonly queue: QueuedTask[] = [];
  private peakActiveTasks = 0;
  private disposed = false;

  public readonly runner: StudyTaskRunner = (context) => this.enqueue(context);

  public constructor(
    workerCount: number,
    factory: StudyWorkerFactory = createBrowserStudyWorker
  ) {
    const count = normalizeStudyWorkerCount(workerCount);
    this.slots = Array.from({ length: count }, () => ({
      controller: new StudyWorkerController(factory),
      busy: false,
      assignment: 0
    }));
  }

  public snapshot(): StudyWorkerPoolSnapshot {
    const activeTasks = this.slots.filter((slot) => slot.busy).length;
    const liveWorkers = this.slots.filter((slot) => slot.controller.live).length;
    return {
      configuredWorkers: this.slots.length,
      liveWorkers,
      idleWorkers: this.slots.filter((slot) => slot.controller.live && !slot.busy).length,
      activeTasks,
      queuedTasks: this.queue.length,
      peakActiveTasks: this.peakActiveTasks
    };
  }

  public cancelAll(): void {
    const reason = abortError("Study pool was cancelled.");
    const queued = this.queue.splice(0);
    resourceDiagnostics.queuedStudyDelta(-queued.length);
    for (const task of queued) {
      task.removeAbortListener();
      task.reject(reason);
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

  private enqueue(context: StudyTaskContext): Promise<SweepRunnerOutput> {
    if (this.disposed) return Promise.reject(new Error("Study Worker pool is disposed."));
    if (context.signal.aborted) return Promise.reject(abortError());
    return new Promise((resolve, reject) => {
      const abort = () => {
        const index = this.queue.findIndex((task) => task.context === context);
        if (index >= 0) {
          const [task] = this.queue.splice(index, 1);
          resourceDiagnostics.queuedStudyDelta(-1);
          task.removeAbortListener();
          task.reject(abortError());
        }
      };
      context.signal.addEventListener("abort", abort, { once: true });
      this.queue.push({
        context,
        resolve,
        reject,
        removeAbortListener: () => context.signal.removeEventListener("abort", abort)
      });
      resourceDiagnostics.queuedStudyDelta(1);
      this.dispatch();
    });
  }

  private dispatch(): void {
    if (this.disposed) return;
    for (const slot of this.slots) {
      if (slot.busy) continue;
      const task = this.queue.shift();
      if (!task) return;
      resourceDiagnostics.queuedStudyDelta(-1);
      task.removeAbortListener();
      slot.busy = true;
      const assignment = ++slot.assignment;
      this.peakActiveTasks = Math.max(
        this.peakActiveTasks,
        this.slots.filter((candidate) => candidate.busy).length
      );
      let pending: Promise<SweepRunnerOutput>;
      try {
        pending = slot.controller.run(task.context);
      } catch (error) {
        pending = Promise.reject(error instanceof Error ? error : new Error("Dedicated study Worker startup failed."));
      }
      void pending.then(task.resolve, task.reject).finally(() => {
        if (slot.assignment !== assignment) return;
        slot.busy = false;
        this.dispatch();
      });
    }
  }
}

export function maximumHardwareAwareStudyWorkers(): number {
  const hardware = typeof navigator === "undefined" ? 4 : navigator.hardwareConcurrency;
  return Math.max(1, Math.min(MAX_BROWSER_STUDY_WORKERS, Math.floor((hardware || 4) - 1) || 1));
}

export function normalizeStudyWorkerCount(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(MAX_BROWSER_STUDY_WORKERS, Math.floor(value)));
}

function createBrowserStudyWorker(): StudyWorkerPort | null {
  if (typeof Worker === "undefined") return null;
  return new Worker(new URL("./dedicatedStudyWorker.ts", import.meta.url), {
    type: "module"
  }) as unknown as StudyWorkerPort;
}

function abortError(message = "Study sample was cancelled."): DOMException {
  return new DOMException(message, "AbortError");
}

function nowMs(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}
