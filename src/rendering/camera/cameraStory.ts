import type { Body, Vec2 } from "../../physics/types";
import type { VisualPresetId } from "../overlays/overlayManager";

export const CAMERA_BOOKMARK_SCHEMA_VERSION = 1 as const;
export const STORY_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const MAX_CAMERA_BOOKMARKS = 100;
export const MAX_STORY_STEPS = 200;

export type CameraFollowMode =
  | "none"
  | "body"
  | "center-of-mass"
  | "barycenter"
  | "comparison-target";

export interface CameraBookmark {
  schemaVersion: typeof CAMERA_BOOKMARK_SCHEMA_VERSION;
  id: string;
  name: string;
  center: Vec2;
  zoom: number;
  followMode: CameraFollowMode;
  targetId: string | null;
  overlayPreset: VisualPresetId;
  selectedBodyIds: string[];
  createdAt: string;
}

export interface StoryStep {
  id: string;
  title: string;
  checkpointId: string | null;
  eventId: string | null;
  cameraBookmarkId: string | null;
  note: string;
  selectedBodyIds: string[];
  overlayPreset: VisualPresetId;
  comparisonId: string | null;
  durationMs: number;
  transition: "cut" | "ease";
}

export interface StoryDocument {
  schemaVersion: typeof STORY_DOCUMENT_SCHEMA_VERSION;
  id: string;
  title: string;
  reducedMotion: boolean;
  steps: StoryStep[];
  createdAt: string;
  updatedAt: string;
}

export function validateCameraBookmarks(
  value: unknown
): { ok: true; value: CameraBookmark[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_CAMERA_BOOKMARKS) {
    return { ok: false, error: "Camera bookmark collection is invalid or exceeds its bound." };
  }
  const bookmarks: CameraBookmark[] = [];
  const ids = new Set<string>();
  for (const candidate of value) {
    if (!isRecord(candidate) || !exactKeys(candidate, [
      "schemaVersion", "id", "name", "center", "zoom", "followMode", "targetId",
      "overlayPreset", "selectedBodyIds", "createdAt"
    ]) || candidate.schemaVersion !== CAMERA_BOOKMARK_SCHEMA_VERSION ||
      !isIdentifier(candidate.id) || !isText(candidate.name, 160, false) ||
      !isFiniteVec(candidate.center) || !finiteBetween(candidate.zoom, 0.02, 2_000) ||
      !isFollowMode(candidate.followMode) ||
      (candidate.targetId !== null && !isIdentifier(candidate.targetId)) ||
      !targetMatchesMode(candidate.followMode, candidate.targetId) ||
      !isOverlayPreset(candidate.overlayPreset) || !isIdentifierArray(candidate.selectedBodyIds, 5_000) ||
      !isIsoDate(candidate.createdAt)) {
      return { ok: false, error: "Camera bookmark contains invalid bounded metadata." };
    }
    if (ids.has(candidate.id)) return { ok: false, error: `Duplicate camera bookmark '${candidate.id}'.` };
    ids.add(candidate.id);
    bookmarks.push({
      schemaVersion: CAMERA_BOOKMARK_SCHEMA_VERSION,
      id: candidate.id,
      name: candidate.name,
      center: { ...candidate.center },
      zoom: candidate.zoom,
      followMode: candidate.followMode,
      targetId: candidate.targetId,
      overlayPreset: candidate.overlayPreset,
      selectedBodyIds: [...candidate.selectedBodyIds].sort(),
      createdAt: candidate.createdAt
    });
  }
  return { ok: true, value: bookmarks.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) };
}

