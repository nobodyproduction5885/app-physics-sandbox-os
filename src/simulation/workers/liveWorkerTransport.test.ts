import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationDefinition,
  type SimulationSnapshot
} from "../core";
import type { WorkerRequest, WorkerResponse } from "./protocol";
import {
  LiveWorkerTransport,
  type LiveWorkerAdvanceRequest,
  type SimulationWorkerPort
} from "./liveWorkerTransport";

class FakeWorker implements SimulationWorkerPort {
  public onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly messages: WorkerRequest[] = [];
  public readonly terminate = vi.fn();

  public postMessage(message: WorkerRequest): void {
    this.messages.push(message);
  }

  public respond(message: WorkerResponse): void {
    this.onmessage?.({ data: message } as MessageEvent<WorkerResponse>);
  }
}

function definition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "live-worker-transport-test",
    bodies: [
      {
        id: "primary",
        mass: 500,
        radius: 3,
        fixed: true,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 }
      },
      {
        id: "orbiter",
        mass: 1,
        radius: 1,
        position: { x: 20, y: 0 },
        velocity: { x: 0, y: 5 }
      }
    ],
    forceModel: {
      gravity: { kind: "gravity", strength: 0.1, exponent: 2, softening: 0 }
    },
    collisionPolicy: { type: "pass-through" }
  };
}

function request(
  simulation: SimulationDefinition,
  snapshot: SimulationSnapshot,
  revision: number,
  logicalSteps: number,
  onAdvanced = vi.fn(() => revision + 1),
  onFailure = vi.fn(),
  onUnavailable = vi.fn()
): LiveWorkerAdvanceRequest {
  return {
    revision,
    definition: simulation,
    snapshot,
    logicalSteps,
    onAdvanced,
    onFailure,
    onUnavailable
  };
}

describe("LiveWorkerTransport", () => {
  it("initializes once, serializes interactive batches, and applies each snapshot in order", () => {
    const worker = new FakeWorker();
    const transport = new LiveWorkerTransport(() => worker);
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const onAdvanced = vi.fn(() => 1);

    expect(transport.advance(request(simulation, initial, 0, 16, onAdvanced))).toBe(true);
    expect(worker.messages).toHaveLength(1);
    const initialize = worker.messages[0];
    expect(initialize.type).toBe("initialize");
    if (initialize.type !== "initialize") throw new Error("expected initialize");

    worker.respond({
      requestId: initialize.requestId,
      type: "initialized",
      definition: simulation,
      snapshot: initial
    });
    const firstAdvance = worker.messages[1];
    expect(firstAdvance).toMatchObject({ type: "advance", logicalSteps: 8 });
    if (firstAdvance.type !== "advance") throw new Error("expected advance");

    const afterFirst = advanceSimulation(initial, simulation, 8);
    worker.respond({
      requestId: firstAdvance.requestId,
      type: "advanced",
      operationId: firstAdvance.operationId,
      snapshot: afterFirst.snapshot,
      events: afterFirst.events
    });

    expect(onAdvanced).toHaveBeenCalledWith(afterFirst.snapshot, afterFirst.events, 8, 0);
    const secondAdvance = worker.messages[2];
    expect(secondAdvance).toMatchObject({ type: "advance", logicalSteps: 8 });
    if (secondAdvance.type !== "advance") throw new Error("expected advance");

    const afterSecond = advanceSimulation(afterFirst.snapshot, simulation, 8);
    worker.respond({
      requestId: secondAdvance.requestId,
      type: "advanced",
      operationId: secondAdvance.operationId,
      snapshot: afterSecond.snapshot,
      events: afterSecond.events
    });

    expect(onAdvanced).toHaveBeenLastCalledWith(afterSecond.snapshot, afterSecond.events, 8, 1);
  });

  it("cancels stale work so a late response cannot overwrite the current scene", () => {
    const worker = new FakeWorker();
    const transport = new LiveWorkerTransport(() => worker);
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const onAdvanced = vi.fn(() => 1);

    transport.advance(request(simulation, initial, 0, 1, onAdvanced));
    const initialize = worker.messages[0];
    if (initialize.type !== "initialize") throw new Error("expected initialize");
    worker.respond({
      requestId: initialize.requestId,
      type: "initialized",
      definition: simulation,
      snapshot: initial
    });
    const advance = worker.messages[1];
    if (advance.type !== "advance") throw new Error("expected advance");

    transport.cancel();
    expect(worker.messages.at(-1)).toMatchObject({
      type: "cancel",
      operationId: advance.operationId
    });

    const result = advanceSimulation(initial, simulation, 1);
    worker.respond({
      requestId: advance.requestId,
      type: "advanced",
      operationId: advance.operationId,
      snapshot: result.snapshot,
      events: result.events
    });

    expect(onAdvanced).not.toHaveBeenCalled();
  });

  it("returns an explicit synchronous-fallback signal only when no Worker can be created", () => {
    const transport = new LiveWorkerTransport(() => null);
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const onUnavailable = vi.fn();

    expect(
      transport.advance(request(simulation, initial, 0, 1, vi.fn(() => 1), vi.fn(), onUnavailable))
    ).toBe(false);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  it("routes a worker load failure to the explicit unavailable callback", () => {
    const worker = new FakeWorker();
    const transport = new LiveWorkerTransport(() => worker);
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const onUnavailable = vi.fn();

    transport.advance(request(simulation, initial, 3, 2, vi.fn(() => 4), vi.fn(), onUnavailable));
    worker.onerror?.({} as ErrorEvent);

    expect(onUnavailable).toHaveBeenCalledWith(2, 3);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});
