import { describe, expect, it } from "vitest";
import {
  STUDY_DEFINITION_SCHEMA_VERSION,
  type StudyDefinition,
} from "../comparisons/sweeps/model/studyDefinition";
import {
  EXTENSION_API_VERSION,
  EXTENSION_DOCUMENT_SCHEMA_VERSION,
  MAX_EXTENSION_REGISTRY_ENTRIES,
  createExtensionRegistry,
  extensionDefinitionHash,
  validateExtensionRegistry,
  type ExtensionDocument,
} from "../extensions";
import {
  LABSCRIPT_MAX_STATEMENTS,
  analyzeLabScript,
  createDeclarativeLabScriptAdapters,
  createLabScriptEditorDocument,
  dryRunLabScript,
  executeLabScriptTransaction,
  parseLabScript,
  type LabScriptAnalysisContext,
} from "../labscript";
import {
  MAX_LAB_BOOK_STEPS,
  parseLabBookDocumentText,
  serializeLabBookDocument,
  type LabBookDocument,
} from "../labbooks";
import {
  LabPackAdapterRegistry,
  MAX_LAB_PACK_DOCUMENTS,
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  exportLabPack,
  labScriptLabPackAdapter,
  parseLabPackText,
  stageLabPackImport,
  storyLabPackAdapter,
  studyLabPackAdapter,
  type LabPackExportDocument,
} from "../labpacks";
import {
  MAX_LIBRARY_ITEMS,
  MAX_LIBRARY_SEARCH_RESULTS,
  createLibraryOrganization,
  rebuildLibraryIndex,
  searchLibraryIndex,
  type AuthoritativeLibraryDescriptor,
} from "../library";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  executeMissionSynchronously,
  hashMissionSchedule,
  type MissionExecutionInput,
} from "../missions/execution";
import type { MissionOptimizationResult } from "../missions/optimization";
import type { MissionUncertaintyResult } from "../missions/uncertainty";
import {
  planEarthTransferMission,
  runEarthTransferOptimization,
  runEarthTransferUncertainty,
} from "../missions/ui";
import {
  MAX_OFFLINE_ASSET_OBSERVATIONS,
  MAX_PWA_CACHE_ASSETS,
  assessOfflineCapability,
  createPwaCachePolicy,
  type OfflineCapabilityObservation,
  type PwaCacheAsset,
} from "../pwa";
import {
  MAX_EVIDENCE_REPORT_ITEMS,
  buildEvidenceReport,
  renderEvidenceReportJson,
  type EvidenceExtractionAdapter,
  type EvidenceReportItem,
} from "../reports";
import {
  STORY_DOCUMENT_SCHEMA_VERSION,
  type StoryDocument,
} from "../rendering/camera/cameraStory";
import {
  ACTIVE_FINITE_BURN_SCHEMA_VERSION,
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulationMicrosteps,
  applySimulationCommand,
  createSimulationSnapshot,
  readTrailChronologically,
  type RecordedSimulationCommand,
  type SimulationDefinition,
} from "../simulation/core";
import { hashCanonical, replaySimulation } from "../simulation/replay";
import {
  ASTRONOMICAL_DISPLAY_PROFILE,
  DIMENSIONS,
  SI_UNIT_CONTEXT,
  formatSimulationScalar,
  unitContextHash,
  type DimensionId,
  type UnitContext,
} from "../units";
import {
  MAX_OPEN_WORKSPACE_TABS,
  createWorkspaceLayout,
  openWorkspaceTab,
  serializeWorkspaceLayout,
} from "../workspaces";

const NOW = "2026-08-16T00:00:00.000Z";
const ENCODER = new TextEncoder();

/** Absolute, host-independent 3.0 wall-clock ceilings; none is calibrated to the current machine. */
const BUDGET = Object.freeze({
  units: 5_000,
  mission100: 15_000,
  burn: 10_000,
  replay: 15_000,
  study: 10_000,
  workspaces: 5_000,
  libraryRebuild: 15_000,
  librarySearch: 10_000,
  labscript: 10_000,
  extensions: 10_000,
  pack: 15_000,
  labbook: 5_000,
  report: 15_000,
  offline: 5_000,
});

const UNIT_ROWS = 10_000;
const BODY_COUNT = 100;
const BURN_STEPS = 5_000;
const REPLAY_STEPS = 10_000;
const POOLS = [1, 2, 4, 16] as const;

interface Timed<T> { readonly value: T; readonly durationMs: number; readonly budgetMs: number }
interface Evidence {
  readonly inputs: number;
  readonly inputBytes: number;
  readonly workers: number;
  readonly retained: number;
  readonly retainedBytes: number;
  readonly outputs: number;
  readonly outputBytes: number;
  readonly cleanup: string;
}

function timed<T>(label: string, budgetMs: number, run: () => T): Timed<T> {
  const start = performance.now();
  const value = run();
  const durationMs = performance.now() - start;
  expect(durationMs, `${label} exceeded its fixed 3.0 budget`).toBeLessThan(budgetMs);
  return { value, durationMs, budgetMs };
}

async function timedAsync<T>(label: string, budgetMs: number, run: () => Promise<T>): Promise<Timed<T>> {
  const start = performance.now();
  const value = await run();
  const durationMs = performance.now() - start;
  expect(durationMs, `${label} exceeded its fixed 3.0 budget`).toBeLessThan(budgetMs);
  return { value, durationMs, budgetMs };
}

