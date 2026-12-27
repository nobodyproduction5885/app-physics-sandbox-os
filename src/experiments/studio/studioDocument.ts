import {
  validateExperimentLineage,
  type ExperimentLineage
} from "../lineage/experimentLineage";
import {
  validateTimelineDocument,
  type TimelineDocument
} from "../timeline/timelineDocument";
import {
  validateExperimentDocument,
} from "../serialization/experimentSerialization";
import type { ExperimentDocument } from "../model/experimentDocument";
import {
  validateNamedSelections,
  type NamedSelectionSet
} from "../../interactions/editor/advancedEditor";
import {
  validateCameraBookmarks,
  validateStoryDocument,
  type CameraBookmark,
  type StoryDocument
} from "../../rendering/camera/cameraStory";
import {
  studyDefinitionHash,
  validateStudyDefinition,
  type StudyDefinition
} from "../../comparisons/sweeps/model/studyDefinition";
import {
  validateStudyExecutionResult,
  type StudyExecutionResult
} from "../../comparisons/sweeps/model/studyResult";
import {
  migrateMissionDocument,
  validateMissionDocument,
  type MissionDocument
} from "../../challenges/model/missionDocument";
import {
  MAX_COMPARISON_ANALYSIS_DOCUMENTS,
  validateComparisonAnalysisDocument,
  type ComparisonAnalysisDocument
} from "../../comparisons/analysis/comparisonAnalysisStore";
import { MAX_TRAJECTORY_SAMPLES_PER_SERIES } from "../../measurements/trajectory/trajectorySeries";
import {
  validateSimulationDefinition,
  validateSimulationSnapshot
} from "../../simulation/core/validation";
import {
  migrateSimulationDefinition,
  migrateSimulationSnapshot,
  type SimulationDefinition,
  type SimulationSnapshot
} from "../../simulation/core";
import { migrateExperimentDocument } from "../migrations/experimentMigrations";
import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  cloneUnitContext,
  unitSystemsEquivalent,
  validateUnitContext,
  type UnitContext
} from "../../units";

export const STUDIO_DOCUMENT_SCHEMA_VERSION = 4 as const;
export const MAX_STUDIO_DOCUMENT_BYTES = 6 * 1024 * 1024;
export const MAX_STUDIO_STORIES = 32;
export const MAX_STUDIO_STUDIES = 64;
export const MAX_STUDIO_EXECUTIONS = 64;
export const MAX_STUDIO_MISSIONS = 64;
export const MAX_STUDIO_JSON_DEPTH = 48;

