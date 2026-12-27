import {
  validateMissionExecutionResult,
  type MissionEvidenceComparison,
  type MissionExecutionResult,
} from "../missions/execution";
import {
  validateMissionArtifactDocument,
  type MissionArtifactDocument,
} from "../missions/persistence";
import {
  createEarthManeuverTimeline,
  planEarthTransferMission,
  qualifyEarthManeuverTimeline,
  type EarthTransferMissionInput,
  type PlannedEarthTransferMission,
} from "../missions/ui";
import { hashCanonical } from "../simulation/replay";
import type { LabBookReference } from "./labBook";
import type { LabBookEvidenceResolver } from "./learnerProgress";

export const GUIDED_HOHMANN_MISSION_PLAN_ID = "mission-plan:earth-hohmann";
export const GUIDED_HOHMANN_COMPLETION_EVENT_TYPE = "impulse";
export const GUIDED_HOHMANN_REQUIRED_IMPULSES = 2;

export const GUIDED_HOHMANN_INPUT: EarthTransferMissionInput = Object.freeze({
  initialRadiusKilometres: 7_000,
  targetRadiusKilometres: 42_164,
  wetMassKilograms: 10_000,
  dryAndPayloadMassKilograms: 3_000,
  specificImpulseSeconds: 450,
});

const bindingPlan = createCanonicalGuidedHohmannPlan(
  "mission-execution:guided-hohmann-binding",
  GUIDED_HOHMANN_MISSION_PLAN_ID,
);

/**
 * Stable across replaceable run and plan IDs, but intentionally specific to
 * the mounted, unedited two-impulse timeline compiler and its scientific input.
 */
export const GUIDED_HOHMANN_MISSION_DEFINITION_HASH =
  bindingPlan.executionInput.missionDefinitionHash;

export function createGuidedHohmannEvidenceReference(): Omit<LabBookReference, "id"> {
  return {
    kind: "mission-artifact",
    documentId: GUIDED_HOHMANN_MISSION_PLAN_ID,
    hash: GUIDED_HOHMANN_MISSION_DEFINITION_HASH,
    version: "mission-artifact/1",
  };
}

/**
 * Resolves only real, strictly validated terminal evidence for the canonical
 * mounted Hohmann lesson. A numerical apoapsis-radius comparison is required;
 * no detector event is synthesized at the mission's terminal sample.
 */
export function createGuidedHohmannEvidenceResolver(
  artifacts: readonly MissionArtifactDocument[],
): LabBookEvidenceResolver {
  return {
    artifact: (reference) => {
      const evidence = resolveEvidence(artifacts, reference);
      return evidence ? { hash: evidence.artifact.payloadHash } : null;
    },
    metric: (reference, metric, dimension, unitId) => {
      if (metric !== "apoapsis-radius" || dimension !== "length" || unitId !== "si.kilometer") return null;
      const evidence = resolveEvidence(artifacts, reference);
      if (!evidence) return null;
      return {
        value: evidence.apoapsis.executedValue as number,
        reliability: "numerical-estimate",
        sourceHash: evidence.sourceHash,
      };
    },
    eventCount: (reference, eventType) => {
      if (eventType !== GUIDED_HOHMANN_COMPLETION_EVENT_TYPE) return null;
      const evidence = resolveEvidence(artifacts, reference);
      return evidence
        ? { count: evidence.impulseEventIds.length, sourceHash: evidence.sourceHash }
        : null;
    },
  };
}

export function createCanonicalGuidedHohmannPlan(
  executionId: string,
  missionPlanId: string,
): PlannedEarthTransferMission {
  const source = planEarthTransferMission(GUIDED_HOHMANN_INPUT);
  const timeline = createEarthManeuverTimeline(source);
  const qualified = qualifyEarthManeuverTimeline(source, timeline, executionId, missionPlanId);
  if (!qualified.ok) throw new Error(`Canonical guided Hohmann timeline is invalid: ${qualified.error}`);
  return qualified.value;
}

interface ResolvedGuidedHohmannEvidence {
  readonly artifact: MissionArtifactDocument;
  readonly result: MissionExecutionResult;
  readonly apoapsis: MissionEvidenceComparison;
  readonly impulseEventIds: readonly string[];
  readonly sourceHash: string;
}

function resolveEvidence(
  artifacts: readonly MissionArtifactDocument[],
  reference: LabBookReference,
): ResolvedGuidedHohmannEvidence | null {
  if (!isCanonicalReference(reference)) return null;
  const candidates: ResolvedGuidedHohmannEvidence[] = [];
  for (const artifactValue of artifacts) {
    const artifact = validateMissionArtifactDocument(artifactValue);
    if (!artifact.ok || artifact.value.kind !== "execution-result") continue;
    const result = artifact.value.payload as MissionExecutionResult;
    if (result.status !== "completed" || result.missionDefinitionHash !== reference.hash) continue;

    let expected: PlannedEarthTransferMission;
    try {
      expected = createCanonicalGuidedHohmannPlan(result.id, result.missionPlanId);
    } catch {
      continue;
    }
    if (expected.executionInput.missionDefinitionHash !== reference.hash) continue;
    const validated = validateMissionExecutionResult(result, expected.executionInput);
    if (!validated.ok || validated.value.status !== "completed") continue;

    const impulseEventIds = validated.value.events
      .filter((event) => event.type === GUIDED_HOHMANN_COMPLETION_EVENT_TYPE &&
        event.involvedBodyIds.includes("spacecraft"))
      .map((event) => event.id);
    if (impulseEventIds.length !== GUIDED_HOHMANN_REQUIRED_IMPULSES) continue;
    const apoapsis = validated.value.evidence.find((entry) =>
      entry.metric === "apoapsis-radius" &&
      entry.unitId === "si.kilometer" &&
      entry.status === "available" &&
      typeof entry.executedValue === "number" && Number.isFinite(entry.executedValue));
    if (!apoapsis) continue;

    const sourceHash = hashCanonical({
      version: "mission-control.guided-hohmann-evidence/1",
      referenceHash: reference.hash,
      artifactId: artifact.value.id,
      payloadHash: artifact.value.payloadHash,
      resultHash: validated.value.resultHash,
      replayHash: validated.value.replayHash,
      impulseEventIds,
      apoapsis,
    });
    candidates.push({
      artifact: artifact.value,
      result: validated.value,
      apoapsis,
      impulseEventIds,
      sourceHash,
    });
  }
  return candidates.sort((left, right) =>
    right.artifact.updatedAt.localeCompare(left.artifact.updatedAt) ||
    left.artifact.id.localeCompare(right.artifact.id))[0] ?? null;
}

function isCanonicalReference(reference: LabBookReference): boolean {
  return reference.kind === "mission-artifact" &&
    reference.documentId === GUIDED_HOHMANN_MISSION_PLAN_ID &&
    reference.hash === GUIDED_HOHMANN_MISSION_DEFINITION_HASH;
}