function emit<T>(label: string, result: Timed<T>, evidence: Evidence): void {
  console.info(
    `[mission-control-benchmark] name=${label}` +
    ` input_count=${evidence.inputs} input_bytes=${evidence.inputBytes}` +
    ` duration_ms=${result.durationMs.toFixed(2)} budget_ms=${result.budgetMs}` +
    ` worker_count=${evidence.workers}` +
    ` retained_count=${evidence.retained} retained_bytes=${evidence.retainedBytes}` +
    ` output_count=${evidence.outputs} output_bytes=${evidence.outputBytes}` +
    ` cleanup=${evidence.cleanup}`,
  );
}

function bytes(value: unknown): number { return ENCODER.encode(JSON.stringify(value)).byteLength; }
function textBytes(value: string): number { return ENCODER.encode(value).byteLength; }
function timeout(...budgets: readonly number[]): number {
  // Derived harness ceiling: twice the sum of the individually asserted operation budgets.
  return budgets.reduce((sum, budget) => sum + budget, 0) * 2;
}

describe("Mission Control 3.0 core performance and retention", () => {
  it("converts and formats a 10,000-row unit table", () => {
    const context: UnitContext = {
      ...SI_UNIT_CONTEXT,
      id: "benchmark.astronomical-context",
      display: ASTRONOMICAL_DISPLAY_PROFILE,
    };
    const dimensions = Object.keys(context.display.units) as DimensionId[];
    const result = timed("unit_conversion_format_10000", BUDGET.units, () =>
      Array.from({ length: UNIT_ROWS }, (_, index) => {
        const formatted = formatSimulationScalar((index + 1) / 3, dimensions[index % dimensions.length], context);
        if (!formatted.ok) throw new Error(formatted.error);
        return formatted.text;
      }));
    expect(result.value).toHaveLength(UNIT_ROWS);
    expect(result.value.every(Boolean)).toBe(true);
    emit("unit_conversion_format_10000", result, {
      inputs: UNIT_ROWS,
      inputBytes: bytes({ rows: UNIT_ROWS, dimensions }),
      workers: 0,
      retained: result.value.length,
      retainedBytes: bytes(result.value),
      outputs: result.value.length,
      outputBytes: bytes(result.value),
      cleanup: "pure-sync-no-resources",
    });
  }, timeout(BUDGET.units));

  it("advances a scheduled 100-body mission", () => {
    const input = scheduledMission();
    const result = timed("scheduled_mission_100_bodies", BUDGET.mission100, () =>
      executeMissionSynchronously(input, { now: () => NOW }));
    expect(result.value).toMatchObject({ status: "completed", snapshot: { step: 100 } });
    expect(result.value.snapshot.bodies).toHaveLength(BODY_COUNT);
    expect(result.value.appliedCommandIds).toHaveLength(input.commands.length);
    expect(result.value.ledger).toHaveLength(input.commands.length);
    expect(result.value.events.filter((event) => event.type === "impulse")).toHaveLength(2);
    const retained = {
      bodies: result.value.snapshot.bodies,
      events: result.value.events,
      ledger: result.value.ledger,
    };
    emit("scheduled_mission_100_bodies", result, {
      inputs: BODY_COUNT + input.commands.length,
      inputBytes: bytes(input),
      workers: 0,
      retained: retained.bodies.length + retained.events.length + retained.ledger.length,
      retainedBytes: bytes(retained),
      outputs: 1,
      outputBytes: bytes(result.value),
      cleanup: "synchronous-machine-closed",
    });
  }, timeout(BUDGET.mission100));

  it("completes a long finite burn at its exact exclusive boundary", () => {
    const definition = oneBodyDefinition("benchmark-long-burn", 0.01);
    const started = applySimulationCommand(definition, createSimulationSnapshot(definition), {
      id: "command:long-burn",
      type: "start-finite-burn",
      burn: {
        schemaVersion: ACTIVE_FINITE_BURN_SCHEMA_VERSION,
        id: "burn:long",
        maneuverId: "maneuver:long",
        executionId: "execution:long",
        bodyId: "vehicle",
        inertialThrust: { x: 1, y: 0 },
        effectiveExhaustVelocity: 1_000,
        massFlowRate: 0.001,
        minimumMass: 900,
        startStep: 0,
        endStepExclusive: BURN_STEPS,
      },
    });
    const result = timed("finite_burn_5000_microsteps", BUDGET.burn, () =>
      advanceSimulationMicrosteps(started.snapshot, definition, BURN_STEPS));
    expect(result.value.snapshot).toMatchObject({ step: BURN_STEPS, activeFiniteBurns: [] });
    expect(result.value.events.at(-1)).toMatchObject({ type: "finite-burn-complete" });
    const trail = readTrailChronologically(result.value.snapshot.trails.vehicle);
    expect(trail.length).toBeLessThanOrEqual(definition.trails.capacity);
    const retained = { bodies: result.value.snapshot.bodies, trail, events: result.value.events };
    emit("finite_burn_5000_microsteps", result, {
      inputs: BURN_STEPS,
      inputBytes: bytes(started.snapshot),
      workers: 0,
      retained: retained.bodies.length + retained.trail.length + retained.events.length,
      retainedBytes: bytes(retained),
      outputs: result.value.events.length + 1,
      outputBytes: bytes(result.value),
      cleanup: "active_burns=0",
    });
  }, timeout(BUDGET.burn));

  it("replays 10,000 microsteps with bounded commands and trails", () => {
    const definition = oneBodyDefinition("benchmark-replay", 0.001);
    const commands: readonly RecordedSimulationCommand[] = [
      { atStep: 0, command: { id: "replay:start", type: "apply-impulse", bodyId: "vehicle", impulse: { x: 1, y: 0 } } },
      { atStep: 5_000, command: { id: "replay:middle", type: "set-selection", bodyIds: ["vehicle"] } },
      { atStep: REPLAY_STEPS, command: { id: "replay:end", type: "apply-impulse", bodyId: "vehicle", impulse: { x: 0, y: 1 } } },
    ];
    const result = timed("mission_replay_10000_microsteps", BUDGET.replay, () =>
      replaySimulation(definition, commands, REPLAY_STEPS));
    expect(result.value.snapshot.step).toBe(REPLAY_STEPS);
    expect(result.value.appliedCommandIds).toEqual(commands.map((entry) => entry.command.id));
    const trail = readTrailChronologically(result.value.snapshot.trails.vehicle);
    expect(trail.length).toBeLessThanOrEqual(definition.trails.capacity);
    emit("mission_replay_10000_microsteps", result, {
      inputs: REPLAY_STEPS + commands.length,
      inputBytes: bytes({ definition, commands }),
      workers: 0,
      retained: trail.length + result.value.events.length + result.value.appliedCommandIds.length,
      retainedBytes: bytes({ trail, events: result.value.events, commandIds: result.value.appliedCommandIds }),
      outputs: 1,
      outputBytes: bytes(result.value),
      cleanup: "pure-replay-no-live-resources",
    });
  }, timeout(BUDGET.replay));

  it("holds scientific uncertainty and optimization output invariant across pool sizes", async () => {
    const plan = planEarthTransferMission(earthInput(), "benchmark:pool-matrix");
    const uncertainty: Array<Timed<MissionUncertaintyResult>> = [];
    for (const workers of POOLS) {
      const result = await timedAsync(`uncertainty_pool_${workers}`, BUDGET.study, () =>
        runEarthTransferUncertainty(plan, {
          workerCount: workers,
          runId: "benchmark-pool-uncertainty",
          now: () => NOW,
        }));
      expect(result.value).toMatchObject({ cancelled: false, samples: { length: 8 } });
      emit(`uncertainty_pool_${workers}`, result, studyEvidence(plan.executionInput, workers, result.value.samples, result.value));
      uncertainty.push(result);
    }
    const uncertaintyHashes = uncertainty.map((result) => hashCanonical(stableUncertainty(result.value)));
    expect(new Set(uncertaintyHashes).size).toBe(1);
    const uncertaintyVolatile = uncertainty[0].value.samples.filter((_, index) =>
      new Set(uncertainty.map((result) => result.value.samples[index].executionResultHash)).size > 1).length;
    console.info(
      `[mission-control-benchmark] name=uncertainty_pool_invariance pools=${POOLS.join(",")}` +
      ` scientific_hash=${uncertaintyHashes[0]}` +
      ` artifact_result_hash_variants=${new Set(uncertainty.map((result) => result.value.resultHash)).size}` +
      ` timestamp_bound_execution_hash_samples=${uncertaintyVolatile}` +
      " differing_field=samples[].executionResultHash cleanup=all-pools-completed",
    );

    const optimization: Array<Timed<MissionOptimizationResult>> = [];
    for (const workers of POOLS) {
      const result = await timedAsync(`optimization_pool_${workers}`, BUDGET.study, () =>
        runEarthTransferOptimization(plan, {
          workerCount: workers,
          runId: "benchmark-pool-optimization",
          now: () => NOW,
        }));
      expect(result.value).toMatchObject({
        cancelled: false,
        candidates: { length: 5 },
        searchCompleteness: "bounded-grid-exhaustive",
        globalOptimalityClaim: false,
      });
      emit(`optimization_pool_${workers}`, result, studyEvidence(plan.executionInput, workers, result.value.candidates, result.value));
      optimization.push(result);
    }
    const optimizationHashes = optimization.map((result) => hashCanonical(stableOptimization(result.value)));
    expect(new Set(optimizationHashes).size).toBe(1);
    const optimizationVolatile = optimization[0].value.candidates.filter((_, index) =>
      new Set(optimization.map((result) => result.value.candidates[index].executionResultHash)).size > 1).length;
    console.info(
      `[mission-control-benchmark] name=optimization_pool_invariance pools=${POOLS.join(",")}` +
      ` scientific_hash=${optimizationHashes[0]}` +
      ` artifact_result_hash_variants=${new Set(optimization.map((result) => result.value.resultHash)).size}` +
      ` timestamp_bound_execution_hash_candidates=${optimizationVolatile}` +
      " differing_field=candidates[].executionResultHash cleanup=all-pools-completed",
    );
  }, timeout(...POOLS.flatMap(() => [BUDGET.study, BUDGET.study])));
});

