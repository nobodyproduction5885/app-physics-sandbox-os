import { describe, expect, it } from "vitest";
import { createComparisonDocument } from "../comparisons/model/comparisonDocument";
import {
  STUDY_DEFINITION_SCHEMA_VERSION,
  type StudyDefinition,
} from "../comparisons/sweeps/model/studyDefinition";
import { createExperimentDocument } from "../experiments/model/experimentDocument";
import { createTimelineDocument } from "../experiments/timeline/timelineDocument";
import { createGuidedLabBook } from "../labbooks/guidedLabs";
import { createLearnerProgress } from "../labbooks/learnerProgress";
import { createLabScriptEditorDocument } from "../labscript";
import {
  STORY_DOCUMENT_SCHEMA_VERSION,
  type StoryDocument,
} from "../rendering/camera/cameraStory";
import { SI_UNIT_CONTEXT } from "../units";
import {
  LabPackAdapterRegistry,
  jsonCloneAdapterValue,
  type LabPackDocumentAdapter,
} from "./adapters";
import {
  authoredLabBookLabPackAdapter,
  comparisonLabPackAdapter,
  coreLabPackAdapters,
  createLearnerProgressLabPackAdapter,
  experimentLabPackAdapter,
  immutableCatalogLabPackAdapter,
  labScriptLabPackAdapter,
  storyLabPackAdapter,
  studyLabPackAdapter,
  timelineLabPackAdapter,
  unitContextLabPackAdapter,
} from "./coreAdapters";

const timestamp = "2026-08-16T00:00:00.000Z";

