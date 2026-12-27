import {
  validateMissionArtifactDocument,
  type MissionArtifactDocument,
} from "../missions/persistence";
import type { MissionPlanDocument } from "../missions/model";
import type { MissionUncertaintyResult } from "../missions/uncertainty";
import type { MissionOptimizationResult } from "../missions/optimization";
import { unitContextHash, unitQualifiedScalar, type UnitContext } from "../units";
import type { EvidenceExtractionAdapter } from "./reportBuilder";
import type { EvidenceReliability, EvidenceReportItem } from "./reportDocument";

export const MISSION_PLAN_REPORT_ADAPTER_VERSION = "mission-artifact.plan-report/1" as const;
export const MISSION_STUDY_REPORT_ADAPTER_VERSION = "mission-artifact.study-report/1" as const;
export const MAX_UNCERTAINTY_REPORT_METRIC_ITEMS = 1_024;

export function createMissionPlanEvidenceAdapter(
  artifact: MissionArtifactDocument,
  unitContext: UnitContext,
): EvidenceExtractionAdapter<MissionArtifactDocument> {
  const parsed = validatePlanArtifact(artifact, unitContext);
  if (!parsed.ok) throw new Error(parsed.error);
  const reference = {
    id: `source:${parsed.value.id}`,
    kind: "mission-plan" as const,
    documentId: parsed.value.id,
    hash: parsed.value.payloadHash,
    version: MISSION_PLAN_REPORT_ADAPTER_VERSION,
  };
  return {
    reference,
    authority: {
      validate: (source) => validatePlanArtifact(source, unitContext),
      documentId: (source) => source.id,
      version: () => MISSION_PLAN_REPORT_ADAPTER_VERSION,
      hash: (source) => source.payloadHash,
    },
    extract: (source) => extractPlanEvidence(source, reference.id),
  };
}

export function createMissionStudyEvidenceAdapter(
  artifact: MissionArtifactDocument,
  unitContext: UnitContext,
): EvidenceExtractionAdapter<MissionArtifactDocument> {
  const parsed = validateStudyArtifact(artifact, unitContext);
  if (!parsed.ok) throw new Error(parsed.error);
  const reference = {
    id: `source:${parsed.value.id}`,
    kind: "study" as const,
    documentId: parsed.value.id,
    hash: parsed.value.payloadHash,
    version: MISSION_STUDY_REPORT_ADAPTER_VERSION,
  };
  return {
    reference,
    authority: {
      validate: (source) => validateStudyArtifact(source, unitContext),
      documentId: (source) => source.id,
      version: () => MISSION_STUDY_REPORT_ADAPTER_VERSION,
      hash: (source) => source.payloadHash,
    },
    extract: (source) => source.kind === "uncertainty-result"
      ? extractUncertaintyEvidence(source, reference.id)
      : extractOptimizationEvidence(source, reference.id),
  };
}

function validatePlanArtifact(value: unknown, unitContext: UnitContext) {
  const parsed = validateMissionArtifactDocument(value);
  if (!parsed.ok) return parsed;
  if (parsed.value.kind !== "mission-plan") {
    return { ok: false as const, error: "Mission plan report evidence requires a mission-plan artifact." };
  }
  const plan = parsed.value.payload as MissionPlanDocument;
  if (plan.unitContextHash !== unitContextHash(unitContext)) {
    return { ok: false as const, error: "Mission plan artifact unit authority does not match the report unit context." };
  }
  return parsed;
}

function validateStudyArtifact(value: unknown, unitContext: UnitContext) {
  const parsed = validateMissionArtifactDocument(value);
  if (!parsed.ok) return parsed;
  if (parsed.value.kind !== "uncertainty-result" && parsed.value.kind !== "optimization-result") {
    return { ok: false as const, error: "Mission study report evidence requires an uncertainty-result or optimization-result artifact." };
  }
  const study = parsed.value.payload as MissionUncertaintyResult | MissionOptimizationResult;
  if (study.unitSystemHash !== unitContextHash(unitContext)) {
    return { ok: false as const, error: "Mission study artifact unit authority does not match the report unit context." };
  }
  return parsed;
}