describe("Mission Control 3.0 OS performance and retention", () => {
  it("opens and serializes the maximum workspace layout", () => {
    const result = timed("workspace_layout_32_tabs", BUDGET.workspaces, () => {
      let layout = createWorkspaceLayout("workspace-layout:performance", NOW);
      for (let index = 0; index < MAX_OPEN_WORKSPACE_TABS; index += 1) {
        const opened = openWorkspaceTab(layout, {
          id: `workspace-tab:${index}`,
          workspaceType: "mission-control",
          title: `Mission ${index}`,
          document: { kind: "mission", id: `mission:${index}`, repositoryId: "missions" },
        }, NOW);
        if (!opened.ok) throw new Error(opened.error);
        layout = opened.value;
      }
      return { layout, text: serializeWorkspaceLayout(layout) };
    });
    expect(result.value.layout.tabs).toHaveLength(MAX_OPEN_WORKSPACE_TABS);
    emit("workspace_layout_32_tabs", result, {
      inputs: MAX_OPEN_WORKSPACE_TABS,
      inputBytes: bytes({ requestedTabs: MAX_OPEN_WORKSPACE_TABS }),
      workers: 0,
      retained: result.value.layout.tabs.length,
      retainedBytes: textBytes(result.value.text),
      outputs: result.value.layout.tabs.length,
      outputBytes: textBytes(result.value.text),
      cleanup: "bounded-layout-no-external-resources",
    });
  }, timeout(BUDGET.workspaces));

  it("rebuilds and searches the maximum 10,000-item library", () => {
    const descriptors = Array.from({ length: MAX_LIBRARY_ITEMS }, (_, index) => libraryDescriptor(index));
    const organization = createLibraryOrganization("library-organization:performance", NOW);
    const rebuild = timed("library_rebuild_10000", BUDGET.libraryRebuild, () =>
      rebuildLibraryIndex(descriptors, organization, {
        id: "library-index:performance",
        generation: 1,
        builtAt: NOW,
      }));
    expect(rebuild.value.index.entries).toHaveLength(MAX_LIBRARY_ITEMS);
    expect(rebuild.value.errors).toEqual([]);
    const indexBytes = bytes(rebuild.value.index);
    emit("library_rebuild_10000", rebuild, {
      inputs: descriptors.length,
      inputBytes: bytes(descriptors),
      workers: 0,
      retained: rebuild.value.index.entries.length,
      retainedBytes: indexBytes,
      outputs: rebuild.value.index.entries.length,
      outputBytes: indexBytes,
      cleanup: "derived-index-only",
    });
    const search = timed("library_search_10000", BUDGET.librarySearch, () =>
      searchLibraryIndex(rebuild.value.index, "benchmark transfer", {}, "relevance", MAX_LIBRARY_SEARCH_RESULTS));
    expect(search.value).toHaveLength(MAX_LIBRARY_SEARCH_RESULTS);
    emit("library_search_10000", search, {
      inputs: rebuild.value.index.entries.length,
      inputBytes: indexBytes,
      workers: 0,
      retained: search.value.length,
      retainedBytes: bytes(search.value),
      outputs: search.value.length,
      outputBytes: bytes(search.value),
      cleanup: "ephemeral-results-bounded",
    });
  }, timeout(BUDGET.libraryRebuild, BUDGET.librarySearch));

  it("parses, analyzes, dry-runs, and atomically executes 512 LabScript statements", async () => {
    const source = maxLabScriptSource();
    const context: LabScriptAnalysisContext = {
      unitContexts: [{ id: "units.normalized", hash: "unit-hash-v1" }],
      bodyIds: [], spacecraft: [], maneuvers: [], extensionIds: [],
    };
    const parsed = timed("labscript_parse_512", BUDGET.labscript, () => parseLabScript(source));
    expect(parsed.value.ok).toBe(true);
    if (!parsed.value.ok) throw new Error(parsed.value.diagnostics.map((entry) => entry.message).join(" "));
    const document = parsed.value.document;
    expect(document.statements).toHaveLength(LABSCRIPT_MAX_STATEMENTS);
    emit("labscript_parse_512", parsed, {
      inputs: LABSCRIPT_MAX_STATEMENTS, inputBytes: textBytes(source), workers: 0,
      retained: document.statements.length, retainedBytes: bytes(document),
      outputs: document.statements.length, outputBytes: bytes(document),
      cleanup: "parser-local-state-released",
    });
    const analysis = timed("labscript_analyze_512", BUDGET.labscript, () =>
      analyzeLabScript(document, context));
    expect(analysis.value).toMatchObject({
      ok: true,
      resources: { statements: LABSCRIPT_MAX_STATEMENTS, coreSteps: LABSCRIPT_MAX_STATEMENTS - 1,
        compiledOperations: LABSCRIPT_MAX_STATEMENTS },
    });
    emit("labscript_analyze_512", analysis, {
      inputs: LABSCRIPT_MAX_STATEMENTS, inputBytes: bytes(document), workers: 0,
      retained: analysis.value.resources.compiledOperations, retainedBytes: bytes(analysis.value.resources),
      outputs: Object.keys(analysis.value.resources).length, outputBytes: bytes(analysis.value),
      cleanup: "analysis-sets-released",
    });
    const compiled = timed("labscript_dry_run_512", BUDGET.labscript, () =>
      dryRunLabScript(document, context, createDeclarativeLabScriptAdapters()));
    expect(compiled.value.operations).toHaveLength(LABSCRIPT_MAX_STATEMENTS);
    emit("labscript_dry_run_512", compiled, {
      inputs: LABSCRIPT_MAX_STATEMENTS, inputBytes: bytes(document), workers: 0,
      retained: compiled.value.operations.length, retainedBytes: bytes(compiled.value.operations),
      outputs: compiled.value.operations.length, outputBytes: bytes(compiled.value),
      cleanup: "declarative-plan-only",
    });
    let commits = 0;
    let committed = 0;
    const execution = await timedAsync("labscript_execute_512", BUDGET.labscript, () =>
      executeLabScriptTransaction(compiled.value, { count: 0 }, 0, {
        apply: (candidate) => ({ count: candidate.count + 1 }),
        validate: (candidate) => candidate.count === LABSCRIPT_MAX_STATEMENTS
          ? { ok: true as const }
          : { ok: false as const, error: "Unexpected operation count." },
        commitAtomically: async ({ candidate, candidateHash }) => {
          commits += 1; committed = candidate.count;
          return { ok: true as const, revision: 1, committedHash: candidateHash };
        },
      }));
    expect(execution.value).toMatchObject({ status: "completed", operationsApplied: LABSCRIPT_MAX_STATEMENTS });
    expect({ commits, committed }).toEqual({ commits: 1, committed: LABSCRIPT_MAX_STATEMENTS });
    emit("labscript_execute_512", execution, {
      inputs: compiled.value.operations.length, inputBytes: bytes(compiled.value), workers: 0,
      retained: committed, retainedBytes: bytes({ count: committed }), outputs: 1,
      outputBytes: bytes(execution.value), cleanup: "single-atomic-commit-no-pending-state",
    });
  }, timeout(BUDGET.labscript, BUDGET.labscript, BUDGET.labscript, BUDGET.labscript));

  it("builds and validates the maximum extension registry", () => {
    const extensions = Array.from({ length: MAX_EXTENSION_REGISTRY_ENTRIES }, (_, index) => extensionFixture(index));
    const result = timed("extension_registry_256", BUDGET.extensions, () => {
      const registry = createExtensionRegistry([], extensions);
      return { registry, validation: validateExtensionRegistry(registry) };
    });
    expect(result.value.registry.entries).toHaveLength(MAX_EXTENSION_REGISTRY_ENTRIES);
    expect(result.value.registry.disabled).toEqual([]);
    expect(result.value.validation).toMatchObject({ ok: true });
    emit("extension_registry_256", result, {
      inputs: extensions.length, inputBytes: bytes(extensions), workers: 0,
      retained: result.value.registry.entries.length, retainedBytes: bytes(result.value.registry),
      outputs: result.value.registry.entries.length, outputBytes: bytes(result.value.registry),
      cleanup: "immutable-registry-no-runtime-hooks",
    });
  }, timeout(BUDGET.extensions));

  it("exports, validates, and atomically imports a maximum heterogeneous pack", async () => {
    const documents = maxPackDocuments();
    const exported = timed("labpack_export_256", BUDGET.pack, () => exportLabPack({
      id: "pack:performance-maximum", title: "Maximum heterogeneous performance pack",
      packVersion: "1.0.0", createdAt: NOW, minimumApplicationVersion: "3.0.0", documents,
    }));
    expect(exported.value.container.manifest.entries).toHaveLength(MAX_LAB_PACK_DOCUMENTS);
    expect(new Set(exported.value.container.manifest.entries.map((entry) => entry.kind)).size).toBe(3);
    emit("labpack_export_256", exported, {
      inputs: documents.length, inputBytes: bytes(documents.map((entry) => entry.document)), workers: 0,
      retained: MAX_LAB_PACK_DOCUMENTS, retainedBytes: textBytes(exported.value.text),
      outputs: MAX_LAB_PACK_DOCUMENTS, outputBytes: textBytes(exported.value.text),
      cleanup: "canonical-export-no-handles",
    });
    const parsed = timed("labpack_validate_256", BUDGET.pack, () => parseLabPackText(exported.value.text));
    expect(parsed.value).toMatchObject({ ok: true });
    if (!parsed.value.ok) throw new Error(parsed.value.error);
    emit("labpack_validate_256", parsed, {
      inputs: MAX_LAB_PACK_DOCUMENTS, inputBytes: textBytes(exported.value.text), workers: 0,
      retained: parsed.value.value.manifest.entries.length, retainedBytes: bytes(parsed.value.value),
      outputs: parsed.value.value.manifest.entries.length, outputBytes: bytes(parsed.value.value),
      cleanup: "bounded-parser-state-released",
    });
    const registry = new LabPackAdapterRegistry([labScriptLabPackAdapter, storyLabPackAdapter, studyLabPackAdapter]);
    const target = new MemoryLabPackImportTarget();
    const imported = await timedAsync("labpack_import_256", BUDGET.pack, async () => {
      const staged = await stageLabPackImport(exported.value.text, registry, target, { applicationVersion: "3.0.0" });
      await commitStagedLabPackImport(staged, target, {
        sourceText: exported.value.text, registry, applicationVersion: "3.0.0",
      });
      return { staged, inventory: await target.readInventory() };
    });
    expect(imported.value.staged).toMatchObject({ readyToCommit: true, operations: { length: MAX_LAB_PACK_DOCUMENTS } });
    expect(imported.value.inventory).toMatchObject({ generation: 1, documents: { length: MAX_LAB_PACK_DOCUMENTS } });
    emit("labpack_import_256", imported, {
      inputs: MAX_LAB_PACK_DOCUMENTS, inputBytes: textBytes(exported.value.text), workers: 0,
      retained: imported.value.inventory.documents.length, retainedBytes: bytes(imported.value.inventory),
      outputs: imported.value.inventory.documents.length, outputBytes: bytes(imported.value.staged),
      cleanup: "atomic-target-generation=1",
    });
  }, timeout(BUDGET.pack, BUDGET.pack, BUDGET.pack));

  it("loads a maximum lab book and generates a maximum evidence report", () => {
    const bookText = serializeLabBookDocument(maxLabBook());
    const loaded = timed("labbook_load_128_steps", BUDGET.labbook, () => parseLabBookDocumentText(bookText));
    expect(loaded.value).toMatchObject({ ok: true });
    if (!loaded.value.ok) throw new Error(loaded.value.error);
    expect(loaded.value.value.steps).toHaveLength(MAX_LAB_BOOK_STEPS);
    emit("labbook_load_128_steps", loaded, {
      inputs: MAX_LAB_BOOK_STEPS, inputBytes: textBytes(bookText), workers: 0,
      retained: loaded.value.value.steps.length, retainedBytes: bytes(loaded.value.value),
      outputs: loaded.value.value.steps.length, outputBytes: bytes(loaded.value.value),
      cleanup: "bounded-document-no-handles",
    });
    const source: ReportSource = {
      id: "fixture:performance-report", version: "benchmark/1", hash: "fnv1a32:12345678",
      count: MAX_EVIDENCE_REPORT_ITEMS,
    };
    const report = timed("report_generate_2000_items", BUDGET.report, () => {
      const document = buildEvidenceReport({
        id: "report:performance-maximum", title: "Maximum bounded evidence report", createdAt: NOW,
        unitContext: SI_UNIT_CONTEXT, methods: ["Deterministic fixture extraction."],
        assumptions: ["Fixture values are exact discrete state."],
        limitations: ["Performance evidence is not operational certification."],
      }, [{ source, adapter: reportAdapter() }]);
      return { document, rendered: renderEvidenceReportJson(document) };
    });
    expect(report.value.document.evidence).toHaveLength(MAX_EVIDENCE_REPORT_ITEMS);
    emit("report_generate_2000_items", report, {
      inputs: source.count, inputBytes: bytes(source), workers: 0,
      retained: report.value.document.evidence.length, retainedBytes: bytes(report.value.document),
      outputs: report.value.document.evidence.length, outputBytes: textBytes(report.value.rendered.content),
      cleanup: "renderer-local-buffers-released",
    });
  }, timeout(BUDGET.labbook, BUDGET.report));

  it("assesses offline startup with the maximum status-model asset count", () => {
    expect(MAX_OFFLINE_ASSET_OBSERVATIONS).toBe(MAX_PWA_CACHE_ASSETS);
    const assets: PwaCacheAsset[] = Array.from({ length: MAX_PWA_CACHE_ASSETS }, (_, index) => ({
      path: `/assets/performance/module-${index.toString().padStart(3, "0")}.js`,
      kind: "script", revision: `revision-${index}`,
    }));
    const result = timed("pwa_offline_status_512_assets", BUDGET.offline, () => {
      const policy = createPwaCachePolicy("3.0.0-performance", assets);
      const observation: OfflineCapabilityObservation = {
        schemaVersion: 3, serviceWorkerControlled: true, activeCacheName: policy.cacheName,
        cachedAssetPaths: policy.assets.map((asset) => asset.path), requiredRuntimeAssetPaths: [assets[0].path],
        runtimeAssetsComplete: true, indexedDbStorageAvailable: true, indexedDbStorageProbe: "passed",
        localProfileStorageAvailable: true, localProfileStorageProbe: "passed",
        volatileSessionAvailable: true, observedAt: NOW,
      };
      return { policy, observation, status: assessOfflineCapability(policy, observation) };
    });
    expect(result.value.policy.assets).toHaveLength(MAX_PWA_CACHE_ASSETS);
    expect(result.value.status).toEqual({
      state: "ready", shellAvailable: true, durableDocumentsAvailable: true,
      missingAssetPaths: [], reasons: [],
    });
    emit("pwa_offline_status_512_assets", result, {
      inputs: MAX_PWA_CACHE_ASSETS, inputBytes: bytes(assets), workers: 0,
      retained: result.value.observation.cachedAssetPaths.length,
      retainedBytes: bytes({ policy: result.value.policy, observation: result.value.observation }),
      outputs: 1, outputBytes: bytes(result.value.status), cleanup: "status-model-only-no-live-worker",
    });
  }, timeout(BUDGET.offline));
});

