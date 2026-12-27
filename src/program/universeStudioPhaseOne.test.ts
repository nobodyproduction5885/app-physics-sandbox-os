import { describe, expect, it } from "vitest";
import type { ExperimentUniverseSnapshot } from "../experiments/model/experimentDocument";
import {
  evaluateMissionCondition,
  validateMissionCondition,
  type MissionCondition
} from "../challenges/model/missionCondition";
import {
  MISSION_DOCUMENT_SCHEMA_VERSION,
  MISSION_PACK_SCHEMA_VERSION,
  duplicateMissionDocument,
  validateMissionDocument,
  validateMissionPack,
  type MissionDocument
} from "../challenges/model/missionDocument";
import { LEGACY_NORMALIZED_UNIT_CONTEXT } from "../units";
import {
  enumerateStudySamples,
  studyDefinitionHash,
  validateStudyDefinition,
  type StudyDefinition
} from "../comparisons/sweeps/model/studyDefinition";
import {
  createStudyResumePlan,
  studyExecutionHash,
  validateStudyExecutionResult,
  type StudyExecutionResult
} from "../comparisons/sweeps/model/studyResult";
import {
  applyEditorGroupOperation,
  createEditorClipboard,
  createEditorSession,
  pasteEditorClipboard,
  updateEditorSelection
} from "../interactions/editor/editorSession";

const now = "2026-08-02T00:00:00.000Z";

const universe: ExperimentUniverseSnapshot = {
  simulationType: "nbody",
  params: {
    G: 1,
    gravityExponent: 2,
    dt: 0.01,
    softening: 0
  },
  bodies: [
    {
      id: "primary",
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
      mass: 100,
      radius: 2,
      color: "#ffffff"
    },
    {
      id: "orbiter",
      position: { x: 10, y: 0 },
      velocity: { x: 0, y: 3 },
      mass: 1,
      radius: 1,
      color: "#66ccff"
    }
  ],
  simulationTime: 0,
  stepCount: 0
};

function legacyCondition(): MissionCondition {
  return {
    schemaVersion: 1,
    id: "condition-stability",
    type: "legacy-metric",
    metric: "stability-duration",
    comparator: ">=",
    value: 10,
    description: "Remain stable for ten time units."
  };
}

function missionDocument(): MissionDocument {
  return {
    schemaVersion: MISSION_DOCUMENT_SCHEMA_VERSION,
    unitContext: structuredClone(LEGACY_NORMALIZED_UNIT_CONTEXT),
    id: "mission-stable-orbit-copy",
    title: "Stable orbit study",
    description: "Keep the orbiter stable.",
    learningObjective: "Relate tangential speed to orbital stability.",
    startingUniverse: universe,
    allowedTools: ["select", "edit-body", "apply-impulse"],
    lockedControls: ["gravityExponent"],
    successConditions: [legacyCondition()],
    failureConditions: [],
    evaluationDuration: 20,
    scoring: [
      {
        metric: "completion-time",
        weight: 1,
        direction: "lower-is-better",
        target: 10,
        worst: 20,
        label: "Completion time"
      }
    ],
    hints: [{ id: "hint-1", afterAttempt: 1, text: "Try a tangential velocity." }],
    postRunExplanation: "A stable orbit balances tangential motion and gravity.",
    builtIn: false,
    sourceMissionId: "stable-orbit",
    tags: ["orbit"],
    createdAt: now,
    updatedAt: now
  };
}

function studyDefinition(): StudyDefinition {
  return {
    schemaVersion: 1,
    id: "study-speed-mass",
    experimentId: "experiment-1",
    title: "Speed and mass grid",
    dimensions: [
      {
        id: "speed",
        parameter: "initial-speed",
        targetBodyId: "orbiter",
        directionDegrees: 90,
        minimum: 2,
        maximum: 4,
        sampleCount: 3
      },
      {
        id: "mass",
        parameter: "body-mass",
        targetBodyId: "orbiter",
        directionDegrees: 0,
        minimum: 1,
        maximum: 2,
        sampleCount: 2
      }
    ],
    runDuration: 20,
    successMeasurement: "stable-duration",
    stopCondition: { type: "none" },
    workerPoolSize: 2,
    timeoutMs: 60_000,
    maxRetries: 1,
    createdAt: now
  };
}

