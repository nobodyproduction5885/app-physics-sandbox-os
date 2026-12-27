import { beforeEach, describe, expect, it, vi } from "vitest";
import { resourceDiagnostics } from "../../diagnostics/resourceDiagnostics";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../../simulation/core";
import { createTimelineDocument } from "./timelineDocument";
import { replayTimeline } from "./timelineReplay";
import {
  ReplayWorkerCancelledError,
  TimelineReplayWorkerController,
  type ReplayWorkerPort
} from "./replayWorkerController";
import {
  ReplayWorkerRuntime,
  type ReplayWorkerRequest,
  type ReplayWorkerResponse
} from "./replayWorkerProtocol";

class RuntimeWorker implements ReplayWorkerPort {
  public onmessage: ((event: MessageEvent<ReplayWorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly terminate = vi.fn();
  public readonly messages: ReplayWorkerRequest[] = [];
  public suspended = false;
  private readonly runtime = new ReplayWorkerRuntime();

  public postMessage(message: ReplayWorkerRequest): void {
    this.messages.push(message);
    if (this.suspended) return;
    this.runtime.handle(message, (response) => this.respond(response));
  }

  public respond(response: ReplayWorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<ReplayWorkerResponse>);
  }
}

function simulation(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "replay-worker-test",
    bodies: [
      { id: "anchor", mass: 100, radius: 0.2, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 } }
    ],
    forceModel: { gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.01, substeps: 2 }
  };
}

function initialization() {
  const definition = simulation();
  return {
    definition,
    snapshot: createSimulationSnapshot(definition),
    document: createTimelineDocument({
      id: "timeline:replay-worker",
      sourceExperimentId: "experiment:replay-worker",
      createdAt: "2026-08-08T00:00:00.000Z"
    }),
    sessionId: "session:replay-worker"
  };
}

describe("dedicated timeline replay Worker", () => {
  beforeEach(() => resourceDiagnostics.reset());
  it("matches the synchronous replay hash and reports bounded progress", async () => {
    const worker = new RuntimeWorker();
    const controller = new TimelineReplayWorkerController(() => worker);
    const input = initialization();
    await controller.initialize(input);
    const progress = vi.fn();
    const result = await controller.replay({ coreStep: 4_000 }, progress);
    const synchronous = replayTimeline(input.definition, input.snapshot, input.document, { coreStep: 4_000 });

    expect(result).toEqual(synchronous);
    expect(progress).toHaveBeenCalled();
    expect(progress.mock.calls.at(-1)?.[0]).toMatchObject({ coreStep: 4_000, targetCoreStep: 4_000 });
    controller.terminate();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("hard-terminates ignored cancellation and restarts with a replacement Worker", async () => {
    const workers: RuntimeWorker[] = [];
    const controller = new TimelineReplayWorkerController(() => {
      const worker = new RuntimeWorker();
      workers.push(worker);
      return worker;
    });
    const input = initialization();
    await controller.initialize(input);
    workers[0].suspended = true;
    const replay = controller.replay({ coreStep: 10_000 });
    await Promise.resolve();
    controller.cancel();

    await expect(replay).rejects.toBeInstanceOf(ReplayWorkerCancelledError);
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);
    const result = await controller.replay({ coreStep: 2 });
    expect(result.snapshot.step).toBe(2);
    expect(workers).toHaveLength(2);
    controller.terminate();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeReplayRequests: 0 });
  });

  it("rejects stale generations and recovers after a Worker crash", async () => {
    const workers: RuntimeWorker[] = [];
    const controller = new TimelineReplayWorkerController(() => {
      const worker = new RuntimeWorker();
      workers.push(worker);
      return worker;
    });
    const input = initialization();
    await controller.initialize(input);
    workers[0].suspended = true;
    const first = controller.replay({ coreStep: 20 });
    await Promise.resolve();
    workers[0].onerror?.({} as ErrorEvent);
    await expect(first).rejects.toThrow(/crashed/i);
    expect(workers[0].terminate).toHaveBeenCalledTimes(1);

    const recovered = await controller.replay({ coreStep: 3 });
    expect(recovered.snapshot.step).toBe(3);
    expect(workers).toHaveLength(2);
    controller.terminate();
    expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeReplayRequests: 0 });
  });

  it("hard-terminates a timed-out request and clears its timer", async () => {
    vi.useFakeTimers();
    try {
      const worker = new RuntimeWorker();
      const controller = new TimelineReplayWorkerController(() => worker, 25);
      await controller.initialize(initialization());
      worker.suspended = true;
      const replay = controller.replay({ coreStep: 100 });
      const rejection = expect(replay).rejects.toThrow(/exceeded 25 ms/i);
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(25);
      await rejection;
      expect(worker.terminate).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
      expect(resourceDiagnostics.snapshot()).toMatchObject({ liveWorkers: 0, activeReplayRequests: 0 });
    } finally {
      vi.useRealTimers();
    }
  });
});