function scheduledMission(): MissionExecutionInput {
  const definition = manyBodyDefinition();
  const exhaustVelocity = 0.01 / Math.log(100 / 99);
  const commands: MissionExecutionInput["commands"] = [
    {
      nodeId: "maneuver:departure", coreStep: 0, simulationTime: 0, sequence: 0,
      command: {
        id: "command:departure", type: "apply-propulsive-impulse", bodyId: "body-001",
        deltaVelocity: { x: 0.01, y: 0 }, postBurnMass: 99, effectiveExhaustVelocity: exhaustVelocity,
        minimumMass: 50, maneuverId: "maneuver:departure", executionId: "execution:100-body",
      },
    },
    {
      nodeId: "maneuver:selection", coreStep: 25, simulationTime: 0.25, sequence: 1,
      command: { id: "command:selection", type: "set-selection", bodyIds: ["body-001", "body-050"] },
    },
    {
      nodeId: "maneuver:correction", coreStep: 50, simulationTime: 0.5, sequence: 2,
      command: {
        id: "command:correction", type: "apply-propulsive-impulse", bodyId: "body-050",
        deltaVelocity: { x: 0, y: 0.01 }, postBurnMass: 99, effectiveExhaustVelocity: exhaustVelocity,
        minimumMass: 50, maneuverId: "maneuver:correction", executionId: "execution:100-body",
      },
    },
    {
      nodeId: "maneuver:cadence", coreStep: 75, simulationTime: 0.75, sequence: 3,
      command: { id: "command:cadence", type: "set-timestep", timestep: 0.02 },
    },
  ];
  return {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId: "execution:100-body",
    missionPlanId: "mission:100-body",
    missionDefinitionHash: hashCanonical(definition),
    sourceHash: hashCanonical({ source: "Mission Control 3.0 performance fixture" }),
    unitSystemHash: unitContextHash(SI_UNIT_CONTEXT),
    compilerVersion: "mission-control.performance/1",
    scheduleHash: hashMissionSchedule(commands),
    initialDefinition: definition,
    initialSnapshot: createSimulationSnapshot(definition),
    initialLogicalStep: 0,
    targetCoreStep: 100,
    commands,
    predictions: [],
    constraints: [],
  };
}

