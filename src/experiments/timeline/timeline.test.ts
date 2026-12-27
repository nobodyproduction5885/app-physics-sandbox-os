import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulationMicrosteps,
  applySimulationCommand,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../../simulation/core";
import { SimulationWorkerRuntime } from "../../simulation/workers";
import {
  TIMELINE_REPLAY_HASH_VERSION,
  MAX_TIMELINE_EVENTS,
  addTimelineCheckpoint,
  appendTimelineEntries,
  createTimelineDocument,
  deleteTimelineCheckpoint,
  renameTimelineCheckpoint,
  validateTimelineDocument,
  type TimelineCommandEntry
} from "./timelineDocument";
import {
  createTimelineCheckpoint,
  hashTimelineReplay,
  replayTimeline,
  verifyTimelineCheckpoint
} from "./timelineReplay";
import { hashCanonical } from "../../simulation/replay";

function definition(substeps = 2): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "timeline-test",
    bodies: [
      { id: "anchor", mass: 100, radius: 0.2, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 } }
    ],
    forceModel: { gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.01, substeps },
    events: { ...DEFAULT_SIMULATION_DEFINITION.events, captureDistance: 0.01 }
  };
}

function impulseEntry(sequence = 0): TimelineCommandEntry {
  return {
    id: `timeline:${sequence}:impulse`,
    kind: "command",
    category: "body",
    sequence,
    simulationTime: 0.005,
    coreStep: 1,
    logicalStep: 0,
    bodyIds: ["probe"],
    summary: "Apply exact-step impulse",
    sourceVersion: "orbital-lab.commands/1",
    command: { id: "timeline-impulse", type: "apply-impulse", bodyId: "probe", impulse: { x: 1, y: 0 } }
  };
}

