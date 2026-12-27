import { describe, expect, it } from "vitest";
import { unitQualifiedScalar } from "../../units/quantity";
import { SI_UNIT_CONTEXT } from "../../units/unitSystem";
import type { UnitDefinition } from "../../units/unitDefinition";
import { hashMissionStudyCustomUnits, hashMissionStudyValues } from "../execution/studyExecutionTrust";
import {
  MISSION_OPTIMIZATION_ALGORITHM_VERSION,
  MISSION_OPTIMIZATION_SCHEMA_VERSION,
  enumerateMissionOptimizationCandidates,
  hashMissionOptimizationDefinition,
  type MissionOptimizationDefinition,
} from "./optimizationDefinition";
import {
  MISSION_OPTIMIZATION_RESULT_HASH_VERSION,
  MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION,
  hashMissionOptimizationResult,
  identifyParetoCandidates,
  validateMissionOptimizationResult,
  type MissionOptimizationCandidateResult,
  type MissionOptimizationResult,
} from "./optimizationResult";
import {
  promoteMissionOptimizationCandidate,
  convertMissionPromotionValue,
  type MissionPromotionAdapter,
} from "./candidatePromotion";

const now = "2026-08-16T00:00:00.000Z";

export function optimizationFixture(): MissionOptimizationDefinition {
  return {
    schemaVersion: MISSION_OPTIMIZATION_SCHEMA_VERSION,
    id: "optimization:departure",
    missionPlanId: "mission:departure",
    missionDefinitionHash: "fnv1a32:mission-source",
    unitSystemHash: "fnv1a32:units",
    algorithm: "bounded-grid",
    algorithmVersion: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
    variables: [
      {
        id: "departure-time",
        target: { kind: "maneuver", nodeId: "burn:departure", component: "timing" },
        dimension: "time",
        unitId: "simulation.time-unit",
        minimum: unitQualifiedScalar(10, "time", "simulation.time-unit"),
        maximum: unitQualifiedScalar(20, "time", "simulation.time-unit"),
        steps: 2,
      },
      {
        id: "departure-speed",
        target: { kind: "maneuver", nodeId: "burn:departure", component: "magnitude" },
        dimension: "velocity",
        unitId: "simulation.velocity-unit",
        minimum: unitQualifiedScalar(1, "velocity", "simulation.velocity-unit"),
        maximum: unitQualifiedScalar(2, "velocity", "simulation.velocity-unit"),
        steps: 3,
      },
    ],
    objectives: [{
      id: "arrival-error",
      metric: "arrival-position-error",
      dimension: "length",
      unitId: "simulation.length-unit",
      direction: "minimize",
    }],
    constraints: [],
    maximumCandidates: 6,
    createdAt: now,
  };
}