describe("core Lab Pack adapters", () => {
  it("validates and deep-clones each supported foundational document kind", () => {
    const experiment = createExperimentDocument({
      id: "experiment:adapter",
      title: "Adapter experiment",
      initialUniverse: {
        simulationType: "nbody",
        params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
        bodies: [{
          id: "primary",
          position: { x: 0, y: 0 },
          velocity: { x: 0, y: 0 },
          mass: 100,
          radius: 1,
          color: "#ffffff",
        }],
        simulationTime: 0,
        stepCount: 0,
      },
    }, { now: timestamp });
    const timeline = createTimelineDocument({
      id: "timeline:adapter",
      sourceExperimentId: experiment.id,
      createdAt: timestamp,
    });
    const comparison = createComparisonDocument(experiment, {
      id: "comparison:adapter",
      now: timestamp,
    });
    const script = createLabScriptEditorDocument("script:adapter", "labscript 1;\n");
    const study: StudyDefinition = {
      schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
      id: "study:adapter",
      experimentId: experiment.id,
      title: "Adapter study",
      dimensions: [{
        id: "speed",
        parameter: "initial-speed",
        targetBodyId: "primary",
        directionDegrees: 90,
        minimum: 1,
        maximum: 2,
        sampleCount: 3,
      }],
      runDuration: 100,
      successMeasurement: "final-speed",
      stopCondition: { type: "none" },
      workerPoolSize: 2,
      timeoutMs: 10_000,
      maxRetries: 1,
      createdAt: timestamp,
    };
    const story: StoryDocument = {
      schemaVersion: STORY_DOCUMENT_SCHEMA_VERSION,
      id: "story:adapter",
      title: "Adapter story",
      reducedMotion: true,
      steps: [],
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const builtInBook = createGuidedLabBook({
      guidedLabId: "guided:circularization-v1",
      bookId: "book:built-in",
      unitContext: SI_UNIT_CONTEXT,
      evidenceReference: {
        kind: "mission-artifact",
        documentId: "artifact:evidence",
        hash: "fnv1a32:12345678",
        version: "1",
      },
      timestamp,
    });
    const authoredBook = { ...builtInBook, id: "book:authored", origin: "authored" as const };

    exerciseAdapter(unitContextLabPackAdapter, SI_UNIT_CONTEXT);
    exerciseAdapter(experimentLabPackAdapter, experiment, "experiment:copy");
    exerciseAdapter(timelineLabPackAdapter, timeline, "timeline:copy");
    exerciseAdapter(comparisonLabPackAdapter, comparison, "comparison:copy");
    exerciseAdapter(labScriptLabPackAdapter, script, "script:copy");
    exerciseAdapter(studyLabPackAdapter, study, "study:copy");
    exerciseAdapter(storyLabPackAdapter, story, "story:copy");
    exerciseAdapter(immutableCatalogLabPackAdapter, builtInBook);
    exerciseAdapter(authoredLabBookLabPackAdapter, authoredBook, "book:copy");

    expect(immutableCatalogLabPackAdapter.validate(authoredBook)).toMatchObject({ ok: false });
    expect(authoredLabBookLabPackAdapter.validate(builtInBook)).toMatchObject({ ok: false });
    expect(() => timelineLabPackAdapter.cloneWithId?.(timeline, "")).toThrow(/invalid/u);
  });

  it("binds learner progress to its exact book and exposes every core kind once", () => {
    const book = createGuidedLabBook({
      guidedLabId: "guided:seeded-uncertainty-v1",
      bookId: "book:progress",
      unitContext: SI_UNIT_CONTEXT,
      evidenceReference: {
        kind: "evidence-report",
        documentId: "report:evidence",
        hash: "fnv1a32:abcdef01",
        version: "1",
      },
      timestamp,
    });
    const progress = createLearnerProgress(book, {
      id: "progress:adapter",
      learnerSessionId: "learner:adapter",
      timestamp,
    });
    const progressAdapter = createLearnerProgressLabPackAdapter(book);

    expect(progressAdapter.validate(progress)).toEqual({ ok: true, value: progress });
    expect(progressAdapter.documentId(progress)).toBe(progress.id);
    expect(progressAdapter.clone(progress)).toEqual(progress);
    expect(progressAdapter.clone(progress)).not.toBe(progress);
    expect(progressAdapter.cloneWithId?.(progress, "progress:copy")).toMatchObject({ id: "progress:copy" });
    expect(progressAdapter.validate({ ...progress, bookHash: "fnv1a32:00000000" })).toMatchObject({ ok: false });
    expect(() => createLearnerProgressLabPackAdapter({ ...book, title: "" })).toThrow(/identity|metadata/u);

    const kinds = coreLabPackAdapters.map((adapter) => adapter.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds).toEqual([
      "unit-context",
      "scenario",
      "scenario-template",
      "report-layout",
      "experiment",
      "universe-studio",
      "timeline",
      "mission-plan",
      "mission-artifact",
      "labscript",
      "extension",
      "study",
      "comparison",
      "story",
      "lab-book",
      "immutable-catalog",
      "evidence-report",
    ]);
    for (const adapter of coreLabPackAdapters) {
      expect(adapter.validate({}), `${adapter.kind} should reject empty input`).toMatchObject({ ok: false });
    }
  });

  it("rejects duplicate or invalid registry entries and returns sorted independent values", () => {
    const registry = new LabPackAdapterRegistry([
      timelineLabPackAdapter,
      experimentLabPackAdapter,
    ]);

    expect(registry.get("timeline")).toBe(timelineLabPackAdapter);
    expect(registry.get("extension")).toBeNull();
    expect(registry.list().map((adapter) => adapter.kind)).toEqual(["experiment", "timeline"]);
    expect(() => registry.register(timelineLabPackAdapter)).toThrow(/already registered/u);
    expect(() => registry.register({
      ...storyLabPackAdapter,
      currentSchemaVersion: 0,
    })).toThrow(/invalid schema version/u);

    const value = { nested: { values: [1, 2, 3] } };
    const cloned = jsonCloneAdapterValue(value);
    expect(cloned).toEqual(value);
    expect(cloned.nested).not.toBe(value.nested);
  });
});

function exerciseAdapter<T extends { readonly id: string }>(
  adapter: LabPackDocumentAdapter<T>,
  document: T,
  replacementId?: string,
): void {
  const parsed = adapter.validate(document);
  expect(parsed.ok, `${adapter.kind} should validate`).toBe(true);
  expect(adapter.documentId(document)).toBe(document.id);
  expect(adapter.clone(document)).toEqual(document);
  expect(adapter.clone(document)).not.toBe(document);
  if (replacementId !== undefined) {
    expect(adapter.cloneWithId?.(document, replacementId)).toMatchObject({ id: replacementId });
  }
}