function extractPlanEvidence(artifact: MissionArtifactDocument, referenceId: string): EvidenceReportItem[] {
  const plan = artifact.payload as MissionPlanDocument;
  const maneuvers = plan.maneuvers.map((maneuver, index): EvidenceReportItem => ({
    id: `plan:maneuver:${index}:${maneuver.id}`,
    category: "maneuver",
    label: `${maneuver.label || maneuver.id} (${maneuver.kind})`,
    value: { kind: "text", text: maneuver.kind === "impulse"
      ? `delta-v [${maneuver.deltaVelocity.x}, ${maneuver.deltaVelocity.y}]`
      : `throttle ${maneuver.throttle}; duration ${maneuver.duration}` },
    reliability: "exact-discrete-state",
    sourceReferenceIds: [referenceId],
    locator: {
      simulationTime: unitQualifiedScalar(maneuver.simulationTime, "time", "simulation.time-unit"),
      coreStep: maneuver.coreStep,
      executionId: null,
      eventId: null,
      maneuverId: maneuver.id,
      bodyIds: [maneuver.bodyId],
    },
    assumptions: [],
    limitations: ["The maneuver is a persisted qualified command, not a free-form guidance solution."],
  }));
  const predictions = plan.predictions.map((prediction, index): EvidenceReportItem => ({
    id: `plan:prediction:${index}:${prediction.id}`,
    category: "prediction",
    label: `Plan prediction ${prediction.metric}`,
    value: prediction.value ? { kind: "quantity", quantity: prediction.value } : { kind: "none" },
    reliability: prediction.reliability,
    sourceReferenceIds: [referenceId],
    locator: {
      simulationTime: null,
      coreStep: null,
      executionId: null,
      eventId: null,
      maneuverId: prediction.maneuverId,
      bodyIds: [...prediction.bodyIds],
    },
    assumptions: [...prediction.assumptions],
    limitations: prediction.failedAssumptions.length > 0
      ? prediction.failedAssumptions.map((assumption) => `Failed assumption: ${assumption}`)
      : [`Prediction model: ${prediction.modelVersion}.`],
  }));
  return [...maneuvers, ...predictions];
}

function extractUncertaintyEvidence(artifact: MissionArtifactDocument, referenceId: string): EvidenceReportItem[] {
  const result = artifact.payload as MissionUncertaintyResult;
  const metricEvidence = result.samples.flatMap((sample) => sample.metrics.map((metric, metricIndex): EvidenceReportItem => ({
    id: `study:uncertainty:${sample.sampleIndex}:${metricIndex}:${metric.metric}`,
    category: "chart",
    label: `Uncertainty sample ${sample.sampleIndex} · ${metric.metric}`,
    value: metric.value === null ? { kind: "none" } : {
      kind: "quantity",
      quantity: unitQualifiedScalar(metric.value, metric.dimension, metric.unitId),
    },
    reliability: metric.reliability,
    sourceReferenceIds: [referenceId],
    locator: { ...emptyLocator(), executionId: sample.executionId },
    assumptions: [],
    limitations: sample.error ? [sample.error] : sample.status === "completed" ? [] : [`Sample status: ${sample.status}.`],
  })));
  const selectedMetricEvidence = evenlySpacedBoundedSelection(
    metricEvidence,
    MAX_UNCERTAINTY_REPORT_METRIC_ITEMS,
  );
  const projectionLimitation = selectedMetricEvidence.length < metricEvidence.length
    ? `The report contains a deterministic bounded projection of ${selectedMetricEvidence.length} of ${metricEvidence.length} uncertainty metric rows; the exact source artifact hash binds the complete retained sample set.`
    : null;
  const summary: EvidenceReportItem = {
    id: `study:uncertainty:summary:${result.id}`,
    category: "chart",
    label: "Seeded uncertainty sample ordering",
    value: {
      kind: "text",
      text: `${result.samples.length} retained sample(s); ${result.cancelled ? "partial" : "complete"}; ${selectedMetricEvidence.length} of ${metricEvidence.length} metric row(s) rendered; hash ${result.resultHash}`,
    },
    reliability: "exact-discrete-state",
    sourceReferenceIds: [referenceId],
    locator: emptyLocator(),
    assumptions: ["Samples are rendered in persisted sampleIndex order."],
    limitations: [
      ...result.cancelled ? ["The study is partial because cancellation was retained."] : [],
      ...projectionLimitation ? [projectionLimitation] : [],
    ],
  };
  return [summary, ...selectedMetricEvidence];
}

