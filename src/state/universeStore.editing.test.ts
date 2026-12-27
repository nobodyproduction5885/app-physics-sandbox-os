import { beforeEach, describe, expect, it } from "vitest";
import { readTrailChronologically, type SimulationEvent } from "../simulation/core";
import { useUniverseStore } from "./universeStore";

const retainedEvent: SimulationEvent = {
  id: "live-command-1-impulse",
  type: "impulse",
  simulationTime: 0,
  involvedBodyIds: ["p1"],
  measurements: { magnitude: 1 },
  explanation: "Command evidence retained from before a reload boundary.",
  source: "orbital-lab.commands/1"
};

beforeEach(() => {
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    playing: false,
    activeTool: "select",
    measurement: null,
    editPast: [],
    editFuture: [],
    simulationEvents: [retainedEvent]
  });
  useUniverseStore.setState((state) => ({
    params: {
      ...state.params,
      G: 0,
      collisionPolicy: "pass-through"
    }
  }));
});

function runThenPause(steps = 3) {
  const store = useUniverseStore.getState();
  store.togglePlaying();
  expect(useUniverseStore.getState().playing).toBe(true);
  useUniverseStore.getState().advanceSimulation(steps);
  useUniverseStore.getState().togglePlaying();

  const state = useUniverseStore.getState();
  expect(state.playing).toBe(false);
  return {
    simulationTime: state.simulationTime,
    stepCount: state.stepCount,
    simulationEvents: state.simulationEvents
  };
}

