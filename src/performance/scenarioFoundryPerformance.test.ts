import { describe, expect, it } from "vitest";
import { resourceDiagnostics } from "../diagnostics/resourceDiagnostics";
import { EMPTY_RESOURCE_MEASUREMENTS } from "../diagnostics/supportBundle";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  cloneScenarioAsMutable,
  commitScenarioAuthoringCommand,
  createBoundedEscapeCaptureScenario,
  createCustomOrbitalTransferScenario,
  createScenarioAuthoringHistory,
  createScenarioRepository,
  instantiateScenarioTemplate,
  serializeScenarioDocument,
  validateScenarioDocument,
} from "../scenarios";
import {
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  createCompleteScenarioALabPack,
  stageLabPackImport,
} from "../labpacks";
import {
  rebuildScenarioCatalog,
  scenarioCatalogEntryFromTemplate,
  searchScenarioCatalog,
} from "../catalog";
import {
  createScenarioGuidedBook,
  publishScenarioGuidedBook,
} from "../curriculum";
import { validateLabBookDocument } from "../labbooks";
import {
  buildScenarioEvidenceReport,
  createScenarioReportLayout,
  renderEvidenceReportCsv,
  renderEvidenceReportHtml,
  renderEvidenceReportJson,
  renderEvidenceReportMarkdown,
} from "../reports";

