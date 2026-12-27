import { describe, expect, it } from "vitest";
import { searchQuickOpen } from "../commands";
import {
  EMPTY_RESOURCE_MEASUREMENTS,
  createSupportBundle,
  renderSupportBundleCsv,
  renderSupportBundleHtml,
  renderSupportBundleMarkdown,
  resourceDiagnostics,
  serializeSupportBundle,
  type ProductResourceMeasurements,
} from "../diagnostics";
import {
  LaunchActionRegistry,
  createDefaultLaunchActions,
  createOnboardingDocument,
  deriveLaunchpadModel,
  type LaunchpadAuthorityGuard,
  type LaunchpadDocumentProjection,
} from "../launchpad";
import {
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  createCompleteScenarioALabPack,
  stageLabPackImport,
} from "../labpacks";
import type { LibraryIndexDocument, LibraryIndexEntry } from "../library";
import { createProductContextDescriptor, resolveExactContextTarget } from "../navigation";
import {
  assessOfflineCapability,
  beginPwaCandidateInstall,
  beginPwaUpdateCheck,
  cacheNameForVersion,
  completePwaCandidateInstall,
  createPwaCachePolicy,
  createPwaUpdateState,
  derivePwaOperatorState,
  planPwaActivation,
  type OfflineCapabilityObservation,
} from "../pwa";
import {
  commitProductRestore,
  createProductBackup,
  serializeProductBackup,
  stageProductRestore,
  type ProductRestoreAdapter,
} from "../recovery";
import {
  buildScenarioEvidenceReport,
  createScenarioReportLayout,
  renderEvidenceReportCsv,
  renderEvidenceReportHtml,
  renderEvidenceReportJson,
  renderEvidenceReportMarkdown,
} from "../reports";
import { createCustomOrbitalTransferScenario } from "../scenarios";
import { hashCanonical } from "../simulation/replay";
import { createProductVersionAuthority } from "../versioning";
import { createWorkspaceLayout } from "../workspaces";

const NOW = "2026-08-27T18:00:00.000Z";
const GRAPH = "3.0.0-graph-aaaaaaaaaaaaaaaa";
const CANDIDATE_GRAPH = "3.0.0-graph-bbbbbbbbbbbbbbbb";
const BUDGET_MS = 10_000;
const encoder = new TextEncoder();

type CleanupEvidence = ProductResourceMeasurements;

interface MeasuredWorkload {
  readonly name: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly result: Readonly<Record<string, unknown>>;
  readonly durationMs: number;
  readonly budgetMs: number;
  readonly output: { readonly hash: string; readonly byteLength: number };
  readonly cleanup: CleanupEvidence;
}

function captureCleanupEvidence(): CleanupEvidence {
  const snapshot = resourceDiagnostics.snapshot();
  return {
    ...EMPTY_RESOURCE_MEASUREMENTS,
    workers: { value: snapshot.liveWorkers, status: "measured", source: "resourceDiagnostics.liveWorkers" },
    tasks: { value: snapshot.activeStudyTasks, status: "measured", source: "resourceDiagnostics.activeStudyTasks" },
    queues: { value: snapshot.queuedStudyTasks, status: "measured", source: "resourceDiagnostics.queuedStudyTasks" },
    requests: { value: snapshot.activeReplayRequests, status: "measured", source: "resourceDiagnostics.activeReplayRequests" },
    objectUrls: { value: snapshot.activeObjectUrls, status: "measured", source: "resourceDiagnostics.activeObjectUrls" },
    buffers: { value: snapshot.activeExportBuffers, status: "measured", source: "resourceDiagnostics.activeExportBuffers" },
  };
}

function assertCleanupEvidence(name: string, cleanup: CleanupEvidence): void {
  for (const category of ["workers", "tasks", "queues", "requests", "objectUrls", "buffers"] as const) {
    expect(cleanup[category].status).toBe("measured");
    expect(cleanup[category].value, `${name} retained ${category}`).toBe(0);
    expect(cleanup[category].source).toMatch(/^resourceDiagnostics\./u);
  }
  for (const category of ["timers", "subscriptions", "controllers", "burns"] as const) {
    expect(cleanup[category]).toEqual({ value: null, status: "unavailable", source: EMPTY_RESOURCE_MEASUREMENTS[category].source });
  }
}

