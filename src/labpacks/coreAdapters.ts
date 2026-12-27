import {
  SCENARIO_DOCUMENT_SCHEMA_VERSION,
  cloneScenarioAsMutable,
  cloneScenarioDocument,
  validateScenarioDocument,
  type ScenarioDocument,
} from "../scenarios/model";
import {
  SCENARIO_TEMPLATE_SCHEMA_VERSION,
  validateScenarioTemplate,
  type ScenarioTemplateDocument,
} from "../scenarios/templates";
import {
  EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
  cloneExperimentDocument,
  type ExperimentDocument,
} from "../experiments/model/experimentDocument";
import {
  validateExperimentDocument,
} from "../experiments/serialization/experimentSerialization";
import {
  STUDIO_DOCUMENT_SCHEMA_VERSION,
  cloneUniverseStudioDocument,
  migrateStudioDocument,
  validateUniverseStudioDocument,
  type UniverseStudioDocument,
} from "../experiments/studio/studioDocument";
import {
  TIMELINE_DOCUMENT_SCHEMA_VERSION,
  cloneTimelineDocument,
  validateTimelineDocument,
  type TimelineDocument,
} from "../experiments/timeline/timelineDocument";
import {
  MISSION_PLAN_SCHEMA_VERSION,
  cloneMissionPlanDocument,
  validateMissionPlanDocument,
  type MissionPlanDocument,
} from "../missions/model/missionPlan";
import {
  MISSION_ARTIFACT_SCHEMA_VERSION,
  cloneMissionArtifactDocument,
  validateMissionArtifactDocument,
  type MissionArtifactDocument,
} from "../missions/persistence/missionArtifactDocument";
import {
  LAB_BOOK_SCHEMA_VERSION,
  cloneLabBookDocument,
  validateLabBookDocument,
  type LabBookDocument,
} from "../labbooks/labBook";
import {
  LEARNER_PROGRESS_SCHEMA_VERSION,
  validateLearnerProgress,
  type LearnerProgressDocument,
} from "../labbooks/learnerProgress";
import {
  EVIDENCE_REPORT_SCHEMA_VERSION,
  cloneEvidenceReportDocument,
  validateEvidenceReportDocument,
  type EvidenceReportDocument,
} from "../reports/reportDocument";
import {
  SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION,
  validateScenarioReportLayout,
  type ScenarioReportLayoutDocument,
} from "../reports/scenarioReportLayout";
import {
  UNIT_CONTEXT_SCHEMA_VERSION,
  cloneUnitContext,
  validateUnitContext,
  type UnitContext,
} from "../units";
import {
  LABSCRIPT_EDITOR_SCHEMA_VERSION,
  cloneLabScriptEditorDocument,
  validateLabScriptEditorDocument,
  type LabScriptEditorDocument,
} from "../labscript";
import {
  EXTENSION_DOCUMENT_SCHEMA_VERSION,
  validateExtensionDocument,
  type ExtensionDocument,
} from "../extensions";
import {
  STUDY_DEFINITION_SCHEMA_VERSION,
  cloneStudyDefinition,
  validateStudyDefinition,
  type StudyDefinition,
} from "../comparisons/sweeps/model/studyDefinition";
import {
  COMPARISON_DOCUMENT_SCHEMA_VERSION,
  cloneComparisonDocument,
  validateComparisonDocument,
  type ComparisonDocument,
} from "../comparisons/model/comparisonDocument";
import {
  STORY_DOCUMENT_SCHEMA_VERSION,
  cloneStoryDocument,
  validateStoryDocument,
  type StoryDocument,
} from "../rendering/camera/cameraStory";
import type { AdapterValidationResult, LabPackDocumentAdapter } from "./adapters";
import { cloneJson } from "./canonicalize";

export const unitContextLabPackAdapter: LabPackDocumentAdapter<UnitContext> = {
  kind: "unit-context",
  currentSchemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: validateUnitContext,
  documentId: (value) => value.id,
  clone: cloneUnitContext,
};

