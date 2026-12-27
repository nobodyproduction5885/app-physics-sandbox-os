import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Body } from "../physics/types";
import { readTrailChronologically, type SimulationEvent } from "../simulation/core";
import {
  SimulationWorkerRuntime,
  type WorkerRequest,
  type WorkerResponse
} from "../simulation/workers";
import { liveWorkerTransport } from "../simulation/workers/liveWorkerTransport";
import { useUniverseStore } from "./universeStore";

const resumedBodies: Body[] = [
  {
    id: "resume-a",
    mass: 5,
    radius: 3,
    color: "#ffcc66",
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 }
  },
  {
    id: "resume-b",
    mass: 2,
    radius: 3,
    color: "#66ccff",
    position: { x: 1, y: 0 },
    velocity: { x: 0, y: 0 }
  }
];

const retainedResumeEvent: SimulationEvent = {
  id: "event:v2:900:closest-approach:resume-a-resume-b",
  type: "closest-approach",
  simulationTime: 124,
  involvedBodyIds: ["resume-a", "resume-b"],
  measurements: { distance: 2 },
  explanation: "Evidence retained from before the resume boundary.",
  source: "orbital-lab.events/1"
};

const retainedCoreCollision: SimulationEvent = {
  id: "event:v2:1001:merge:8-resume-a-8-resume-b",
  type: "merge",
  simulationTime: 124.5,
  involvedBodyIds: ["resume-a", "resume-b"],
  measurements: { combinedMass: 7 },
  explanation: "Retained collision evidence from a prior higher-substep run.",
  source: "orbital-lab.events/1"
};

class BrowserWorkerMock {
  public static readonly instances: BrowserWorkerMock[] = [];
  public static responseTransform: (response: WorkerResponse) => WorkerResponse =
    (response) => response;
  public onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly messages: WorkerRequest[] = [];
  public readonly terminate = vi.fn();
  private readonly runtime = new SimulationWorkerRuntime();

  public constructor(_url: URL, _options?: WorkerOptions) {
    void _url;
    void _options;
    BrowserWorkerMock.instances.push(this);
  }

  public postMessage(message: WorkerRequest): void {
    this.messages.push(message);
    const response = BrowserWorkerMock.responseTransform(this.runtime.handle(message));
    queueMicrotask(() => {
      this.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
    });
  }
}

function seedResumedCollisionState(): void {
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    bodies: resumedBodies.map((body) => ({
      ...body,
      position: { ...body.position },
      velocity: { ...body.velocity }
    })),
    params: {
      ...state.params,
      G: 0,
      dt: 0.5,
      substeps: 2,
      collisionPolicy: "merge",
      integrator: "velocity-verlet"
    },
    playing: false,
    stepCount: 500,
    simulationTime: 125,
    selectedBodyId: "resume-b",
    simulationSnapshot: null,
    simulationEvents: [retainedResumeEvent, retainedCoreCollision],
    simulationError: null,
    liveSimulationRevision: state.liveSimulationRevision + 1
  }));
}

function seedFiniteInstabilityState(): void {
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    bodies: [
      {
        id: "overflow-a",
        mass: 1e300,
        radius: 0.1,
        color: "#ffcc66",
        position: { x: -0.5, y: 0 },
        velocity: { x: 0, y: 0 }
      },
      {
        id: "overflow-b",
        mass: 1e300,
        radius: 0.1,
        color: "#66ccff",
        position: { x: 0.5, y: 0 },
        velocity: { x: 0, y: 0 }
      }
    ],
    params: {
      ...state.params,
      G: 1,
      dt: 1e9,
      softening: 0,
      substeps: 1,
      collisionPolicy: "pass-through",
      integrator: "velocity-verlet"
    },
    playing: true,
    stepCount: 0,
    simulationTime: 0,
    selectedBodyId: "overflow-b",
    simulationSnapshot: null,
    simulationEvents: [],
    simulationError: null,
    liveSimulationRevision: state.liveSimulationRevision + 1
  }));
}

