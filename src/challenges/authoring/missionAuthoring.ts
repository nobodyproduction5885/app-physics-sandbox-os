import type { ChallengeDefinition } from "../model/challengeDefinition";
import {
  MISSION_DOCUMENT_SCHEMA_VERSION,
  MISSION_PACK_SCHEMA_VERSION,
  cloneMissionDocument,
  duplicateMissionDocument,
  migrateMissionPack,
  validateMissionDocument,
  validateMissionPack,
  type MissionDocument,
  type MissionPack
} from "../model/missionDocument";
import { LEGACY_NORMALIZED_UNIT_CONTEXT, cloneUnitContext } from "../../units";

export const MAX_MISSION_PACK_BYTES = 2 * 1024 * 1024;
export const MAX_MISSION_IMPORT_DEPTH = 40;

const PACK_KEYS = ["schemaVersion", "unitContext", "id", "title", "createdAt", "missions"] as const;
const MISSION_KEYS = [
  "schemaVersion", "unitContext", "id", "title", "description", "learningObjective", "startingUniverse",
  "allowedTools", "lockedControls", "successConditions", "failureConditions",
  "evaluationDuration", "scoring", "hints", "postRunExplanation", "builtIn",
  "sourceMissionId", "tags", "createdAt", "updatedAt"
] as const;

export function challengeToBuiltInMission(
  challenge: ChallengeDefinition,
  now = "2026-01-01T00:00:00.000Z"
): MissionDocument {
  const mission: MissionDocument = {
    schemaVersion: MISSION_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT),
    id: `builtin:${challenge.id}`,
    title: challenge.title,
    description: challenge.description,
    learningObjective: challenge.learningObjective,
    startingUniverse: JSON.parse(JSON.stringify(challenge.startingExperiment.universe)),
    allowedTools: [...challenge.allowedTools],
    lockedControls: [...challenge.lockedControls],
    successConditions: challenge.successConditions.map((condition, index) => ({
      schemaVersion: 1,
      id: `success:${index}:${condition.metric}`,
      type: "legacy-metric",
      metric: condition.metric,
      comparator: condition.comparator,
      value: condition.value,
      description: condition.description
    })),
    failureConditions: challenge.failureConditions.map((condition, index) => ({
      schemaVersion: 1,
      id: `failure:${index}:${condition.metric}`,
      type: "legacy-metric",
      metric: condition.metric,
      comparator: condition.comparator,
      value: condition.value,
      description: condition.description
    })),
    evaluationDuration: challenge.evaluationDuration,
    scoring: challenge.scoring.map((dimension) => ({ ...dimension })),
    hints: challenge.hints.map((hint) => ({ ...hint })),
    postRunExplanation: challenge.postRunExplanation,
    builtIn: true,
    sourceMissionId: null,
    tags: ["built-in", challenge.id],
    createdAt: now,
    updatedAt: now
  };
  const validation = validateMissionDocument(mission);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function duplicateBuiltInMission(
  builtIn: MissionDocument,
  input: { id: string; title?: string; now?: string }
): MissionDocument {
  if (!builtIn.builtIn) throw new Error("Only immutable built-in missions use this duplication flow.");
  return duplicateMissionDocument(builtIn, input);
}

export function updateAuthoredMission(
  mission: MissionDocument,
  patch: Partial<Pick<
    MissionDocument,
    "title" | "description" | "learningObjective" | "allowedTools" | "lockedControls" |
    "successConditions" | "failureConditions" | "evaluationDuration" | "scoring" |
    "hints" | "postRunExplanation" | "tags"
  >>,
  now = new Date().toISOString()
): MissionDocument {
  if (mission.builtIn) throw new Error("Built-in missions are immutable; duplicate before editing.");
  const candidate = { ...cloneMissionDocument(mission), ...patch, updatedAt: now };
  const validation = validateMissionDocument(candidate);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function serializeMissionPack(pack: MissionPack): string {
  const validation = validateMissionPack(pack);
  if (!validation.ok) throw new Error(validation.error);
  if (validation.value.missions.some((mission) => mission.builtIn)) {
    throw new Error("Mission packs export authored missions only; built-ins remain catalog data.");
  }
  const serialized = JSON.stringify(validation.value, null, 2);
  if (byteLength(serialized) > MAX_MISSION_PACK_BYTES) throw new Error("Mission pack exceeds its file-size bound.");
  return serialized;
}

export function parseMissionPackText(
  text: string
): { ok: true; value: MissionPack } | { ok: false; error: string } {
  if (byteLength(text) > MAX_MISSION_PACK_BYTES) return { ok: false, error: "Mission pack exceeds its file-size bound." };
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "Mission pack is not valid JSON." };
  }
  if (jsonDepth(value) > MAX_MISSION_IMPORT_DEPTH) return { ok: false, error: "Mission pack exceeds its nesting-depth bound." };
  if (containsUnsafeKey(value)) return { ok: false, error: "Mission pack contains an unsafe object key." };
  const migrated = migrateMissionPack(value);
  if (!isRecord(migrated) || !hasExactKeys(migrated, PACK_KEYS) ||
    !Array.isArray(migrated.missions) || migrated.missions.some((mission) => !isRecord(mission) || !hasExactKeys(mission, MISSION_KEYS))) {
    return { ok: false, error: "Mission pack contains missing or unknown keys." };
  }
  const validation = validateMissionPack(migrated);
  if (!validation.ok) return validation;
  if (validation.value.missions.some((mission) => mission.builtIn)) {
    return { ok: false, error: "Imported packs cannot replace immutable built-in missions." };
  }
  return { ok: true, value: validation.value };
}

export function createMissionPack(
  id: string,
  title: string,
  missions: readonly MissionDocument[],
  createdAt = new Date().toISOString()
): MissionPack {
  const pack = {
    schemaVersion: MISSION_PACK_SCHEMA_VERSION,
    unitContext: cloneUnitContext(missions[0]?.unitContext ?? LEGACY_NORMALIZED_UNIT_CONTEXT),
    id,
    title,
    createdAt,
    missions: missions.map(cloneMissionDocument)
  };
  const serialized = serializeMissionPack(pack);
  const parsed = parseMissionPackText(serialized);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function containsUnsafeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!isRecord(value)) return false;
  return Object.entries(value).some(([key, entry]) =>
    key === "__proto__" || key === "prototype" || key === "constructor" || containsUnsafeKey(entry)
  );
}

function jsonDepth(value: unknown, depth = 0): number {
  if (depth > MAX_MISSION_IMPORT_DEPTH) return depth;
  if (Array.isArray(value)) return value.reduce<number>((max, entry) => Math.max(max, jsonDepth(entry, depth + 1)), depth);
  if (isRecord(value)) return Object.values(value).reduce<number>((max, entry) => Math.max(max, jsonDepth(entry, depth + 1)), depth);
  return depth;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