describe("versioned timeline and exact replay", () => {
  it("records monotonic commands and replays an intervention at an inner microstep", () => {
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const afterMicrostep = advanceSimulationMicrosteps(initial, simulation, 1).snapshot;
    const expected = applySimulationCommand(simulation, afterMicrostep, impulseEntry().command);
    const timeline = appendTimelineEntries(
      createTimelineDocument({ id: "timeline:test", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" }),
      [impulseEntry()]
    );
    const replay = replayTimeline(simulation, initial, timeline, { coreStep: 1, sequence: 0 });

    expect(replay.snapshot).toEqual(expected.snapshot);
    expect(replay.appliedCommandIds).toEqual(["timeline-impulse"]);
    expect(replay.replayHashVersion).toBe(TIMELINE_REPLAY_HASH_VERSION);
  });

  it("creates and verifies a versioned checkpoint hash", () => {
    const simulation = definition();
    const initial = createSimulationSnapshot(simulation);
    const document = appendTimelineEntries(
      createTimelineDocument({ id: "timeline:test", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" }),
      [impulseEntry()]
    );
    const replay = replayTimeline(simulation, initial, document, { coreStep: 1, sequence: 0 });
    const checkpoint = createTimelineCheckpoint({
      id: "checkpoint:one",
      name: "After impulse",
      entryId: impulseEntry().id,
      logicalStep: 0,
      definition: replay.definition,
      snapshot: replay.snapshot,
      createdAt: "2026-08-08T00:01:00.000Z"
    });
    const withCheckpoint = addTimelineCheckpoint(document, checkpoint);
    const verification = verifyTimelineCheckpoint(simulation, initial, withCheckpoint, checkpoint, replay.snapshot);

    expect(verification.matched).toBe(true);
    expect(verification.tolerance.withinTolerance).toBe(true);
    expect(verification.tolerance.profileId).toBe("orbital-lab.tolerance/exact-double-v1");
    const renamed = renameTimelineCheckpoint(withCheckpoint, checkpoint.id, "Renamed");
    expect(renamed.checkpoints[0].name).toBe("Renamed");
    expect(deleteTimelineCheckpoint(renamed, checkpoint.id).checkpoints).toEqual([]);
  });

  it("preserves legacy no-burn checkpoint hashes across the additive core migration", () => {
    const simulation = definition();
    const snapshot = createSimulationSnapshot(simulation);
    const legacyDefinition = { ...simulation, schemaVersion: 1 };
    const { activeFiniteBurns: _activeFiniteBurns, ...legacySnapshotFields } = snapshot;
    void _activeFiniteBurns;
    const legacySnapshot = { ...legacySnapshotFields, schemaVersion: 1 };
    const legacyHash = hashCanonical({
      replayHashVersion: TIMELINE_REPLAY_HASH_VERSION,
      definition: {
        ...legacyDefinition,
        bodies: [...legacySnapshot.bodies].sort((left, right) => left.id.localeCompare(right.id))
      },
      snapshot: {
        ...legacySnapshot,
        bodies: [...legacySnapshot.bodies].sort((left, right) => left.id.localeCompare(right.id)),
        selectedBodyIds: [...legacySnapshot.selectedBodyIds].sort(),
        eventDetectorState: {
          ...legacySnapshot.eventDetectorState,
          escapedBodyIds: [...legacySnapshot.eventDetectorState.escapedBodyIds].sort(),
          capturedBodyIds: [...legacySnapshot.eventDetectorState.capturedBodyIds].sort()
        }
      }
    });
    expect(hashTimelineReplay(simulation, snapshot)).toBe(legacyHash);
  });

  it("retains the newest bounded event evidence without dropping commands", () => {
    const command = impulseEntry();
    const events = Array.from({ length: MAX_TIMELINE_EVENTS + 1 }, (_, index) => ({
      id: `timeline:${index + 1}:event:${index}`,
      kind: "event" as const,
      category: "physics-event" as const,
      sequence: index + 1,
      simulationTime: index + 1,
      coreStep: index + 1,
      logicalStep: index + 1,
      bodyIds: ["probe"],
      summary: "Retained event",
      sourceVersion: "orbital-lab.events/1",
      event: {
        id: `event:v2:${index + 1}:escape:5-probe`,
        type: "escape" as const,
        simulationTime: index + 1,
        involvedBodyIds: ["probe"],
        measurements: {},
        explanation: "Retained event",
        source: "orbital-lab.events/1" as const
      }
    }));
    const retained = appendTimelineEntries(
      createTimelineDocument({ id: "timeline:bounded", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" }),
      [command, ...events]
    );
    expect(retained.entries.filter((entry) => entry.kind === "command")).toHaveLength(1);
    expect(retained.entries.filter((entry) => entry.kind === "event").length).toBeLessThanOrEqual(MAX_TIMELINE_EVENTS);
    expect(retained.entries.some((entry) => entry.id === events[0].id)).toBe(false);
    expect(retained.entries.some((entry) => entry.id === events.at(-1)?.id)).toBe(true);
  });

  it("rejects corrupt, duplicate, reordered, and incompatible logs atomically", () => {
    const valid = appendTimelineEntries(
      createTimelineDocument({ id: "timeline:test", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" }),
      [impulseEntry()]
    );
    const duplicate = { ...valid, entries: [...valid.entries, { ...valid.entries[0] }] };
    expect(validateTimelineDocument(duplicate)).toEqual(expect.objectContaining({ ok: false }));
    expect(valid.entries).toHaveLength(1);
    const unknownNestedKey = structuredClone(valid) as unknown as {
      entries: Array<{ command: Record<string, unknown> }>;
    };
    unknownNestedKey.entries[0].command.secret = true;
    expect(validateTimelineDocument(unknownNestedKey)).toEqual(expect.objectContaining({ ok: false }));

    const badTime = { ...impulseEntry(), id: "timeline:1:late", sequence: 1, simulationTime: 0 };
    expect(() => appendTimelineEntries(valid, [badTime])).toThrow(/monotonic/i);
    const incompatibleBaseline = createSimulationSnapshot(definition(), [], { time: 0.01, step: 2 });
    expect(() => replayTimeline(definition(), incompatibleBaseline, valid, { coreStep: 2 })).toThrow(/stopped before command/i);
  });

  it("keeps Worker logical advancement equal to exact synchronous microsteps", () => {
    const simulation = definition(2);
    const initial = createSimulationSnapshot(simulation);
    const empty = createTimelineDocument({ id: "timeline:test", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" });
    const synchronous = replayTimeline(simulation, initial, empty, { coreStep: 4 });
    const worker = new SimulationWorkerRuntime();
    worker.handle({ requestId: "init", type: "initialize", definition: simulation, snapshot: initial });
    const response = worker.handle({ requestId: "advance", type: "advance", operationId: "timeline", logicalSteps: 2 });
    expect(response.type).toBe("advanced");
    if (response.type !== "advanced") throw new Error("Expected Worker advancement.");
    expect(response.snapshot).toEqual(synchronous.snapshot);
  });

  it("honors cancellation before a long replay mutates a result", () => {
    const controller = new AbortController();
    controller.abort();
    expect(() => replayTimeline(
      definition(),
      createSimulationSnapshot(definition()),
      createTimelineDocument({ id: "timeline:test", sourceExperimentId: "experiment:test", createdAt: "2026-08-08T00:00:00.000Z" }),
      { coreStep: 100 },
      { signal: controller.signal }
    )).toThrow(/cancelled/i);
  });
});