describe("universeStore direct body editing", () => {
  it("creates a selected body with a supplied velocity", () => {
    const beforeCount = useUniverseStore.getState().bodies?.length ?? 0;

    useUniverseStore.getState().addBody(
      { x: 12, y: -3 },
      { x: 1.5, y: 2.5 }
    );

    const state = useUniverseStore.getState();
    expect(state.bodies).toHaveLength(beforeCount + 1);
    const created = state.bodies?.find((body) => body.id === state.selectedBodyId);
    expect(created?.position).toEqual({ x: 12, y: -3 });
    expect(created?.velocity).toEqual({ x: 1.5, y: 2.5 });
    expect(state.editPast).toHaveLength(1);
  });

  it("rejects invalid body edits", () => {
    const body = useUniverseStore.getState().bodies?.[0];
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().updateBody(body.id, { mass: 0 });

    const unchanged = useUniverseStore
      .getState()
      .bodies?.find((candidate) => candidate.id === body.id);
    expect(unchanged?.mass).toBe(body.mass);
    expect(useUniverseStore.getState().editPast).toHaveLength(0);
  });

  it("undoes and redoes a body edit without changing simulation time", () => {
    const body = useUniverseStore.getState().bodies?.[0];
    expect(body).toBeDefined();
    if (!body) return;

    const simulationTime = useUniverseStore.getState().simulationTime;
    useUniverseStore.getState().updateBody(body.id, {
      position: { x: body.position.x + 10, y: body.position.y - 5 }
    });
    expect(
      useUniverseStore.getState().bodies?.find((candidate) => candidate.id === body.id)
        ?.position
    ).toEqual({ x: body.position.x + 10, y: body.position.y - 5 });

    useUniverseStore.getState().undoEdit();
    expect(
      useUniverseStore.getState().bodies?.find((candidate) => candidate.id === body.id)
        ?.position
    ).toEqual(body.position);
    expect(useUniverseStore.getState().simulationTime).toBe(simulationTime);

    useUniverseStore.getState().redoEdit();
    expect(
      useUniverseStore.getState().bodies?.find((candidate) => candidate.id === body.id)
        ?.position
    ).toEqual({ x: body.position.x + 10, y: body.position.y - 5 });
    expect(useUniverseStore.getState().simulationTime).toBe(simulationTime);
  });

  it("duplicates and deletes bodies through reversible edits", () => {
    const body = useUniverseStore.getState().bodies?.[0];
    const beforeCount = useUniverseStore.getState().bodies?.length ?? 0;
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().duplicateBody(body.id);
    const duplicateId = useUniverseStore.getState().selectedBodyId;
    expect(useUniverseStore.getState().bodies).toHaveLength(beforeCount + 1);
    expect(duplicateId).not.toBe(body.id);

    if (!duplicateId) return;
    useUniverseStore.getState().removeBody(duplicateId);
    expect(useUniverseStore.getState().bodies).toHaveLength(beforeCount);

    useUniverseStore.getState().undoEdit();
    expect(useUniverseStore.getState().bodies).toHaveLength(beforeCount + 1);
  });

  it("keeps a paused duplicate undoable after running without rewinding time", () => {
    const body = useUniverseStore.getState().bodies?.[0];
    const beforeCount = useUniverseStore.getState().bodies?.length ?? 0;
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().duplicateBody(body.id);
    expect(useUniverseStore.getState().editPast).toHaveLength(1);

    const afterRun = runThenPause();
    expect(useUniverseStore.getState().editPast).toHaveLength(1);

    useUniverseStore.getState().undoEdit();
    const afterUndo = useUniverseStore.getState();
    expect(afterUndo.bodies).toHaveLength(beforeCount);
    expect(afterUndo.simulationTime).toBe(afterRun.simulationTime);
    expect(afterUndo.stepCount).toBe(afterRun.stepCount);
    expect(afterUndo.simulationEvents).toEqual(afterRun.simulationEvents);
  });

  it("keeps a paused mass edit undoable after running at the current time", () => {
    const body = useUniverseStore.getState().bodies?.[1];
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().updateBody(body.id, { mass: body.mass * 3 });
    const afterRun = runThenPause();

    useUniverseStore.getState().undoEdit();
    const afterUndo = useUniverseStore.getState();
    expect(afterUndo.bodies?.find((candidate) => candidate.id === body.id)?.mass).toBe(
      body.mass
    );
    expect(afterUndo.simulationTime).toBe(afterRun.simulationTime);
    expect(afterUndo.stepCount).toBe(afterRun.stepCount);
    expect(afterUndo.simulationEvents).toEqual(afterRun.simulationEvents);
  });

  it("keeps a paused impulse undoable and retains event evidence after running", () => {
    const body = useUniverseStore.getState().bodies?.[1];
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().applyImpulse(body.id, { x: body.mass, y: -body.mass });
    expect(useUniverseStore.getState().simulationEvents).toContainEqual(retainedEvent);
    expect(
      useUniverseStore.getState().simulationEvents.some((event) => event.type === "impulse")
    ).toBe(true);
    expect(
      useUniverseStore
        .getState()
        .simulationEvents.filter((event) => event.source === "orbital-lab.commands/1")
        .map((event) => event.id)
    ).toEqual(["live-command-1-impulse", "live-command-2-impulse"]);

    const afterRun = runThenPause();

    useUniverseStore.getState().undoEdit();
    const afterUndo = useUniverseStore.getState();
    expect(
      afterUndo.bodies?.find((candidate) => candidate.id === body.id)?.velocity
    ).toEqual(body.velocity);
    expect(afterUndo.simulationTime).toBe(afterRun.simulationTime);
    expect(afterUndo.stepCount).toBe(afterRun.stepCount);
    expect(afterUndo.simulationEvents).toEqual(afterRun.simulationEvents);
  });

  it("rebases a paused body edit immediately and continues from the nonzero time", () => {
    const afterRun = runThenPause(5);
    const body = useUniverseStore.getState().bodies?.[1];
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().updateBody(body.id, {
      mass: body.mass * 1.25,
      velocity: { x: body.velocity.x + 0.5, y: body.velocity.y - 0.25 }
    });

    const rebased = useUniverseStore.getState();
    expect(rebased.simulationTime).toBe(afterRun.simulationTime);
    expect(rebased.simulationSnapshot?.time).toBe(afterRun.simulationTime);
    expect(rebased.simulationSnapshot?.step).toBe(
      afterRun.stepCount * (rebased.params.substeps ?? 1)
    );
    expect(rebased.simulationSnapshot?.metrics.energyDrift).toBe(0);
    expect(rebased.simulationSnapshot?.metrics.conservation).toEqual(
      rebased.simulationSnapshot?.metrics.baseline
    );
    expect(
      Object.values(rebased.simulationSnapshot?.trails ?? {}).every((trail) =>
        readTrailChronologically(trail).every(
          (point) => point.time === afterRun.simulationTime
        )
      )
    ).toBe(true);

    rebased.advanceSimulation(2);
    const continued = useUniverseStore.getState();
    expect(continued.simulationTime).toBeGreaterThan(afterRun.simulationTime);
    expect(continued.simulationSnapshot?.time).toBe(continued.simulationTime);
  });

  it("timestamps a nonzero-time impulse and keeps undo/redo continuation monotonic", () => {
    const afterRun = runThenPause(4);
    const body = useUniverseStore.getState().bodies?.[1];
    expect(body).toBeDefined();
    if (!body) return;

    useUniverseStore.getState().applyImpulse(body.id, { x: body.mass, y: 0 });
    const afterImpulse = useUniverseStore.getState();
    const impulse = afterImpulse.simulationEvents.findLast(
      (event) => event.type === "impulse"
    );
    expect(impulse?.simulationTime).toBe(afterRun.simulationTime);
    expect(afterImpulse.simulationSnapshot?.time).toBe(afterRun.simulationTime);
    expect(afterImpulse.simulationSnapshot?.metrics.energyDrift).toBe(0);

    afterImpulse.advanceSimulation(2);
    const beforeUndoTime = useUniverseStore.getState().simulationTime;
    useUniverseStore.getState().undoEdit();
    expect(useUniverseStore.getState().simulationTime).toBe(beforeUndoTime);
    expect(useUniverseStore.getState().simulationSnapshot?.time).toBe(beforeUndoTime);

    useUniverseStore.getState().redoEdit();
    expect(useUniverseStore.getState().simulationTime).toBe(beforeUndoTime);
    expect(useUniverseStore.getState().simulationSnapshot?.time).toBe(beforeUndoTime);

    useUniverseStore.getState().advanceSimulation(1);
    const continued = useUniverseStore.getState();
    expect(continued.simulationTime).toBeGreaterThan(beforeUndoTime);
    expect(continued.simulationSnapshot?.time).toBe(continued.simulationTime);
    expect(new Set(continued.simulationEvents.map((event) => event.id)).size).toBe(
      continued.simulationEvents.length
    );
  });

  it("keeps the newest same-time command evidence unique after the event bound rolls", () => {
    const body = useUniverseStore.getState().bodies?.[1];
    expect(body).toBeDefined();
    if (!body) return;

    for (let index = 0; index < 125; index += 1) {
      useUniverseStore.getState().applyImpulse(body.id, { x: body.mass * 0.001, y: 0 });
    }

    const commandEvents = useUniverseStore
      .getState()
      .simulationEvents.filter((event) => event.source === "orbital-lab.commands/1");
    expect(commandEvents).toHaveLength(120);
    expect(new Set(commandEvents.map((event) => event.id)).size).toBe(120);
    expect(commandEvents[0]?.id).toBe("live-command-7-impulse");
    expect(commandEvents.at(-1)?.id).toBe("live-command-126-impulse");
  });
});
