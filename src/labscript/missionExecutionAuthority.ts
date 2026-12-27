import {
  createMissionArtifactDocument,
  type MissionArtifactDocument,
} from "../missions/persistence";
import {
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionExecutionInput,
  type MissionExecutionResult,
} from "../missions/execution";
import { hashCanonical } from "../simulation/replay";
import type { LabScriptMissionAuthority } from "./missionControlAuthority";

export const LABSCRIPT_EXECUTION_ARTIFACT_PREFIX = "artifact:execution-result:labscript:";
export const MAX_LABSCRIPT_MANUAL_COMPARISON_ARTIFACTS = 512;
const SCRIPT_EXECUTION_EVIDENCE_VERSION = "mission-control.labscript-numerical-execution/1";

export interface LabScriptExecutionParity {
  readonly status: "match" | "different" | "unavailable";
  readonly reason: string;
  readonly manualArtifactId: string | null;
  readonly manualResultHash: string | null;
  readonly manualReplayHash: string | null;
}

export interface LabScriptNumericalExecutionEvidence {
  readonly version: typeof SCRIPT_EXECUTION_EVIDENCE_VERSION;
  readonly runId: string;
  readonly executionId: string;
  readonly authorityId: string;
  readonly authorityRevision: number;
  readonly authorityHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly sourceHash: string;
  readonly unitSystemHash: string;
  readonly scheduleHash: string;
  readonly executionStatus: MissionExecutionResult["status"];
  readonly resultHash: string;
  readonly replayHash: string;
  readonly artifactId: string;
  readonly artifactRevision: number;
  readonly persistence: "persisted" | "failed";
  readonly persistenceError: string | null;
  readonly repositoryStorageKind: "memory" | "indexeddb";
  readonly repositoryDurable: boolean;
  readonly parity: LabScriptExecutionParity;
  readonly excludedPreparations: {
    readonly bodyDrafts: number;
    readonly spacecraft: number;
    readonly maneuvers: number;
    readonly maneuverPreparations: number;
    readonly measurements: number;
    readonly comparisons: number;
    readonly studies: number;
    readonly exports: number;
    readonly disclosure: string;
  };
  readonly evidenceHash: string;
}

export function labScriptExecutionArtifactId(
  authority: Pick<LabScriptMissionAuthority, "authorityHash">,
  authorityRevision: number,
  runId: string,
): string {
  if (!Number.isSafeInteger(authorityRevision) || authorityRevision < 0) {
    throw new Error("LabScript execution authority revision must be a non-negative safe integer.");
  }
  if (!isRunId(runId)) throw new Error("LabScript execution run identity is invalid.");
  return `${labScriptExecutionArtifactPrefix(authority, authorityRevision)}${runId}`;
}

export function labScriptExecutionArtifactPrefix(
  authority: Pick<LabScriptMissionAuthority, "authorityHash">,
  authorityRevision: number,
): string {
  if (!Number.isSafeInteger(authorityRevision) || authorityRevision < 0) {
    throw new Error("LabScript execution authority revision must be a non-negative safe integer.");
  }
  return `${LABSCRIPT_EXECUTION_ARTIFACT_PREFIX}${authorityRevision}:${authority.authorityHash.replace(":", "-")}:`;
}

export function createLabScriptExecutionRunId(): string {
  const runId = globalThis.crypto?.randomUUID?.();
  if (!runId || !isRunId(runId)) {
    throw new Error("A unique LabScript execution run identity could not be generated; numerical execution was not started.");
  }
  return runId;
}