export function validateStoryDocument(
  value: unknown
): { ok: true; value: StoryDocument } | { ok: false; error: string } {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "reducedMotion", "steps", "createdAt", "updatedAt"
  ]) || value.schemaVersion !== STORY_DOCUMENT_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isText(value.title, 160, false) ||
    typeof value.reducedMotion !== "boolean" || !Array.isArray(value.steps) ||
    value.steps.length > MAX_STORY_STEPS || !isIsoDate(value.createdAt) ||
    !isIsoDate(value.updatedAt) || value.updatedAt < value.createdAt) {
    return { ok: false, error: "Story document metadata is invalid." };
  }
  const steps: StoryStep[] = [];
  const ids = new Set<string>();
  for (const candidate of value.steps) {
    if (!isRecord(candidate) || !exactKeys(candidate, [
      "id", "title", "checkpointId", "eventId", "cameraBookmarkId", "note",
      "selectedBodyIds", "overlayPreset", "comparisonId", "durationMs", "transition"
    ]) || !isIdentifier(candidate.id) ||
      !isText(candidate.title, 160, false) ||
      !nullableIdentifier(candidate.checkpointId) || !nullableIdentifier(candidate.eventId) ||
      !nullableIdentifier(candidate.cameraBookmarkId) || !isText(candidate.note, 4_000, true) ||
      !isIdentifierArray(candidate.selectedBodyIds, 5_000) || !isOverlayPreset(candidate.overlayPreset) ||
      !nullableIdentifier(candidate.comparisonId) || !safeIntegerBetween(candidate.durationMs, 0, 3_600_000) ||
      (candidate.transition !== "cut" && candidate.transition !== "ease")) {
      return { ok: false, error: "Story contains an invalid step." };
    }
    if (ids.has(candidate.id)) return { ok: false, error: `Duplicate story step '${candidate.id}'.` };
    ids.add(candidate.id);
    steps.push({
      id: candidate.id,
      title: candidate.title,
      checkpointId: candidate.checkpointId,
      eventId: candidate.eventId,
      cameraBookmarkId: candidate.cameraBookmarkId,
      note: candidate.note,
      selectedBodyIds: [...candidate.selectedBodyIds].sort(),
      overlayPreset: candidate.overlayPreset,
      comparisonId: candidate.comparisonId,
      durationMs: candidate.durationMs,
      transition: candidate.transition
    });
  }
  return {
    ok: true,
    value: {
      schemaVersion: STORY_DOCUMENT_SCHEMA_VERSION,
      id: value.id,
      title: value.title,
      reducedMotion: value.reducedMotion,
      steps,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt
    }
  };
}

export function resolveCameraTarget(
  bodies: readonly Body[],
  mode: CameraFollowMode,
  targetId: string | null,
  selectedBodyIds: readonly string[] = []
): Vec2 | null {
  if (mode === "none") return null;
  if (mode === "body" || mode === "comparison-target") {
    const body = bodies.find((candidate) => candidate.id === targetId);
    return body ? { ...body.position } : null;
  }
  const selected = new Set(selectedBodyIds);
  const candidates = mode === "barycenter" && selected.size > 0
    ? bodies.filter((body) => selected.has(body.id))
    : [...bodies];
  if (candidates.length === 0) return null;
  const totalMass = candidates.reduce((sum, body) => sum + body.mass, 0);
  if (!Number.isFinite(totalMass) || totalMass <= 0) return null;
  return {
    x: candidates.reduce((sum, body) => sum + body.position.x * body.mass, 0) / totalMass,
    y: candidates.reduce((sum, body) => sum + body.position.y * body.mass, 0) / totalMass
  };
}

export function cloneStoryDocument(document: StoryDocument): StoryDocument {
  return {
    ...document,
    steps: document.steps.map((step) => ({ ...step, selectedBodyIds: [...step.selectedBodyIds] }))
  };
}

function targetMatchesMode(mode: CameraFollowMode, targetId: string | null): boolean {
  return mode === "body" || mode === "comparison-target" ? targetId !== null : targetId === null;
}

function isFollowMode(value: unknown): value is CameraFollowMode {
  return typeof value === "string" && ["none", "body", "center-of-mass", "barycenter", "comparison-target"].includes(value);
}

function isOverlayPreset(value: unknown): value is VisualPresetId {
  return value === "play" || value === "study" || value === "analyze" || value === "custom";
}

function isIdentifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(isIdentifier) && new Set(value).size === value.length;
}

function nullableIdentifier(value: unknown): value is string | null {
  return value === null || isIdentifier(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value);
}

function isText(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function isFiniteVec(value: unknown): value is Vec2 {
  return isRecord(value) && typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y);
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}
