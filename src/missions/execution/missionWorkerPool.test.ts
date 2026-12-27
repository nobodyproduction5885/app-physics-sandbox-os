import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition,
} from "../../simulation/core";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  hashMissionSchedule,
  type MissionExecutionInput,
} from "./executionContracts";
import { executeMissionSynchronously } from "./missionExecutor";
import { MissionExecutionMachine } from "./missionExecutionMachine";
import {
  BrowserMissionWorkerPool,
  type MissionTaskContext,
  type MissionWorkerPort,
} from "./missionWorkerPool";
import {
  MISSION_WORKER_PROTOCOL_VERSION,
  MissionWorkerRuntime,
  validateMissionWorkerRequest,
  type MissionWorkerRequest,
  type MissionWorkerResponse,
} from "./missionWorkerProtocol";

class RuntimeMissionWorker implements MissionWorkerPort {
  public onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly terminate = vi.fn();
  public suspended = false;

  public postMessage(message: MissionWorkerRequest): void {
    if (this.suspended || message.type !== "run") return;
    const result = executeMissionSynchronously(message.input, {
      resume: message.resume,
      now: () => "2026-08-16T00:00:00.000Z",
    });
    queueMicrotask(() => this.onmessage?.({ data: {
      protocolVersion: message.protocolVersion,
      requestId: message.requestId,
      taskId: message.taskId,
      executionId: message.executionId,
      generationId: message.generationId,
      sessionId: message.sessionId,
      type: "completed",
      result,
    } } as MessageEvent<unknown>));
  }
}

class HostileMissionWorker implements MissionWorkerPort {
  public onmessage: ((event: MessageEvent<unknown>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly terminate = vi.fn();
  public lastRequest: MissionWorkerRequest | null = null;

  public postMessage(message: MissionWorkerRequest): void {
    this.lastRequest = message;
  }

  public emit(value: unknown): void {
    this.onmessage?.({ data: value } as MessageEvent<unknown>);
  }
}

describe("mission Worker lifecycle", () => {
  it.each([
    ["returns null", () => null],
    ["throws", () => { throw new Error("mission factory exploded"); }],
  ])("releases a pool slot exactly once when its factory %s", async (_label, factory) => {
    const pool = new BrowserMissionWorkerPool(1, factory);
    let rejections = 0;
    await pool.runner(context()).catch(() => { rejections += 1; });
    expect(rejections).toBe(1);
    expect(pool.snapshot()).toEqual({
      configuredWorkers: 1,
      liveWorkers: 0,
      idleWorkers: 0,
      activeTasks: 0,
      queuedTasks: 0,
      peakActiveTasks: 1,
    });
    pool.dispose();
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, activeTasks: 0, queuedTasks: 0 });
  });

  it("recovers after first creation failure and truthfully reports an idle live Worker", async () => {
    let attempts = 0;
    const workers: RuntimeMissionWorker[] = [];
    const pool = new BrowserMissionWorkerPool(1, () => {
      attempts += 1;
      if (attempts === 1) return null;
      const worker = new RuntimeMissionWorker();
      workers.push(worker);
      return worker;
    });
    await expect(pool.runner(context(0))).rejects.toThrow(/unavailable/i);
    await expect(pool.runner(context(1))).resolves.toMatchObject({ status: "completed" });
    expect(pool.snapshot()).toEqual({
      configuredWorkers: 1,
      liveWorkers: 1,
      idleWorkers: 1,
      activeTasks: 0,
      queuedTasks: 0,
      peakActiveTasks: 1,
    });
    pool.dispose();
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0 });
  });

  it("hard cancellation terminates live resources and does not leave a busy assignment", async () => {
    const worker = new RuntimeMissionWorker();
    worker.suspended = true;
    const pool = new BrowserMissionWorkerPool(1, () => worker);
    const running = pool.runner(context());
    await Promise.resolve();
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 1, activeTasks: 1, queuedTasks: 0 });
    const rejection = expect(running).rejects.toMatchObject({ name: "AbortError" });
    pool.cancelAll();
    await rejection;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toEqual({
      configuredWorkers: 1,
      liveWorkers: 0,
      idleWorkers: 0,
      activeTasks: 0,
      queuedTasks: 0,
      peakActiveTasks: 1,
    });
    pool.dispose();
  });

  it("lets a healthy slot drain its task when another slot fails startup", async () => {
    let attempts = 0;
    const pool = new BrowserMissionWorkerPool(2, () => {
      attempts += 1;
      if (attempts === 1) throw new Error("one slot failed startup");
      return new RuntimeMissionWorker();
    });
    const failed = pool.runner(context(0));
    const completed = pool.runner(context(1));
    await expect(failed).rejects.toThrow(/startup/i);
    await expect(completed).resolves.toMatchObject({ status: "completed" });
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 1, idleWorkers: 1, activeTasks: 0, queuedTasks: 0 });
    pool.dispose();
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, activeTasks: 0, queuedTasks: 0 });
  });

  it("hard-stops and rejects exactly once on an arbitrary hostile Worker message", async () => {
    const worker = new HostileMissionWorker();
    const pool = new BrowserMissionWorkerPool(1, () => worker);
    let rejections = 0;
    const running = pool.runner(context()).catch((error: unknown) => {
      rejections += 1;
      throw error;
    });
    await Promise.resolve();
    worker.emit({ protocolVersion: MISSION_WORKER_PROTOCOL_VERSION, type: "completed", result: { forged: true } });
    await expect(running).rejects.toThrow(/malformed response/u);
    worker.emit({ arbitrary: "second hostile message" });
    await Promise.resolve();
    expect(rejections).toBe(1);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0 });
    pool.dispose();
  });

  it("rejects a completed response whose scientific result hash was forged", async () => {
    const worker = new HostileMissionWorker();
    const pool = new BrowserMissionWorkerPool(1, () => worker);
    const running = pool.runner(context());
    await Promise.resolve();
    const request = requireRunRequest(worker);
    const valid = executeMissionSynchronously(request.input, { now: () => "2026-08-16T00:00:00.000Z" });
    worker.emit({
      ...responseEnvelope(request),
      type: "completed",
      result: { ...valid, resultHash: "fnv1a32:00000000" },
    });
    await expect(running).rejects.toThrow(/malformed response.*result hash/u);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, activeTasks: 0, queuedTasks: 0 });
    pool.dispose();
  });

  it("rejects progress carrying a malformed checkpoint and releases all resources", async () => {
    const worker = new HostileMissionWorker();
    const pool = new BrowserMissionWorkerPool(1, () => worker);
    const running = pool.runner(context());
    await Promise.resolve();
    const request = requireRunRequest(worker);
    const checkpoint = new MissionExecutionMachine(request.input).advanceChunk(1).checkpoint;
    worker.emit({
      ...responseEnvelope(request),
      type: "progress",
      progress: {
        executionId: request.executionId,
        coreStep: checkpoint.snapshot.step,
        targetCoreStep: request.input.targetCoreStep,
        appliedCommands: checkpoint.appliedCommandIds.length,
        checkpoint: { ...checkpoint, hash: "fnv1a32:00000000" },
      },
    });
    await expect(running).rejects.toThrow(/malformed response.*checkpoint hash/u);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(pool.snapshot()).toMatchObject({ liveWorkers: 0, activeTasks: 0, queuedTasks: 0 });
    pool.dispose();
  });

  it("validates arbitrary dedicated-Worker requests before execution", async () => {
    const runtime = new MissionWorkerRuntime();
    const responses: MissionWorkerResponse[] = [];
    const malformed = {
      protocolVersion: MISSION_WORKER_PROTOCOL_VERSION,
      requestId: "request:hostile",
      taskId: "task:hostile",
      executionId: "execution:hostile",
      generationId: "generation:hostile",
      sessionId: "session:hostile",
      type: "run",
      input: { forged: true },
      attempt: 1,
    };
    expect(validateMissionWorkerRequest(malformed)).toMatchObject({ ok: false });
    await runtime.handle(malformed, (response) => responses.push(response));
    expect(responses).toEqual([expect.objectContaining({
      requestId: "request:hostile",
      type: "error",
      message: expect.stringMatching(/execution input/u),
    })]);
  });
});