export function createLabScriptRunMissionInput(
  authority: LabScriptMissionAuthority,
  runId: string,
): MissionExecutionInput {
  if (!isRunId(runId)) throw new Error("LabScript execution run identity is invalid.");
  const validation = validateMissionExecutionInput({
    ...authority.missionInput,
    executionId: `labscript-run:${runId}`,
  });
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function createLabScriptExecutionArtifact(input: {
  readonly authority: LabScriptMissionAuthority;
  readonly authorityRevision: number;
  readonly runId: string;
  readonly result: MissionExecutionResult;
  readonly existing: MissionArtifactDocument | null;
  readonly updatedAt: string;
}): MissionArtifactDocument {
  const validated = validateMissionExecutionResult(
    input.result,
    createLabScriptRunMissionInput(input.authority, input.runId),
  );
  if (!validated.ok) throw new Error(validated.error);
  const id = labScriptExecutionArtifactId(input.authority, input.authorityRevision, input.runId);
  if (input.existing) {
    throw new Error(`LabScript execution run identity '${input.runId}' already exists; prior evidence was not overwritten.`);
  }
  return createMissionArtifactDocument({
    id,
    kind: "execution-result",
    missionPlanId: validated.value.missionPlanId,
    revision: 0,
    createdAt: validated.value.startedAt,
    updatedAt: input.updatedAt,
    payload: validated.value,
  });
}

export function compareLabScriptExecutionWithLatestManual(
  result: MissionExecutionResult,
  artifacts: readonly MissionArtifactDocument[],
): LabScriptExecutionParity {
  const latest = artifacts
    .filter((artifact) => artifact.kind === "execution-result" &&
      !artifact.id.startsWith(LABSCRIPT_EXECUTION_ARTIFACT_PREFIX))
    .slice(0, MAX_LABSCRIPT_MANUAL_COMPARISON_ARTIFACTS)
    .at(0);
  if (!latest) return unavailable("No retained manual mission execution is available.");
  const manual = latest.payload as MissionExecutionResult;
  const incompatible = executionCompatibilityError(result, manual);
  if (incompatible) {
    return {
      ...unavailable(`Latest retained manual execution '${latest.id}' is incompatible: ${incompatible}`),
      manualArtifactId: latest.id,
      manualResultHash: manual.resultHash,
      manualReplayHash: manual.replayHash,
    };
  }
  const match = result.replayHash === manual.replayHash;
  return {
    status: match ? "match" : "different",
    reason: match
      ? "Compatible manual and LabScript executions produced the same scientific replay hash. Result hashes remain separately reported because execution identity and timestamps are provenance."
      : "Compatible manual and LabScript executions produced different scientific replay hashes.",
    manualArtifactId: latest.id,
    manualResultHash: manual.resultHash,
    manualReplayHash: manual.replayHash,
  };
}

export function createLabScriptNumericalExecutionEvidence(input: {
  readonly authority: LabScriptMissionAuthority;
  readonly authorityRevision: number;
  readonly artifact: MissionArtifactDocument;
  readonly manualArtifacts: readonly MissionArtifactDocument[];
  readonly manualArtifactsReadError?: string | null;
  readonly repositoryStorageKind: "memory" | "indexeddb";
  readonly repositoryDurable: boolean;
  readonly persistence: "persisted" | "failed";
  readonly persistenceError?: string | null;
}): LabScriptNumericalExecutionEvidence {
  if (input.artifact.kind !== "execution-result") throw new Error("LabScript numerical evidence requires an execution-result artifact.");
  const result = input.artifact.payload as MissionExecutionResult;
  const artifactPrefix = labScriptExecutionArtifactPrefix(input.authority, input.authorityRevision);
  const runId = input.artifact.id.startsWith(artifactPrefix)
    ? input.artifact.id.slice(artifactPrefix.length)
    : "";
  if (!isRunId(runId) || input.artifact.id !== labScriptExecutionArtifactId(input.authority, input.authorityRevision, runId)) {
    throw new Error("LabScript numerical artifact is not bound to the requested authority revision and hash.");
  }
  const validated = validateMissionExecutionResult(
    result,
    createLabScriptRunMissionInput(input.authority, runId),
  );
  if (!validated.ok) throw new Error(validated.error);
  const base = {
    version: SCRIPT_EXECUTION_EVIDENCE_VERSION,
    runId,
    executionId: result.id,
    authorityId: input.authority.id,
    authorityRevision: input.authorityRevision,
    authorityHash: input.authority.authorityHash,
    missionPlanId: result.missionPlanId,
    missionDefinitionHash: result.missionDefinitionHash,
    sourceHash: result.sourceHash,
    unitSystemHash: result.unitSystemHash,
    scheduleHash: result.scheduleHash,
    executionStatus: result.status,
    resultHash: result.resultHash,
    replayHash: result.replayHash,
    artifactId: input.artifact.id,
    artifactRevision: input.artifact.revision,
    persistence: input.persistence,
    persistenceError: input.persistenceError ?? null,
    repositoryStorageKind: input.repositoryStorageKind,
    repositoryDurable: input.repositoryDurable,
    parity: input.manualArtifactsReadError
      ? unavailable(`Retained manual mission execution evidence could not be enumerated: ${input.manualArtifactsReadError}`)
      : compareLabScriptExecutionWithLatestManual(result, input.manualArtifacts),
    excludedPreparations: {
      bodyDrafts: input.authority.declaredBodies.length,
      spacecraft: input.authority.spacecraft.length,
      maneuvers: input.authority.maneuvers.length,
      maneuverPreparations: input.authority.maneuverPreparations.length,
      measurements: input.authority.measurements.length,
      comparisons: input.authority.comparisons.length,
      studies: input.authority.studies.length,
      exports: input.authority.exports.length,
      disclosure: "Only the authority's strictly validated MissionExecutionInput was numerically executed. LabScript metadata and prepared body, spacecraft, maneuver, measurement, comparison, study, and export artifacts were not compiled into that input and remain prepared-not-executed.",
    },
  } as const;
  return { ...base, evidenceHash: hashCanonical(base) };
}

function executionCompatibilityError(scripted: MissionExecutionResult, manual: MissionExecutionResult): string | null {
  if (scripted.status !== "completed" || manual.status !== "completed") return "both executions must be completed";
  if (scripted.missionDefinitionHash !== manual.missionDefinitionHash) return "mission definition hashes differ";
  if (scripted.unitSystemHash !== manual.unitSystemHash) return "unit-system hashes differ";
  if (scripted.sourceHash !== manual.sourceHash) return "source hashes differ";
  if (scripted.scheduleHash !== manual.scheduleHash) return "mission schedules differ";
  if (scripted.compilerVersion !== manual.compilerVersion) return "mission compiler versions differ";
  return null;
}

function unavailable(reason: string): LabScriptExecutionParity {
  return {
    status: "unavailable",
    reason,
    manualArtifactId: null,
    manualResultHash: null,
    manualReplayHash: null,
  };
}

function isRunId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/.test(value);
}