function measure<T>(
  name: string,
  input: Readonly<Record<string, unknown>>,
  operation: () => { readonly value: T; readonly result: Readonly<Record<string, unknown>>; readonly cleanup?: CleanupEvidence },
): MeasuredWorkload {
  const startedAt = performance.now();
  const measured = operation();
  const durationMs = performance.now() - startedAt;
  return record(name, input, measured.value, measured.result, durationMs, measured.cleanup ?? captureCleanupEvidence());
}

async function measureAsync<T>(
  name: string,
  input: Readonly<Record<string, unknown>>,
  operation: () => Promise<{ readonly value: T; readonly result: Readonly<Record<string, unknown>>; readonly cleanup?: CleanupEvidence }>,
): Promise<MeasuredWorkload> {
  const startedAt = performance.now();
  const measured = await operation();
  const durationMs = performance.now() - startedAt;
  return record(name, input, measured.value, measured.result, durationMs, measured.cleanup ?? captureCleanupEvidence());
}

function record(
  name: string,
  input: Readonly<Record<string, unknown>>,
  value: unknown,
  result: Readonly<Record<string, unknown>>,
  durationMs: number,
  cleanup: CleanupEvidence,
): MeasuredWorkload {
  const outputText = JSON.stringify(value);
  const measured: MeasuredWorkload = {
    name,
    input,
    result,
    durationMs: Number(durationMs.toFixed(2)),
    budgetMs: BUDGET_MS,
    output: {
      hash: hashCanonical({ version: "physics-sandbox-os.productization-benchmark-output/1", name, value }),
      byteLength: encoder.encode(outputText).byteLength,
    },
    cleanup,
  };
  console.info("PRODUCTIZATION_WORKLOAD", JSON.stringify(measured));
  expect(durationMs, `${name} exceeded its ${BUDGET_MS} ms budget`).toBeLessThan(BUDGET_MS);
  assertCleanupEvidence(name, cleanup);
  return measured;
}

function launchGuard(profileId = "profile:benchmark"): LaunchpadAuthorityGuard {
  return {
    profileId,
    storageId: `storage:${profileId}`,
    repositoryId: `repository:${profileId}`,
    workspaceId: `workspace:${profileId}`,
    sessionGeneration: 1,
  };
}

function launchActions() {
  return createDefaultLaunchActions({
    template: { id: "template:hohmann", hash: "fnv1a32:11111111" },
    book: { id: "book:orbital-transfer", hash: "fnv1a32:22222222" },
    recent: { id: "scenario:00000", hash: "fnv1a32:00000000" },
    pinned: { id: "scenario:00001", hash: "fnv1a32:00000001" },
    recoverable: null,
    importAvailable: true,
    restore: { profileId: "profile:benchmark", capabilityHash: "fnv1a32:11111111", canCommit: true, unavailableReason: null },
  });
}

function launchDocuments(count: number): readonly LaunchpadDocumentProjection[] {
  return Array.from({ length: count }, (_, index) => ({
    documentKey: `scenario-foundry:scenario:benchmark-${String(index).padStart(5, "0")}`,
    title: `Benchmark transfer ${String(index).padStart(5, "0")}`,
    kind: "scenario",
    revision: 1,
    generation: 1,
    contentHash: `fnv1a32:${index.toString(16).padStart(8, "0")}`,
    availability: "active" as const,
    mutability: "mutable" as const,
    builtIn: false,
    userOwned: true,
    sourceLabel: "Scenario Foundry profile repository",
  }));
}

