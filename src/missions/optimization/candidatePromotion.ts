import type { DimensionId } from "../../units/dimensions";
import type { UnitQualifiedScalar } from "../../units/quantity";
import { toSimulationScalar } from "../../units/convert";
import { unitContextHash } from "../../units/canonical";
import { validateUnitContext, type UnitContext } from "../../units/unitSystem";
import type { UnitDefinition } from "../../units/unitDefinition";
import { hashCanonical } from "../../simulation/replay";
import {
  applyMissionDecisionVariables,
  cloneMissionPlanDocument,
  hashMissionDefinition,
  validateMissionPlanDocument,
  type MissionDecisionVariable,
  type MissionDecisionVariableField,
  type MissionPlanDocument,
} from "../model";
import {
  hashMissionOptimizationDefinition,
  enumerateMissionOptimizationCandidates,
  validateMissionOptimizationDefinition,
  type MissionOptimizationDefinition,
} from "./optimizationDefinition";
import {
  validateMissionOptimizationResult,
  type MissionOptimizationResult,
} from "./optimizationResult";
import { hashMissionStudyCustomUnits, hashMissionStudyValues } from "../execution/studyExecutionTrust";

export const MISSION_CANDIDATE_PROMOTION_VERSION = "mission-control.candidate-promotion/1" as const;

export interface MissionPromotionBranchIdentity {
  readonly newMissionPlanId: string;
  readonly sourceMissionPlanId: string;
  readonly sourceMissionDefinitionHash: string;
  readonly optimizationResultId: string;
  readonly optimizationResultHash: string;
  readonly candidateId: string;
  readonly candidateHash: string;
}

export interface MissionCandidatePromotionEvidence {
  readonly version: typeof MISSION_CANDIDATE_PROMOTION_VERSION;
  readonly sourceMissionPlanId: string;
  readonly sourceMissionDefinitionHash: string;
  readonly sourceRevision: number;
  readonly optimizationDefinitionHash: string;
  readonly optimizationResultHash: string;
  readonly candidateId: string;
  readonly candidateHash: string;
  readonly promotedMissionPlanId: string;
  readonly promotedMissionDefinitionHash: string;
  readonly globalOptimalityClaim: false;
  readonly evidenceHash: string;
}

export interface MissionPromotionAdapter<Plan> {
  readonly clone: (plan: Plan) => Plan;
  readonly validate: (plan: unknown) => { readonly ok: true; readonly value: Plan } | { readonly ok: false; readonly error: string };
  readonly planId: (plan: Plan) => string;
  readonly revision: (plan: Plan) => number;
  readonly definitionHash: (plan: Plan) => string;
  readonly unitSystemHash: string;
  readonly applyDecisionVariables: (
    plan: Plan,
    values: Readonly<Record<string, UnitQualifiedScalar>>,
    expectedRevision: number,
    identity: MissionPromotionBranchIdentity,
  ) => Plan;
  readonly createIndependentBranch: (plan: Plan, identity: MissionPromotionBranchIdentity) => Plan;
}

export interface MissionCandidatePromotion<Plan> {
  readonly plan: Plan;
  readonly evidence: MissionCandidatePromotionEvidence;
}

