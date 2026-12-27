import {
  hashMissionCheckpoint,
  validateMissionExecutionCheckpoint,
  validateMissionExecutionResult,
  type MissionExecutionCheckpoint,
  type MissionExecutionResult,
} from "../execution";
import {
  hashMissionUncertaintyDefinition,
  hashMissionUncertaintyResult,
  validateMissionUncertaintyDefinition,
  validateMissionUncertaintyResult,
  type MissionUncertaintyDefinition,
  type MissionUncertaintyResult,
} from "../uncertainty";
import {
  hashMissionOptimizationDefinition,
  hashMissionOptimizationResult,
  validateMissionOptimizationDefinition,
  validateMissionOptimizationResult,
  type MissionOptimizationDefinition,
  type MissionOptimizationResult,
} from "../optimization";
import {
  hashMissionDefinition,
  validateMissionPlanDocument,
  type MissionPlanDocument,
} from "../model";

export const MISSION_ARTIFACT_SCHEMA_VERSION = 1 as const;
export const MAX_MISSION_ARTIFACT_BYTES = 64 * 1024 * 1024;

export type MissionArtifactPayload =
  | MissionPlanDocument
  | MissionExecutionCheckpoint
  | MissionExecutionResult
  | MissionUncertaintyDefinition
  | MissionUncertaintyResult
  | MissionOptimizationDefinition
  | MissionOptimizationResult;

export type MissionArtifactKind =
  | "mission-plan"
  | "execution-checkpoint"
  | "execution-result"
  | "uncertainty-definition"
  | "uncertainty-result"
  | "optimization-definition"
  | "optimization-result";

export interface MissionArtifactDocument {
  readonly schemaVersion: typeof MISSION_ARTIFACT_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: MissionArtifactKind;
  readonly missionPlanId: string;
  readonly revision: number;
  readonly payloadHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly payload: MissionArtifactPayload;
}

export type MissionArtifactValidationResult =
  | { readonly ok: true; readonly value: MissionArtifactDocument }
  | { readonly ok: false; readonly error: string };

export function createMissionArtifactDocument(input: {
  readonly id: string;
  readonly kind: MissionArtifactKind;
  readonly missionPlanId: string;
  readonly revision?: number;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly payload: MissionArtifactPayload;
}): MissionArtifactDocument {
  const candidate = {
    schemaVersion: MISSION_ARTIFACT_SCHEMA_VERSION,
    id: input.id,
    kind: input.kind,
    missionPlanId: input.missionPlanId,
    revision: input.revision ?? 0,
    payloadHash: hashArtifactPayload(input.kind, input.payload),
    createdAt: input.createdAt,
    updatedAt: input.updatedAt ?? input.createdAt,
    payload: input.payload,
  } as const;
  const validation = validateMissionArtifactDocument(candidate);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function validateMissionArtifactDocument(value: unknown): MissionArtifactValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "id", "kind", "missionPlanId", "revision", "payloadHash", "createdAt", "updatedAt", "payload",
  ]) || value.schemaVersion !== MISSION_ARTIFACT_SCHEMA_VERSION || !isIdentifier(value.id) ||
      !isArtifactKind(value.kind) || !isIdentifier(value.missionPlanId) ||
      !safeIntegerBetween(value.revision, 0, Number.MAX_SAFE_INTEGER) || !isHash(value.payloadHash) ||
      !isIsoDate(value.createdAt) || !isIsoDate(value.updatedAt) ||
      Date.parse(value.updatedAt) < Date.parse(value.createdAt)) {
    return { ok: false, error: "Mission artifact envelope is invalid or contains unknown fields." };
  }
  const payload = validatePayload(value.kind, value.payload);
  if (!payload.ok) return payload;
  if (payload.missionPlanId !== value.missionPlanId) {
    return { ok: false, error: "Mission artifact payload plan identity does not match its envelope." };
  }
  const payloadHash = hashArtifactPayload(value.kind, payload.value);
  if (payloadHash !== value.payloadHash) {
    return { ok: false, error: "Mission artifact payload hash does not match its validated contents." };
  }
  const result = clonePlain({ ...value, payload: payload.value } as unknown as MissionArtifactDocument);
  if (byteLength(JSON.stringify(result)) > MAX_MISSION_ARTIFACT_BYTES) {
    return { ok: false, error: `Mission artifact exceeds ${MAX_MISSION_ARTIFACT_BYTES} bytes.` };
  }
  return { ok: true, value: result };
}

export function serializeMissionArtifactDocument(document: MissionArtifactDocument): string {
  const validation = validateMissionArtifactDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return JSON.stringify(validation.value);
}

export function parseMissionArtifactDocumentText(text: string): MissionArtifactValidationResult {
  if (typeof text !== "string" || byteLength(text) > MAX_MISSION_ARTIFACT_BYTES) {
    return { ok: false, error: `Mission artifact text exceeds ${MAX_MISSION_ARTIFACT_BYTES} bytes.` };
  }
  try {
    return validateMissionArtifactDocument(JSON.parse(text) as unknown);
  } catch {
    return { ok: false, error: "Mission artifact text is not valid JSON." };
  }
}

export function cloneMissionArtifactDocument(document: MissionArtifactDocument): MissionArtifactDocument {
  return clonePlain(document);
}

function validatePayload(
  kind: MissionArtifactKind,
  value: unknown,
): { readonly ok: true; readonly value: MissionArtifactPayload; readonly missionPlanId: string } |
   { readonly ok: false; readonly error: string } {
  switch (kind) {
    case "mission-plan": {
      const parsed = validateMissionPlanDocument(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.id } : parsed;
    }
    case "execution-checkpoint": {
      const parsed = validateMissionExecutionCheckpoint(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
    case "execution-result": {
      const parsed = validateMissionExecutionResult(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
    case "uncertainty-definition": {
      const parsed = validateMissionUncertaintyDefinition(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
    case "uncertainty-result": {
      const parsed = validateMissionUncertaintyResult(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
    case "optimization-definition": {
      const parsed = validateMissionOptimizationDefinition(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
    case "optimization-result": {
      const parsed = validateMissionOptimizationResult(value);
      return parsed.ok ? { ok: true, value: parsed.value, missionPlanId: parsed.value.missionPlanId } : parsed;
    }
  }
}

function hashArtifactPayload(kind: MissionArtifactKind, payload: MissionArtifactPayload): string {
  switch (kind) {
    case "mission-plan": return hashMissionDefinition(payload as MissionPlanDocument);
    case "execution-checkpoint": return hashMissionCheckpoint(payload as MissionExecutionCheckpoint);
    case "execution-result": return (payload as MissionExecutionResult).resultHash;
    case "uncertainty-definition": return hashMissionUncertaintyDefinition(payload as MissionUncertaintyDefinition);
    case "uncertainty-result": return hashMissionUncertaintyResult(payload as MissionUncertaintyResult);
    case "optimization-definition": return hashMissionOptimizationDefinition(payload as MissionOptimizationDefinition);
    case "optimization-result": return hashMissionOptimizationResult(payload as MissionOptimizationResult);
  }
}

function isArtifactKind(value: unknown): value is MissionArtifactKind {
  return [
    "mission-plan", "execution-checkpoint", "execution-result", "uncertainty-definition", "uncertainty-result",
    "optimization-definition", "optimization-result",
  ].includes(String(value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function isHash(value: unknown): value is string {
  return isIdentifier(value);
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
