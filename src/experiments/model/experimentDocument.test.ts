import { describe, expect, it } from "vitest";
import {
  cloneExperimentDocument,
  createCheckpoint,
  createExperimentDocument,
  updateExperimentDocument,
  type ExperimentUniverseSnapshot
} from "./experimentDocument";

function universe(): ExperimentUniverseSnapshot {
  return {
    simulationType: "nbody",
    params: { G: 0.1, gravityExponent: 2, dt: 0.016, softening: 0.1 },
    bodies: [{
      id: "planet",
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
      mass: 2_000,
      radius: 12,
      color: "#ffd966",
      fixed: true
    }],
    simulationTime: 0,
    stepCount: 0
  };
}

describe("experiment document model", () => {
  it("creates a self-contained document with independent universe snapshots", () => {
    const source = universe();
    const document = createExperimentDocument({
      id: "experiment-model",
      title: "Model test",
      initialUniverse: source,
      tags: ["orbit"],
      simulation: { seed: 12 }
    }, { now: "2026-07-30T00:00:00.000Z" });

    source.bodies[0].position.x = 99;
    document.currentUniverse.bodies[0].mass = 3_000;

    expect(document.initialUniverse.bodies[0].position.x).toBe(0);
    expect(document.currentUniverse.bodies[0].mass).toBe(3_000);
    expect(document.initialUniverse.bodies[0].mass).toBe(2_000);
    expect(document.simulation.timestep).toBe(0.016);
    expect(document.createdAt).toBe(document.updatedAt);
  });

  it("clones, checkpoints, and updates without mutating the original", () => {
    const document = createExperimentDocument({
      id: "experiment-copy",
      title: "Original",
      initialUniverse: universe()
    }, { now: "2026-07-30T00:00:00.000Z" });
    const checkpoint = createCheckpoint(document.initialUniverse, {
      id: "checkpoint-1",
      name: "Beginning",
      createdAt: "2026-07-30T00:00:01.000Z",
      commandIndex: 0,
      eventId: null
    });
    const copied = cloneExperimentDocument(document);
    copied.tags.push("copied");
    copied.initialUniverse.bodies[0].velocity.y = 3;

    const updated = updateExperimentDocument(document, {
      title: "Renamed",
      checkpoints: [checkpoint]
    }, "2026-07-30T00:00:02.000Z");
    checkpoint.snapshot.bodies[0].mass = 9_999;

    expect(document.tags).toEqual([]);
    expect(document.initialUniverse.bodies[0].velocity.y).toBe(0);
    expect(updated.title).toBe("Renamed");
    expect(updated.checkpoints[0].snapshot.bodies[0].mass).toBe(2_000);
    expect(updated.updatedAt).toBe("2026-07-30T00:00:02.000Z");
  });
});