export function promoteMissionOptimizationCandidate<Plan>(input: {
  readonly sourcePlan: Plan;
  readonly expectedSourceRevision: number;
  readonly newMissionPlanId: string;
  readonly definition: MissionOptimizationDefinition;
  readonly result: MissionOptimizationResult;
  readonly candidateId: string;
  readonly adapter: MissionPromotionAdapter<Plan>;
  readonly customUnits?: readonly UnitDefinition[];
}): MissionCandidatePromotion<Plan> {
  const customUnits = input.customUnits ?? [];
  const definition = validateMissionOptimizationDefinition(input.definition, customUnits);
  if (!definition.ok) throw new Error(definition.error);
  const result = validateMissionOptimizationResult(input.result);
  if (!result.ok) throw new Error(result.error);
  const definitionHash = hashMissionOptimizationDefinition(definition.value, customUnits);
  if (result.value.definitionHash !== definitionHash || result.value.definitionId !== definition.value.id ||
      result.value.missionPlanId !== definition.value.missionPlanId ||
      result.value.missionDefinitionHash !== definition.value.missionDefinitionHash ||
      result.value.unitSystemHash !== definition.value.unitSystemHash ||
      result.value.customUnitsHash !== hashMissionStudyCustomUnits(customUnits) ||
      input.adapter.unitSystemHash !== definition.value.unitSystemHash) {
    throw new Error("Optimization result cannot be promoted because its definition or provenance hash changed.");
  }
  const source = input.adapter.validate(input.sourcePlan);
  if (!source.ok) throw new Error(source.error);
  if (input.adapter.planId(source.value) !== definition.value.missionPlanId ||
      input.adapter.definitionHash(source.value) !== definition.value.missionDefinitionHash) {
    throw new Error("Optimization candidate source plan does not match the exact optimized mission definition.");
  }
  if (input.adapter.revision(source.value) !== input.expectedSourceRevision) {
    throw new Error("Optimization candidate promotion rejected a stale source-plan revision.");
  }
  if (!isIdentifier(input.newMissionPlanId) || input.newMissionPlanId === input.adapter.planId(source.value)) {
    throw new Error("Optimization candidate promotion requires a distinct valid branch plan id.");
  }
  const candidate = result.value.candidates.find((entry) => entry.candidateId === input.candidateId);
  if (!candidate || candidate.status !== "completed" || candidate.feasible !== true) {
    throw new Error("Only a completed feasible optimization candidate can be promoted.");
  }
  const authoritativeCandidate = enumerateMissionOptimizationCandidates(definition.value, customUnits)
    .find((entry) => entry.candidateIndex === candidate.candidateIndex);
  if (!authoritativeCandidate || authoritativeCandidate.candidateId !== candidate.candidateId ||
      authoritativeCandidate.candidateHash !== candidate.candidateHash ||
      hashCanonical(authoritativeCandidate.values) !== hashCanonical(candidate.values) ||
      candidate.appliedValuesHash !== hashMissionStudyValues(authoritativeCandidate.values, customUnits) ||
      candidate.executionResultHash === null || candidate.replayHash === null ||
      candidate.preparedInputHash === null || candidate.preparationProofHash === null ||
      candidate.semanticStudyInputHash === null) {
    throw new Error("Optimization candidate cannot be promoted without exact enumerated values and execution provenance.");
  }

  const sourceBefore = hashCanonical(source.value);
  const workingCopy = input.adapter.clone(source.value);
  const branchIdentity: MissionPromotionBranchIdentity = {
    newMissionPlanId: input.newMissionPlanId,
    sourceMissionPlanId: input.adapter.planId(source.value),
    sourceMissionDefinitionHash: input.adapter.definitionHash(source.value),
    optimizationResultId: result.value.id,
    optimizationResultHash: result.value.resultHash,
    candidateId: candidate.candidateId,
    candidateHash: candidate.candidateHash,
  };
  const decided = input.adapter.applyDecisionVariables(
    workingCopy,
    clonePlain(candidate.values),
    input.expectedSourceRevision,
    branchIdentity,
  );
  const branched = input.adapter.createIndependentBranch(decided, branchIdentity);
  const validatedBranch = input.adapter.validate(branched);
  if (!validatedBranch.ok) throw new Error(validatedBranch.error);
  if (input.adapter.planId(validatedBranch.value) !== input.newMissionPlanId) {
    throw new Error("Promoted mission branch did not adopt its declared independent identity.");
  }
  if (hashCanonical(source.value) !== sourceBefore) {
    throw new Error("Promotion adapter mutated the immutable source mission plan.");
  }
  const promotedDefinitionHash = input.adapter.definitionHash(validatedBranch.value);
  const withoutHash = {
    version: MISSION_CANDIDATE_PROMOTION_VERSION,
    sourceMissionPlanId: input.adapter.planId(source.value),
    sourceMissionDefinitionHash: input.adapter.definitionHash(source.value),
    sourceRevision: input.expectedSourceRevision,
    optimizationDefinitionHash: definitionHash,
    optimizationResultHash: result.value.resultHash,
    candidateId: candidate.candidateId,
    candidateHash: candidate.candidateHash,
    promotedMissionPlanId: input.newMissionPlanId,
    promotedMissionDefinitionHash: promotedDefinitionHash,
    globalOptimalityClaim: false as const,
  };
  return {
    plan: input.adapter.clone(validatedBranch.value),
    evidence: { ...withoutHash, evidenceHash: hashCanonical(withoutHash) },
  };
}

