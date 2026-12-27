import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { installLiveTimelineRecorder } from "../experiments/timeline/liveTimelineRecorder";
import { createEditorSession } from "../interactions/editor/editorSession";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot
} from "../simulation/liveAdapter";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { UniverseStudioPage } from "./UniverseStudioPage";

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  cleanup();
});

describe("UniverseStudioPage", () => {
  it("mounts record, checkpoint, replay, branch, and atomic group-edit controls", () => {
    seed();
    dispose = installLiveTimelineRecorder();
    useLaboratoryUiStore.getState().setActiveWorkspace("studio");
    render(<UniverseStudioPage />);

    expect(screen.getByRole("heading", { name: "Universe Studio" })).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("a"));
    fireEvent.click(screen.getByLabelText("b"));
    fireEvent.click(screen.getByRole("button", { name: "Move group" }));

    const recorded = screen.getAllByRole("button", { name: /Atomic intervention \(2 commands\)/i });
    expect(recorded).toHaveLength(2);
    fireEvent.click(recorded[0]);
    expect(screen.getAllByRole("status").some((status) => /Entry replayed exactly/i.test(status.textContent ?? ""))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Create checkpoint" }));
    fireEvent.click(screen.getByRole("button", { name: "Inspect Checkpoint" }));
    expect(screen.getAllByRole("status").some((status) => /Checkpoint verified/i.test(status.textContent ?? ""))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Branch from preview" }));
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("laboratory");
    expect(useUniverseStore.getState().simulationTime).toBe(125);
  }, 20_000);
});

function seed(): void {
  const bodies = [
    { id: "a", mass: 2, radius: 1, position: { x: -2, y: 0 }, velocity: { x: 0, y: 1 }, color: "#fff" },
    { id: "b", mass: 1, radius: 1, position: { x: 2, y: 0 }, velocity: { x: 0, y: -1 }, color: "#0ff" }
  ];
  const params = {
    G: 1,
    gravityExponent: 2,
    dt: 0.01,
    softening: 0,
    collisionPolicy: "pass-through" as const,
    integrator: "velocity-verlet" as const,
    substeps: 2
  };
  const definition = createLiveSimulationDefinition(bodies, params, "live-orbital-laboratory");
  const snapshot = createSeededLiveSimulationSnapshot(definition, {
    simulationTime: 125,
    logicalStepCount: 500,
    selectedBodyId: null
  });
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    params,
    bodies,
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