function manyBodyDefinition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "benchmark-scheduled-mission",
    bodies: Array.from({ length: BODY_COUNT }, (_, index) => ({
      id: `body-${index.toString().padStart(3, "0")}`,
      mass: index === 0 ? 1_000 : 100,
      radius: 0.1,
      fixed: index === 0,
      position: { x: index * 10, y: (index % 5) * 3 },
      velocity: { x: 0, y: 0 },
    })),
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.01, substeps: 1, accuracyMode: "analysis" },
    events: {
      ...DEFAULT_SIMULATION_DEFINITION.events,
      captureDistance: 0.01,
      escapeDistance: 1_000_000,
      maxTrackedPairs: 10_000,
    },
    trails: { capacity: 32, sampleEverySteps: 10 },
    limits: { maxBodies: BODY_COUNT, maxEventHistory: 64 },
  };
}

function oneBodyDefinition(id: string, timestep: number): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id,
    bodies: [{ id: "vehicle", mass: 1_000, radius: 0.01,
      position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } }],
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep, substeps: 1, accuracyMode: "analysis" },
    trails: { capacity: 128, sampleEverySteps: 10 },
    limits: { maxBodies: 1, maxEventHistory: 64 },
  };
}

function earthInput() {
  return {
    initialRadiusKilometres: 7_000, targetRadiusKilometres: 42_164,
    wetMassKilograms: 10_000, dryAndPayloadMassKilograms: 3_000, specificImpulseSeconds: 450,
  };
}

