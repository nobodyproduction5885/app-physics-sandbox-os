import { STUDY_DEFINITION_SCHEMA_VERSION, type StudyDefinition } from "../comparisons/sweeps/model/studyDefinition";
import { createScenarioGuidedBook, publishScenarioGuidedBook, type PublishedScenarioGuidedBook } from "../curriculum/scenarioGuidedBooks";
import { createLearnerProgress, type LearnerProgressDocument } from "../labbooks/learnerProgress";
import { hashLabBookDocument, type LabBookDocument } from "../labbooks/labBook";
import { createLabScriptEditorDocument, type LabScriptEditorDocument } from "../labscript/editorModel";
import { createMissionArtifactDocument, type MissionArtifactDocument } from "../missions/persistence/missionArtifactDocument";
import type { MissionExecutionResult } from "../missions/execution";
import {
  compileScenarioExecution,
  executeScenarioSynchronously,
} from "../orchestration/scenario/scenarioExecution";
import { renderEvidenceReportJson } from "../reports/exporters";
import {
  buildScenarioEvidenceReport,
  createDefaultScenarioReportLayout,
  createScenarioReportLayout,
  createScenarioReportRetainedSource,
  type ScenarioReportLayoutDocument,
} from "../reports/scenarioReportLayout";
import type { EvidenceReportDocument } from "../reports/reportDocument";
import { createCustomOrbitalTransferScenario } from "../scenarios/fixtures/authoredScenarios";
import type { ScenarioDocument } from "../scenarios/model/scenarioDocument";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  type ScenarioTemplateDocument,
} from "../scenarios/templates/scenarioTemplates";
import { unitContextHash } from "../units/canonical";
import { hashCanonical } from "../simulation/replay";
import { LabPackAdapterRegistry } from "./adapters";
import type { ScenarioFoundryRetainedDocument } from "../orchestration/scenario/scenarioFoundryDocuments";
import { scenarioAuthorityLabPackAdapter } from "./scenarioAuthorityAdapter";
import {
  createLearnerProgressLabPackAdapter,
  evidenceReportLabPackAdapter,
  immutableCatalogLabPackAdapter,
  labScriptLabPackAdapter,
  missionArtifactLabPackAdapter,
  scenarioLabPackAdapter,
  scenarioReportLayoutLabPackAdapter,
  scenarioTemplateLabPackAdapter,
  studyLabPackAdapter,
} from "./coreAdapters";
import { exportLabPack, type LabPackExportResult } from "./export";

export interface CompleteScenarioLabPack {
  readonly pack: LabPackExportResult;
  readonly registry: LabPackAdapterRegistry;
  readonly scenarioContentHash: string;
  readonly executionResultHash: string;
  readonly reportHash: string;
  readonly publicationHash: string;
  readonly learnerProgressId: string;
  readonly retainedBundle: RetainedScenarioLaboratoryBundle;
}

export function createCompleteScenarioALabPack(timestamp: string): CompleteScenarioLabPack {
  const scenario = createCustomOrbitalTransferScenario();
  const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === "template:raising-transfer");
  if (!template) throw new Error("The immutable raising-transfer template is unavailable.");
  return createCompleteScenarioLabPack(scenario, template, timestamp, "scenario-a-package");
}

