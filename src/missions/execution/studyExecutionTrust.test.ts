import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition,
} from "../../simulation/core";
import { unitQualifiedScalar } from "../../units/quantity";
import {
  MISSION_OPTIMIZATION_ALGORITHM_VERSION,
  MISSION_OPTIMIZATION_SCHEMA_VERSION,
  runMissionOptimization,
  type MissionOptimizationDefinition,
} from "../optimization";
import {
  MISSION_UNCERTAINTY_SCHEMA_VERSION,
  MISSION_UNCERTAINTY_SEED_ALGORITHM,
  MISSION_SENSITIVITY_ALGORITHM_VERSION,
  MISSION_SENSITIVITY_SCHEMA_VERSION,
  hashMissionUncertaintyDefinition,
  runMissionSensitivity,
  runMissionUncertainty,
  type MissionUncertaintyDefinition,
} from "../uncertainty";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  executeMissionSynchronously,
  hashMissionSchedule,
  type MissionExecutionInput,
} from "./index";
import { hashMissionStudyCustomUnits, hashMissionStudyValues } from "./studyExecutionTrust";

const now = "2026-08-16T00:00:00.000Z";

describe("mission study execution trust", () => {
  it("persists the exact validated schedule and definition hashes for every sample and candidate", async () => {
    const baseInput = executionInput();
    const runner = async (context: Parameters<NonNullable<Parameters<typeof runMissionUncertainty>[0]["runner"]>>[0]) =>
      executeMissionSynchronously(context.input, { now: () => now });
    const uncertainty = await runMissionUncertainty({
      resultId: "uncertainty-result:trust",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: uncertaintyDefinition(2),
      baseInput,
      prepareInput: (base, sample) => prepareVelocity(base, sample.values["velocity-x"].value,
        `execution:uncertainty:${sample.sampleIndex}`),
      runner,
      workerCount: 2,
      timeoutMs: 5_000,
      now: () => now,
    });
    expect(uncertainty.samples).toHaveLength(2);
    expect(uncertainty.samples.every((sample) => sample.preparedScheduleHash === baseInput.scheduleHash)).toBe(true);
    expect(new Set(uncertainty.samples.map((sample) => sample.preparedDefinitionHash)).size).toBe(2);
    expect(uncertainty.samples.every((sample) => sample.preparedInputHash && sample.appliedValuesHash &&
      sample.preparationProofHash)).toBe(true);
    expect(uncertainty.customUnitsHash).toBe(hashMissionStudyCustomUnits());
    expect(uncertainty.samples.every((sample) =>
      sample.appliedValuesHash === hashMissionStudyValues(sample.values))).toBe(true);

    const optimization = await runMissionOptimization({
      resultId: "optimization-result:trust",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: optimizationDefinition(),
      baseInput,
      prepareInput: (base, candidate) => prepareVelocity(base, candidate.values["velocity-x"].value,
        `execution:optimization:${candidate.candidateIndex}`),
      runner,
      workerCount: 2,
      timeoutMs: 5_000,
      now: () => now,
    });
    expect(optimization.candidates).toHaveLength(2);
    expect(optimization.candidates.every((candidate) => candidate.preparedScheduleHash === baseInput.scheduleHash)).toBe(true);
    expect(new Set(optimization.candidates.map((candidate) => candidate.preparedDefinitionHash)).size).toBe(2);
    expect(optimization.candidates.every((candidate) => candidate.preparedInputHash && candidate.appliedValuesHash &&
      candidate.preparationProofHash)).toBe(true);
    expect(optimization.customUnitsHash).toBe(hashMissionStudyCustomUnits());
    expect(optimization.candidates.every((candidate) =>
      candidate.appliedValuesHash === hashMissionStudyValues(candidate.values))).toBe(true);
  });

  it("rejects an invalid prepared input before dispatch instead of retrying it", async () => {
    let runnerCalls = 0;
    await expect(runMissionUncertainty({
      resultId: "uncertainty-result:invalid-preparation",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: uncertaintyDefinition(1),
      baseInput: executionInput(),
      prepareInput: (base) => ({ ...base, scheduleHash: "fnv1a32:forged" }),
      runner: async (context) => {
        runnerCalls += 1;
        return executeMissionSynchronously(context.input, { now: () => now });
      },
      workerCount: 1,
      timeoutMs: 5_000,
      maxRetries: 3,
      now: () => now,
    })).rejects.toThrow(/prepared mission execution input.*schedule hash/i);
    expect(runnerCalls).toBe(0);
  });

  it("rejects a valid result returned for a different optimization candidate", async () => {
    await expect(runMissionOptimization({
      resultId: "optimization-result:cross-candidate",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: optimizationDefinition(),
      baseInput: executionInput(),
      prepareInput: (base, candidate) => prepareVelocity(base, candidate.values["velocity-x"].value,
        `execution:candidate:${candidate.candidateIndex}`),
      runner: async (context) => executeMissionSynchronously({
        ...context.input,
        executionId: `${context.input.executionId}:different-candidate`,
      }, { now: () => now }),
      workerCount: 2,
      timeoutMs: 5_000,
      now: () => now,
    })).rejects.toThrow(/incompatible with its prepared input|does not match its requested execution/i);
  });

  it("aborts and drains sibling tasks when a partial-result callback rejects", async () => {
    let siblingAborts = 0;
    const runner = async (context: Parameters<NonNullable<Parameters<typeof runMissionUncertainty>[0]["runner"]>>[0]) => {
      if (context.input.executionId.endsWith(":0")) {
        return executeMissionSynchronously(context.input, { now: () => now });
      }
      return new Promise<ReturnType<typeof executeMissionSynchronously>>((resolve, reject) => {
        void resolve;
        const rejectOnAbort = (): void => {
          siblingAborts += 1;
          reject(new DOMException("Study sibling aborted.", "AbortError"));
        };
        if (context.signal.aborted) rejectOnAbort();
        else context.signal.addEventListener("abort", rejectOnAbort, { once: true });
      });
    };
    await expect(runMissionUncertainty({
      resultId: "uncertainty-result:partial-failure",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: uncertaintyDefinition(2),
      baseInput: executionInput(),
      prepareInput: (base, sample) => prepareVelocity(base, sample.values["velocity-x"].value,
        `execution:partial:${sample.sampleIndex}`),
      runner,
      workerCount: 2,
      timeoutMs: 5_000,
      now: () => now,
      onPartial: async () => { throw new Error("Partial evidence sink failed."); },
    })).rejects.toThrow(/partial evidence sink failed/i);
    expect(siblingAborts).toBe(1);
  });

  it("treats a throwing scientific metric callback as a fatal trust failure", async () => {
    await expect(runMissionOptimization({
      resultId: "optimization-result:metric-failure",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: optimizationDefinition(),
      baseInput: executionInput(),
      prepareInput: (base, candidate) => prepareVelocity(base, candidate.values["velocity-x"].value,
        `execution:metric:${candidate.candidateIndex}`),
      runner: async (context) => executeMissionSynchronously(context.input, { now: () => now }),
      collectMetrics: () => { throw new Error("Metric adapter failed."); },
      workerCount: 2,
      timeoutMs: 5_000,
      now: () => now,
    })).rejects.toThrow(/metric callback.*metric adapter failed/i);
  });

  it("applies the same prepared-input and returned-result trust boundary to sensitivity samples", async () => {
    const uncertainty = uncertaintyDefinition(1);
    const result = await runMissionSensitivity({
      resultId: "sensitivity-result:trust",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: {
        schemaVersion: MISSION_SENSITIVITY_SCHEMA_VERSION,
        id: "sensitivity:trust",
        uncertaintyDefinitionHash: hashMissionUncertaintyDefinition(uncertainty),
        missionPlanId: uncertainty.missionPlanId,
        missionDefinitionHash: uncertainty.missionDefinitionHash,
        unitSystemHash: uncertainty.unitSystemHash,
        metric: "final-time",
        metricDimension: "time",
        metricUnitId: "simulation.time-unit",
        variableIds: ["velocity-x"],
        algorithmVersion: MISSION_SENSITIVITY_ALGORITHM_VERSION,
        createdAt: now,
      },
      uncertainty,
      baseInput: executionInput(),
      prepareInput: (base, sample) => prepareVelocity(base, sample.values["velocity-x"].value,
        `execution:${sample.sampleId}`),
      runner: async (context) => executeMissionSynchronously(context.input, { now: () => now }),
      collectMetric: (execution) => ({
        value: execution.snapshot.time,
        reliability: "exact-discrete-state",
      }),
      workerCount: 1,
      timeoutMs: 5_000,
      now: () => now,
    });
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]).toMatchObject({
      lowerPreparedScheduleHash: executionInput().scheduleHash,
      upperPreparedScheduleHash: executionInput().scheduleHash,
      lowerPreparedDefinitionHash: expect.stringMatching(/^fnv1a32:/u),
      upperPreparedDefinitionHash: expect.stringMatching(/^fnv1a32:/u),
    });
  });

  it("rejects a preparation callback that ignores the sampled scientific values", async () => {
    await expect(runMissionUncertainty({
      resultId: "uncertainty-result:ignored-values",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: uncertaintyDefinition(1),
      baseInput: executionInput(),
      prepareInput: (base, sample) => ({ ...base, executionId: `execution:ignored:${sample.sampleIndex}` }),
      runner: async (context) => executeMissionSynchronously(context.input, { now: () => now }),
      workerCount: 1,
      timeoutMs: 5_000,
      now: () => now,
    })).rejects.toThrow(/did not apply.*study item values/i);
  });

  it("rejects distinct values mapped to the same semantic input even when run IDs differ", async () => {
    await expect(runMissionOptimization({
      resultId: "optimization-result:ignored-distinct-values",
      generationId: "generation:trust",
      sessionId: "session:trust",
      definition: optimizationDefinition(),
      baseInput: executionInput(),
      prepareInput: (base, candidate) => ({
        ...base,
        executionId: `execution:ignored-distinct:${candidate.candidateIndex}`,
      }),
      runner: async (context) => executeMissionSynchronously(context.input, { now: () => now }),
      workerCount: 1,
      timeoutMs: 5_000,
      now: () => now,
    })).rejects.toThrow(/different study values.*same prepared scientific input|ignored.*candidate/i);
  });
});