function stableUncertainty(result: MissionUncertaintyResult) {
  const { resultHash, samples, ...stable } = result;
  void resultHash;
  return {
    ...stable,
    samples: samples.map((sample) => {
      const { executionResultHash, ...scientific } = sample;
      void executionResultHash;
      return scientific;
    }),
  };
}

function stableOptimization(result: MissionOptimizationResult) {
  const { resultHash, candidates, ...stable } = result;
  void resultHash;
  return {
    ...stable,
    candidates: candidates.map((candidate) => {
      const { executionResultHash, ...scientific } = candidate;
      void executionResultHash;
      return scientific;
    }),
  };
}

function studyEvidence(
  input: MissionExecutionInput,
  workers: number,
  retained: readonly unknown[],
  output: unknown,
): Evidence {
  return {
    inputs: retained.length,
    inputBytes: bytes(input),
    workers,
    retained: retained.length,
    retainedBytes: bytes(retained),
    outputs: retained.length,
    outputBytes: bytes(output),
    cleanup: "completed-linked-abort-disposed",
  };
}

function libraryDescriptor(index: number): AuthoritativeLibraryDescriptor {
  const suffix = index.toString().padStart(5, "0");
  return {
    schemaVersion: 1,
    documentKey: `experiments:benchmark-${suffix}`,
    repositoryId: "experiments",
    documentKind: "experiment",
    documentId: `benchmark-${suffix}`,
    title: `Benchmark transfer ${suffix}`,
    summary: "Benchmark transfer search and deterministic index rebuild fixture.",
    createdAt: NOW,
    updatedAt: NOW,
    revision: 1,
    contentHash: `benchmark-hash-${suffix}`,
    byteLength: 512,
    mutability: "mutable",
    availability: "active",
    facets: {
      bodies: [index % 2 === 0 ? "Earth" : "Mars"],
      spacecraft: ["Benchmark craft"],
      objectives: ["transfer"],
      scripts: ["benchmark-script"],
      times: [NOW],
    },
  };
}

