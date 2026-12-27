import { beforeEach, describe, expect, it, vi } from "vitest";
import { resourceDiagnostics } from "../../../diagnostics/resourceDiagnostics";
import { createExperimentDocument } from "../../../experiments/model/experimentDocument";
import { executeStudy, type StudyTaskContext } from "./studyExecutor";
import { STUDY_DEFINITION_SCHEMA_VERSION, type StudyDefinition } from "../model/studyDefinition";
import {
  BrowserStudyWorkerPool,
  MAX_BROWSER_STUDY_WORKERS,
  StudyWorkerController,
  type StudyWorkerPort
} from "./studyWorkerPool";
import {
  StudyWorkerRuntime,
  type StudyWorkerRequest,
  type StudyWorkerResponse
} from "./studyWorkerProtocol";

const now = "2026-08-08T00:00:00.000Z";

class RuntimeWorker implements StudyWorkerPort {
  public onmessage: ((event: MessageEvent<StudyWorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly terminate = vi.fn();
  public suspended = false;
  private readonly runtime = new StudyWorkerRuntime();

  public postMessage(message: StudyWorkerRequest): void {
    if (this.suspended) return;
    void this.runtime.handle(message, (response) => {
      this.onmessage?.({ data: response } as MessageEvent<StudyWorkerResponse>);
    });
  }
}

function source() {
  return createExperimentDocument({
    id: "experiment:study-worker",
    title: "Study Worker source",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
      bodies: [
        { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, color: "#fff", fixed: true },
        { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 }, color: "#0ff" }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
}

function definition(workerPoolSize: number): StudyDefinition {
  return {
    schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
    id: "study:worker-pool",
    experimentId: "experiment:study-worker",
    title: "Worker pool determinism",
    dimensions: [
      { id: "speed", parameter: "initial-speed", targetBodyId: "probe", directionDegrees: 0, minimum: 2, maximum: 5, sampleCount: 4 },
      { id: "gravity", parameter: "gravity-strength", targetBodyId: null, directionDegrees: 0, minimum: 0.8, maximum: 1.2, sampleCount: 3 }
    ],
    runDuration: 0.2,
    successMeasurement: "minimum-separation",
    stopCondition: { type: "none" },
    workerPoolSize,
    timeoutMs: 5_000,
    maxRetries: 0,
    createdAt: now
  };
}

function context(sampleIndex = 0, signal = new AbortController().signal): StudyTaskContext {
  return {
    definition: definition(1),
    sample: { sampleIndex, sampleId: `study:worker-pool:sample:${sampleIndex}`, values: { speed: 2, gravity: 0.8 } },
    experiment: source(),
    attempt: 1,
    generationId: "generation:lifecycle",
    sessionId: "session:lifecycle",
    signal
  };
}

describe("real multi-Worker study pool", () => {
  beforeEach(() => resourceDiagnostics.reset());
  it("produces identical ordered scientific results and hashes at 1, 2, 4, and maximum", async () => {
    const executions = [];
    for (const size of [1, 2, 4, MAX_BROWSER_STUDY_WORKERS]) {
      const pool = new BrowserStudyWorkerPool(size, () => new RuntimeWorker());
      try {
        executions.push(await executeStudy(source(), definition(size), pool.runner, {
          generationId: "generation:deterministic",
          sessionId: "session:deterministic",
          now: () => now
        }));
        expect(pool.snapshot().queuedTasks).toBe(0);
        expect(pool.snapshot().activeTasks).toBe(0);
      } finally {
        pool.dispose();
      }
    }
    expect(new Set(executions.map((execution) => execution.resultHash)).size).toBe(1);
    for (const execution of executions) {
      expect(execution.execution.results.map((result) => result.sampleIndex)).toEqual(
        Array.from({ length: 12 }, (_, index) => index)
      );
    }
  });

  it("hard-terminates an uncooperative Worker on cancellation and replaces it", async () => {
    const workers: RuntimeWorker[] = [];
    const controller = new StudyWorkerController(() => {
      const worker = new RuntimeWorker();
      workers.push(worker);
      return worker;
    });
    const abort = new AbortController();
    const context: StudyTaskContext = {
      definition: definition(1),
      sample: { sampleIndex: 0, sampleId: "study:worker-pool:sample:0", values: { speed: 2, gravity: 0.8 } },
      experiment: source(),
      attempt: 1,
      generationId: "generation:cancel",
      sessionId: "session:cancel",
      signal: abort.signal
    };
    const firstWorkerPromise = controller.run(context);
    workers[0].suspended = true;
    const rejection = expect(firstWorkerPromise).rejects.toMatchObject({ name: "AbortError" });
    abort.abort();
    await rejection;
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);

    const second = await controller.run({
      ...context,
      signal: new AbortController().signal,
      generationId: "generation:replacement"
    });
    expect(second.outcome).toBe("stable");
    expect(workers).toHaveLength(2);
    controller.terminate();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeStudyTasks: 0, queuedStudyTasks: 0 });
  });

  it("isolates a Worker crash and releases its timer before a later task restarts", async () => {
    const workers: RuntimeWorker[] = [];
    const controller = new StudyWorkerController(() => {
      const worker = new RuntimeWorker();
      workers.push(worker);
      return worker;
    });
    const context: StudyTaskContext = {
      definition: definition(1),
      sample: { sampleIndex: 0, sampleId: "study:worker-pool:sample:0", values: { speed: 2, gravity: 0.8 } },
      experiment: source(),
      attempt: 1,
      generationId: "generation:crash",
      sessionId: "session:crash",
      signal: new AbortController().signal
    };
    const running = controller.run(context);
    const rejection = expect(running).rejects.toThrow(/crashed/i);
    workers[0].onerror?.({} as ErrorEvent);
    await rejection;
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    const recovered = await controller.run({ ...context, generationId: "generation:recovered" });
    expect(recovered.finalTime).toBeGreaterThan(0);
    expect(workers).toHaveLength(2);
    controller.terminate();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeStudyTasks: 0, queuedStudyTasks: 0 });
  });