export const scenarioLabPackAdapter: LabPackDocumentAdapter<ScenarioDocument> = {
  kind: "scenario",
  currentSchemaVersion: SCENARIO_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: (value) => {
    const parsed = validateScenarioDocument(value);
    if (!parsed.ok) return parsed;
    return parsed.value.mutability === "mutable"
      ? parsed
      : { ok: false, error: "Mutable Scenario Lab Pack entries cannot contain immutable scenario authority." };
  },
  documentId: (value) => value.id,
  clone: cloneScenarioDocument,
  cloneWithId: (value, id) => cloneScenarioAsMutable(value, id, `${value.title} copy`, value.updatedAt),
};

export const scenarioTemplateLabPackAdapter: LabPackDocumentAdapter<ScenarioTemplateDocument> = {
  kind: "scenario-template",
  currentSchemaVersion: SCENARIO_TEMPLATE_SCHEMA_VERSION,
  mutability: "immutable",
  validate: validateScenarioTemplate,
  documentId: (value) => value.id,
  clone: (value) => {
    const parsed = validateScenarioTemplate(value);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  },
};

export const scenarioReportLayoutLabPackAdapter: LabPackDocumentAdapter<ScenarioReportLayoutDocument> = {
  kind: "report-layout",
  currentSchemaVersion: SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: (value) => {
    try {
      validateScenarioReportLayout(value as ScenarioReportLayoutDocument);
      return { ok: true, value: cloneJson(value as ScenarioReportLayoutDocument) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Scenario report layout is invalid." };
    }
  },
  documentId: (value) => value.id,
  clone: (value) => {
    validateScenarioReportLayout(value);
    return cloneJson(value);
  },
};

export const experimentLabPackAdapter: LabPackDocumentAdapter<ExperimentDocument> = {
  kind: "experiment",
  currentSchemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateCurrentExperiment,
  documentId: (value) => value.id,
  clone: cloneExperimentDocument,
  cloneWithId: (value, id) => requireExperiment({ ...cloneExperimentDocument(value), id }),
  migrate: (value, fromSchemaVersion) => {
    const parsed = validateExperimentDocument(value);
    return parsed.ok && parsed.migratedFrom === fromSchemaVersion
      ? {
          ok: true,
          value: {
            value: parsed.value,
            fromSchemaVersion,
            toSchemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
            notes: [`Migrated Experiment schema ${fromSchemaVersion} to ${EXPERIMENT_DOCUMENT_SCHEMA_VERSION}.`],
          },
        }
      : { ok: false, error: parsed.ok ? "Experiment migration did not report the requested source schema." : parsed.error };
  },
};

export const universeStudioLabPackAdapter: LabPackDocumentAdapter<UniverseStudioDocument> = {
  kind: "universe-studio",
  currentSchemaVersion: STUDIO_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateUniverseStudioDocument,
  documentId: (value) => value.id,
  clone: cloneUniverseStudioDocument,
  cloneWithId: (value, id) => requireStudio({ ...cloneUniverseStudioDocument(value), id }),
  migrate: (value, fromSchemaVersion) => {
    const parsed = validateUniverseStudioDocument(migrateStudioDocument(value));
    return parsed.ok
      ? {
          ok: true,
          value: {
            value: parsed.value,
            fromSchemaVersion,
            toSchemaVersion: STUDIO_DOCUMENT_SCHEMA_VERSION,
            notes: [`Migrated Universe Studio schema ${fromSchemaVersion} to ${STUDIO_DOCUMENT_SCHEMA_VERSION}.`],
          },
        }
      : parsed;
  },
};

export const timelineLabPackAdapter: LabPackDocumentAdapter<TimelineDocument> = {
  kind: "timeline",
  currentSchemaVersion: TIMELINE_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateTimelineDocument,
  documentId: (value) => value.id,
  clone: cloneTimelineDocument,
  cloneWithId: (value, id) => requireTimeline({ ...cloneTimelineDocument(value), id }),
};

export const missionPlanLabPackAdapter: LabPackDocumentAdapter<MissionPlanDocument> = {
  kind: "mission-plan",
  currentSchemaVersion: MISSION_PLAN_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateMissionPlanDocument,
  documentId: (value) => value.id,
  clone: cloneMissionPlanDocument,
  cloneWithId: (value, id) => requireMissionPlan({ ...cloneMissionPlanDocument(value), id }),
};

export const missionArtifactLabPackAdapter: LabPackDocumentAdapter<MissionArtifactDocument> = {
  kind: "mission-artifact",
  currentSchemaVersion: MISSION_ARTIFACT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: validateMissionArtifactDocument,
  documentId: (value) => value.id,
  clone: cloneMissionArtifactDocument,
};

export const labScriptLabPackAdapter: LabPackDocumentAdapter<LabScriptEditorDocument> = {
  kind: "labscript",
  currentSchemaVersion: LABSCRIPT_EDITOR_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateLabScriptEditorDocument,
  documentId: (value) => value.id,
  clone: cloneLabScriptEditorDocument,
  cloneWithId: (value, id) => requireLabScript({ ...cloneLabScriptEditorDocument(value), id }),
};

/** Extension definitions are immutable hash-addressed scientific declarations. */
export const extensionLabPackAdapter: LabPackDocumentAdapter<ExtensionDocument> = {
  kind: "extension",
  currentSchemaVersion: EXTENSION_DOCUMENT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: validateExtensionDocument,
  documentId: (value) => value.id,
  clone: requireExtension,
};

export const studyLabPackAdapter: LabPackDocumentAdapter<StudyDefinition> = {
  kind: "study",
  currentSchemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateStudyDefinition,
  documentId: (value) => value.id,
  clone: cloneStudyDefinition,
  cloneWithId: (value, id) => requireStudy({ ...cloneStudyDefinition(value), id }),
};

export const comparisonLabPackAdapter: LabPackDocumentAdapter<ComparisonDocument> = {
  kind: "comparison",
  currentSchemaVersion: COMPARISON_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateComparisonDocument,
  documentId: (value) => value.id,
  clone: cloneComparisonDocument,
  cloneWithId: (value, id) => requireComparison({ ...cloneComparisonDocument(value), id }),
};

export const storyLabPackAdapter: LabPackDocumentAdapter<StoryDocument> = {
  kind: "story",
  currentSchemaVersion: STORY_DOCUMENT_SCHEMA_VERSION,
  mutability: "mutable",
  validate: validateStoryDocument,
  documentId: (value) => value.id,
  clone: cloneStoryDocument,
  cloneWithId: (value, id) => requireStory({ ...cloneStoryDocument(value), id }),
};

/** Authored books are mutable; built-ins use immutableCatalogLabPackAdapter. */
export const authoredLabBookLabPackAdapter: LabPackDocumentAdapter<LabBookDocument> = {
  kind: "lab-book",
  currentSchemaVersion: LAB_BOOK_SCHEMA_VERSION,
  mutability: "mutable",
  validate: (value) => requireLabBookOrigin(value, "authored"),
  documentId: (value) => value.id,
  clone: cloneLabBookDocument,
  cloneWithId: (value, id) => requireLabBook({ ...cloneLabBookDocument(value), id }),
};

/** Immutable built-in guided content is kept distinct from editable authored books. */
export const immutableCatalogLabPackAdapter: LabPackDocumentAdapter<LabBookDocument> = {
  kind: "immutable-catalog",
  currentSchemaVersion: LAB_BOOK_SCHEMA_VERSION,
  mutability: "immutable",
  validate: (value) => requireLabBookOrigin(value, "built-in"),
  documentId: (value) => value.id,
  clone: cloneLabBookDocument,
};

export const evidenceReportLabPackAdapter: LabPackDocumentAdapter<EvidenceReportDocument> = {
  kind: "evidence-report",
  currentSchemaVersion: EVIDENCE_REPORT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: validateEvidenceReportDocument,
  documentId: (value) => value.id,
  clone: cloneEvidenceReportDocument,
};

export function createLearnerProgressLabPackAdapter(
  book: LabBookDocument,
): LabPackDocumentAdapter<LearnerProgressDocument> {
  const validatedBook = validateLabBookDocument(book);
  if (!validatedBook.ok) throw new Error(validatedBook.error);
  return {
    kind: "learner-progress",
    currentSchemaVersion: LEARNER_PROGRESS_SCHEMA_VERSION,
    mutability: "mutable",
    validate: (value) => validateLearnerProgress(value, validatedBook.value),
    documentId: (value) => value.id,
    clone: (value) => requireLearnerProgress(cloneJson(value), validatedBook.value),
    cloneWithId: (value, id) => requireLearnerProgress({ ...cloneJson(value), id }, validatedBook.value),
  };
}

export const coreLabPackAdapters: readonly LabPackDocumentAdapter[] = Object.freeze([
  unitContextLabPackAdapter,
  scenarioLabPackAdapter,
  scenarioTemplateLabPackAdapter,
  scenarioReportLayoutLabPackAdapter,
  experimentLabPackAdapter,
  universeStudioLabPackAdapter,
  timelineLabPackAdapter,
  missionPlanLabPackAdapter,
  missionArtifactLabPackAdapter,
  labScriptLabPackAdapter,
  extensionLabPackAdapter,
  studyLabPackAdapter,
  comparisonLabPackAdapter,
  storyLabPackAdapter,
  authoredLabBookLabPackAdapter,
  immutableCatalogLabPackAdapter,
  evidenceReportLabPackAdapter,
]);

function validateCurrentExperiment(value: unknown): AdapterValidationResult<ExperimentDocument> {
  if (!isRecord(value) || value.schemaVersion !== EXPERIMENT_DOCUMENT_SCHEMA_VERSION) {
    return { ok: false, error: `Experiment schemaVersion must be ${EXPERIMENT_DOCUMENT_SCHEMA_VERSION}.` };
  }
  return validateExperimentDocument(value);
}

function requireExperiment(value: unknown): ExperimentDocument {
  const parsed = validateCurrentExperiment(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireStudio(value: unknown): UniverseStudioDocument {
  const parsed = validateUniverseStudioDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireTimeline(value: unknown): TimelineDocument {
  const parsed = validateTimelineDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireMissionPlan(value: unknown): MissionPlanDocument {
  const parsed = validateMissionPlanDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireLabScript(value: unknown): LabScriptEditorDocument {
  const parsed = validateLabScriptEditorDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireExtension(value: unknown): ExtensionDocument {
  const parsed = validateExtensionDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireStudy(value: unknown): StudyDefinition {
  const parsed = validateStudyDefinition(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireComparison(value: unknown): ComparisonDocument {
  const parsed = validateComparisonDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireStory(value: unknown): StoryDocument {
  const parsed = validateStoryDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireLabBook(value: unknown): LabBookDocument {
  const parsed = validateLabBookDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function requireLabBookOrigin(
  value: unknown,
  origin: LabBookDocument["origin"],
): AdapterValidationResult<LabBookDocument> {
  const parsed = validateLabBookDocument(value);
  if (!parsed.ok) return parsed;
  return parsed.value.origin === origin
    ? parsed
    : { ok: false, error: `Lab-book origin must be '${origin}' for this Lab Pack document kind.` };
}

function requireLearnerProgress(value: unknown, book: LabBookDocument): LearnerProgressDocument {
  const parsed = validateLearnerProgress(value, book);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
