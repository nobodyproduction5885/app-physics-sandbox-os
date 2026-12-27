import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom";
import { createComparisonAnalysisDocument, useComparisonAnalysisStore } from "../comparisons/analysis/comparisonAnalysisStore";
import { createComparisonDocument } from "../comparisons/model/comparisonDocument";
import { createExperimentDocument } from "../experiments/model/experimentDocument";
import { MemoryUniverseStudioRepository } from "../experiments/studio";
import { alignTrajectorySeries, type TrajectorySeries } from "../measurements/trajectory/trajectorySeries";
import { DEFAULT_SIMULATION_DEFINITION, createSimulationSnapshot } from "../simulation/core";
import { setUniverseStudioRepository, useUniverseStudioStore } from "../state/universeStudioStore";
import { findMatchingStudioEventEntry, ScientificAnalysisPanel, TrajectoryChart } from "./UniverseStudioEvidencePanels";

afterEach(() => {
  cleanup();
  useComparisonAnalysisStore.getState().clear();
  setUniverseStudioRepository(new MemoryUniverseStudioRepository());
});

function series(source: "control" | "variant"): TrajectorySeries {
  return {
    schemaVersion: 1,
    id: source,
    metric: "speed",
    label: source,
    samples: [
      { simulationTime: 0, value: 0, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:0", reliability: "numerical" },
      { simulationTime: 1, value: 1, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:1", reliability: "numerical" },
      { simulationTime: 2, value: null, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:2", reliability: "unavailable" },
      { simulationTime: 10, value: 10, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:10", reliability: "numerical" },
      { simulationTime: 11, value: 11, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:11", reliability: "numerical" }
    ]
  };
}

describe("TrajectoryChart", () => {
  it("renders irregular true-time positions, separate missing-data paths, and event markers", () => {
    const rows = alignTrajectorySeries(series("control"), series("variant"));
    render(<TrajectoryChart rows={rows} eventMarkers={[{
      id: "control:event:one",
      simulationTime: 2,
      label: "Impulse",
      bodyIds: ["probe"],
      source: "control",
      executionId: "execution:event",
      eventType: "impulse"
    }]} />);
    const controlSegments = screen.getAllByTestId("control-trajectory-segment");
    expect(controlSegments).toHaveLength(2);
    expect(screen.getAllByTestId("variant-trajectory-segment")).toHaveLength(2);
    expect(controlSegments.every((node) => node.tagName.toLowerCase() === "polyline")).toBe(true);
    const segmentXs = controlSegments.map((node) => node.getAttribute("points")!.split(" ").map((point) => Number(point.split(",")[0])));
    expect(segmentXs[0]).toEqual([0, 100 / 11]);
    expect(segmentXs[1]).toEqual([1000 / 11, 100]);
    expect(controlSegments.every((node) => !node.getAttribute("points")!.includes(`${100 / 11},`) || !node.getAttribute("points")!.includes(`${1000 / 11},`))).toBe(true);
    expect(Number(screen.getByTestId("trajectory-event-marker").getAttribute("x1"))).toBeCloseTo(200 / 11, 12);
    expect(screen.getByText(/true simulation-time axis/i)).toBeInTheDocument();
  });

  it("renders an isolated retained value as a visible point", () => {
    const single = (source: "control" | "variant"): TrajectorySeries => ({
      schemaVersion: 1,
      id: `single:${source}`,
      metric: "speed",
      label: source,
      samples: [{ simulationTime: 7, value: 3, bodyIds: ["probe"], unit: "LU/TU", source, executionId: "execution:single", reliability: "numerical" }]
    });
    render(<TrajectoryChart rows={alignTrajectorySeries(single("control"), single("variant"))} />);
    expect(screen.getByTestId("control-trajectory-segment").tagName.toLowerCase()).toBe("circle");
    expect(screen.getByTestId("control-trajectory-segment")).toHaveAttribute("cx", "0");
  });

  it("renders accepted durable Control and Variant evidence without replacing newer focused evidence", async () => {
    const repository = new MemoryUniverseStudioRepository({ now: () => "2026-08-12T00:00:00.000Z" });
    setUniverseStudioRepository(repository);
    const source = createExperimentDocument({
      id: "experiment:analysis-recovery",
      title: "Analysis recovery",
      initialUniverse: {
        simulationType: "nbody",
        params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
        bodies: [
          { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, color: "#fff", fixed: true },
          { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 }, color: "#0ff" }
        ],
        simulationTime: 0,
        stepCount: 0
      },
      events: [{
        id: "event:retained",
        type: "impulse",
        simulationTime: 0,
        bodyIds: ["probe"],
        measurements: { impulseX: 1 },
        explanation: "Retained comparison impulse",
        detectorVersion: "orbital-lab.commands/1"
      }]
    }, { now: "2026-08-12T00:00:00.000Z" });
    const definition = {
      ...DEFAULT_SIMULATION_DEFINITION,
      id: "definition:analysis-recovery",
      bodies: source.currentUniverse.bodies.map((body) => ({
        id: body.id,
        mass: body.mass,
        radius: body.radius,
        position: { ...body.position },
        velocity: { ...body.velocity },
        fixed: body.fixed
      })),
      forceModel: { gravity: { kind: "gravity" as const, strength: 1, exponent: 2, softening: 0 } },
      collisionPolicy: { type: "pass-through" as const }
    };
    const input = {
      timelineId: "timeline:analysis-recovery",
      sourceDocument: source,
      definition,
      snapshot: createSimulationSnapshot(definition),
      logicalStep: 0,
      createdAt: "2026-08-12T00:00:00.000Z"
    };
    useUniverseStudioStore.getState().beginSession(input);
    useUniverseStudioStore.getState().recordEvents({
      events: [{
        id: "event:retained",
        type: "impulse",
        simulationTime: 0,
        involvedBodyIds: ["probe"],
        measurements: { impulseX: 1 },
        explanation: "Retained comparison impulse",
        source: "orbital-lab.commands/1"
      }],
      acceptedCoreStep: 0,
      logicalStep: 0,
      definition,
      snapshot: input.snapshot
    });
    const retainedComparison = createComparisonDocument(source, { id: "comparison:retained", now: "2026-08-12T00:00:00.000Z" });
    retainedComparison.control.experiment.events.push({
      id: "event:control-only",
      type: "impulse",
      simulationTime: 0.25,
      bodyIds: ["probe"],
      measurements: { impulseX: 2 },
      explanation: "Independent Control-only impulse",
      detectorVersion: "orbital-lab.commands/1"
    });
    const retained = createComparisonAnalysisDocument(retainedComparison, "probe");
    useUniverseStudioStore.getState().upsertComparisonAnalysis(retained);
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);

    useUniverseStudioStore.getState().beginSession(input);
    expect(useComparisonAnalysisStore.getState().document).toBeNull();
    await act(async () => {
      expect(await useUniverseStudioStore.getState().discoverRecovery()).toBe(true);
      expect(await useUniverseStudioStore.getState().recoverSession()).toBe(true);
    });
    expect(useComparisonAnalysisStore.getState().document?.comparisonId).toBe("comparison:retained");
    render(<ScientificAnalysisPanel />);
    expect(screen.getByText(/Comparison comparison:retained; Control experiment comparison:retained:control; Variant experiment comparison:retained:variant/i)).toBeInTheDocument();
    expect(screen.getAllByTestId("control-trajectory-segment").length).toBeGreaterThan(0);
    const latestBeforePreview = structuredClone(useUniverseStudioStore.getState().latestSnapshot);
    const entriesBeforePreview = structuredClone(useUniverseStudioStore.getState().document?.entries);
    fireEvent.click(screen.getByRole("button", { name: /Control impulse at t=0\.000000/i }));
    expect(useUniverseStudioStore.getState().preview?.entryId).toMatch(/event:retained$/);
    expect(useUniverseStudioStore.getState().latestSnapshot).toEqual(latestBeforePreview);
    expect(useUniverseStudioStore.getState().document?.entries).toEqual(entriesBeforePreview);
    expect(screen.getByText(/latest retained state is unchanged/i)).toBeInTheDocument();
    const retainedMarker = retained.eventMarkers.find((marker) => marker.id === "control:event:retained")!;
    expect(findMatchingStudioEventEntry(useUniverseStudioStore.getState().document, {
      ...retainedMarker,
      simulationTime: retainedMarker.simulationTime + 0.25
    })).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: /Control impulse at t=0\.250000/i }));
    expect(screen.getByRole("button", { name: /Control impulse at t=0\.250000/i })).toHaveAttribute("aria-pressed", "true");
    expect(useUniverseStudioStore.getState().preview).toBeNull();
    expect(useUniverseStudioStore.getState().latestSnapshot).toEqual(latestBeforePreview);
    expect(useUniverseStudioStore.getState().document?.entries).toEqual(entriesBeforePreview);
    expect(screen.getByText(/retained control comparison event control:event:control-only at exact t=0\.250000/i)).toBeInTheDocument();
    expect(screen.getByText(/comparison-event timeline remains detached/i)).toBeInTheDocument();

    const newer = createComparisonAnalysisDocument(
      createComparisonDocument(source, { id: "comparison:newer", now: "2026-08-12T00:00:01.000Z" }),
      "probe"
    );
    act(() => useComparisonAnalysisStore.getState().restore(newer));
    expect(screen.getByText(/Comparison comparison:newer; Control experiment comparison:newer:control; Variant experiment comparison:newer:variant/i)).toBeInTheDocument();
  });
});
