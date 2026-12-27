import {
  validateMissionArtifactDocument,
  type MissionArtifactDocument,
} from "../missions/persistence";
import type { MissionEvidenceComparison, MissionExecutionResult } from "../missions/execution";
import {
  getUnitDefinition,
  unitContextHash,
  unitQualifiedScalar,
  type UnitContext,
} from "../units";
import type { EvidenceExtractionAdapter } from "./reportBuilder";
import type {
  EvidenceReliability,
  EvidenceReportItem,
  EvidenceReportValue,
} from "./reportDocument";

export const MISSION_ARTIFACT_REPORT_ADAPTER_VERSION = "mission-artifact.execution-report/1" as const;

export function createMissionExecutionEvidenceAdapter(
  artifact: MissionArtifactDocument,
  unitContext: UnitContext,
): EvidenceExtractionAdapter<MissionArtifactDocument> {
  const parsed = validateExecutionArtifact(artifact, unitContext);
  if (!parsed.ok) throw new Error(parsed.error);
  const reference = {
    id: `source:${parsed.value.id}`,
    kind: "mission-artifact" as const,
    documentId: parsed.value.id,
    hash: parsed.value.payloadHash,
    version: MISSION_ARTIFACT_REPORT_ADAPTER_VERSION,
  };
  return {
    reference,
    authority: {
      validate: (source) => validateExecutionArtifact(source, unitContext),
      documentId: (source) => source.id,
      version: () => MISSION_ARTIFACT_REPORT_ADAPTER_VERSION,
      hash: (source) => source.payloadHash,
    },
    extract: (source) => extractExecutionEvidence(source, reference.id, unitContext),
  };
}

function validateExecutionArtifact(
  value: unknown,
  unitContext: UnitContext,
): { readonly ok: true; readonly value: MissionArtifactDocument } | { readonly ok: false; readonly error: string } {
  const parsed = validateMissionArtifactDocument(value);
  if (!parsed.ok) return parsed;
  if (parsed.value.kind !== "execution-result") {
    return { ok: false, error: "Mission report evidence requires an execution-result artifact." };
  }
  const execution = parsed.value.payload as MissionExecutionResult;
  if (execution.unitSystemHash !== unitContextHash(unitContext)) {
    return { ok: false, error: "Mission execution artifact unit authority does not match the report unit context." };
  }
  return parsed;
}

function extractExecutionEvidence(
  artifact: MissionArtifactDocument,
  referenceId: string,
  unitContext: UnitContext,
): EvidenceReportItem[] {
  const execution = artifact.payload as MissionExecutionResult;
  const locator = {
    simulationTime: unitQualifiedScalar(execution.snapshot.time, "time", "simulation.time-unit"),
    coreStep: execution.snapshot.step,
    executionId: execution.id,
    eventId: null,
    maneuverId: null,
    bodyIds: [] as string[],
  };
  const evidence = execution.evidence.flatMap((comparison, index) => {
    const reliability = comparisonReliability(comparison.status);
    const common = {
      category: "execution" as const,
      reliability,
      sourceReferenceIds: [referenceId],
      locator: { ...locator, bodyIds: [...comparison.bodyIds] },
      assumptions: [] as string[],
      limitations: [comparison.explanation],
    };
    return [
      {
        ...common,
        id: `evidence:${index}:predicted`,
        category: "prediction" as const,
        label: `Predicted ${comparison.metric}`,
        reliability: comparison.status === "available" ? comparison.predictionReliability : reliability,
        value: comparisonValue(comparison.status, comparison.predictedValue, comparison.unitId, unitContext),
      },
      {
        ...common,
        id: `evidence:${index}:executed`,
        label: `Executed ${comparison.metric}`,
        reliability: comparison.status === "available" ? comparison.executionReliability : reliability,
        value: comparisonValue(comparison.status, comparison.executedValue, comparison.unitId, unitContext),
      },
      {
        ...common,
        id: `evidence:${index}:error`,
        label: `Signed ${comparison.metric} error`,
        value: comparisonValue(comparison.status, comparison.signedError, comparison.unitId, unitContext),
      },
    ];
  });
  const constraints = execution.constraints.map((constraint, index): EvidenceReportItem => ({
    id: `constraint:${index}`,
    category: "constraint",
    label: `Constraint ${constraint.constraintId}`,
    value: constraint.satisfied === null
      ? { kind: "none" }
      : { kind: "boolean", value: constraint.satisfied },
    reliability: constraint.status === "available"
      ? constraint.measurementReliability
      : comparisonReliability(constraint.status),
    sourceReferenceIds: [referenceId],
    locator,
    assumptions: [],
    limitations: constraint.actualValue === null
      ? [`The '${constraint.metric}' measurement was unavailable.`]
      : [`Actual ${constraint.metric}: ${constraint.actualValue} ${constraint.unitId}; threshold: ${constraint.threshold} ${constraint.unitId}.`],
  }));
  const events = execution.events.map((event, index): EvidenceReportItem => ({
    id: `event:${index}:${event.id}`,
    category: "event",
    label: `Event ${event.type}`,
    value: { kind: "text", text: event.explanation },
    reliability: "exact-discrete-state",
    sourceReferenceIds: [referenceId],
    locator: {
      simulationTime: unitQualifiedScalar(event.simulationTime, "time", "simulation.time-unit"),
      coreStep: null,
      executionId: execution.id,
      eventId: event.id,
      maneuverId: null,
      bodyIds: [...event.involvedBodyIds],
    },
    assumptions: [],
    limitations: [`Event source: ${event.source}.`],
  }));
  return [...evidence, ...constraints, ...events];
}

function comparisonValue(
  status: MissionEvidenceComparison["status"],
  value: number | null,
  unitId: string,
  unitContext: UnitContext,
): EvidenceReportValue {
  return status === "available" ? reportValue(value, unitId, unitContext) : { kind: "none" };
}

function reportValue(value: number | null, unitId: string, unitContext: UnitContext): EvidenceReportValue {
  if (value === null) return { kind: "none" };
  const unit = getUnitDefinition(unitId, unitContext.customUnits);
  if (!unit) return { kind: "none" };
  return {
    kind: "quantity",
    quantity: unitQualifiedScalar(value, unit.dimension, unit.id),
  };
}

function comparisonReliability(
  status: "available" | "unavailable" | "outside-reliable-conditions",
): EvidenceReliability {
  return status === "available" ? "numerical-estimate" : status;
}