export interface UniverseStudioDocument {
  schemaVersion: typeof STUDIO_DOCUMENT_SCHEMA_VERSION;
  unitContext: UnitContext;
  id: string;
  sourceExperimentId: string;
  title: string;
  sourceDocument: ExperimentDocument;
  timeline: TimelineDocument;
  lineage: ExperimentLineage;
  baselineDefinition: SimulationDefinition;
  baselineSnapshot: SimulationSnapshot;
  latestDefinition: SimulationDefinition;
  latestSnapshot: SimulationSnapshot;
  latestLogicalStep: number;
  namedSelections: NamedSelectionSet[];
  cameraBookmarks: CameraBookmark[];
  stories: StoryDocument[];
  studyDefinitions: StudyDefinition[];
  studyExecutions: StudyExecutionResult[];
  comparisonAnalyses: ComparisonAnalysisDocument[];
  missions: MissionDocument[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

export type StudioDocumentValidationResult =
  | { ok: true; value: UniverseStudioDocument }
  | { ok: false; error: string };

const STUDIO_KEYS = [
  "schemaVersion", "unitContext", "id", "sourceExperimentId", "title", "sourceDocument",
  "timeline", "lineage", "baselineDefinition", "baselineSnapshot",
  "latestDefinition", "latestSnapshot", "latestLogicalStep", "namedSelections",
  "cameraBookmarks", "stories", "studyDefinitions", "studyExecutions",
  "comparisonAnalyses", "missions", "archived", "createdAt", "updatedAt"
] as const;

export function createUniverseStudioDocument(
  input: Omit<UniverseStudioDocument, "schemaVersion" | "unitContext" | "createdAt" | "updatedAt" | "archived" | "comparisonAnalyses"> & {
    unitContext?: UnitContext;
    createdAt?: string;
    updatedAt?: string;
    archived?: boolean;
    comparisonAnalyses?: ComparisonAnalysisDocument[];
  }
): UniverseStudioDocument {
  const now = input.updatedAt ?? input.createdAt ?? new Date().toISOString();
  return requireStudioDocument({
    ...input,
    schemaVersion: STUDIO_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(input.unitContext ?? input.sourceDocument.unitContext),
    comparisonAnalyses: input.comparisonAnalyses ?? [],
    archived: input.archived ?? false,
    createdAt: input.createdAt ?? now,
    updatedAt: now
  });
}

export function validateUniverseStudioDocument(value: unknown): StudioDocumentValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Universe Studio document must be an object." };
  if (!hasExactKeys(value, STUDIO_KEYS)) {
    return { ok: false, error: "Universe Studio document contains missing or unknown keys." };
  }
  if (value.schemaVersion !== STUDIO_DOCUMENT_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isIdentifier(value.sourceExperimentId) ||
    !isText(value.title, 160) || typeof value.archived !== "boolean" ||
    !isIsoDate(value.createdAt) || !isIsoDate(value.updatedAt) ||
    value.updatedAt < value.createdAt || !safeInteger(value.latestLogicalStep)) {
    return { ok: false, error: "Universe Studio identity, version, or timestamps are invalid." };
  }

  const source = validateExperimentDocument(value.sourceDocument);
  if (!source.ok) return { ok: false, error: `Studio source experiment is invalid: ${source.error}` };
  const unitContext = validateUnitContext(value.unitContext);
  if (!unitContext.ok) return { ok: false, error: `Studio unit context is invalid: ${unitContext.error}` };
  if (!unitSystemsEquivalent(unitContext.value.system, source.value.unitContext.system)) {
    return { ok: false, error: "Studio and source experiment unit systems disagree." };
  }
  if (source.value.id !== value.sourceExperimentId) {
    return { ok: false, error: "Studio sourceExperimentId disagrees with its source document." };
  }
  const timeline = validateTimelineDocument(value.timeline);
  if (!timeline.ok) return { ok: false, error: `Studio timeline is invalid: ${timeline.error}` };
  if (timeline.value.sourceExperimentId !== value.sourceExperimentId) {
    return { ok: false, error: "Studio timeline belongs to a different experiment." };
  }
  const lineage = validateExperimentLineage(value.lineage);
  if (!lineage.ok) return { ok: false, error: `Studio lineage is invalid: ${lineage.error}` };
  if (!lineage.value.nodes.some((node) => node.experimentId === value.sourceExperimentId)) {
    return { ok: false, error: "Studio lineage does not contain its source experiment." };
  }

  const baselineDefinitionIssues = validateSimulationDefinition(value.baselineDefinition);
  if (baselineDefinitionIssues.length > 0) return { ok: false, error: formatSimulationIssues("baseline definition", baselineDefinitionIssues) };
  const latestDefinitionIssues = validateSimulationDefinition(value.latestDefinition);
  if (latestDefinitionIssues.length > 0) return { ok: false, error: formatSimulationIssues("latest definition", latestDefinitionIssues) };
  const baselineSnapshotIssues = validateSimulationSnapshot(value.baselineSnapshot, value.baselineDefinition);
  if (baselineSnapshotIssues.length > 0) return { ok: false, error: formatSimulationIssues("baseline snapshot", baselineSnapshotIssues) };
  const latestSnapshotIssues = validateSimulationSnapshot(value.latestSnapshot, value.latestDefinition);
  if (latestSnapshotIssues.length > 0) return { ok: false, error: formatSimulationIssues("latest snapshot", latestSnapshotIssues) };
  const baselineDefinition = value.baselineDefinition as SimulationDefinition;
  const latestDefinition = value.latestDefinition as SimulationDefinition;
  const baselineSnapshot = value.baselineSnapshot as SimulationSnapshot;
  const latestSnapshot = value.latestSnapshot as SimulationSnapshot;
  if (latestSnapshot.time < baselineSnapshot.time ||
    latestSnapshot.step < baselineSnapshot.step) {
    return { ok: false, error: "Studio latest simulation state cannot precede its baseline." };
  }

  const namedSelections = validateNamedSelections(value.namedSelections);
  if (!namedSelections.ok) return namedSelections;
  const cameraBookmarks = validateCameraBookmarks(value.cameraBookmarks);
  if (!cameraBookmarks.ok) return cameraBookmarks;
  const stories = parseBounded(value.stories, MAX_STUDIO_STORIES, validateStoryDocument, "stories");
  if (!stories.ok) return stories;
  const definitions = parseBounded(value.studyDefinitions, MAX_STUDIO_STUDIES, validateStudyDefinition, "study definitions");
  if (!definitions.ok) return definitions;
  const executions = parseBounded(value.studyExecutions, MAX_STUDIO_EXECUTIONS, validateStudyExecutionResult, "study executions");
  if (!executions.ok) return executions;
  const comparisonAnalyses = parseBounded(value.comparisonAnalyses, MAX_COMPARISON_ANALYSIS_DOCUMENTS, validateComparisonAnalysisDocument, "comparison analyses");
  if (!comparisonAnalyses.ok) return comparisonAnalyses;
  const missions = parseBounded(value.missions, MAX_STUDIO_MISSIONS, validateMissionDocument, "authored missions");
  if (!missions.ok) return missions;
  if (missions.value.some((mission) => mission.builtIn)) {
    return { ok: false, error: "Built-in missions are immutable catalog data and cannot be stored as authored missions." };
  }

  if (!uniqueIds(stories.value) || !uniqueIds(definitions.value) ||
    !uniqueIds(executions.value) || !uniqueComparisonIds(comparisonAnalyses.value) || !uniqueIds(missions.value)) {
    return { ok: false, error: "Studio bounded collections require unique ids." };
  }
  const definitionsById = new Map(definitions.value.map((definition) => [definition.id, definition]));
  for (const execution of executions.value) {
    const definition = definitionsById.get(execution.studyId);
    if (!definition || execution.definitionHash !== studyDefinitionHash(definition)) {
      return { ok: false, error: `Stored study execution '${execution.id}' has no matching definition hash.` };
    }
  }
  const checkpointIds = new Set(timeline.value.checkpoints.map((checkpoint) => checkpoint.id));
  const eventIds = new Set(timeline.value.entries.filter((entry) => entry.kind === "event").map((entry) => entry.event.id));
  const bookmarkIds = new Set(cameraBookmarks.value.map((bookmark) => bookmark.id));
  for (const story of stories.value) {
    for (const step of story.steps) {
      if ((step.checkpointId && !checkpointIds.has(step.checkpointId)) ||
        (step.eventId && !eventIds.has(step.eventId)) ||
        (step.cameraBookmarkId && !bookmarkIds.has(step.cameraBookmarkId))) {
        return { ok: false, error: `Story step '${step.id}' references unavailable Studio evidence.` };
      }
    }
  }

  const normalized: UniverseStudioDocument = {
    schemaVersion: STUDIO_DOCUMENT_SCHEMA_VERSION,
    unitContext: unitContext.value,
    id: value.id,
    sourceExperimentId: value.sourceExperimentId,
    title: value.title,
    sourceDocument: source.value,
    timeline: timeline.value,
    lineage: lineage.value,
    baselineDefinition: clonePlain(baselineDefinition),
    baselineSnapshot: clonePlain(baselineSnapshot),
    latestDefinition: clonePlain(latestDefinition),
    latestSnapshot: clonePlain(latestSnapshot),
    latestLogicalStep: value.latestLogicalStep,
    namedSelections: namedSelections.value,
    cameraBookmarks: cameraBookmarks.value,
    stories: stories.value,
    studyDefinitions: definitions.value,
    studyExecutions: executions.value,
    comparisonAnalyses: comparisonAnalyses.value,
    missions: missions.value,
    archived: value.archived,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  };
  if (byteLength(JSON.stringify(normalized)) > MAX_STUDIO_DOCUMENT_BYTES) {
    return { ok: false, error: "Universe Studio document exceeds its serialized size bound." };
  }
  return { ok: true, value: normalized };
}

export function serializeUniverseStudioDocument(document: UniverseStudioDocument): string {
  const validation = validateUniverseStudioDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  const serialized = JSON.stringify(validation.value);
  if (byteLength(serialized) > MAX_STUDIO_DOCUMENT_BYTES) {
    throw new Error("Universe Studio document exceeds its serialized size bound.");
  }
  return serialized;
}

export function parseUniverseStudioDocumentText(text: string): StudioDocumentValidationResult {
  if (byteLength(text) > MAX_STUDIO_DOCUMENT_BYTES) {
    return { ok: false, error: "Universe Studio import exceeds its serialized size bound." };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: "Universe Studio import is not valid JSON." };
  }
  if (jsonDepth(raw) > MAX_STUDIO_JSON_DEPTH) {
    return { ok: false, error: "Universe Studio import exceeds its nesting-depth bound." };
  }
  return validateUniverseStudioDocument(migrateStudioDocument(raw));
}

