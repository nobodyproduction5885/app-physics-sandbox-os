import { hashCanonical } from "../simulation/replay";
import {
  LAB_BOOK_SCHEMA_VERSION,
  cloneLabBookDocument,
  hashLabBookDocument,
  updateAuthoredLabBook,
  validateLabBookDocument,
  type LabBookDocument,
  type LabBookReference,
} from "../labbooks";
import {
  createBoundedEscapeCaptureScenario,
  createCustomOrbitalTransferScenario,
  validateScenarioDocument,
  type ScenarioDocument,
} from "../scenarios";
import { SI_UNIT_CONTEXT, unitContextHash } from "../units";

export const SCENARIO_GUIDED_BOOK_PUBLICATION_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_GUIDED_BOOK_HISTORY = 64;

export interface ScenarioGuidedBookAuthoringHistory {
  readonly draft: LabBookDocument;
  readonly previousRevisions: readonly LabBookDocument[];
}

export interface PublishedScenarioGuidedBook {
  readonly schemaVersion: typeof SCENARIO_GUIDED_BOOK_PUBLICATION_SCHEMA_VERSION;
  readonly id: string;
  readonly sourceBookId: string;
  readonly sourceRevision: number;
  readonly sourceHash: string;
  readonly publishedAt: string;
  readonly book: LabBookDocument;
  readonly publishedHash: string;
}

export interface ScenarioGuidedBookEvidence {
  readonly execution?: ScenarioGuidedBookExecutionEvidence;
  readonly additionalReferences?: readonly LabBookReference[];
}

export interface ScenarioGuidedBookExecutionEvidence {
  readonly reference: LabBookReference;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly missionPlanId: string;
  readonly executionAuthorityHash: string;
  readonly resultHash: string;
}

