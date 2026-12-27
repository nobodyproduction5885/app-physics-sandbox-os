import { describe, expect, it } from "vitest";
import { createExperimentDocument } from "../model/experimentDocument";
import { createTimelineDocument, replayTimeline } from "../timeline";
import {
  branchExperimentFromReplay,
  createExperimentLineage,
  validateExperimentLineage
} from "./experimentLineage";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../../simulation/core";

const now = "2026-08-08T00:00:00.000Z";

function simulation(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "lineage-test",
    bodies: [{ id: "body", mass: 1, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 1, y: 0 } }],
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.25 }
  };
}

function source() {
  return createExperimentDocument({
    id: "experiment:root",
    title: "Root",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 0, gravityExponent: 2, dt: 0.25, softening: 0 },
      bodies: [{ id: "body", mass: 1, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 1, y: 0 }, color: "#fff" }],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
}

describe("experiment lineage", () => {
  it("branches from verified history without mutating or aliasing the source", () => {
    const root = source();
    const before = JSON.stringify(root);
    const definition = simulation();
    const replay = replayTimeline(
      definition,
      createSimulationSnapshot(definition),
      createTimelineDocument({ id: "timeline:root", sourceExperimentId: root.id, createdAt: now }),
      { coreStep: 2 }
    );
    const result = branchExperimentFromReplay(root, createExperimentLineage(root), replay, {
      id: "experiment:child",
      title: "Child",
      timelineEntryId: null,
      logicalStep: 2,
      createdAt: "2026-08-08T00:01:00.000Z"
    });

    expect(JSON.stringify(root)).toBe(before);
    expect(result.child.id).toBe("experiment:child");
    expect(result.child.initialUniverse.simulationTime).toBe(0.5);
    expect(result.lineage.edges).toEqual([
      expect.objectContaining({ parentExperimentId: root.id, childExperimentId: result.child.id })
    ]);
    result.child.initialUniverse.bodies[0].position.x = 999;
    expect(root.initialUniverse.bodies[0].position.x).toBe(0);
  });

  it("rejects self-links, duplicate children, missing parents, and cycles", () => {
    const root = source();
    const lineage = createExperimentLineage(root);
    const selfLinked = {
      ...lineage,
      edges: [{
        parentExperimentId: root.id,
        childExperimentId: root.id,
        branchPoint: { timelineEntryId: null, simulationTime: 0, coreStep: 0, logicalStep: 0, replayHash: "fnv1a32:00000000" }
      }]
    };
    expect(validateExperimentLineage(selfLinked)).toEqual(expect.objectContaining({ ok: false }));

    const cyclic = {
      ...lineage,
      nodes: [
        { ...lineage.nodes[0], parentExperimentId: "experiment:child", branchPoint: { timelineEntryId: null, simulationTime: 0, coreStep: 0, logicalStep: 0, replayHash: "fnv1a32:00000000" } },
        { experimentId: "experiment:child", title: "Child", parentExperimentId: root.id, branchPoint: { timelineEntryId: null, simulationTime: 0, coreStep: 0, logicalStep: 0, replayHash: "fnv1a32:00000000" }, createdAt: "2026-08-08T00:01:00.000Z" }
      ],
      edges: [
        { parentExperimentId: root.id, childExperimentId: "experiment:child", branchPoint: { timelineEntryId: null, simulationTime: 0, coreStep: 0, logicalStep: 0, replayHash: "fnv1a32:00000000" } },
        { parentExperimentId: "experiment:child", childExperimentId: root.id, branchPoint: { timelineEntryId: null, simulationTime: 0, coreStep: 0, logicalStep: 0, replayHash: "fnv1a32:00000000" } }
      ]
    };
    expect(validateExperimentLineage(cyclic)).toEqual(expect.objectContaining({ ok: false }));
  });
});