function maxLabScriptSource(): string {
  return [
    "labscript 1;",
    'units {action: "use", contextId: "units.normalized", contextHash: "unit-hash-v1"};',
    ...Array.from({ length: LABSCRIPT_MAX_STATEMENTS - 1 }, () => "step {count: 1};"),
  ].join("\n");
}

function extensionFixture(index: number): ExtensionDocument {
  const suffix = index.toString().padStart(3, "0");
  const unsigned: Omit<ExtensionDocument, "definitionHash"> = {
    schemaVersion: EXTENSION_DOCUMENT_SCHEMA_VERSION,
    id: `benchmark.measurement.${suffix}`,
    kind: "measurement",
    version: "1.0.0",
    compatibility: { apiVersion: EXTENSION_API_VERSION, minimumAppMajor: 3, maximumAppMajor: 3 },
    source: {
      kind: "imported", publisher: "Mission Control performance fixture",
      title: `Benchmark measurement ${suffix}`, sourceVersion: "fixture-1", sourceUri: null,
    },
    dependencies: [],
    inputs: [{ id: "distance", label: "Distance", dimension: DIMENSIONS.length, unitId: "si.meter" }],
    output: { id: "distance-output", label: "Distance", dimension: DIMENSIONS.length, unitId: "si.meter" },
    expression: { kind: "input", inputId: "distance" },
    availability: null,
    assumptions: ["The supplied distance is already unit qualified."],
    limitations: ["Performance fixture only."],
  };
  return { ...unsigned, definitionHash: extensionDefinitionHash(unsigned) };
}

