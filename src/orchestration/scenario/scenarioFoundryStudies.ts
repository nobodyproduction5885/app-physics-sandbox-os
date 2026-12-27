import {
  executeMissionSynchronously,
  type MissionExecutionInput,
  type MissionExecutionResult,
} from "../../missions/execution";
import {
  MISSION_OPTIMIZATION_ALGORITHM_VERSION,
  MISSION_OPTIMIZATION_SCHEMA_VERSION,
  hashMissionOptimizationDefinition,
  runMissionOptimization,
  type MissionOptimizationDefinition,
  type MissionOptimizationResult,
} from "../../missions/optimization";
import {
  MISSION_UNCERTAINTY_SCHEMA_VERSION,
  MISSION_UNCERTAINTY_SEED_ALGORITHM,
  hashMissionUncertaintyDefinition,
  runMissionUncertainty,
  type MissionUncertaintyDefinition,
  type MissionUncertaintyResult,
} from "../../missions/uncertainty";
import type { ScenarioDocument } from "../../scenarios/model";
import { createSimulationSnapshot } from "../../simulation/core";
import { unitQualifiedScalar } from "../../units";
import {
  bindScenarioStudy,
  type ScenarioExecutionAuthority,
  type ScenarioStudyBinding,
} from "./scenarioExecution";

export interface ScenarioUncertaintyStudyEvidence {
  readonly definition: MissionUncertaintyDefinition;
  readonly definitionHash: string;
  readonly binding: ScenarioStudyBinding;
  readonly result: MissionUncertaintyResult;
}

export interface ScenarioOptimizationStudyEvidence {
  readonly definition: MissionOptimizationDefinition;
  readonly definitionHash: string;
  readonly binding: ScenarioStudyBinding;
  readonly result: MissionOptimizationResult;
}

export async function runScenarioUncertaintyStudy(input: {
  readonly scenario: ScenarioDocument;
  readonly authority: ScenarioExecutionAuthority;
  readonly timestamp: string;
  readonly definitionCreatedAt?: string;
  readonly sampleCount: number;
  readonly workerCount: number;
  readonly seed: string;
  readonly signal?: AbortSignal;
  readonly resume?: MissionUncertaintyResult;
  readonly onPartial?: (result: MissionUncertaintyResult) => void | Promise<void>;
}): Promise<ScenarioUncertaintyStudyEvidence> {
  const body = studyBody(input.authority.executionInput);
  const baseline = body.velocity.x;
  const definition: MissionUncertaintyDefinition = {
    schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
    id: `uncertainty:${input.scenario.id.slice("scenario:".length)}`,
    missionPlanId: input.authority.missionPlanId,
    missionDefinitionHash: input.authority.missionDefinitionHash,
    unitSystemHash: input.authority.unitContextHash,
    seed: input.seed,
    seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
    sampleCount: input.sampleCount,
    variables: [{
      id: "spacecraft-velocity-x",
      target: { kind: "body-state", bodyId: body.id, component: "velocity-x" },
      dimension: "velocity",
      unitId: "simulation.velocity-unit",
      distribution: {
        kind: "uniform",
        minimum: unitQualifiedScalar(baseline - 0.01, "velocity", "simulation.velocity-unit"),
        maximum: unitQualifiedScalar(baseline + 0.01, "velocity", "simulation.velocity-unit"),
      },
    }],
    createdAt: input.definitionCreatedAt ?? input.timestamp,
  };
  const definitionHash = hashMissionUncertaintyDefinition(definition);
  const binding = bindScenarioStudy(input.scenario, input.authority, "uncertainty", definition.id, definitionHash);
  const result = await runMissionUncertainty({
    resultId: `uncertainty-result:${input.scenario.id.slice("scenario:".length)}`,
    generationId: `generation:${input.scenario.generation}`,
    sessionId: `session:${input.authority.authorityHash.slice(-8)}`,
    definition,
    baseInput: input.authority.executionInput,
    prepareInput: (base, sample) => prepareVelocity(
      base,
      body.id,
      sample.values["spacecraft-velocity-x"].value,
      `execution:uncertainty:${sample.sampleIndex}`,
    ),
    runner: async (context) => {
      await yieldTask();
      return executeMissionSynchronously(context.input, { signal: context.signal, now: () => input.timestamp });
    },
    workerCount: input.workerCount,
    timeoutMs: 30_000,
    signal: input.signal,
    resume: input.resume,
    now: () => input.timestamp,
    collectMetrics: metrics,
    onPartial: input.onPartial,
  });
  return { definition, definitionHash, binding, result };
}