export interface MissionPlanDecisionBinding {
  readonly variableId: string;
  readonly maneuverId: string;
  readonly field: MissionDecisionVariableField;
}

/** Binds the generic promotion guard to the authoritative MissionPlanDocument update seam. */
export function createMissionPlanPromotionAdapter(
  bindings: readonly MissionPlanDecisionBinding[],
  unitContext: UnitContext,
  now: () => string = () => new Date().toISOString(),
): MissionPromotionAdapter<MissionPlanDocument> {
  if (bindings.length === 0 || new Set(bindings.map((binding) => binding.variableId)).size !== bindings.length) {
    throw new Error("Mission promotion bindings must be nonempty with unique variable ids.");
  }
  const validatedContext = validateUnitContext(unitContext);
  if (!validatedContext.ok) throw new Error(`Mission promotion unit context is invalid: ${validatedContext.error}`);
  const context = validatedContext.value;
  const contextHash = unitContextHash(context);
  return {
    clone: cloneMissionPlanDocument,
    validate: (plan) => {
      const validation = validateMissionPlanDocument(plan);
      if (!validation.ok) return validation;
      if (validation.value.unitContextHash !== contextHash) {
        return { ok: false, error: "Mission promotion plan does not use the adapter's exact unit context." };
      }
      return validation;
    },
    planId: (plan) => plan.id,
    revision: (plan) => plan.revision,
    definitionHash: hashMissionDefinition,
    unitSystemHash: contextHash,
    applyDecisionVariables: (plan, values, expectedRevision, identity) => {
      const variables: MissionDecisionVariable[] = Object.entries(values).map(([id, scalar]) => {
        const binding = bindings.find((candidate) => candidate.variableId === id);
        if (!binding) throw new Error(`Optimization variable '${id}' has no mission decision binding.`);
        return {
          id,
          maneuverId: binding.maneuverId,
          field: binding.field,
          value: convertMissionPromotionValue(scalar, binding.field, context, id),
        };
      });
      if (variables.length !== bindings.length) {
        throw new Error("Optimization candidate does not provide every bound mission decision variable.");
      }
      return applyMissionDecisionVariables(plan, variables, {
        sourceArtifactId: identity.optimizationResultId,
        sourceResultHash: identity.optimizationResultHash,
        candidateId: identity.candidateId,
        algorithmVersion: MISSION_CANDIDATE_PROMOTION_VERSION,
      }, expectedRevision, now());
    },
    createIndependentBranch: (plan, identity) => {
      const timestamp = now();
      const candidate = {
        ...cloneMissionPlanDocument(plan),
        id: identity.newMissionPlanId,
        title: `${plan.title} candidate`,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      const validation = validateMissionPlanDocument(candidate);
      if (!validation.ok) throw new Error(validation.error);
      return validation.value;
    },
  };
}

export function convertMissionPromotionValue(
  scalar: UnitQualifiedScalar,
  field: MissionDecisionVariableField,
  unitContext: UnitContext,
  variableId = "mission-decision-variable",
): number {
  const validation = validateUnitContext(unitContext);
  if (!validation.ok) throw new Error(`Mission promotion unit context is invalid: ${validation.error}`);
  const expectedDimension = dimensionForDecisionField(field);
  if (scalar.dimension !== expectedDimension) {
    throw new Error(`Optimization variable '${variableId}' uses ${scalar.dimension} but '${field}' requires ${expectedDimension}.`);
  }
  const converted = toSimulationScalar(scalar, validation.value);
  if (!converted.ok) throw new Error(`Optimization variable '${variableId}' cannot be converted: ${converted.error}`);
  if (field === "coreStep" && !Number.isSafeInteger(converted.value)) {
    throw new Error(`Optimization variable '${variableId}' must convert to a safe integer core step.`);
  }
  return converted.value;
}

function dimensionForDecisionField(field: MissionDecisionVariableField): DimensionId {
  switch (field) {
    case "simulationTime":
    case "duration": return "time";
    case "deltaVelocity.x":
    case "deltaVelocity.y": return "velocity";
    case "coreStep":
    case "direction.x":
    case "direction.y":
    case "throttle": return "dimensionless";
  }
}

function isIdentifier(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
