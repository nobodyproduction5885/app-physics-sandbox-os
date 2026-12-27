import { describe, expect, it } from "vitest";
import { createCustomOrbitalTransferScenario } from "../fixtures";
import {
  applyScenarioAuthoringCommand,
  cancelScenarioAuthoring,
  commitScenarioAuthoringCommand,
  createScenarioAuthoringHistory,
  redoScenarioAuthoring,
  undoScenarioAuthoring,
} from "./scenarioCommands";

const LATER = "2026-08-24T18:02:00.000Z";

describe("Scenario authoring commands and history", () => {
  it("commits isolated candidates, bounds history, and supports distinct undo, redo, and cancellation", () => {
    const source = createCustomOrbitalTransferScenario();
    let history = createScenarioAuthoringHistory(source);
    history = commitScenarioAuthoringCommand(history, {
      schemaVersion: 1,
      type: "update-metadata",
      title: "Edited scenario title",
      summary: source.summary,
      tags: source.tags,
      assumptions: source.assumptions,
      limitations: source.limitations,
    }, LATER);
    expect(history.present.title).toBe("Edited scenario title");
    expect(source.title).not.toBe(history.present.title);
    expect(history.past).toHaveLength(1);
    history = undoScenarioAuthoring(history);
    expect(history.present.title).toBe(source.title);
    history = redoScenarioAuthoring(history);
    expect(history.present.title).toBe("Edited scenario title");
    const cancelled = cancelScenarioAuthoring(history);
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.present.contentHash).toBe(history.present.contentHash);
  });

  it("protects no-op gestures, stale authority, and referenced entities before mutation", () => {
    const source = createCustomOrbitalTransferScenario();
    const noOp = applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "update-metadata",
      title: source.title,
      summary: source.summary,
      tags: source.tags,
      assumptions: source.assumptions,
      limitations: source.limitations,
    }, source.revision, source.generation, LATER);
    expect(noOp.contentHash).toBe(source.contentHash);
    expect(noOp.revision).toBe(source.revision);
    expect(() => applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "set-helper-regime",
      helperRegime: "manual",
    }, source.revision + 1, source.generation, LATER)).toThrow(/authority conflict/i);
    expect(() => applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "delete-engine",
      engineId: source.missionPlan.engines[0].id,
    }, source.revision, source.generation, LATER)).toThrow(/referenced by a spacecraft/i);
    expect(source.missionPlan.engines).toHaveLength(1);
  });

  it("revalidates complete physical graphs and rejects invalid maneuver order atomically", () => {
    const source = createCustomOrbitalTransferScenario();
    const reversed = [...source.missionPlan.maneuvers].reverse().map((entry) => entry.id);
    expect(() => applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "reorder-maneuvers",
      orderedIds: reversed,
    }, source.revision, source.generation, LATER)).toThrow(/monotonic|increasing/i);
    expect(source.missionPlan.maneuvers.map((entry) => entry.sequence)).toEqual([0, 1]);
  });
});