function prepareVelocity(base: MissionExecutionInput, velocityX: number, executionId: string): MissionExecutionInput {
  const bodies = base.initialDefinition.bodies.map((body) => body.id === "vehicle"
    ? { ...body, velocity: { ...body.velocity, x: velocityX } }
    : body);
  const initialDefinition = { ...base.initialDefinition, bodies };
  return {
    ...base,
    executionId,
    initialDefinition,
    initialSnapshot: createSimulationSnapshot(initialDefinition),
  };
}

function uncertaintyDefinition(sampleCount: number): MissionUncertaintyDefinition {
  return {
    schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
    id: "uncertainty:trust",
    missionPlanId: "mission:trust",
    missionDefinitionHash: "fnv1a32:mission",
    unitSystemHash: "fnv1a32:units",
    seed: "seed:trust",
    seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
    sampleCount,
    variables: [{
      id: "velocity-x",
      target: { kind: "body-state", bodyId: "vehicle", component: "velocity-x" },
      dimension: "velocity",
      unitId: "simulation.velocity-unit",
      distribution: {
        kind: "uniform",
        minimum: unitQualifiedScalar(0.5, "velocity", "simulation.velocity-unit"),
        maximum: unitQualifiedScalar(1.5, "velocity", "simulation.velocity-unit"),
      },
    }],
    createdAt: now,
  };
}

