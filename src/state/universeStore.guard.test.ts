import { beforeEach, describe, expect, it } from "vitest";
import type { Body } from "../physics/types";
import { useUniverseStore } from "./universeStore";

beforeEach(() => {
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    playing: false,
    simulationError: null,
    stepCount: 0,
    simulationTime: 0
  });
});

describe("universeStore runtime guards", () => {
  it("pauses before stepping when a parameter is invalid", () => {
    const bodiesBefore = useUniverseStore.getState().bodies;
    useUniverseStore.setState((state) => ({
      playing: true,
      params: { ...state.params, dt: Number.NaN }
    }));

    useUniverseStore.getState().advanceSimulation(1);

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(0);
    expect(state.simulationTime).toBe(0);
    expect(state.bodies).toBe(bodiesBefore);
    expect(state.simulationError).toMatchObject({
      code: "invalid-parameter",
      field: "dt"
    });
  });

  it("identifies an offending body before stepping", () => {
    useUniverseStore.setState((state) => ({
      playing: true,
      bodies: state.bodies?.map((body, index) =>
        index === 0
          ? { ...body, velocity: { x: Number.POSITIVE_INFINITY, y: 0 } }
          : body
      )
    }));

    useUniverseStore.getState().advanceSimulation(1);

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(0);
    expect(state.simulationError).toMatchObject({
      code: "invalid-body",
      bodyId: "sun",
      field: "velocity.x"
    });
  });

  it("does not commit a step that produces non-finite output", () => {
    const bodies: Body[] = [
      {
        id: "a",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 1e308,
        radius: 0.1,
        color: "#fff"
      },
      {
        id: "b",
        position: { x: 1, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 1e308,
        radius: 0.1,
        color: "#fff"
      }
    ];
    useUniverseStore.setState((state) => ({
      playing: true,
      bodies,
      params: {
        ...state.params,
        G: 1e308,
        dt: 0.01,
        gravityExponent: 2,
        softening: 0
      }
    }));

    useUniverseStore.getState().advanceSimulation(1);

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(0);
    expect(state.simulationTime).toBe(0);
    expect(state.bodies).toBe(bodies);
    expect(state.simulationError).toMatchObject({
      code: expect.stringMatching(/invalid-body|invalid-diagnostic/)
    });
  });

  it("keeps only valid completed steps when a later requested step fails", () => {
    const originalAdvance = useUniverseStore.getState().advanceSimulation;
    useUniverseStore.getState().advanceSimulation(1);
    const afterOne = useUniverseStore.getState();

    useUniverseStore.setState((state) => ({
      params: { ...state.params, dt: Number.NaN },
      playing: true
    }));
    originalAdvance(3);

    const failed = useUniverseStore.getState();
    expect(failed.stepCount).toBe(afterOne.stepCount);
    expect(failed.bodies).toBe(afterOne.bodies);
    expect(failed.playing).toBe(false);
  });

  it("can clear the error for editing and reset safely", () => {
    useUniverseStore.setState((state) => ({
      params: { ...state.params, dt: 0 },
      playing: true
    }));
    useUniverseStore.getState().advanceSimulation(1);
    expect(useUniverseStore.getState().simulationError).not.toBeNull();

    useUniverseStore.getState().clearSimulationError();
    expect(useUniverseStore.getState().simulationError).toBeNull();

    useUniverseStore.getState().reset();
    const reset = useUniverseStore.getState();
    expect(reset.simulationError).toBeNull();
    expect(reset.params.dt).toBeGreaterThan(0);
  });

  it("does not resume playback while an error is active", () => {
    useUniverseStore.setState((state) => ({
      params: { ...state.params, dt: 0 },
      playing: true
    }));
    useUniverseStore.getState().advanceSimulation(1);

    useUniverseStore.getState().togglePlaying();

    expect(useUniverseStore.getState().playing).toBe(false);
  });
});
