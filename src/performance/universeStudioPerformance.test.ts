import { describe, expect, it } from "vitest";
import { executeStudy, runStudyCoreSample } from "../comparisons/sweeps/execution";
import { STUDY_DEFINITION_SCHEMA_VERSION, type StudyDefinition } from "../comparisons/sweeps/model/studyDefinition";
import { createExperimentLineage, validateExperimentLineage, type ExperimentLineage } from "../experiments/lineage";
import { createExperimentDocument } from "../experiments/model/experimentDocument";
import { createUniverseStudioDocument, parseUniverseStudioDocumentText, serializeUniverseStudioDocument } from "../experiments/studio";
import { MAX_TIMELINE_EVENTS, appendTimelineEntries, createTimelineDocument, replayTimeline, type TimelineEventEntry } from "../experiments/timeline";
import { applyAdvancedEditorOperation } from "../interactions/editor/advancedEditor";
import { calculateAdvancedOrbitalOverlays } from "../mathematics/orbital/advancedOverlays";
import { MAX_TRAJECTORY_SAMPLES_PER_SERIES, MAX_TRAJECTORY_SERIES, alignTrajectorySeries, validateTrajectorySeries, type TrajectorySeries } from "../measurements/trajectory/trajectorySeries";
import type { Body } from "../physics/types";
import { MAX_STORY_STEPS, validateStoryDocument } from "../rendering/camera/cameraStory";
import { DEFAULT_SIMULATION_DEFINITION, createSimulationSnapshot, type SimulationDefinition } from "../simulation/core";

const now = "2026-08-08T00:00:00.000Z";

function measure<T>(label: string, operation: () => T): { durationMs: number; value: T } {
  const start = performance.now();
  const value = operation();
  const durationMs = performance.now() - start;
  console.info(`[studio-benchmark] ${label} duration_ms=${durationMs.toFixed(2)}`);
  return { durationMs, value };
}

async function measureAsync<T>(label: string, operation: () => Promise<T>): Promise<{ durationMs: number; value: T }> {
  const start = performance.now();
  const value = await operation();
  const durationMs = performance.now() - start;
  console.info(`[studio-benchmark] ${label} duration_ms=${durationMs.toFixed(2)}`);
  return { durationMs, value };
}

function bodies(count: number): Body[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `body-${index.toString().padStart(3, "0")}`,
    mass: index === 0 ? 1_000 : 1,
    radius: index === 0 ? 2 : 0.1,
    color: index === 0 ? "#ffffff" : "#66ddff",
    position: { x: index * 2, y: index % 7 },
    velocity: { x: 0, y: index === 0 ? 0 : 1 }
  }));
}

function definition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "studio-performance",
    bodies: bodies(2).map((body) => ({
      id: body.id,
      mass: body.mass,
      radius: body.radius,
      position: { ...body.position },
      velocity: { ...body.velocity }
    })),
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.001, substeps: 1 },
    trails: { capacity: 240, sampleEverySteps: 20 }
  };
}