describe("Scenario Foundry performance", () => {
  it("keeps representative validation, serialization, authoring, templates, and catalog derivation bounded", async () => {
    const scenarioA = createCustomOrbitalTransferScenario();
    const scenarioB = createBoundedEscapeCaptureScenario();
    const validationStart = performance.now();
    let serializedBytes = 0;
    for (let index = 0; index < 200; index += 1) {
      const scenario = index % 2 === 0 ? scenarioA : scenarioB;
      expect(validateScenarioDocument(scenario).ok).toBe(true);
      serializedBytes += new TextEncoder().encode(serializeScenarioDocument(scenario)).byteLength;
    }
    const validationMs = performance.now() - validationStart;

    let history = createScenarioAuthoringHistory(scenarioA);
    const authoringStart = performance.now();
    for (let index = 0; index < 64; index += 1) {
      history = commitScenarioAuthoringCommand(history, {
        schemaVersion: 1,
        type: "update-metadata",
        title: `Scenario A revision ${index}`,
        summary: scenarioA.summary,
        tags: scenarioA.tags,
        assumptions: scenarioA.assumptions,
        limitations: scenarioA.limitations,
      }, "2026-08-24T18:10:00.000Z");
    }
    const authoringMs = performance.now() - authoringStart;

    const template = BUILT_IN_SCENARIO_TEMPLATES[1];
    const templateStart = performance.now();
    let lastTemplateHash = "";
    for (let index = 0; index < 1_000; index += 1) {
      lastTemplateHash = instantiateScenarioTemplate(
        template,
        { "maximum-duration": 10_000 + index },
        ["two-body-helper", "local-orbital-frame"],
        2,
      ).instantiationHash;
    }
    const templateMs = performance.now() - templateStart;

    const repository = createScenarioRepository();
    const catalogStart = performance.now();
    for (let index = 0; index < 32; index += 1) {
      const clone = cloneScenarioAsMutable(
        index % 2 === 0 ? scenarioA : scenarioB,
        `scenario:benchmark-${index}`,
        `Benchmark scenario ${index}`,
        "2026-08-24T18:10:00.000Z",
      );
      await repository.save(clone, null, null);
    }
    const descriptors = await repository.descriptors();
    const catalogMs = performance.now() - catalogStart;

    const packagingStart = performance.now();
    const complete = createCompleteScenarioALabPack("2026-08-24T18:10:00.000Z");
    const target = new MemoryLabPackImportTarget();
    const staged = await stageLabPackImport(complete.pack.text, complete.registry, target, {
      applicationVersion: "4.0.0",
    });
    await commitStagedLabPackImport(staged, target, {
      sourceText: complete.pack.text,
      registry: complete.registry,
      applicationVersion: "4.0.0",
    });
    const packagedInventory = await target.readInventory();
    const packagingMs = performance.now() - packagingStart;

    const largeCatalogStart = performance.now();
    const templateEntry = scenarioCatalogEntryFromTemplate(BUILT_IN_SCENARIO_TEMPLATES[0]);
    const largeCatalog = rebuildScenarioCatalog({
      id: "catalog:benchmark-maximum",
      sourceGeneration: 1,
      rebuiltAt: "2026-08-24T18:10:00.000Z",
      candidates: Array.from({ length: 10_000 }, (_, index) => ({
        ...templateEntry,
        key: `scenario-template-repository:benchmark:template-${index}`,
        repositoryId: "scenario-template-repository:benchmark",
        documentId: `template:benchmark-${index}`,
        title: `Benchmark template ${String(index).padStart(5, "0")}`,
      })),
    }).catalog;
    const largeCatalogMatches = searchScenarioCatalog(largeCatalog, { query: "template 099" });
    const largeCatalogMs = performance.now() - largeCatalogStart;

    const curriculumStart = performance.now();
    const bookBase = createScenarioGuidedBook(scenarioA, "2026-08-24T18:10:00.000Z");
    const maximumBook = validateLabBookDocument({
      ...bookBase,
      steps: Array.from({ length: 128 }, (_, index) => ({
        ...bookBase.steps[index % bookBase.steps.length],
        id: `step:benchmark-${index}`,
        order: index,
      })),
    });
    if (!maximumBook.ok) throw new Error(maximumBook.error);
    const maximumPublication = publishScenarioGuidedBook(
      maximumBook.value,
      "published-book:benchmark-maximum",
      "2026-08-24T18:10:00.000Z",
    );
    const curriculumMs = performance.now() - curriculumStart;

    const reportStart = performance.now();
    const maximumLayout = createScenarioReportLayout({
      schemaVersion: 1,
      id: "report-layout:benchmark-maximum",
      title: "Maximum bounded Scenario report layout",
      version: 1,
      rows: Array.from({ length: 64 }, (_, index) => ({
        id: `row:benchmark-${index}`,
        order: index,
        category: index % 4 === 3 ? "chart" as const : "state" as const,
        label: `Benchmark row ${index}`,
        sourceId: "source:scenario",
        expectedSourceKind: "scenario" as const,
        selector: (["scientific-definition", "assumptions", "limitations", "body-mass-series"] as const)[index % 4],
        unitId: null,
        required: true,
      })),
    });
    const maximumReport = buildScenarioEvidenceReport(scenarioA, maximumLayout, {
      id: "report:benchmark-maximum",
      title: "Maximum bounded Scenario evidence report",
      createdAt: "2026-08-24T18:10:00.000Z",
      expectedScenarioContentHash: scenarioA.contentHash,
    });
    const reportOutputs = [
      renderEvidenceReportJson(maximumReport),
      renderEvidenceReportMarkdown(maximumReport),
      renderEvidenceReportHtml(maximumReport),
      renderEvidenceReportCsv(maximumReport),
    ];
    const reportMs = performance.now() - reportStart;

    const retainedResources = resourceDiagnostics.snapshot();
    const evidence = {
      schemaVersion: 2,
      scenarioA: { id: scenarioA.id, contentHash: scenarioA.contentHash, scientificDefinitionHash: scenarioA.scientificDefinitionHash },
      scenarioB: { id: scenarioB.id, contentHash: scenarioB.contentHash, scientificDefinitionHash: scenarioB.scientificDefinitionHash },
      validation: { iterations: 200, serializedBytes, durationMs: Number(validationMs.toFixed(2)), budgetMs: 10_000 },
      authoring: { committedRevisions: history.present.revision, retainedHistory: history.past.length, durationMs: Number(authoringMs.toFixed(2)), budgetMs: 10_000 },
      templates: { instantiations: 1_000, lastTemplateHash, durationMs: Number(templateMs.toFixed(2)), budgetMs: 10_000 },
      catalog: { documents: descriptors.length, durationMs: Number(catalogMs.toFixed(2)), budgetMs: 10_000 },
      packaging: {
        documents: packagedInventory.documents.length,
        serializedBytes: new TextEncoder().encode(complete.pack.text).byteLength,
        packHash: complete.pack.container.manifest.packHash,
        durationMs: Number(packagingMs.toFixed(2)),
        budgetMs: 10_000,
      },
      largeCatalog: {
        documents: largeCatalog.entries.length,
        matches: largeCatalogMatches.length,
        catalogHash: largeCatalog.catalogHash,
        durationMs: Number(largeCatalogMs.toFixed(2)),
        budgetMs: 10_000,
      },
      curriculum: {
        steps: maximumPublication.book.steps.length,
        publicationHash: maximumPublication.publishedHash,
        durationMs: Number(curriculumMs.toFixed(2)),
        budgetMs: 10_000,
      },
      report: {
        layoutRows: maximumLayout.rows.length,
        evidenceItems: maximumReport.evidence.length,
        outputBytes: reportOutputs.reduce((total, output) => total + new TextEncoder().encode(output.content).byteLength, 0),
        reportHash: reportOutputs[0].reportHash,
        durationMs: Number(reportMs.toFixed(2)),
        budgetMs: 10_000,
      },
      resources: {
        ...EMPTY_RESOURCE_MEASUREMENTS,
        workers: { value: retainedResources.liveWorkers, status: "measured", source: "resourceDiagnostics.liveWorkers" },
        tasks: { value: retainedResources.activeStudyTasks, status: "measured", source: "resourceDiagnostics.activeStudyTasks" },
        queues: { value: retainedResources.queuedStudyTasks, status: "measured", source: "resourceDiagnostics.queuedStudyTasks" },
        requests: { value: retainedResources.activeReplayRequests, status: "measured", source: "resourceDiagnostics.activeReplayRequests" },
        objectUrls: { value: retainedResources.activeObjectUrls, status: "measured", source: "resourceDiagnostics.activeObjectUrls" },
        buffers: { value: retainedResources.activeExportBuffers, status: "measured", source: "resourceDiagnostics.activeExportBuffers" },
      },
    };
    console.info("SCENARIO_FOUNDRY_BENCHMARK", JSON.stringify(evidence));
    for (const category of ["workers", "tasks", "queues", "requests", "objectUrls", "buffers"] as const) {
      expect(evidence.resources[category]).toMatchObject({ value: 0, status: "measured" });
      expect(evidence.resources[category].source).toMatch(/^resourceDiagnostics\./u);
    }
    for (const category of ["timers", "subscriptions", "controllers", "burns"] as const) {
      expect(evidence.resources[category]).toEqual({
        value: null,
        status: "unavailable",
        source: EMPTY_RESOURCE_MEASUREMENTS[category].source,
      });
    }
    expect(validationMs).toBeLessThan(10_000);
    expect(authoringMs).toBeLessThan(10_000);
    expect(templateMs).toBeLessThan(10_000);
    expect(catalogMs).toBeLessThan(10_000);
    expect(packagingMs).toBeLessThan(10_000);
    expect(largeCatalogMs).toBeLessThan(10_000);
    expect(curriculumMs).toBeLessThan(10_000);
    expect(reportMs).toBeLessThan(10_000);
    expect(history.past).toHaveLength(64);
    expect(descriptors).toHaveLength(32);
    expect(packagedInventory.documents).toHaveLength(9);
    expect(largeCatalog.entries).toHaveLength(10_000);
    expect(largeCatalogMatches.length).toBeGreaterThan(0);
    expect(maximumPublication.book.steps).toHaveLength(128);
    expect(maximumReport.evidence).toHaveLength(64);
    expect(new Set(reportOutputs.map((output) => output.reportHash))).toHaveLength(1);
  }, 15_000);
});