  it.each([
    ["returns null", () => null],
    ["throws", () => { throw new Error("factory exploded"); }]
  ])("releases its slot when the Worker factory %s", async (_label, factory) => {
    const pool = new BrowserStudyWorkerPool(1, factory);
    let rejectionCount = 0;
    await Promise.resolve(pool.runner(context())).catch((error: unknown) => {
      rejectionCount += 1;
      expect(error).toBeInstanceOf(Error);
    });
    expect(rejectionCount).toBe(1);
    expect(pool.snapshot()).toEqual({
      configuredWorkers: 1,
      liveWorkers: 0,
      idleWorkers: 0,
      activeTasks: 0,
      queuedTasks: 0,
      peakActiveTasks: 1
    });
    pool.dispose();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeStudyTasks: 0, queuedStudyTasks: 0 });
  });

  it("recovers a slot after its first factory creation fails", async () => {
    let attempts = 0;
    const workers: RuntimeWorker[] = [];
    const pool = new BrowserStudyWorkerPool(1, () => {
      attempts += 1;
      if (attempts === 1) return null;
      const worker = new RuntimeWorker();
      workers.push(worker);
      return worker;
    });
    await expect(pool.runner(context(0))).rejects.toThrow(/unavailable/i);
    await expect(pool.runner(context(1))).resolves.toMatchObject({ outcome: "stable" });
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 1, idleWorkers: 1, activeTasks: 0, queuedTasks: 0 });
    pool.dispose();
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0 });
  });

  it("lets a healthy slot continue when another slot fails startup without deadlocking the queue", async () => {
    let attempts = 0;
    const pool = new BrowserStudyWorkerPool(2, () => {
      attempts += 1;
      if (attempts === 1) throw new Error("first slot startup failure");
      return new RuntimeWorker();
    });
    const first = pool.runner(context(0));
    const second = pool.runner(context(1));
    await expect(first).rejects.toThrow(/startup failure/i);
    await expect(second).resolves.toMatchObject({ outcome: "stable" });
    expect(pool.snapshot()).toMatchObject({ activeTasks: 0, queuedTasks: 0, liveWorkers: 1, idleWorkers: 1 });
    pool.dispose();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeStudyTasks: 0, queuedStudyTasks: 0 });
  });

  it("reports configured, live, idle, active, queued, and peak resources independently", async () => {
    const worker = new RuntimeWorker();
    worker.suspended = true;
    const abort = new AbortController();
    const pool = new BrowserStudyWorkerPool(1, () => worker);
    const running = pool.runner(context(0, abort.signal));
    await Promise.resolve();
    await Promise.resolve();
    expect(pool.snapshot()).toEqual({ configuredWorkers: 1, liveWorkers: 1, idleWorkers: 0, activeTasks: 1, queuedTasks: 0, peakActiveTasks: 1 });
    const rejection = expect(running).rejects.toMatchObject({ name: "AbortError" });
    pool.cancelAll();
    expect(pool.snapshot()).toEqual({ configuredWorkers: 1, liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0, peakActiveTasks: 1 });
    await rejection;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toEqual({ configuredWorkers: 1, liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0, peakActiveTasks: 1 });
    pool.dispose();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeStudyTasks: 0, queuedStudyTasks: 0 });
  });

  it("does not let a cancelled assignment clear a replacement task's busy state", async () => {
    const workers: RuntimeWorker[] = [];
    const pool = new BrowserStudyWorkerPool(1, () => {
      const worker = new RuntimeWorker();
      worker.suspended = true;
      workers.push(worker);
      return worker;
    });
    const cancelled = pool.runner(context(0));
    await Promise.resolve();
    pool.cancelAll();
    const replacement = pool.runner(context(1));
    expect(pool.snapshot()).toMatchObject({ activeTasks: 1, queuedTasks: 0, liveWorkers: 1 });
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(pool.snapshot()).toMatchObject({ activeTasks: 1, queuedTasks: 0, liveWorkers: 1 });
    const replacementRejection = expect(replacement).rejects.toMatchObject({ name: "AbortError" });
    pool.cancelAll();
    await replacementRejection;
    expect(pool.snapshot()).toMatchObject({ activeTasks: 0, queuedTasks: 0, liveWorkers: 0 });
    pool.dispose();
  });
});