function sourceExperiment() {
  return createExperimentDocument({
    id: "experiment:studio-performance",
    title: "Studio performance",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 0, gravityExponent: 2, dt: 0.01, softening: 0 },
      bodies: bodies(2),
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
}

function event(index: number): TimelineEventEntry {
  return {
    id: `timeline:event:${index}`,
    kind: "event",
    category: "physics-event",
    sequence: index,
    simulationTime: index,
    coreStep: index,
    logicalStep: index,
    bodyIds: ["body-001"],
    summary: "E",
    sourceVersion: "orbital-lab.events/1",
    event: {
      id: `event:v2:${index}:escape:8-body-001`,
      type: "escape",
      simulationTime: index,
      involvedBodyIds: ["body-001"],
      measurements: {},
      explanation: "E",
      source: "orbital-lab.events/1"
    }
  };
}

function representativeLineage(nodeCount: number): ExperimentLineage {
  const root = sourceExperiment();
  const lineage = createExperimentLineage(root);
  for (let index = 1; index < nodeCount; index += 1) {
    const parentExperimentId = index === 1 ? root.id : `experiment:branch:${index - 1}`;
    const experimentId = `experiment:branch:${index}`;
    const branchPoint = { timelineEntryId: null, simulationTime: index, coreStep: index, logicalStep: index, replayHash: "fnv1a32:00000000" };
    lineage.nodes.push({ experimentId, title: `Branch ${index}`, parentExperimentId, branchPoint, createdAt: new Date(Date.parse(now) + index * 1_000).toISOString() });
    lineage.edges.push({ parentExperimentId, childExperimentId: experimentId, branchPoint });
  }
  return lineage;
}

function study(poolSize: number): StudyDefinition {
  return {
    schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
    id: "study:studio-performance",
    experimentId: "experiment:studio-performance",
    title: "10 by 10 performance study",
    dimensions: [
      { id: "speed", parameter: "initial-speed", targetBodyId: "body-001", directionDegrees: 0, minimum: 1, maximum: 2, sampleCount: 10 },
      { id: "gravity", parameter: "gravity-strength", targetBodyId: null, directionDegrees: 0, minimum: 0, maximum: 0.1, sampleCount: 10 }
    ],
    runDuration: 0.02,
    successMeasurement: "minimum-separation",
    stopCondition: { type: "none" },
    workerPoolSize: poolSize,
    timeoutMs: 5_000,
    maxRetries: 0,
    createdAt: now
  };
}

describe("Universe Studio representative performance acceptance", () => {
  it("measures bounded editor, timeline, replay, lineage, charts, overlays, stories, and persistence", () => {
    const editor = measure("editor_100_body_align", () => applyAdvancedEditorOperation(bodies(100), bodies(100).map((body) => body.id), { type: "align-horizontal" }));
    expect(editor.value.bodies).toHaveLength(100);

    const timelineResult = measure("timeline_max_event_append", () => appendTimelineEntries(
      createTimelineDocument({ id: "timeline:performance", sourceExperimentId: "experiment:studio-performance", createdAt: now }),
      Array.from({ length: MAX_TIMELINE_EVENTS }, (_, index) => event(index))
    ));
    expect(timelineResult.value.entries.length).toBeGreaterThan(4_000);
    expect(timelineResult.value.entries.length).toBeLessThanOrEqual(MAX_TIMELINE_EVENTS);
    console.info(`[studio-benchmark] timeline_retained=${timelineResult.value.entries.length} byte_bound=2000000`);

    const simulation = definition();
    const replay = measure("replay_10000_microsteps", () => replayTimeline(simulation, createSimulationSnapshot(simulation), createTimelineDocument({ id: "timeline:replay-performance", sourceExperimentId: "experiment:studio-performance", createdAt: now }), { coreStep: 10_000 }));
    expect(replay.value.snapshot.step).toBe(10_000);

    const lineage = measure("lineage_128_nodes", () => validateExperimentLineage(representativeLineage(128)));
    expect(lineage.value).toMatchObject({ ok: true });

    const samples = Array.from({ length: MAX_TRAJECTORY_SAMPLES_PER_SERIES }, (_, simulationTime) => ({ simulationTime, value: simulationTime, bodyIds: ["body-001"], unit: "LU/TU", source: "control" as const, executionId: `execution:${simulationTime}`, reliability: "numerical" as const }));
    const chart = measure("chart_64x2000_samples", () => Array.from({ length: MAX_TRAJECTORY_SERIES }, (_, index): TrajectorySeries => ({ schemaVersion: 1, id: `series:${index}`, metric: "speed", label: `Series ${index}`, samples })).map(validateTrajectorySeries));
    expect(chart.value.every((result) => result.ok)).toBe(true);
    const control: TrajectorySeries = { schemaVersion: 1, id: "control", metric: "speed", label: "Control", samples };
    const variant: TrajectorySeries = { ...control, id: "variant", label: "Variant", samples: samples.map((sample) => ({ ...sample, source: "variant" })) };
    expect(alignTrajectorySeries(control, variant)).toHaveLength(MAX_TRAJECTORY_SAMPLES_PER_SERIES);
    console.info(`[studio-benchmark] chart_series=${MAX_TRAJECTORY_SERIES} samples_per_series=${MAX_TRAJECTORY_SAMPLES_PER_SERIES}`);

    const overlayBodies = bodies(2);
    const overlayRadius = Math.hypot(overlayBodies[1].position.x, overlayBodies[1].position.y);
    const overlaySpeed = Math.sqrt((overlayBodies[0].mass + overlayBodies[1].mass) / overlayRadius);
    overlayBodies[1].velocity = {
      x: -overlayBodies[1].position.y / overlayRadius * overlaySpeed,
      y: overlayBodies[1].position.x / overlayRadius * overlaySpeed
    };
    const overlay = measure("advanced_overlay_suite", () => calculateAdvancedOrbitalOverlays(overlayBodies, "body-000", "body-001", { G: 1, gravityExponent: 2, softening: 0, airDensity: 0 }));
    expect(overlay.value.lagrange.points).not.toBeNull();

    const story = measure("story_200_steps", () => validateStoryDocument({ schemaVersion: 1, id: "story:performance", title: "Performance story", reducedMotion: true, createdAt: now, updatedAt: now, steps: Array.from({ length: MAX_STORY_STEPS }, (_, index) => ({ id: `step:${index}`, title: `Step ${index}`, checkpointId: null, eventId: null, cameraBookmarkId: null, note: "N", selectedBodyIds: [], overlayPreset: "analyze", comparisonId: null, durationMs: 1, transition: "cut" as const })) }));
    expect(story.value).toMatchObject({ ok: true });

    const source = sourceExperiment();
    const snapshot = createSimulationSnapshot(simulation);
    const studio = createUniverseStudioDocument({ id: "studio:performance", sourceExperimentId: source.id, title: source.title, sourceDocument: source, timeline: timelineResult.value, lineage: lineage.value.ok ? lineage.value.value : createExperimentLineage(source), baselineDefinition: simulation, baselineSnapshot: snapshot, latestDefinition: simulation, latestSnapshot: snapshot, latestLogicalStep: 0, namedSelections: [], cameraBookmarks: [], stories: [], studyDefinitions: [], studyExecutions: [], missions: [], createdAt: now, updatedAt: now });
    const persistence = measure("studio_serialize_reload", () => parseUniverseStudioDocumentText(serializeUniverseStudioDocument(studio)));
    expect(persistence.value).toMatchObject({ ok: true });
    console.info(`[studio-benchmark] retained_lineage_nodes=128 retained_story_steps=${MAX_STORY_STEPS}`);
  }, 30_000);

  it("measures deterministic 10 by 10 studies across pool sizes", async () => {
    const hashes: string[] = [];
    for (const poolSize of [1, 2, 4, 16]) {
      const result = await measureAsync(`study_10x10_pool_${poolSize}`, () => executeStudy(sourceExperiment(), study(poolSize), runStudyCoreSample, { generationId: "generation:performance", sessionId: "session:performance", now: () => now }));
      expect(result.value.execution.results).toHaveLength(100);
      hashes.push(result.value.resultHash);
      console.info(`[studio-benchmark] pool=${poolSize} peak_concurrency=${result.value.peakConcurrency} results=${result.value.execution.results.length}`);
    }
    expect(new Set(hashes).size).toBe(1);
    console.info(`[studio-benchmark] deterministic_hash=${hashes[0]} cancellation_cleanup_covered_by=test:sweep-workers,test:resources`);
  }, 30_000);
});