describe("Universe Studio phase-one contracts", () => {
  it("validates and evaluates mission conditions without mixing clone and evaluation logic", () => {
    const condition = legacyCondition();
    expect(validateMissionCondition(condition)).toEqual({ ok: true, value: condition });
    expect(
      evaluateMissionCondition(condition, {
        metrics: { "stability-duration": 12 },
        elapsedTime: 12,
        bodies: universe.bodies,
        events: []
      })
    ).toMatchObject({ actualValue: 12, met: true, unavailableReason: null });
  });

  it("validates authored missions and keeps built-ins immutable when duplicated", () => {
    const source = { ...missionDocument(), builtIn: true, sourceMissionId: null };
    const validation = validateMissionDocument(source);
    expect(validation.ok).toBe(true);
    const duplicate = duplicateMissionDocument(source, {
      id: "mission-user-copy",
      now: "2026-08-02T01:00:00.000Z"
    });
    expect(duplicate).toMatchObject({
      id: "mission-user-copy",
      builtIn: false,
      sourceMissionId: source.id
    });
    duplicate.startingUniverse.bodies[0].mass = 999;
    expect(source.startingUniverse.bodies[0].mass).toBe(100);
    expect(
      validateMissionPack({
        schemaVersion: MISSION_PACK_SCHEMA_VERSION,
        unitContext: structuredClone(LEGACY_NORMALIZED_UNIT_CONTEXT),
        id: "pack-1",
        title: "Starter missions",
        createdAt: now,
        missions: [duplicate]
      }).ok
    ).toBe(true);
  });

  it("narrows both study range endpoints and enumerates a deterministic grid", () => {
    const definition = studyDefinition();
    expect(validateStudyDefinition(definition).ok).toBe(true);
    const samples = enumerateStudySamples(definition);
    expect(samples).toHaveLength(6);
    expect(samples.map((sample) => sample.sampleIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(samples[0].values).toEqual({ speed: 2, mass: 1 });
    expect(samples[5].values).toEqual({ speed: 4, mass: 2 });
    expect(studyDefinitionHash(definition)).toMatch(/^fnv1a32:[0-9a-f]{8}$/);
  });

  it("orders study results by sample index and resumes only matching hashes", () => {
    const definition = studyDefinition();
    const samples = enumerateStudySamples(definition);
    const execution: StudyExecutionResult = {
      schemaVersion: 1,
      id: "execution-1",
      studyId: definition.id,
      definitionHash: studyDefinitionHash(definition),
      startedAt: now,
      completedAt: null,
      cancelled: false,
      results: [
        {
          sampleIndex: 1,
          sampleId: samples[1].sampleId,
          values: samples[1].values,
          status: "completed",
          outcome: "stable",
          finalTime: 20,
          successValue: 20,
          measurements: { "stable-duration": 20 },
          error: null,
          attempts: 1,
          startedAt: now,
          completedAt: now
        },
        {
          sampleIndex: 0,
          sampleId: samples[0].sampleId,
          values: samples[0].values,
          status: "completed",
          outcome: "stable",
          finalTime: 20,
          successValue: 20,
          measurements: { "stable-duration": 20 },
          error: null,
          attempts: 1,
          startedAt: now,
          completedAt: now
        }
      ]
    };
    const validation = validateStudyExecutionResult(execution);
    expect(validation.ok && validation.value.results.map((result) => result.sampleIndex)).toEqual([0, 1]);
    const resume = createStudyResumePlan(definition, samples, execution);
    expect(resume.compatible).toBe(true);
    expect(resume.completedSampleIds).toHaveLength(2);
    expect(resume.pendingSamples).toHaveLength(4);
    expect(studyExecutionHash(execution)).toMatch(/^fnv1a32:[0-9a-f]{8}$/);
  });

  it("maintains deterministic selection and group operations", () => {
    const session = createEditorSession();
    const selected = updateEditorSelection(
      session.selectedBodyIds,
      ["orbiter", "primary", "orbiter"],
      universe.bodies,
      "replace"
    );
    expect(selected).toEqual(["orbiter", "primary"]);
    const moved = applyEditorGroupOperation(
      universe.bodies,
      selected,
      ["primary"],
      { type: "translate", delta: { x: 2, y: 3 } }
    );
    expect(moved.find((body) => body.id === "primary")?.position).toEqual({ x: 0, y: 0 });
    expect(moved.find((body) => body.id === "orbiter")?.position).toEqual({ x: 12, y: 3 });
  });

  it("pastes deep-independent bodies with deterministic offsets and ids", () => {
    const clipboard = createEditorClipboard(universe.bodies, ["orbiter"], now);
    const result = pasteEditorClipboard(
      universe.bodies,
      { ...createEditorSession(), clipboard },
      {
        idFactory: (sourceId, generation) => `${sourceId}-copy-${generation}`,
        maximumBodyCount: 10
      }
    );
    expect(result.pastedBodyIds).toEqual(["orbiter-copy-1"]);
    expect(result.bodies.find((body) => body.id === "orbiter-copy-1")?.position).toEqual({
      x: 22,
      y: 12
    });
    result.bodies.find((body) => body.id === "orbiter-copy-1")!.mass = 7;
    expect(universe.bodies.find((body) => body.id === "orbiter")?.mass).toBe(1);
  });
});
