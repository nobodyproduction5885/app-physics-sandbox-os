import { afterEach, describe, expect, it } from "vitest";
import { createEditorSession } from "./editorSession";
import {
  applyAtomicEditorTransaction,
  screenRectangleToWorld,
  selectBodyIdsInRectangle
} from "./groupTransactions";
import { installLiveTimelineRecorder } from "../../experiments/timeline/liveTimelineRecorder";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot
} from "../../simulation/liveAdapter";
import { useUniverseStudioStore } from "../../state/universeStudioStore";
import { useUniverseStore } from "../../state/universeStore";
import type { Body, UniverseParams } from "../../physics/types";

const bodies: Body[] = [
  { id: "a", mass: 2, radius: 1, position: { x: -2, y: 0 }, velocity: { x: 0, y: 1 }, color: "#fff" },
  { id: "b", mass: 1, radius: 1, position: { x: 2, y: 0 }, velocity: { x: 0, y: -1 }, color: "#0ff" },
  { id: "c", mass: 1, radius: 1, position: { x: 20, y: 20 }, velocity: { x: 0, y: 0 }, color: "#f0f" }
];

const params: UniverseParams = {
  G: 1,
  gravityExponent: 2,
  dt: 0.01,
  softening: 0,
  collisionPolicy: "pass-through",
  integrator: "velocity-verlet",
  substeps: 2
};

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
});

describe("advanced editor transactions", () => {
  it("selects a transformed screen rectangle deterministically", () => {
    const world = screenRectangleToWorld(
      { start: { x: 40, y: 40 }, end: { x: 60, y: 60 } },
      { width: 100, height: 100, zoom: 5, panX: 0, panY: 0 }
    );
    expect(world).toEqual({ start: { x: -2, y: 2 }, end: { x: 2, y: -2 } });
    expect(selectBodyIdsInRectangle(bodies, world)).toEqual(["a", "b"]);
  });

  it("applies selected changes atomically and skips editor-locked bodies", () => {
    const result = applyAtomicEditorTransaction(
      bodies,
      ["b", "a"],
      ["b"],
      { type: "translate", delta: { x: 4, y: -2 } }
    );
    expect(result.changedBodyIds).toEqual(["a"]);
    expect(result.skippedLockedBodyIds).toEqual(["b"]);
    expect(result.bodies.find((body) => body.id === "a")?.position).toEqual({ x: 2, y: -2 });
    expect(result.bodies.find((body) => body.id === "b")?.position).toEqual({ x: 2, y: 0 });
  });

  it("preserves time, rebases conservation, records one atomic edit batch, and undo/redoes the group", () => {
    seedLiveStore();
    dispose = installLiveTimelineRecorder();
    const store = useUniverseStore.getState();
    store.setEditorSelection(["a", "b"], "replace");
    const before = useUniverseStore.getState().bodies!.map((body) => ({ ...body, position: { ...body.position } }));
    useUniverseStore.getState().applyGroupOperation({ type: "velocity-offset", delta: { x: 3, y: -2 } });

    const edited = useUniverseStore.getState();
    expect(edited.simulationTime).toBe(125);
    expect(edited.stepCount).toBe(500);
    expect(edited.simulationSnapshot?.time).toBe(125);
    expect(edited.simulationSnapshot?.metrics.energyDrift).toBe(0);
    expect(edited.editPast).toHaveLength(1);
    expect(edited.bodies?.filter((body) => body.id !== "c").every((body) => body.velocity.x === 3)).toBe(true);
    expect(useUniverseStudioStore.getState().document?.entries.filter((entry) => entry.kind === "command" && entry.command.type === "replace-body")).toHaveLength(2);

    edited.undoEdit();
    expect(useUniverseStore.getState().bodies).toEqual(before);
    expect(useUniverseStore.getState().simulationTime).toBe(125);
    useUniverseStore.getState().redoEdit();
    expect(useUniverseStore.getState().bodies?.find((body) => body.id === "a")?.velocity).toEqual({ x: 3, y: -1 });
    expect(useUniverseStore.getState().simulationTime).toBe(125);
  });

  it("creates unique repeated-paste ids and deterministic increasing offsets", () => {
    seedLiveStore();
    useUniverseStore.getState().setEditorSelection(["a", "b"], "replace");
    useUniverseStore.getState().copySelectedBodies("2026-08-08T00:00:00.000Z");
    useUniverseStore.getState().pasteSelectedBodies();
    const first = useUniverseStore.getState();
    expect(first.editorSession.selectedBodyIds).toEqual([
      "body-copy:a:1:0",
      "body-copy:b:1:1"
    ]);
    useUniverseStore.getState().pasteSelectedBodies();
    const second = useUniverseStore.getState();
    expect(new Set(second.bodies?.map((body) => body.id)).size).toBe(second.bodies?.length);
    expect(second.bodies?.find((body) => body.id === "body-copy:a:1:0")?.position).toEqual({ x: 10, y: 12 });
    expect(second.bodies?.find((body) => body.id === "body-copy:a:2:0")?.position).toEqual({ x: 22, y: 24 });
  });
});

function seedLiveStore(): void {
  const definition = createLiveSimulationDefinition(bodies, params, "live-orbital-laboratory");
  const snapshot = createSeededLiveSimulationSnapshot(definition, {
    simulationTime: 125,
    logicalStepCount: 500,
    selectedBodyId: null
  });
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    params: { ...params },
    bodies: bodies.map((body) => ({ ...body, position: { ...body.position }, velocity: { ...body.velocity } })),
    playing: false,
    stepCount: 500,
    simulationTime: 125,
    currentPresetId: "circular-two-body",
    importedBaseline: null,
    simulationSnapshot: snapshot,
    simulationEvents: [],
    selectedBodyId: null,
    editorSession: createEditorSession(),
    editorError: null,
    editPast: [],
    editFuture: [],
    liveSimulationRevision: state.liveSimulationRevision + 1
  }));
}