export function migrateStudioDocument(value: unknown): unknown {
  if (!isRecord(value) || ![0, 1, 2, 3].includes(Number(value.schemaVersion))) return value;
  const sourceMigration = migrateExperimentDocument(value.sourceDocument);
  const sourceDocument = sourceMigration.ok ? sourceMigration.value : value.sourceDocument;
  const sourceUnitContext = isRecord(sourceDocument) && sourceDocument.unitContext !== undefined
    ? sourceDocument.unitContext
    : LEGACY_NORMALIZED_UNIT_CONTEXT;
  return {
    ...value,
    schemaVersion: STUDIO_DOCUMENT_SCHEMA_VERSION,
    unitContext: value.unitContext ?? cloneUnitContext(sourceUnitContext as UnitContext),
    sourceDocument,
    namedSelections: value.namedSelections ?? [],
    cameraBookmarks: value.cameraBookmarks ?? [],
    stories: value.stories ?? [],
    studyDefinitions: value.studyDefinitions ?? [],
    studyExecutions: value.studyExecutions ?? [],
    comparisonAnalyses: value.comparisonAnalyses ?? [],
    missions: Array.isArray(value.missions) ? value.missions.map(migrateMissionDocument) : [],
    archived: value.archived ?? false,
    baselineDefinition: migrateSimulationDefinition(value.baselineDefinition),
    latestDefinition: migrateSimulationDefinition(value.latestDefinition),
    baselineSnapshot: migrateSimulationSnapshot(value.baselineSnapshot),
    latestSnapshot: migrateSimulationSnapshot(value.latestSnapshot)
  };
}