export function createScenarioGuidedBook(
  scenarioValue: ScenarioDocument,
  timestamp: string,
  evidence: ScenarioGuidedBookEvidence = {},
): LabBookDocument {
  const scenario = validateScenarioDocument(scenarioValue);
  if (!scenario.ok) throw new Error(scenario.error);
  const templateReference = scenario.value.templateRefs[0];
  const execution = evidence.execution ? validateExecutionEvidence(scenario.value, evidence.execution) : null;
  const references: LabBookReference[] = [
    {
      id: "scenario-authority",
      kind: "scenario",
      documentId: scenario.value.id,
      hash: scenario.value.contentHash,
      version: `scenario/${scenario.value.schemaVersion}`,
    },
    ...(execution ? [execution.reference] : []),
    ...(evidence.additionalReferences ?? []).map((reference) => ({ ...reference })),
  ];
  if (templateReference) {
    references.push({
      id: "scenario-template",
      kind: "scenario-template",
      documentId: templateReference.documentId,
      hash: templateReference.contentHash,
      version: String(templateReference.version),
    });
  }
  const candidate: LabBookDocument = {
    schemaVersion: LAB_BOOK_SCHEMA_VERSION,
    id: `book:${scenario.value.id.slice("scenario:".length)}`,
    title: `${scenario.value.title} guided investigation`,
    revision: 0,
    origin: "authored",
    createdAt: timestamp,
    updatedAt: timestamp,
    unitContext: SI_UNIT_CONTEXT,
    unitContextHash: unitContextHash(SI_UNIT_CONTEXT),
    summary: `Author, execute, analyze, and reflect on exact Scenario authority '${scenario.value.id}'.`,
    assumptions: [...scenario.value.assumptions],
    limitations: [...scenario.value.limitations, "Completion depends on exact hash-bound execution evidence."],
    references,
    steps: [
      {
        id: "step:authority",
        order: 0,
        kind: "explanation",
        title: "Inspect scenario authority",
        instructions: "Review the model identity, assumptions, limitations, and exact scientific hash before execution.",
        referenceIds: ["scenario-authority", ...(templateReference ? ["scenario-template"] : [])],
        expectedEvidence: ["Learner acknowledgement of the bounded scientific authority"],
        completion: null,
      },
      {
        id: "step:predict",
        order: 1,
        kind: "prediction",
        title: "Record a prediction",
        instructions: "Predict the maneuver outcome and identify which exact retained evidence would support or contradict it.",
        referenceIds: ["scenario-authority"],
        expectedEvidence: ["A source-bound prediction recorded before execution"],
        completion: null,
      },
      {
        id: "step:act",
        order: 2,
        kind: "activity",
        title: "Prepare the exact action",
        instructions: "Confirm the mounted Scenario, template, unit context, and intended execution identity before starting the run.",
        referenceIds: ["scenario-authority", ...(templateReference ? ["scenario-template"] : [])],
        expectedEvidence: ["Acknowledgement that the mounted authority matches the planned action"],
        completion: null,
      },
      {
        id: "step:execute",
        order: 3,
        kind: "execution",
        title: "Execute the scenario",
        instructions: "Run the mounted Scenario authority and retain its exact execution evidence without substituting another revision.",
        referenceIds: ["scenario-authority", ...(execution ? [execution.reference.id] : [])],
        expectedEvidence: [execution
          ? "Exact hash-bound Scenario execution artifact"
          : "Unavailable until an exact compatible retained Scenario execution is selected"],
        completion: execution ? {
          kind: "artifact-exists",
          referenceId: execution.reference.id,
          expectedHash: execution.resultHash,
        } : null,
      },
      {
        id: "step:observe",
        order: 4,
        kind: "analysis",
        title: "Record observations and evidence",
        instructions: "Compare the prediction with exact execution, study, script, and report evidence while retaining each source hash.",
        referenceIds: references.map((reference) => reference.id),
        expectedEvidence: ["Hash-bound observations with units, reliability, and source locators"],
        completion: null,
      },
      {
        id: "step:conclude",
        order: 5,
        kind: "reflection",
        title: "Question, conclude, and explain boundaries",
        instructions: "Answer what changed, what remains uncertain, and why unavailable or unsupported claims must stay withheld.",
        referenceIds: references.map((reference) => reference.id),
        expectedEvidence: ["A conclusion that separates exact state, numerical estimates, assumptions, limitations, and unanswered questions"],
        completion: null,
      },
    ],
  };
  const validated = validateLabBookDocument(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function validateExecutionEvidence(
  scenario: ScenarioDocument,
  evidence: ScenarioGuidedBookExecutionEvidence,
): ScenarioGuidedBookExecutionEvidence {
  const reference = evidence.reference;
  if (reference.kind !== "scenario-execution" || reference.id !== "scenario-execution" ||
      reference.documentId.trim().length === 0 || reference.hash !== evidence.resultHash ||
      evidence.scenarioId !== scenario.id || evidence.scenarioRevision !== scenario.revision ||
      evidence.scenarioGeneration !== scenario.generation || evidence.scenarioContentHash !== scenario.contentHash ||
      evidence.missionPlanId !== scenario.missionPlan.id || !hash(evidence.executionAuthorityHash) ||
      !hash(evidence.resultHash) || evidence.resultHash === scenario.contentHash ||
      evidence.resultHash === scenario.scientificDefinitionHash) {
    throw new Error("Scenario guided-book execution evidence is stale, forged, unavailable, or incompatible.");
  }
  return {
    ...evidence,
    reference: { ...reference },
  };
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

export function createScenarioGuidedBookHistory(book: LabBookDocument): ScenarioGuidedBookAuthoringHistory {
  const validated = validateLabBookDocument(book);
  if (!validated.ok || validated.value.origin !== "authored") {
    throw new Error(validated.ok ? "Scenario guided-book authoring requires an authored draft." : validated.error);
  }
  return { draft: cloneLabBookDocument(validated.value), previousRevisions: [] };
}

export function reviseScenarioGuidedBook(
  history: ScenarioGuidedBookAuthoringHistory,
  update: Parameters<typeof updateAuthoredLabBook>[1],
  expectedRevision: number,
  updatedAt: string,
): ScenarioGuidedBookAuthoringHistory {
  if (history.previousRevisions.length >= MAX_SCENARIO_GUIDED_BOOK_HISTORY) {
    throw new Error(`Scenario guided-book history cannot exceed ${MAX_SCENARIO_GUIDED_BOOK_HISTORY} revisions.`);
  }
  const draft = updateAuthoredLabBook(history.draft, update, expectedRevision, updatedAt);
  return {
    draft,
    previousRevisions: [...history.previousRevisions.map(cloneLabBookDocument), cloneLabBookDocument(history.draft)],
  };
}

export function publishScenarioGuidedBook(
  draftValue: LabBookDocument,
  publicationId: string,
  publishedAt: string,
): PublishedScenarioGuidedBook {
  const draft = validateLabBookDocument(draftValue);
  if (!draft.ok || draft.value.origin !== "authored") {
    throw new Error(draft.ok ? "Only an authored scenario guided-book draft can be published." : draft.error);
  }
  const sourceHash = hashLabBookDocument(draft.value);
  const published = validateLabBookDocument({
    ...cloneLabBookDocument(draft.value),
    id: publicationId,
    origin: "built-in",
    createdAt: publishedAt,
    updatedAt: publishedAt,
  });
  if (!published.ok) throw new Error(published.error);
  const base = {
    schemaVersion: SCENARIO_GUIDED_BOOK_PUBLICATION_SCHEMA_VERSION,
    id: publicationId,
    sourceBookId: draft.value.id,
    sourceRevision: draft.value.revision,
    sourceHash,
    publishedAt,
    book: published.value,
  } as const;
  return {
    ...base,
    publishedHash: hashCanonical({ version: "scenario-foundry.guided-book-publication/1", publication: base }),
  };
}

export function createBuiltInScenarioGuidedBookDrafts(timestamp: string): readonly LabBookDocument[] {
  return [
    createScenarioGuidedBook(createCustomOrbitalTransferScenario(), timestamp),
    createScenarioGuidedBook(createBoundedEscapeCaptureScenario(), timestamp),
  ];
}
