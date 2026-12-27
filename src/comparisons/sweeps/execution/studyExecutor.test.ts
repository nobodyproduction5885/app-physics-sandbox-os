import { describe, expect, it } from "vitest";
import { createExperimentDocument } from "../../../experiments/model/experimentDocument";
import {
  STUDY_RESULT_SCHEMA_VERSION,
  type StudyExecutionResult
} from "../model/studyResult";
import {
  STUDY_DEFINITION_SCHEMA_VERSION,
  enumerateStudySamples,
  studyDefinitionHash,
  type StudyDefinition
} from "../model/studyDefinition";
import {
  createStudySampleExperiment,
  executeStudy,
  promoteStudyResultToExperiment,
  type StudyTaskRunner
} from "./studyExecutor";

const now = "2026-08-08T00:00:00.000Z";

function source() {
  return createExperimentDocument({
    id: "experiment:study",
    title: "Study source",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
      bodies: [
        { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, color: "#fff", fixed: true },
        { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 }, color: "#0ff" }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
}

function definition(workerPoolSize: number, twoDimensions = false): StudyDefinition {
  return {
    schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
    id: "study:test",
    experimentId: "experiment:study",
    title: "Deterministic pool",
    dimensions: [
      { id: "speed", parameter: "initial-speed", targetBodyId: "probe", directionDegrees: 0, minimum: 2, maximum: 5, sampleCount: 4 },
      ...(twoDimensions ? [{ id: "gravity", parameter: "gravity-strength" as const, targetBodyId: null, directionDegrees: 0, minimum: 0.5, maximum: 1.5, sampleCount: 3 }] : [])
    ],
    runDuration: 1,
    successMeasurement: "minimum-separation",
    stopCondition: { type: "none" },
    workerPoolSize,
    timeoutMs: 1_000,
    maxRetries: 0,
    createdAt: now
  };
}

const deterministicRunner: StudyTaskRunner = async ({ sample }) => {
  await new Promise<void>((resolve) => setTimeout(resolve, (4 - sample.sampleIndex % 4) * 2));
  const value = Object.values(sample.values).reduce((sum, entry) => sum + entry, 0);
  return {
    outcome: "stable",
    finalTime: 1,
    successValue: value,
    measurements: { score: value },
    error: null
  };
};

describe("bounded deterministic study execution", () => {
  it("returns identical ordered 1D and 2D results with pool sizes 1, 2, and 4", async () => {
    for (const twoDimensions of [false, true]) {
      const executions = await Promise.all([1, 2, 4].map((size) =>
        executeStudy(source(), definition(size, twoDimensions), deterministicRunner, {
          generationId: `generation:${size}`,
          sessionId: `session:${size}`,
          now: () => now
        })
      ));
      expect(executions.map((result) => result.resultHash)).toEqual([
        executions[0].resultHash,
        executions[0].resultHash,
        executions[0].resultHash
      ]);
      expect(executions[2].execution.results.map((result) => result.sampleIndex)).toEqual(
        enumerateStudySamples(definition(4, twoDimensions)).map((sample) => sample.sampleIndex)
      );
      expect(executions[2].peakConcurrency).toBeLessThanOrEqual(4);
    }
  });

  it("isolates failures while retaining deterministic sample order", async () => {
    const execution = await executeStudy(source(), definition(4), async (context) => {
      if (context.sample.sampleIndex === 1) throw new Error("sample exploded");
      return deterministicRunner(context);
    }, { now: () => now });
    expect(execution.execution.results).toHaveLength(4);
    expect(execution.execution.results[1]).toEqual(expect.objectContaining({ status: "failed", error: "sample exploded" }));
    expect(execution.execution.results.filter((result) => result.status === "completed")).toHaveLength(3);
  });

  it("cancels scheduling and releases every started task", async () => {
    const controller = new AbortController();
    const released: string[] = [];
    const execution = await executeStudy(source(), definition(2, true), deterministicRunner, {
      signal: controller.signal,
      now: () => now,
      onProgress: ({ completed }) => { if (completed === 1) controller.abort(); },
      onTaskReleased: (sampleId) => released.push(sampleId)
    });
    expect(execution.execution.cancelled).toBe(true);
    expect(execution.execution.results.length).toBeLessThan(12);
    expect(released).toHaveLength(execution.execution.results.length);
  });

  it("times out an unresponsive runner and cleans up its task", async () => {
    const slow = { ...definition(1), timeoutMs: 5 };
    const released: string[] = [];
    const execution = await executeStudy(source(), slow, ({ signal }) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })),
    { now: () => now, onTaskReleased: (sampleId) => released.push(sampleId) });
    expect(execution.execution.results.every((result) => result.status === "timed-out")).toBe(true);
    expect(released).toHaveLength(4);
  });

  it("resumes only compatible completed samples and rejects a mismatched definition", async () => {
    const current = definition(2);
    const samples = enumerateStudySamples(current);
    const prior: StudyExecutionResult = {
      schemaVersion: STUDY_RESULT_SCHEMA_VERSION,
      id: "study-execution:prior",
      studyId: current.id,
      definitionHash: studyDefinitionHash(current),
      startedAt: now,
      completedAt: null,
      cancelled: true,
      results: [{
        sampleIndex: samples[0].sampleIndex,
        sampleId: samples[0].sampleId,
        values: samples[0].values,
        status: "completed",
        outcome: "stable",
        finalTime: 1,
        successValue: 1,
        measurements: {},
        error: null,
        attempts: 1,
        startedAt: now,
        completedAt: now
      }]
    };
    let calls = 0;
    const resumed = await executeStudy(source(), current, async (context) => {
      calls += 1;
      return deterministicRunner(context);
    }, { prior, now: () => now });
    expect(calls).toBe(3);
    expect(resumed.execution.results).toHaveLength(4);
    await expect(executeStudy(source(), { ...current, runDuration: 2 }, deterministicRunner, { prior, now: () => now })).rejects.toThrow(/definition hash/i);
  });

  it("creates independent sample experiments and promotes completed candidates", async () => {
    const study = definition(1);
    const sample = enumerateStudySamples(study)[0];
    const sampleExperiment = createStudySampleExperiment(source(), study, sample);
    expect(Math.hypot(...Object.values(sampleExperiment.initialUniverse.bodies[1].velocity) as [number, number])).toBeCloseTo(2);
    const execution = await executeStudy(source(), study, deterministicRunner, { now: () => now });
    const promoted = promoteStudyResultToExperiment(source(), study, sample, execution.execution.results[0], {
      id: "experiment:promoted",
      title: "Promoted",
      execution: execution.execution,
      createdAt: now
    });
    expect(promoted.id).toBe("experiment:promoted");
    expect(promoted.tags).toContain("study-candidate");
    expect(promoted.studyProvenance).toEqual(expect.objectContaining({
      studyId: study.id,
      definitionHash: studyDefinitionHash(study),
      executionId: execution.execution.id,
      executionHash: execution.resultHash,
      sampleId: sample.sampleId,
      sampleHash: expect.stringMatching(/^fnv1a32:/)
    }));
    expect(promoted.observation).not.toContain("verified result");
    promoted.initialUniverse.bodies[0].mass = 999;
    expect(source().initialUniverse.bodies[0].mass).toBe(100);
  });
});