export function cloneUniverseStudioDocument(document: UniverseStudioDocument): UniverseStudioDocument {
  return requireStudioDocument(clonePlain(document));
}

/**
 * Retains the newest comparison documents and a deterministic tail from every
 * series while respecting the single-record Studio byte envelope. In-memory
 * analysis may keep the full 2,000-sample bound; durable recovery is explicitly
 * decimated at this persistence boundary rather than failing autosave.
 */
export function retainComparisonAnalysesWithinStudioBudget(
  base: UniverseStudioDocument,
  analyses: readonly ComparisonAnalysisDocument[]
): ComparisonAnalysisDocument[] {
  const normalized = analyses.slice(-MAX_COMPARISON_ANALYSIS_DOCUMENTS).map((analysis) => {
    const validation = validateComparisonAnalysisDocument(analysis);
    if (!validation.ok) throw new Error(validation.error);
    return validation.value;
  });
  if (fitsStudioBudget(base, normalized)) return clonePlain(normalized);

  let retained = normalized;
  while (retained.length > 0) {
    let low = 1;
    let high = MAX_TRAJECTORY_SAMPLES_PER_SERIES;
    let sampleFit: ComparisonAnalysisDocument[] | null = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = boundComparisonEvidence(retained, middle, Number.POSITIVE_INFINITY);
      if (fitsStudioBudget(base, candidate)) {
        sampleFit = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (sampleFit) return sampleFit;

    low = 0;
    high = Math.max(...retained.map((analysis) => analysis.eventMarkers.length), 0);
    let markerFit: ComparisonAnalysisDocument[] | null = null;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      const candidate = boundComparisonEvidence(retained, 1, middle);
      if (fitsStudioBudget(base, candidate)) {
        markerFit = candidate;
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    if (markerFit) return markerFit;
    retained = retained.slice(1);
  }
  return [];
}

function boundComparisonEvidence(
  analyses: readonly ComparisonAnalysisDocument[],
  samplesPerSeries: number,
  eventMarkersPerAnalysis: number
): ComparisonAnalysisDocument[] {
  return analyses.map((analysis) => ({
    ...analysis,
    selectedBodyIds: [...analysis.selectedBodyIds] as [string, string],
    series: analysis.series.map((series) => ({
      ...series,
      samples: series.samples.slice(-samplesPerSeries).map((sample) => ({
        ...sample,
        bodyIds: [...sample.bodyIds]
      }))
    })),
    eventMarkers: tail(analysis.eventMarkers, eventMarkersPerAnalysis).map((marker) => ({
      ...marker,
      bodyIds: [...marker.bodyIds]
    }))
  }));
}

function tail<T>(values: readonly T[], count: number): T[] {
  if (count <= 0) return [];
  if (!Number.isFinite(count) || count >= values.length) return [...values];
  return values.slice(-count);
}

function fitsStudioBudget(
  base: UniverseStudioDocument,
  comparisonAnalyses: readonly ComparisonAnalysisDocument[]
): boolean {
  return byteLength(JSON.stringify({ ...base, comparisonAnalyses })) <= MAX_STUDIO_DOCUMENT_BYTES;
}

function requireStudioDocument(value: unknown): UniverseStudioDocument {
  const validation = validateUniverseStudioDocument(value);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function formatSimulationIssues(label: string, issues: readonly { path: string; message: string }[]): string {
  return `Studio simulation ${label} is invalid: ${issues.map((issue) => `${issue.path}: ${issue.message}`).join(" ")}`;
}

function parseBounded<T>(
  value: unknown,
  maximum: number,
  validate: (candidate: unknown) => { ok: true; value: T } | { ok: false; error: string },
  label: string
): { ok: true; value: T[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > maximum) {
    return { ok: false, error: `Studio ${label} collection is invalid or exceeds its bound.` };
  }
  const parsed: T[] = [];
  for (const candidate of value) {
    const result = validate(candidate);
    if (!result.ok) return { ok: false, error: `Studio ${label} contains invalid data: ${result.error}` };
    parsed.push(result.value);
  }
  return { ok: true, value: parsed };
}

function uniqueIds(values: readonly { id: string }[]): boolean {
  return new Set(values.map((value) => value.id)).size === values.length;
}

function uniqueComparisonIds(values: readonly ComparisonAnalysisDocument[]): boolean {
  return new Set(values.map((value) => value.comparisonId)).size === values.length;
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function jsonDepth(value: unknown, depth = 0): number {
  if (depth > MAX_STUDIO_JSON_DEPTH) return depth;
  if (Array.isArray(value)) return value.reduce((max, entry) => Math.max(max, jsonDepth(entry, depth + 1)), depth);
  if (isRecord(value)) return Object.values(value).reduce<number>(
    (max, entry) => Math.max(max, jsonDepth(entry, depth + 1)),
    depth
  );
  return depth;
}