function libraryIndex(documents: readonly LaunchpadDocumentProjection[]): LibraryIndexDocument {
  const entries: LibraryIndexEntry[] = documents.map((document, index) => ({
    documentKey: document.documentKey,
    repositoryId: "scenario-foundry",
    documentKind: "scenario",
    documentId: `scenario:benchmark-${String(index).padStart(5, "0")}`,
    title: document.title,
    summary: `Bounded catalog entry ${index}`,
    createdAt: NOW,
    updatedAt: NOW,
    revision: document.revision,
    contentHash: document.contentHash,
    byteLength: 512,
    mutability: "mutable",
    availability: "active",
    facets: { bodies: ["Earth"], spacecraft: ["Benchmark craft"], objectives: ["transfer"], scripts: [], times: [] },
    tags: ["benchmark", index % 2 === 0 ? "even" : "odd"],
    collectionIds: [],
    pinned: index < 8,
    archived: false,
    recentRank: index < 128 ? index : null,
  }));
  return { schemaVersion: 1, id: "library-index:benchmark", generation: 1, sourceOrganizationRevision: 1, builtAt: NOW, entries, collections: [] };
}

function context(profileId: string, generation: number) {
  return createProductContextDescriptor({
    profileId,
    storageId: `storage:${profileId}`,
    repositoryId: `repository:${profileId}`,
    workspaceId: `workspace:${profileId}`,
    sessionGeneration: generation,
    workspaceKind: "scenario-foundry",
    documentKind: "scenario",
    documentId: "scenario:benchmark",
    documentRevision: 3,
    documentGeneration: 5,
    contentHash: "fnv1a32:12345678",
    scientificHash: "fnv1a32:23456789",
    artifactHash: null,
    mode: "editable",
    availability: "active",
    mutability: "mutable",
    builtIn: false,
    authorityRole: "active-profile",
    title: "Benchmark scenario",
    summary: "Exact profile and workspace context",
    sourceLabel: "Scenario Foundry profile repository",
    lineage: ["scenario:source"],
  });
}

function restoreAdapter(repositoryId: string, generation: number): ProductRestoreAdapter & { reset(): void } {
  let current: { generation: number; serializedDocument: string | null } = { generation, serializedDocument: null };
  return {
    repositoryId,
    validate: (text) => { JSON.parse(text); },
    snapshot: async () => ({ ...current }),
    commit: async (_profileId, serializedDocument, expectedGeneration) => {
      if (current.generation !== expectedGeneration) throw new Error("stale benchmark generation");
      current = { generation: generation + 1, serializedDocument };
    },
    rollback: async (_profileId, snapshot) => { current = { ...snapshot }; },
    reset: () => { current = { generation, serializedDocument: null }; },
  };
}