export async function runScenarioOptimizationStudy(input: {
  readonly scenario: ScenarioDocument;
  readonly authority: ScenarioExecutionAuthority;
  readonly timestamp: string;
  readonly steps: number;
  readonly workerCount: number;
  readonly signal?: AbortSignal;
  readonly resume?: MissionOptimizationResult;
  readonly onPartial?: (result: MissionOptimizationResult) => void | Promise<void>;
}): Promise<ScenarioOptimizationStudyEvidence> {
  const body = studyBody(input.authority.executionInput);
  const baseline = body.velocity.x;
  const definition: MissionOptimizationDefinition = {
    schemaVersion: MISSION_OPTIMIZATION_SCHEMA_VERSION,
    id: `optimization:${input.scenario.id.slice("scenario:".length)}`,
    missionPlanId: input.authority.missionPlanId,
    missionDefinitionHash: input.authority.missionDefinitionHash,
    unitSystemHash: input.authority.unitContextHash,
    algorithm: "bounded-grid",
    algorithmVersion: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
    variables: [{
      id: "spacecraft-velocity-x",
      target: { kind: "body-state", bodyId: body.id, component: "velocity-x" },
      dimension: "velocity",
      unitId: "simulation.velocity-unit",
      minimum: unitQualifiedScalar(baseline - 0.01, "velocity", "simulation.velocity-unit"),
      maximum: unitQualifiedScalar(baseline + 0.01, "velocity", "simulation.velocity-unit"),
      steps: input.steps,
    }],
    objectives: [{
      id: "minimum-duration",
      metric: "mission-duration",
      dimension: "time",
      unitId: "simulation.time-unit",
      direction: "minimize",
    }],
    constraints: [{
      id: "positive-final-mass",
      metric: "final-mass",
      dimension: "mass",
      unitId: "simulation.mass-unit",
      operator: "greater-than-or-equal",
      threshold: unitQualifiedScalar(0, "mass", "simulation.mass-unit"),
    }],
    maximumCandidates: input.steps,
    createdAt: input.timestamp,
  };
  const definitionHash = hashMissionOptimizationDefinition(definition);
  const binding = bindScenarioStudy(input.scenario, input.authority, "optimization", definition.id, definitionHash);
  const result = await runMissionOptimization({
    resultId: `optimization-result:${input.scenario.id.slice("scenario:".length)}`,
    generationId: `generation:${input.scenario.generation}`,
    sessionId: `session:${input.authority.authorityHash.slice(-8)}`,
    definition,
    baseInput: input.authority.executionInput,
    prepareInput: (base, candidate) => prepareVelocity(
      base,
      body.id,
      candidate.values["spacecraft-velocity-x"].value,
      `execution:optimization:${candidate.candidateIndex}`,
    ),
    runner: async (context) => {
      await yieldTask();
      return executeMissionSynchronously(context.input, { signal: context.signal, now: () => input.timestamp });
    },
    workerCount: input.workerCount,
    timeoutMs: 30_000,
    signal: input.signal,
    resume: input.resume,
    now: () => input.timestamp,
    collectMetrics: metrics,
    onPartial: input.onPartial,
  });
  return { definition, definitionHash, binding, result };
}

function prepareVelocity(base: MissionExecutionInput, bodyId: string, velocityX: number, executionId: string): MissionExecutionInput {
  const bodies = base.initialDefinition.bodies.map((body) => body.id === bodyId
    ? { ...body, velocity: { ...body.velocity, x: velocityX } }
    : body);
  const initialDefinition = { ...base.initialDefinition, bodies };
  return { ...base, executionId, initialDefinition, initialSnapshot: createSimulationSnapshot(initialDefinition) };
}

function studyBody(input: MissionExecutionInput) {
  const body = input.initialDefinition.bodies.find((candidate) => candidate.id === "spacecraft") ?? input.initialDefinition.bodies.at(-1);
  if (!body) throw new Error("Scenario study requires one bounded movable body.");
  return body;
}

function metrics(result: MissionExecutionResult) {
  const body = result.snapshot.bodies.find((candidate) => candidate.id === "spacecraft") ?? result.snapshot.bodies.at(-1);
  return [
    { metric: "mission-duration", dimension: "time" as const, unitId: "simulation.time-unit", value: result.snapshot.time, reliability: "exact-discrete-state" as const },
    { metric: "final-mass", dimension: "mass" as const, unitId: "simulation.mass-unit", value: body?.mass ?? null, reliability: body ? "exact-discrete-state" as const : "unavailable" as const },
  ];
}

function yieldTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