export function createCompleteScenarioLabPack(
  scenario: ScenarioDocument,
  template: ScenarioTemplateDocument,
  timestamp: string,
  namespace = scenario.id.replace(/^scenario:/u, ""),
): CompleteScenarioLabPack {
  const executionAuthority = compileScenarioExecution(scenario, `execution:${namespace}`);
  const execution = executeScenarioSynchronously(executionAuthority, { now: () => timestamp });
  const executionArtifact = createMissionArtifactDocument({
    id: `artifact:execution:${namespace}`,
    kind: "execution-result",
    missionPlanId: scenario.missionPlan.id,
    createdAt: timestamp,
    payload: execution,
  });
  const study: StudyDefinition = {
    schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
    id: `study:${namespace}`,
    experimentId: scenario.id,
    title: "Scenario A departure impulse study",
    dimensions: [{
      id: "departure-impulse",
      parameter: "impulse-magnitude",
      targetBodyId: "spacecraft",
      directionDegrees: 90,
      minimum: 0.95,
      maximum: 1.05,
      sampleCount: 5,
    }],
    runDuration: 100,
    successMeasurement: "final-speed",
    stopCondition: { type: "none" },
    workerPoolSize: 2,
    timeoutMs: 10_000,
    maxRetries: 1,
    createdAt: timestamp,
  };
  const contextHash = unitContextHash(scenario.missionPlan.unitContext);
  const script = createLabScriptEditorDocument(`script:${namespace}`, [
    "labscript 1;",
    `units ${JSON.stringify({ action: "use", contextId: scenario.missionPlan.unitContext.id, contextHash })};`,
    `scenario ${JSON.stringify({ action: "create", id: scenario.id, contentHash: scenario.contentHash })};`,
    `study ${JSON.stringify({ id: study.id, family: "uncertainty", seed: 42, definition: { samples: 5 } })};`,
    "",
  ].join("\n"));
  const defaultLayout = createDefaultScenarioReportLayout();
  const layout = createScenarioReportLayout({
    schemaVersion: defaultLayout.schemaVersion,
    id: `report-layout:${namespace}`,
    title: `${scenario.title} retained laboratory layout`,
    version: 1,
    rows: [...defaultLayout.rows, {
      id: "row:execution",
      order: defaultLayout.rows.length,
      category: "execution",
      label: "Retained execution, replay, and result hashes",
      sourceId: "source:execution",
      expectedSourceKind: "execution",
      selector: "retained-payload",
      unitId: null,
      required: true,
    }],
  });
  const report = buildScenarioEvidenceReport(scenario, layout, {
    id: `report:${namespace}`,
    title: `${scenario.title} portable evidence report`,
    createdAt: timestamp,
    sources: [createScenarioReportRetainedSource({
      id: "source:execution",
      kind: "execution",
      documentId: execution.id,
      sourceHash: execution.resultHash,
      version: "scenario-execution/1",
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      missionPlanId: scenario.missionPlan.id,
      unitContextHash: scenario.missionPlan.unitContextHash,
      reliability: "exact-discrete-state",
      locator: { simulationTime: null, coreStep: execution.snapshot.step, executionId: execution.id, eventId: null, maneuverId: null, bodyIds: execution.snapshot.bodies.map((body) => body.id) },
      assumptions: scenario.assumptions,
      limitations: scenario.limitations,
      payload: { authorityHash: executionAuthority.authorityHash, resultHash: execution.resultHash, replayHash: execution.replayHash },
    })],
  });
  const reportHash = renderEvidenceReportJson(report).reportHash;
  const draft = createScenarioGuidedBook(scenario, timestamp, {
    execution: {
      reference: {
        id: "scenario-execution",
        kind: "scenario-execution",
        documentId: execution.id,
        hash: execution.resultHash,
        version: "scenario-execution/1",
      },
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      missionPlanId: scenario.missionPlan.id,
      executionAuthorityHash: executionAuthority.authorityHash,
      resultHash: execution.resultHash,
    },
    additionalReferences: [
      { id: "scenario-study", kind: "study", documentId: study.id, hash: hashCanonical({ version: "scenario-foundry.study-reference/1", study }), version: "study/1" },
      { id: "scenario-script", kind: "labscript", documentId: script.id, hash: hashCanonical({ version: "scenario-foundry.labscript-reference/1", script }), version: "labscript-editor/1" },
      { id: "scenario-report", kind: "evidence-report", documentId: report.id, hash: reportHash, version: "evidence-report/1" },
    ],
  });
  const publication = publishScenarioGuidedBook(draft, `published-book:${namespace}-v1`, timestamp);
  const progress = createLearnerProgress(publication.book, {
    id: `learner-progress:${namespace}`,
    learnerSessionId: `learner-session:${namespace}`,
    timestamp,
  });
  return createRetainedScenarioLabPack({
    scenario,
    template,
    executionArtifact,
    study,
    script,
    layout,
    report,
    publication,
    progress,
    timestamp,
    namespace,
  });
}

export interface RetainedScenarioLaboratoryBundle {
  readonly scenario: ScenarioDocument;
  readonly template: ScenarioTemplateDocument;
  readonly executionArtifact: MissionArtifactDocument;
  readonly additionalMissionArtifacts?: readonly MissionArtifactDocument[];
  readonly study?: StudyDefinition;
  readonly script: LabScriptEditorDocument;
  readonly scriptScenarioContentHash?: string;
  readonly layout: ScenarioReportLayoutDocument;
  readonly report: EvidenceReportDocument;
  readonly publication: PublishedScenarioGuidedBook;
  readonly progress: LearnerProgressDocument;
  readonly timestamp: string;
  readonly namespace: string;
  readonly retainedDocuments?: readonly ScenarioFoundryRetainedDocument[];
}