describe("bounded mission optimization", () => {
  it("enumerates an exact deterministic grid with stable hashes", () => {
    const definition = optimizationFixture();
    const first = enumerateMissionOptimizationCandidates(definition);
    const second = enumerateMissionOptimizationCandidates(structuredClone(definition));
    expect(first).toEqual(second);
    expect(first).toHaveLength(6);
    expect(first.map((candidate) => candidate.candidateIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(first.map((candidate) => candidate.candidateHash)).size).toBe(6);
  });

  it("binds complete custom-unit definitions into optimization hashes and candidates", () => {
    const firstUnit = customTimeUnit(2);
    const secondUnit = customTimeUnit(3);
    const original = optimizationFixture();
    const definition: MissionOptimizationDefinition = {
      ...original,
      variables: [{
        id: "custom-time",
        target: { kind: "maneuver", nodeId: "burn:departure", component: "timing" },
        dimension: "time",
        unitId: firstUnit.id,
        minimum: unitQualifiedScalar(1, "time", firstUnit.id),
        maximum: unitQualifiedScalar(2, "time", firstUnit.id),
        steps: 2,
      }],
      maximumCandidates: 2,
    };
    expect(() => enumerateMissionOptimizationCandidates(definition)).toThrow(/unit/i);
    expect(hashMissionOptimizationDefinition(definition, [firstUnit]))
      .not.toBe(hashMissionOptimizationDefinition(definition, [secondUnit]));
    expect(enumerateMissionOptimizationCandidates(definition, [firstUnit])[0].candidateHash)
      .not.toBe(enumerateMissionOptimizationCandidates(definition, [secondUnit])[0].candidateHash);
  });

  it("identifies the bounded Pareto set without a global-optimality claim", () => {
    const definition = optimizationFixture();
    const candidates = enumerateMissionOptimizationCandidates(definition).slice(0, 3);
    const values = [5, 2, 3];
    const results = candidates.map((candidate, index) => candidateResult(candidate, values[index]));
    expect(identifyParetoCandidates(definition, results)).toEqual([candidates[1].candidateId]);
    const result = optimizationResult(definition, results, [candidates[1].candidateId]);
    expect(validateMissionOptimizationResult(result)).toMatchObject({ ok: true });
    expect(result.globalOptimalityClaim).toBe(false);
    const forgedCandidate = { ...results[0], executionResultHash: null, replayHash: null };
    const forged = optimizationResult(definition, [forgedCandidate], []);
    expect(validateMissionOptimizationResult(forged)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/terminal evidence.*provenance/i),
    });
  });

  it("converts qualified promotion values through the explicit simulation unit context", () => {
    expect(convertMissionPromotionValue(
      unitQualifiedScalar(0.001, "velocity", "si.kilometer-per-second"),
      "deltaVelocity.y",
      SI_UNIT_CONTEXT,
      "departure-speed",
    )).toBe(1);
    expect(() => convertMissionPromotionValue(
      unitQualifiedScalar(1, "mass", "si.kilogram"),
      "deltaVelocity.y",
      SI_UNIT_CONTEXT,
      "departure-speed",
    )).toThrow(/requires velocity/i);
    const customVelocity: UnitDefinition = {
      schemaVersion: 1,
      id: "custom.promotion-velocity",
      dimension: "velocity",
      symbol: "pv",
      name: "promotion velocity",
      aliases: [],
      conversion: { kind: "fixed-si-scale", scaleToSi: 100 },
    };
    expect(convertMissionPromotionValue(
      unitQualifiedScalar(2, "velocity", customVelocity.id),
      "deltaVelocity.y",
      { ...SI_UNIT_CONTEXT, id: "si.custom-promotion", customUnits: [customVelocity] },
      "custom-departure-speed",
    )).toBe(200);
  });

  it("promotes only a feasible exact candidate into a deep-independent CAS branch", () => {
    interface Plan {
      readonly id: string;
      readonly revision: number;
      readonly definitionHash: string;
      readonly decisions: Readonly<Record<string, number>>;
      readonly parentId: string | null;
    }
    const definition = optimizationFixture();
    const candidate = enumerateMissionOptimizationCandidates(definition)[0];
    const result = optimizationResult(definition, [candidateResult(candidate, 1)], [candidate.candidateId]);
    const source: Plan = {
      id: definition.missionPlanId,
      revision: 4,
      definitionHash: definition.missionDefinitionHash,
      decisions: {},
      parentId: null,
    };
    const adapter: MissionPromotionAdapter<Plan> = {
      clone: (plan) => structuredClone(plan),
      validate: (plan) => typeof plan === "object" && plan !== null
        ? { ok: true, value: structuredClone(plan as Plan) }
        : { ok: false, error: "invalid plan" },
      planId: (plan) => plan.id,
      revision: (plan) => plan.revision,
      definitionHash: (plan) => plan.definitionHash,
      unitSystemHash: definition.unitSystemHash,
      applyDecisionVariables: (plan, decisionValues, expectedRevision) => ({
        ...structuredClone(plan),
        revision: expectedRevision + 1,
        definitionHash: "fnv1a32:promoted",
        decisions: Object.fromEntries(Object.entries(decisionValues).map(([id, scalar]) => [id, scalar.value])),
      }),
      createIndependentBranch: (plan, identity) => ({
        ...structuredClone(plan),
        id: identity.newMissionPlanId,
        parentId: identity.sourceMissionPlanId,
      }),
    };
    const promoted = promoteMissionOptimizationCandidate({
      sourcePlan: source,
      expectedSourceRevision: 4,
      newMissionPlanId: "mission:departure:candidate",
      definition,
      result,
      candidateId: candidate.candidateId,
      adapter,
    });
    expect(promoted.plan).toMatchObject({
      id: "mission:departure:candidate",
      revision: 5,
      parentId: source.id,
      definitionHash: "fnv1a32:promoted",
    });
    expect(source).toEqual({
      id: definition.missionPlanId,
      revision: 4,
      definitionHash: definition.missionDefinitionHash,
      decisions: {},
      parentId: null,
    });
    expect(promoted.evidence.globalOptimalityClaim).toBe(false);
    expect(() => promoteMissionOptimizationCandidate({
      sourcePlan: source,
      expectedSourceRevision: 3,
      newMissionPlanId: "mission:stale",
      definition,
      result,
      candidateId: candidate.candidateId,
      adapter,
    })).toThrow(/stale|revision/i);
    const forgedValues = {
      ...candidate.values,
      "departure-speed": unitQualifiedScalar(999, "velocity", "simulation.velocity-unit"),
    };
    const forgedCandidate = {
      ...candidateResult(candidate, 1),
      values: forgedValues,
      appliedValuesHash: hashMissionStudyValues(forgedValues),
    };
    const forgedResult = optimizationResult(definition, [forgedCandidate], [candidate.candidateId]);
    expect(() => promoteMissionOptimizationCandidate({
      sourcePlan: source,
      expectedSourceRevision: 4,
      newMissionPlanId: "mission:forged-values",
      definition,
      result: forgedResult,
      candidateId: candidate.candidateId,
      adapter,
    })).toThrow(/exact enumerated values/i);
  });
});

