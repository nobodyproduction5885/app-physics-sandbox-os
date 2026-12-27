import { beforeEach, describe, expect, it } from "vitest";
import {
  createExperimentFile,
  serializeExperimentFile
} from "../experiments/experimentFile";
import { useUniverseStore } from "./universeStore";

beforeEach(() => {
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({ playing: false, playbackSpeed: 1 });
});

describe("universeStore deterministic controls", () => {
  it("advances an exact requested number of fixed steps", () => {
    const initial = useUniverseStore.getState();
    const dt = initial.params.dt;

    initial.advanceSimulation(3);

    const state = useUniverseStore.getState();
    expect(state.stepCount).toBe(3);
    expect(state.simulationTime).toBeCloseTo(dt * 3, 12);
  });

  it("single-step pauses playback and advances exactly once", () => {
    useUniverseStore.setState({ playing: true });

    useUniverseStore.getState().stepOnce();

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(1);
    expect(state.simulationTime).toBeCloseTo(state.params.dt, 12);
  });

  it("reset clears deterministic time counters for presets", () => {
    useUniverseStore.getState().advanceSimulation(5);
    useUniverseStore.getState().reset();

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(0);
    expect(state.simulationTime).toBe(0);
  });

  it("bounds playback speed", () => {
    useUniverseStore.getState().setPlaybackSpeed(100);
    expect(useUniverseStore.getState().playbackSpeed).toBe(8);

    useUniverseStore.getState().setPlaybackSpeed(0);
    expect(useUniverseStore.getState().playbackSpeed).toBe(0.1);
  });
});

describe("universeStore experiment imports", () => {
  it("leaves the exact active state untouched when validation fails", () => {
    const before = useUniverseStore.getState();

    const result = before.importExperimentText("{invalid-json");

    expect(result.ok).toBe(false);
    expect(useUniverseStore.getState()).toBe(before);
  });

  it("applies a valid experiment in one paused state transition", () => {
    const file = createExperimentFile(
      {
        params: {
          G: 0.25,
          gravityExponent: 2,
          dt: 0.01,
          softening: 0.2
        },
        bodies: [
          {
            id: "imported",
            position: { x: 12, y: -4 },
            velocity: { x: 1, y: 2 },
            mass: 5,
            radius: 3,
            color: "#abcdef"
          }
        ],
        viewport: { zoom: 2, panX: 30, panY: -10 },
        stepCount: 42,
        simulationTime: 0.42,
        playbackSpeed: 2
      },
      "2026-07-12T19:00:00.000Z"
    );

    const result = useUniverseStore
      .getState()
      .importExperimentText(serializeExperimentFile(file));

    expect(result.ok).toBe(true);
    const state = useUniverseStore.getState();
    expect(state.simulationType).toBe("nbody");
    expect(state.playing).toBe(false);
    expect(state.params).toEqual(file.params);
    expect(state.bodies).toEqual(file.bodies);
    expect(state.viewport).toEqual(file.viewport);
    expect(state.stepCount).toBe(42);
    expect(state.simulationTime).toBe(0.42);
    expect(state.playbackSpeed).toBe(2);
    expect(state.qubits).toBeUndefined();
    expect(state.fluidGrid).toBeUndefined();
    expect(state.importedBaseline).not.toBeNull();
    expect(state.simulationSnapshot).toMatchObject({ time: 0.42, step: 42 });

    state.advanceSimulation(1);
    const resumed = useUniverseStore.getState();
    expect(resumed.simulationTime).toBeGreaterThan(0.42);
    expect(resumed.simulationSnapshot?.time).toBe(resumed.simulationTime);
    expect(resumed.simulationSnapshot?.step).toBeGreaterThan(42);
  });

  it("resets an imported experiment to its imported baseline", () => {
    const file = createExperimentFile(
      {
        params: { G: 0.2, gravityExponent: 2, dt: 0.01, softening: 0.1 },
        bodies: [
          {
            id: "baseline",
            position: { x: 20, y: 0 },
            velocity: { x: 0, y: 3 },
            mass: 2,
            radius: 2,
            color: "#ffffff"
          }
        ],
        viewport: { zoom: 3, panX: 5, panY: 6 },
        stepCount: 7,
        simulationTime: 0.07,
        playbackSpeed: 1.5
      },
      "2026-07-12T19:00:00.000Z"
    );

    useUniverseStore
      .getState()
      .importExperimentText(serializeExperimentFile(file));
    useUniverseStore.getState().advanceSimulation(5);
    useUniverseStore.getState().setViewport({ panX: 999 });
    useUniverseStore.getState().reset();

    const reset = useUniverseStore.getState();
    expect(reset.bodies).toEqual(file.bodies);
    expect(reset.viewport).toEqual(file.viewport);
    expect(reset.stepCount).toBe(file.stepCount);
    expect(reset.simulationTime).toBe(file.simulationTime);
    expect(reset.playbackSpeed).toBe(file.playbackSpeed);
  });

  it("clears an imported baseline when a catalog preset is loaded", () => {
    const file = createExperimentFile(
      {
        params: { G: 0.1, gravityExponent: 2, dt: 0.01, softening: 0.1 },
        bodies: [
          {
            id: "temporary",
            position: { x: 0, y: 0 },
            velocity: { x: 0, y: 0 },
            mass: 1,
            radius: 1,
            color: "#fff"
          }
        ],
        viewport: { zoom: 4, panX: 0, panY: 0 },
        stepCount: 0,
        simulationTime: 0,
        playbackSpeed: 1
      },
      "2026-07-12T19:00:00.000Z"
    );

    useUniverseStore
      .getState()
      .importExperimentText(serializeExperimentFile(file));
    useUniverseStore.getState().loadPreset("inverse-cube");

    expect(useUniverseStore.getState().importedBaseline).toBeNull();
  });
});