function seedSecondStepInstabilityState(): void {
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    bodies: [
      {
        id: "second-step-overflow",
        mass: 1e-308,
        radius: 0.1,
        color: "#ffcc66",
        position: { x: 0, y: 0 },
        velocity: { x: 9e298, y: 0 }
      }
    ],
    params: {
      ...state.params,
      G: 0,
      dt: 1e9,
      softening: 0,
      substeps: 1,
      collisionPolicy: "pass-through",
      integrator: "velocity-verlet"
    },
    playing: true,
    stepCount: 0,
    simulationTime: 0,
    selectedBodyId: "second-step-overflow",
    simulationSnapshot: null,
    simulationEvents: [],
    simulationError: null,
    liveSimulationRevision: state.liveSimulationRevision + 1
  }));
}

describe("live universe worker transport", () => {
  beforeEach(() => {
    liveWorkerTransport.terminate();
    BrowserWorkerMock.instances.length = 0;
    BrowserWorkerMock.responseTransform = (response) => response;
    vi.stubGlobal("Worker", BrowserWorkerMock);
    useUniverseStore.getState().loadPreset("circular-two-body");
    useUniverseStore.setState({
      playing: false,
      simulationSnapshot: null,
      simulationEvents: [],
      simulationError: null
    });
  });

  afterEach(() => {
    liveWorkerTransport.terminate();
    vi.unstubAllGlobals();
  });

  it("dispatches n-body steps through the dedicated worker before applying the returned snapshot", async () => {
    const before = useUniverseStore.getState();

    before.advanceSimulation(1);

    // The store does not synchronously advance while a usable Worker exists.
    expect(useUniverseStore.getState().stepCount).toBe(before.stepCount);
    await vi.waitFor(() => {
      expect(useUniverseStore.getState().stepCount).toBe(before.stepCount + 1);
    });

    const worker = BrowserWorkerMock.instances[0];
    expect(worker.messages.map((message) => message.type)).toEqual([
      "initialize",
      "advance"
    ]);
    expect(useUniverseStore.getState().simulationSnapshot?.step).toBeGreaterThan(0);
  });

  it("validates queued Worker batches against the latest accepted snapshot", async () => {
    const before = useUniverseStore.getState();

    before.advanceSimulation(8);
    before.advanceSimulation(8);

    await vi.waitFor(() => {
      expect(useUniverseStore.getState().stepCount).toBe(before.stepCount + 16);
    });

    const worker = BrowserWorkerMock.instances[0];
    expect(worker.messages.map((message) => message.type)).toEqual([
      "initialize",
      "advance",
      "advance"
    ]);
    expect(useUniverseStore.getState().simulationError).toBeNull();
    expect(useUniverseStore.getState().simulationSnapshot?.step).toBe(16);
    expect(useUniverseStore.getState().simulationTime).toBeCloseTo(0.256, 12);
  });

  it("rejects a finite-source integration instability identically in Worker and fallback paths", async () => {
    seedFiniteInstabilityState();
    const initialBodies = useUniverseStore.getState().bodies;
    useUniverseStore.getState().advanceSimulation(1);
    await vi.waitFor(() => {
      expect(useUniverseStore.getState().simulationError).not.toBeNull();
    });

    const workerFailure = useUniverseStore.getState();
    const workerResult = {
      bodies: workerFailure.bodies,
      playing: workerFailure.playing,
      stepCount: workerFailure.stepCount,
      simulationTime: workerFailure.simulationTime,
      simulationSnapshot: workerFailure.simulationSnapshot,
      simulationEvents: workerFailure.simulationEvents,
      selectedBodyId: workerFailure.selectedBodyId
    };
    expect(workerResult).toMatchObject({
      bodies: initialBodies,
      playing: false,
      stepCount: 0,
      simulationTime: 0,
      simulationSnapshot: null,
      simulationEvents: [],
      selectedBodyId: "overflow-b"
    });
    expect(workerFailure.simulationError).toMatchObject({
      code: "engine-error",
      message: expect.stringMatching(/non-finite|must be finite|core step/i)
    });

    liveWorkerTransport.terminate();
    vi.stubGlobal("Worker", undefined);
    seedFiniteInstabilityState();
    useUniverseStore.getState().advanceSimulation(1);

    const fallbackFailure = useUniverseStore.getState();
    expect({
      bodies: fallbackFailure.bodies,
      playing: fallbackFailure.playing,
      stepCount: fallbackFailure.stepCount,
      simulationTime: fallbackFailure.simulationTime,
      simulationSnapshot: fallbackFailure.simulationSnapshot,
      simulationEvents: fallbackFailure.simulationEvents,
      selectedBodyId: fallbackFailure.selectedBodyId
    }).toEqual(workerResult);
    expect(fallbackFailure.simulationError).toMatchObject({
      code: "invalid-diagnostic",
      message: expect.stringMatching(/non-finite/i)
    });
  });

  it("rejects an instability inside one multi-step chunk atomically in both paths", async () => {
    seedSecondStepInstabilityState();
    const initialBodies = useUniverseStore.getState().bodies;
    useUniverseStore.getState().advanceSimulation(2);
    await vi.waitFor(() => {
      expect(useUniverseStore.getState().simulationError).not.toBeNull();
    });

    const workerFailure = useUniverseStore.getState();
    const workerResult = {
      bodies: workerFailure.bodies,
      playing: workerFailure.playing,
      stepCount: workerFailure.stepCount,
      simulationTime: workerFailure.simulationTime,
      simulationSnapshot: workerFailure.simulationSnapshot,
      simulationEvents: workerFailure.simulationEvents
    };
    expect(workerResult).toMatchObject({
      bodies: initialBodies,
      playing: false,
      stepCount: 0,
      simulationTime: 0,
      simulationSnapshot: null,
      simulationEvents: []
    });
    expect(workerFailure.simulationError).toMatchObject({
      code: "engine-error",
      message: expect.stringMatching(/non-finite|must be finite/i)
    });

    liveWorkerTransport.terminate();
    vi.stubGlobal("Worker", undefined);
    seedSecondStepInstabilityState();
    useUniverseStore.getState().advanceSimulation(2);
    const fallbackFailure = useUniverseStore.getState();

    expect({
      bodies: fallbackFailure.bodies,
      playing: fallbackFailure.playing,
      stepCount: fallbackFailure.stepCount,
      simulationTime: fallbackFailure.simulationTime,
      simulationSnapshot: fallbackFailure.simulationSnapshot,
      simulationEvents: fallbackFailure.simulationEvents
    }).toEqual(workerResult);
    expect(fallbackFailure.simulationError).toMatchObject({
      code: "invalid-diagnostic",
      message: expect.stringMatching(/non-finite/i)
    });
  });

  it("seeds resumed time and microsteps identically through the Worker and synchronous fallback", async () => {
    seedResumedCollisionState();
    const existingEventIds = new Set(
      useUniverseStore.getState().simulationEvents.map((event) => event.id)
    );

    useUniverseStore.getState().advanceSimulation(1);
    await vi.waitFor(() => {
      expect(useUniverseStore.getState().stepCount).toBe(501);
    });

    const worker = BrowserWorkerMock.instances[0];
    const initialize = worker.messages.find((message) => message.type === "initialize");
    expect(initialize).toMatchObject({
      type: "initialize",
      snapshot: { time: 125, step: 1_001, selectedBodyIds: ["resume-b"] }
    });

    const workerState = useUniverseStore.getState();
    const workerSnapshot = workerState.simulationSnapshot;
    expect(workerSnapshot).not.toBeNull();
    if (!workerSnapshot) return;
    expect(workerState.simulationTime).toBe(workerSnapshot.time);
    expect(workerState.simulationTime).toBeGreaterThan(125);
    expect(workerSnapshot.step).toBeGreaterThan(1_001);

    const emittedEvents = workerState.simulationEvents.filter(
      (event) => !existingEventIds.has(event.id)
    );
    expect(emittedEvents.length).toBeGreaterThan(0);
    expect(emittedEvents.every((event) => event.simulationTime >= 125)).toBe(true);
    expect(emittedEvents.some((event) => event.type === "merge")).toBe(true);
    expect(
      Object.values(workerSnapshot.trails)
        .flatMap((trail) => readTrailChronologically(trail))
        .every((point) => point.time >= 125)
    ).toBe(true);
    expect(new Set(workerState.simulationEvents.map((event) => event.id)).size).toBe(
      workerState.simulationEvents.length
    );

    const workerResult = {
      bodies: workerState.bodies,
      simulationTime: workerState.simulationTime,
      coreStep: workerSnapshot.step,
      selectedBodyId: workerState.selectedBodyId,
      events: workerState.simulationEvents,
      trails: workerSnapshot.trails,
      metrics: workerSnapshot.metrics
    };

    liveWorkerTransport.terminate();
    vi.stubGlobal("Worker", undefined);
    seedResumedCollisionState();
    useUniverseStore.getState().advanceSimulation(1);

    const fallbackState = useUniverseStore.getState();
    const fallbackSnapshot = fallbackState.simulationSnapshot;
    expect(fallbackSnapshot).not.toBeNull();
    if (!fallbackSnapshot) return;
    expect({
      bodies: fallbackState.bodies,
      simulationTime: fallbackState.simulationTime,
      coreStep: fallbackSnapshot.step,
      selectedBodyId: fallbackState.selectedBodyId,
      events: fallbackState.simulationEvents,
      trails: fallbackSnapshot.trails,
      metrics: fallbackSnapshot.metrics
    }).toEqual(workerResult);
  });

  it.each(["snapshot", "events", "trails"] as const)(
    "rejects a current-revision Worker response with backward %s evidence",
    async (corruption) => {
      seedResumedCollisionState();
      useUniverseStore.setState({ playing: true });
      const before = useUniverseStore.getState();
      BrowserWorkerMock.responseTransform = (response) => {
        if (response.type !== "advanced") return response;
        if (corruption === "snapshot") {
          return {
            ...response,
            snapshot: { ...response.snapshot, time: 124, step: 1_000 }
          };
        }
        if (corruption === "events") {
          return {
            ...response,
            events: [
              {
                id: "event:v2:1002:collision:8-resume-a-8-resume-b",
                type: "collision",
                simulationTime: 124,
                involvedBodyIds: ["resume-a", "resume-b"],
                measurements: {},
                explanation: "Corrupt backward event injected by the Worker mock.",
                source: "orbital-lab.events/1"
              }
            ]
          };
        }

        const [bodyId, trail] = Object.entries(response.snapshot.trails)[0] ?? [];
        if (!bodyId || !trail) return response;
        return {
          ...response,
          snapshot: {
            ...response.snapshot,
            trails: {
              ...response.snapshot.trails,
              [bodyId]: {
                ...trail,
                points: trail.points.map((point) =>
                  point ? { ...point, time: 124 } : point
                )
              }
            }
          }
        };
      };

      before.advanceSimulation(1);
      await vi.waitFor(() => {
        expect(useUniverseStore.getState().simulationError).not.toBeNull();
      });

      const rejected = useUniverseStore.getState();
      expect(rejected.playing).toBe(false);
      expect(rejected.simulationTime).toBe(125);
      expect(rejected.stepCount).toBe(500);
      expect(rejected.bodies).toEqual(before.bodies);
      expect(rejected.simulationSnapshot).toBeNull();
      expect(rejected.simulationEvents).toEqual(before.simulationEvents);
      expect(rejected.simulationError?.message).toMatch(/live execution returned|trail/i);
    }
  );

  it("rejects a high-time Worker rollback even when it is within the equality tolerance", async () => {
    seedResumedCollisionState();
    const highTime = 1_000_000_000_000_000;
    useUniverseStore.setState({
      playing: true,
      simulationTime: highTime,
      simulationEvents: []
    });
    const before = useUniverseStore.getState();
    BrowserWorkerMock.responseTransform = (response) => response.type === "advanced"
      ? {
          ...response,
          snapshot: {
            ...response.snapshot,
            time: highTime - 0.125
          }
        }
      : response;

    before.advanceSimulation(1);
    await vi.waitFor(() => {
      expect(useUniverseStore.getState().simulationError).not.toBeNull();
    });

    const rejected = useUniverseStore.getState();
    expect(rejected.simulationTime).toBe(highTime);
    expect(rejected.stepCount).toBe(before.stepCount);
    expect(rejected.bodies).toEqual(before.bodies);
    expect(rejected.simulationError?.message).toMatch(/non-monotonic|unexpected simulation time/i);
  });
});