/** Packages already-retained authority. This function never executes, studies, renders, publishes, or regenerates evidence. */
export function createRetainedScenarioLabPack(bundle: RetainedScenarioLaboratoryBundle): CompleteScenarioLabPack {
  const { scenario, template, executionArtifact, additionalMissionArtifacts = [], study, script, scriptScenarioContentHash, layout, report, publication, progress, timestamp, namespace, retainedDocuments = [] } = bundle;
  const execution = executionArtifact.payload as MissionExecutionResult;
  const templateReference = scenario.templateRefs.find((reference) => reference.documentId === template.id);
  const scenarioReference = report.references.find((reference) => reference.kind === "scenario" && reference.documentId === scenario.id);
  const executionReference = report.references.find((reference) => reference.kind === "scenario-execution" && reference.documentId === execution.id);
  const bookScenario = publication.book.references.find((reference) => reference.kind === "scenario");
  const bookExecution = publication.book.references.find((reference) => reference.kind === "scenario-execution");
  if (!templateReference || templateReference.contentHash !== template.definitionHash ||
      executionArtifact.kind !== "execution-result" || executionArtifact.missionPlanId !== scenario.missionPlan.id ||
      execution.missionPlanId !== scenario.missionPlan.id || execution.resultHash !== executionArtifact.payloadHash ||
      (study !== undefined && study.experimentId !== scenario.id) ||
      additionalMissionArtifacts.some((artifact) => artifact.missionPlanId !== scenario.missionPlan.id || artifact.id === executionArtifact.id) ||
      !script.current.source.includes(scenario.id) ||
      (!script.current.source.includes(scenario.contentHash) && scriptScenarioContentHash !== scenario.contentHash) ||
      scenarioReference?.hash !== scenario.contentHash ||
      executionReference?.hash !== execution.resultHash || bookScenario?.hash !== scenario.contentHash ||
      bookExecution?.hash !== execution.resultHash || publication.book.id !== progress.bookId ||
      hashLabBookDocument(publication.book) !== progress.bookHash) {
    throw new Error("Retained Scenario laboratory contains stale, regenerated, forged, or incompatible authority.");
  }
  const reportHash = renderEvidenceReportJson(report).reportHash;
  const progressAdapter = createLearnerProgressLabPackAdapter(publication.book);
  const registry = createScenarioLabPackRegistry(publication.book);
  const pack = exportLabPack({
    id: `pack:complete-${namespace}`,
    title: `Complete ${scenario.title} laboratory`,
    packVersion: "1.0.0",
    createdAt: timestamp,
    minimumApplicationVersion: "4.0.0",
    documents: [
      { kind: "scenario", adapter: scenarioLabPackAdapter, document: scenario },
      { kind: "scenario-template", adapter: scenarioTemplateLabPackAdapter, document: template },
      ...retainedDocuments.map((document) => ({
        kind: "scenario-authority" as const,
        adapter: scenarioAuthorityLabPackAdapter,
        document,
      })),
      { kind: "report-layout", adapter: scenarioReportLayoutLabPackAdapter, document: layout },
      { kind: "mission-artifact", adapter: missionArtifactLabPackAdapter, document: executionArtifact },
      ...additionalMissionArtifacts.map((document) => ({ kind: "mission-artifact" as const, adapter: missionArtifactLabPackAdapter, document })),
      ...(study ? [{ kind: "study" as const, adapter: studyLabPackAdapter, document: study }] : []),
      { kind: "labscript", adapter: labScriptLabPackAdapter, document: script },
      { kind: "evidence-report", adapter: evidenceReportLabPackAdapter, document: report },
      { kind: "immutable-catalog", adapter: immutableCatalogLabPackAdapter, document: publication.book },
      { kind: "learner-progress", adapter: progressAdapter, document: progress },
    ],
  });
  return {
    pack,
    registry,
    scenarioContentHash: scenario.contentHash,
    executionResultHash: execution.resultHash,
    reportHash,
    publicationHash: publication.publishedHash,
    learnerProgressId: progress.id,
    retainedBundle: bundle,
  };
}

export function createScenarioLabPackRegistry(book: LabBookDocument): LabPackAdapterRegistry {
  const progressAdapter = createLearnerProgressLabPackAdapter(book);
  return new LabPackAdapterRegistry([
    scenarioLabPackAdapter,
    scenarioTemplateLabPackAdapter,
    scenarioAuthorityLabPackAdapter,
    scenarioReportLayoutLabPackAdapter,
    missionArtifactLabPackAdapter,
    studyLabPackAdapter,
    labScriptLabPackAdapter,
    evidenceReportLabPackAdapter,
    immutableCatalogLabPackAdapter,
    progressAdapter,
  ]);
}