describe("4.1 productization performance and cleanup", () => {
  it("measures retained resources and never substitutes zero for unavailable categories", () => {
    resourceDiagnostics.reset();
    assertCleanupEvidence("initial", captureCleanupEvidence());
    resourceDiagnostics.workerStarted("replay");
    try {
      expect(captureCleanupEvidence().workers.value).toBe(1);
      expect(() => assertCleanupEvidence("probe", captureCleanupEvidence())).toThrow(/retained workers/u);
    } finally {
      resourceDiagnostics.workerStopped("replay");
    }
    assertCleanupEvidence("released", captureCleanupEvidence());
  });

  it("measures startup, interactions, bounded authority, persistence, offline, and long-session workloads", async () => {
    resourceDiagnostics.reset();
    const documents = launchDocuments(10_000);
    const index = libraryIndex(documents);
    const actions = launchActions();
    const guard = launchGuard();
    const onboarding = createOnboardingDocument(guard.profileId, NOW);
    const records: MeasuredWorkload[] = [];

    records.push(measure("startup_projection", { documents: 0, actions: actions.length, profileId: guard.profileId }, () => {
      const model = deriveLaunchpadModel({
        guard,
        documents: [],
        recentShortcuts: [],
        pinnedShortcuts: [],
        onboarding,
        actions,
        operator: { installState: "not-installable", activeGraph: null, waitingGraph: null, offlineState: "unavailable", storageMode: "durable", recoveryRequired: false },
      });
      return { value: model, result: { mode: model.mode, actionCount: model.actions.length } };
    }));

    records.push(await measureAsync("first_allowlisted_interaction", { commandId: actions[0].commandId, sessionGeneration: guard.sessionGeneration }, async () => {
      const registry = new LaunchActionRegistry(actions, {
        "launchpad.new-scenario": async () => ({ status: "completed", announcement: "Scenario command accepted." }),
      }, () => guard);
      const value = await registry.execute(actions[0], guard);
      return { value, result: { status: value.status, guardRetained: true } };
    }));

    records.push(await measureAsync("lazy_route_module_load", { runtime: "vitest-jsdom", routes: ["launchpad", "recovery-diagnostics"] }, async () => {
      const [launchpadModule, diagnosticsModule] = await Promise.all([
        import("../components/LaunchpadPage"),
        import("../components/ProductDiagnosticsSection"),
      ]);
      const value = { launchpad: typeof launchpadModule.LaunchpadPage, diagnostics: typeof diagnosticsModule.ProductDiagnosticsSection };
      return { value, result: { modules: 2, callableComponents: Object.values(value).filter((item) => item === "function").length } };
    }));

    records.push(measure("workspace_profile_switch", { profiles: 2, exactCandidates: 2, iterations: 1_000 }, () => {
      const profiles = [context("profile:a", 1), context("profile:b", 2)];
      let resolved = profiles[0];
      for (let iteration = 0; iteration < 1_000; iteration += 1) {
        const expected = profiles[iteration % profiles.length];
        resolved = resolveExactContextTarget(expected, profiles) ?? resolved;
      }
      return { value: resolved, result: { profileId: resolved.profileId, contextHash: resolved.contextHash } };
    }));

    records.push(measure("launchpad_derivation_10000", { documents: documents.length, recentShortcuts: 128, pinnedShortcuts: 128 }, () => {
      const recentShortcuts = documents.slice(0, 128).map((document) => ({ documentKey: document.documentKey, expectedContentHash: document.contentHash }));
      const pinnedShortcuts = documents.slice(128, 256).map((document) => ({ documentKey: document.documentKey, expectedContentHash: document.contentHash }));
      const model = deriveLaunchpadModel({
        guard, documents, recentShortcuts, pinnedShortcuts, onboarding, actions,
        operator: { installState: "installed", activeGraph: GRAPH, waitingGraph: null, offlineState: "ready", storageMode: "durable", recoveryRequired: false },
      });
      return { value: model, result: { mode: model.mode, recents: model.recents.length, pins: model.pins.length, modelHash: model.modelHash } };
    }));

    records.push(measure("quick_open_10000", { entries: index.entries.length, query: "transfer 099", limit: 64 }, () => {
      const matches = searchQuickOpen(createWorkspaceLayout("workspace-layout:benchmark", NOW), index, "transfer 099", 64);
      return { value: matches, result: { matches: matches.length, firstId: matches[0]?.id ?? null } };
    }));

    const scenario = createCustomOrbitalTransferScenario();
    records.push(measure("report_rendering", { rows: 4, formats: 4, scenarioHash: scenario.contentHash }, () => {
      const layout = createScenarioReportLayout({
        schemaVersion: 1,
        id: "report-layout:productization-benchmark",
        title: "Productization benchmark report",
        version: 1,
        rows: Array.from({ length: 4 }, (_, index) => ({
          id: `row:benchmark-${index}`,
          order: index,
          category: index === 3 ? "chart" as const : "state" as const,
          label: `Benchmark row ${index}`,
          sourceId: "source:scenario",
          expectedSourceKind: "scenario" as const,
          selector: (["scientific-definition", "assumptions", "limitations", "body-mass-series"] as const)[index],
          unitId: null,
          required: true,
        })),
      });
      const report = buildScenarioEvidenceReport(scenario, layout, {
        id: "report:productization-benchmark",
        title: "Productization benchmark evidence",
        createdAt: NOW,
        expectedScenarioContentHash: scenario.contentHash,
      });
      const outputs = [renderEvidenceReportJson(report), renderEvidenceReportMarkdown(report), renderEvidenceReportHtml(report), renderEvidenceReportCsv(report)];
      return { value: outputs.map((output) => output.content), result: { formats: outputs.length, evidenceItems: report.evidence.length, reportHash: outputs[0].reportHash } };
    }));

    records.push(await measureAsync("package_import_export", { packageFamily: "complete-scenario-a", applicationVersion: "4.0.0" }, async () => {
      const complete = createCompleteScenarioALabPack(NOW);
      const target = new MemoryLabPackImportTarget();
      const staged = await stageLabPackImport(complete.pack.text, complete.registry, target, { applicationVersion: "4.0.0" });
      await commitStagedLabPackImport(staged, target, { sourceText: complete.pack.text, registry: complete.registry, applicationVersion: "4.0.0" });
      const inventory = await target.readInventory();
      return { value: inventory, result: { records: inventory.documents.length, packHash: complete.pack.container.manifest.packHash, sourceBytes: encoder.encode(complete.pack.text).byteLength } };
    }));

    records.push(await measureAsync("backup_restore", { repositories: 4, recordsPerRepository: 250, targetProfileId: "profile:restore-target" }, async () => {
      const sources = Array.from({ length: 4 }, (_, repositoryIndex) => ({
        repositoryId: `repository:benchmark-${repositoryIndex}`,
        family: `benchmark-family-${repositoryIndex}`,
        schemaVersion: 1,
        generation: 7,
        recordCount: 250,
        serializedDocument: JSON.stringify({ records: Array.from({ length: 250 }, (_, recordIndex) => ({ id: recordIndex, value: `record-${repositoryIndex}-${recordIndex}` })) }),
      }));
      const backup = createProductBackup({ id: "backup:productization-benchmark", profileId: "profile:source", createdAt: NOW, repositories: sources });
      const adapters = sources.map((source) => restoreAdapter(source.repositoryId, 3));
      const staged = await stageProductRestore({
        sourceText: serializeProductBackup(backup),
        targetProfileId: "profile:restore-target",
        targets: adapters.map((adapter) => ({ repositoryId: adapter.repositoryId, generation: 3, contentHash: null })),
        adapters,
      });
      const committed = await commitProductRestore(staged, adapters);
      adapters.forEach((adapter) => adapter.reset());
      return { value: { backup, staged, committed }, result: { backupHash: backup.backupHash, planHash: staged.planHash, committed: committed.ok ? committed.committedRepositoryIds.length : 0 } };
    }));

    records.push(measure("support_export", { formats: 4, errors: 32, fields: "allowlisted-only" }, () => {
      const bundle = createSupportBundle({
        generatedAt: NOW,
        versionAuthority: createProductVersionAuthority(GRAPH),
        activeGraph: GRAPH,
        waitingGraph: CANDIDATE_GRAPH,
        userAgent: "Mozilla/5.0 (Windows NT 10.0) AppleWebKit Chrome/151.0.0.0 Edg/151.0.0.0",
        storage: { mode: "durable", repositoryCount: 4, recordCount: 1_000, byteCount: 65_536, recoveryRecordCount: 0 },
        resources: EMPTY_RESOURCE_MEASUREMENTS,
        compatibilityCategories: ["schema-compatible"],
        errors: Array.from({ length: 32 }, (_, index) => ({ category: "storage", code: `bounded-${index}`, occurredAt: NOW })),
      });
      const outputs = [serializeSupportBundle(bundle), renderSupportBundleMarkdown(bundle), renderSupportBundleHtml(bundle), renderSupportBundleCsv(bundle)];
      return { value: outputs, result: { formats: outputs.length, fields: bundle.fieldInventory.length, bundleHash: bundle.bundleHash } };
    }));

    records.push(measure("update_state_evaluation", { activeGraph: GRAPH, candidateGraph: CANDIDATE_GRAPH, dirtyWorkspaces: 0 }, () => {
      let update = createPwaUpdateState({ id: "pwa-update:benchmark", currentAssetVersion: GRAPH, currentCacheName: cacheNameForVersion(GRAPH), activeDocumentSchemaVersion: 4, now: NOW });
      update = beginPwaUpdateCheck(update, NOW);
      update = beginPwaCandidateInstall(update, { assetVersion: CANDIDATE_GRAPH, cacheName: cacheNameForVersion(CANDIDATE_GRAPH), minimumDocumentSchemaVersion: 1, maximumDocumentSchemaVersion: 5 }, NOW);
      update = completePwaCandidateInstall(update, NOW);
      const activation = planPwaActivation(update, [], NOW);
      const observation: OfflineCapabilityObservation = {
        schemaVersion: 3,
        serviceWorkerControlled: true,
        activeCacheName: cacheNameForVersion(GRAPH),
        cachedAssetPaths: ["/", "/assets/app.js"],
        requiredRuntimeAssetPaths: ["/assets/app.js"],
        runtimeAssetsComplete: true,
        indexedDbStorageAvailable: true,
        indexedDbStorageProbe: "passed",
        localProfileStorageAvailable: true,
        localProfileStorageProbe: "passed",
        volatileSessionAvailable: true,
        observedAt: NOW,
      };
      const operator = derivePwaOperatorState({
        installability: { status: "installed", promptRetained: false, sequence: 0 },
        runtime: { status: "registered", controlled: true, controllerAssetVersion: GRAPH, activationCommitSequence: 1, runtimeRefreshSequence: 1, updateWaiting: true, waitingAssetVersion: CANDIDATE_GRAPH, error: null },
        update: activation.state,
        observation,
        offlineStatus: { state: "ready", shellAvailable: true, durableDocumentsAvailable: true, missingAssetPaths: [], reasons: [] },
        activeLedgerGraph: GRAPH,
        online: true,
      });
      return { value: { activation, operator }, result: { activation: activation.status, operatorPhase: operator.phase, recoveryRequired: operator.recoveryRequired } };
    }));

    records.push(measure("offline_reopen", { cachedAssets: 2, durableStores: 2, network: "offline" }, () => {
      const policy = createPwaCachePolicy(GRAPH, [
        { path: "/", kind: "shell", revision: "index-a" },
        { path: "/assets/app.js", kind: "script", revision: "app-a" },
      ]);
      const observation: OfflineCapabilityObservation = {
        schemaVersion: 3,
        serviceWorkerControlled: true,
        activeCacheName: policy.cacheName,
        cachedAssetPaths: policy.assets.map((asset) => asset.path),
        requiredRuntimeAssetPaths: ["/assets/app.js"],
        runtimeAssetsComplete: true,
        indexedDbStorageAvailable: true,
        indexedDbStorageProbe: "passed",
        localProfileStorageAvailable: true,
        localProfileStorageProbe: "passed",
        volatileSessionAvailable: true,
        observedAt: NOW,
      };
      const status = assessOfflineCapability(policy, observation);
      return { value: status, result: { state: status.state, shellAvailable: status.shellAvailable, durableDocumentsAvailable: status.durableDocumentsAvailable } };
    }));

    records.push(measure("long_session_cleanup", { iterations: 1_000, profiles: 2, transientModelsPerIteration: 1 }, () => {
      let lastHash = "";
      for (let iteration = 0; iteration < 1_000; iteration += 1) {
        const activeGuard = launchGuard(iteration % 2 === 0 ? "profile:a" : "profile:b");
        const model = deriveLaunchpadModel({
          guard: activeGuard,
          documents: documents.slice(iteration % 64, (iteration % 64) + 8),
          recentShortcuts: [],
          pinnedShortcuts: [],
          onboarding: createOnboardingDocument(activeGuard.profileId, NOW),
          actions,
          operator: { installState: "installed", activeGraph: GRAPH, waitingGraph: null, offlineState: "ready", storageMode: "durable", recoveryRequired: false },
        });
        lastHash = model.modelHash;
      }
      const snapshot = resourceDiagnostics.snapshot();
      const cleanup = captureCleanupEvidence();
      return { value: { lastHash, snapshot }, result: { iterations: 1_000, lastHash }, cleanup };
    }));

    expect(records).toHaveLength(13);
    expect(records.every((entry) => entry.output.byteLength > 0 && entry.output.hash.startsWith("fnv1a32:"))).toBe(true);
    expect(records.find((entry) => entry.name === "quick_open_10000")?.result.matches).toBeTruthy();
    expect(records.find((entry) => entry.name === "backup_restore")?.result.committed).toBe(4);
    expect(records.find((entry) => entry.name === "offline_reopen")?.result.state).toBe("ready");
    console.info("PRODUCTIZATION_BENCHMARK", JSON.stringify({ schemaVersion: 2, records, cleanup: captureCleanupEvidence() }));
  }, 60_000);
});