function requireRunRequest(worker: HostileMissionWorker): Extract<MissionWorkerRequest, { type: "run" }> {
  if (!worker.lastRequest || worker.lastRequest.type !== "run") throw new Error("Expected a run request.");
  return worker.lastRequest;
}

function responseEnvelope(request: MissionWorkerRequest) {
  return {
    protocolVersion: request.protocolVersion,
    requestId: request.requestId,
    taskId: request.taskId,
    executionId: request.executionId,
    generationId: request.generationId,
    sessionId: request.sessionId,
  } as const;
}

function context(index = 0): MissionTaskContext {
  return {
    taskId: `mission-task:${index}`,
    generationId: "mission-generation:test",
    sessionId: "mission-session:test",
    input: executionInput(index),
    attempt: 1,
    timeoutMs: 5_000,
    signal: new AbortController().signal,
  };
}

function executionInput(index: number): MissionExecutionInput {
  const definition = simulationDefinition();
  return {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId: `mission-execution:${index}`,
    missionPlanId: "mission:worker-test",
    missionDefinitionHash: "fnv1a32:mission",
    sourceHash: "fnv1a32:source",
    unitSystemHash: "fnv1a32:units",
    compilerVersion: "mission-compiler:test",
    scheduleHash: hashMissionSchedule([]),
    initialDefinition: definition,
    initialSnapshot: createSimulationSnapshot(definition),
    initialLogicalStep: 0,
    targetCoreStep: 2,
    commands: [],
    predictions: [],
    constraints: [],
  };
}

function simulationDefinition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "mission-worker-model",
    bodies: [{
      id: "vehicle",
      mass: 1_000,
      radius: 0.1,
      position: { x: 0, y: 0 },
      velocity: { x: 1, y: 0 },
    }],
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.1, substeps: 1 },
  };
}