function optimizationDefinition(): MissionOptimizationDefinition {
  return {
    schemaVersion: MISSION_OPTIMIZATION_SCHEMA_VERSION,
    id: "optimization:trust",
    missionPlanId: "mission:trust",
    missionDefinitionHash: "fnv1a32:mission",
    unitSystemHash: "fnv1a32:units",
    algorithm: "bounded-grid",
    algorithmVersion: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
    variables: [{
      id: "velocity-x",
      target: { kind: "body-state", bodyId: "vehicle", component: "velocity-x" },
      dimension: "velocity",
      unitId: "simulation.velocity-unit",
      minimum: unitQualifiedScalar(0.5, "velocity", "simulation.velocity-unit"),
      maximum: unitQualifiedScalar(1.5, "velocity", "simulation.velocity-unit"),
      steps: 2,
    }],
    objectives: [{
      id: "final-time",
      metric: "final-time",
      dimension: "time",
      unitId: "simulation.time-unit",
      direction: "minimize",
    }],
    constraints: [],
    maximumCandidates: 2,
    createdAt: now,
  };
}

function executionInput(): MissionExecutionInput {
  const definition = simulationDefinition();
  return {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId: "execution:base",
    missionPlanId: "mission:trust",
    missionDefinitionHash: "fnv1a32:mission",
    sourceHash: "fnv1a32:source",
    unitSystemHash: "fnv1a32:units",
    compilerVersion: "mission-compiler:test",
    scheduleHash: hashMissionSchedule([]),
    initialDefinition: definition,
    initialSnapshot: createSimulationSnapshot(definition),
    initialLogicalStep: 0,
    targetCoreStep: 0,
    commands: [],
    predictions: [],
    constraints: [],
  };
}

function simulationDefinition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "mission-study-trust-model",
    bodies: [{
      id: "vehicle",
      mass: 1_000,
      radius: 0.1,
      position: { x: 0, y: 0 },
      velocity: { x: 1, y: 0 },
    }],
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.1, substeps: 1 },
  };
}