function candidateResult(
  candidate: ReturnType<typeof enumerateMissionOptimizationCandidates>[number],
  objectiveValue: number,
): MissionOptimizationCandidateResult {
  return {
    ...candidate,
    status: "completed",
    executionId: `execution:${candidate.candidateIndex}`,
    preparedScheduleHash: `fnv1a32:schedule-${candidate.candidateIndex}`,
    preparedDefinitionHash: "fnv1a32:prepared-definition",
    preparedInputHash: `fnv1a32:prepared-input-${candidate.candidateIndex}`,
    appliedValuesHash: hashMissionStudyValues(candidate.values),
    preparationProofHash: `fnv1a32:preparation-proof-${candidate.candidateIndex}`,
    semanticStudyInputHash: `fnv1a32:semantic-input-${candidate.candidateIndex}`,
    executionResultHash: `fnv1a32:execution-${candidate.candidateIndex}`,
    replayHash: `fnv1a32:replay-${candidate.candidateIndex}`,
    objectives: [{
      objectiveId: "arrival-error",
      metric: "arrival-position-error",
      dimension: "length",
      unitId: "simulation.length-unit",
      value: objectiveValue,
      reliability: "numerical-estimate",
    }],
    constraints: [],
    feasible: true,
    attempts: 1,
    error: null,
  };
}

function customTimeUnit(scaleToSi: number): UnitDefinition {
  return {
    schemaVersion: 1,
    id: "custom.time-unit",
    dimension: "time",
    symbol: "ct",
    name: "custom time",
    aliases: [],
    conversion: { kind: "fixed-si-scale", scaleToSi },
  };
}

function optimizationResult(
  definition: MissionOptimizationDefinition,
  candidates: readonly MissionOptimizationCandidateResult[],
  paretoCandidateIds: readonly string[],
): MissionOptimizationResult {
  const withoutHash = {
    schemaVersion: MISSION_OPTIMIZATION_RESULT_SCHEMA_VERSION,
    id: "optimization-result:departure",
    definitionId: definition.id,
    definitionHash: hashMissionOptimizationDefinition(definition),
    missionPlanId: definition.missionPlanId,
    missionDefinitionHash: definition.missionDefinitionHash,
    unitSystemHash: definition.unitSystemHash,
    customUnitsHash: hashMissionStudyCustomUnits(),
    algorithmVersion: definition.algorithmVersion,
    startedAt: now,
    completedAt: null,
    cancelled: false,
    totalCandidateCount: definition.variables.reduce((count, variable) => count * variable.steps, 1),
    searchCompleteness: "bounded-grid-partial" as const,
    globalOptimalityClaim: false as const,
    candidates,
    paretoCandidateIds,
    hashVersion: MISSION_OPTIMIZATION_RESULT_HASH_VERSION,
  };
  return { ...withoutHash, resultHash: hashMissionOptimizationResult(withoutHash) };
}