function maxPackDocuments(): LabPackExportDocument[] {
  const documents: LabPackExportDocument[] = [];
  for (let index = 0; index < MAX_LAB_PACK_DOCUMENTS; index += 1) {
    const suffix = index.toString().padStart(3, "0");
    if (index % 3 === 0) {
      documents.push({
        kind: "labscript",
        adapter: labScriptLabPackAdapter,
        document: createLabScriptEditorDocument(`script:pack-${suffix}`, "labscript 1;\n"),
      });
    } else if (index % 3 === 1) {
      const story: StoryDocument = {
        schemaVersion: STORY_DOCUMENT_SCHEMA_VERSION,
        id: `story:pack-${suffix}`,
        title: `Performance story ${suffix}`,
        reducedMotion: true,
        steps: [],
        createdAt: NOW,
        updatedAt: NOW,
      };
      documents.push({ kind: "story", adapter: storyLabPackAdapter, document: story });
    } else {
      const study: StudyDefinition = {
        schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
        id: `study:pack-${suffix}`,
        experimentId: `experiment:pack-${suffix}`,
        title: `Performance study ${suffix}`,
        dimensions: [{
          id: "speed", parameter: "initial-speed", targetBodyId: "vehicle", directionDegrees: 0,
          minimum: 1, maximum: 2, sampleCount: 2,
        }],
        runDuration: 1,
        successMeasurement: "final-speed",
        stopCondition: { type: "none" },
        workerPoolSize: 1,
        timeoutMs: 10_000,
        maxRetries: 0,
        createdAt: NOW,
      };
      documents.push({ kind: "study", adapter: studyLabPackAdapter, document: study });
    }
  }
  return documents;
}

function maxLabBook(): LabBookDocument {
  return {
    schemaVersion: 1,
    id: "book:performance-maximum",
    title: "Maximum-step performance lab",
    revision: 0,
    origin: "authored",
    createdAt: NOW,
    updatedAt: NOW,
    unitContext: SI_UNIT_CONTEXT,
    unitContextHash: unitContextHash(SI_UNIT_CONTEXT),
    summary: "A bounded load fixture at the maximum step count.",
    assumptions: ["Every step uses deterministic fixture evidence."],
    limitations: ["This measures document loading, not learner comprehension."],
    references: [],
    steps: Array.from({ length: MAX_LAB_BOOK_STEPS }, (_, index) => ({
      id: `step:performance-${index}`,
      order: index,
      kind: "explanation" as const,
      title: `Performance step ${index}`,
      instructions: "Read the bounded fixture evidence.",
      referenceIds: [],
      expectedEvidence: ["Learner acknowledgement"],
      completion: null,
    })),
  };
}

interface ReportSource {
  readonly id: string;
  readonly version: string;
  readonly hash: string;
  readonly count: number;
}

function reportAdapter(): EvidenceExtractionAdapter<ReportSource> {
  return {
    reference: {
      id: "source:performance-fixture",
      kind: "deterministic-fixture",
      documentId: "fixture:performance-report",
      hash: "fnv1a32:12345678",
      version: "benchmark/1",
    },
    authority: {
      validate: (value: unknown) => isReportSource(value)
        ? { ok: true as const, value }
        : { ok: false as const, error: "Performance report source is invalid." },
      documentId: (source) => source.id,
      version: (source) => source.version,
      hash: (source) => source.hash,
    },
    extract: (source) => Array.from({ length: source.count }, (_, index): EvidenceReportItem => ({
      id: `report:item-${index}`,
      category: "state",
      label: `Exact fixture item ${index}`,
      value: { kind: "text", text: `value-${index}` },
      reliability: "exact-discrete-state",
      sourceReferenceIds: ["source:performance-fixture"],
      locator: {
        simulationTime: null,
        coreStep: index,
        executionId: null,
        eventId: null,
        maneuverId: null,
        bodyIds: [],
      },
      assumptions: [],
      limitations: [],
    })),
  };
}

function isReportSource(value: unknown): value is ReportSource {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return Object.keys(candidate).sort().join(",") === "count,hash,id,version" &&
    candidate.id === "fixture:performance-report" &&
    candidate.version === "benchmark/1" &&
    candidate.hash === "fnv1a32:12345678" &&
    candidate.count === MAX_EVIDENCE_REPORT_ITEMS;
}