function evenlySpacedBoundedSelection<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  if (limit <= 1) return items.length === 0 ? [] : [items[0]!];
  return Array.from({ length: limit }, (_, index) =>
    items[Math.floor(index * (items.length - 1) / (limit - 1))]!);
}

function extractOptimizationEvidence(artifact: MissionArtifactDocument, referenceId: string): EvidenceReportItem[] {
  const result = artifact.payload as MissionOptimizationResult;
  const summary: EvidenceReportItem = {
    id: `study:optimization:summary:${result.id}`,
    category: "chart",
    label: "Bounded optimization candidate set",
    value: { kind: "text", text: `${result.candidates.length}/${result.totalCandidateCount} candidate(s); ${result.paretoCandidateIds.length} nondominated; ${result.searchCompleteness}; hash ${result.resultHash}` },
    reliability: "exact-discrete-state",
    sourceReferenceIds: [referenceId],
    locator: emptyLocator(),
    assumptions: ["Nondominated candidates are reported only within the declared bounded grid."],
    limitations: ["The result explicitly makes no global-optimum claim."],
  };
  const candidates = result.candidates.flatMap((candidate) => {
    const state: EvidenceReportItem = {
      id: `study:optimization:candidate:${candidate.candidateIndex}:${candidate.candidateId}`,
      category: "state",
      label: `Optimization candidate ${candidate.candidateId}`,
      value: candidate.feasible === null ? { kind: "none" } : { kind: "boolean", value: candidate.feasible },
      reliability: candidate.status === "completed" || candidate.status === "infeasible"
        ? "exact-discrete-state"
        : statusReliability(candidate.status),
      sourceReferenceIds: [referenceId],
      locator: { ...emptyLocator(), executionId: candidate.executionId },
      assumptions: result.paretoCandidateIds.includes(candidate.candidateId) ? ["Nondominated within the declared grid."] : [],
      limitations: candidate.error ? [candidate.error] : [`Candidate status: ${candidate.status}.`],
    };
    const objectives = candidate.objectives.map((objective, objectiveIndex): EvidenceReportItem => ({
      id: `study:optimization:objective:${candidate.candidateIndex}:${objectiveIndex}:${objective.objectiveId}`,
      category: "chart",
      label: `${candidate.candidateId} · ${objective.metric}`,
      value: objective.value === null ? { kind: "none" } : {
        kind: "quantity",
        quantity: unitQualifiedScalar(objective.value, objective.dimension, objective.unitId),
      },
      reliability: objective.reliability,
      sourceReferenceIds: [referenceId],
      locator: { ...emptyLocator(), executionId: candidate.executionId },
      assumptions: [],
      limitations: candidate.error ? [candidate.error] : [],
    }));
    return [state, ...objectives];
  });
  return [summary, ...candidates];
}

function emptyLocator() {
  return {
    simulationTime: null,
    coreStep: null,
    executionId: null,
    eventId: null,
    maneuverId: null,
    bodyIds: [] as string[],
  };
}

function statusReliability(status: string): EvidenceReliability {
  return status === "infeasible" ? "outside-reliable-conditions" : "unavailable";
}
