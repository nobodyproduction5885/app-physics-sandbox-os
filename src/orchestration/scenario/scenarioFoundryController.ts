import {
  MISSION_CHECKPOINT_HASH_VERSION,
  MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION,
  hashMissionCheckpoint,
  type MissionExecutionResult,
} from "../../missions/execution";
import type { MissionOptimizationDefinition, MissionOptimizationResult } from "../../missions/optimization";
import type { MissionUncertaintyResult } from "../../missions/uncertainty";
import { createScenarioGuidedBook, publishScenarioGuidedBook } from "../../curriculum/scenarioGuidedBooks";
import {
  applyLabBookStepEvaluation,
  createLearnerProgress,
  evaluateLabBookStep,
  validateLabBookDocument,
  type LabBookReference,
  type LearnerProgressDocument,
} from "../../labbooks";
import { createMissionArtifactDocument, type MissionArtifactDocument } from "../../missions/persistence/missionArtifactDocument";
import {
  appendLabScriptRunHistory,
  createLabScriptEditorDocument,
  type LabScriptEditorDocument,
} from "../../labscript/editorModel";
import { compileLabScript, createDeclarativeLabScriptAdapters, dryRunLabScript } from "../../labscript/compiler";
import { executeLabScriptTransaction } from "../../labscript/executor";
import { parseLabScript } from "../../labscript/parser";
import { createQualifiedBuiltInLabScript } from "../../labscript/builtInLabScripts";
import {
  createScenarioLabScriptTransactionAdapter,
  type ScenarioLabScriptAtomicTransactionInput,
  type ScenarioLabScriptAuthority,
  type ScenarioLabScriptLinkedRequest,
} from "../../labscript/scenarioAuthority";
import { createRetainedScenarioLabPack, createScenarioLabPackRegistry } from "../../labpacks/scenarioCompleteLabPack";
import { hashLabPackDocument, parseLabPackText } from "../../labpacks/integrity";
import type { LabPackExportResult } from "../../labpacks/export";
import {
  commitStagedLabPackImport,
  stageLabPackImport,
  type LabPackConflictResolution,
  type LabPackTargetDocument,
  type StagedLabPackImport,
} from "../../labpacks/import";
import { renderEvidenceReportJson } from "../../reports/exporters";
import {
  buildScenarioEvidenceReport,
  createDefaultScenarioReportLayout,
  createScenarioReportLayout,
  createScenarioReportRetainedSource,
  type ScenarioReportLayoutRow,
  type ScenarioReportRetainedSource,
  type ScenarioReportSourceKind,
} from "../../reports/scenarioReportLayout";
import {
  cloneMissionPlanDocument,
  hashMissionBaselineDefinition,
  hashMissionDefinition,
  hashMissionSourceIdentity,
  type MissionPlanDocument,
} from "../../missions/model";
import {
  createEarthManeuverTimeline,
  createEarthTransferMissionPlanDocument,
  planEarthTransferMission,
} from "../../missions/ui";
import {
  applyScenarioAuthoringCommand,
  cancelScenarioAuthoring,
  createScenarioAuthoringHistory,
  redoScenarioAuthoring,
  undoScenarioAuthoring,
  type ScenarioAuthoringCommand,
  type ScenarioAuthoringHistory,
} from "../../scenarios/authoring";
import {
  cloneScenarioDocument,
  createScenarioDocument,
  serializeScenarioDocument,
  validateScenarioDocument,
  type ScenarioDocument,
} from "../../scenarios/model";
import {
  createScenarioRepository,
  type ScenarioPersistenceAdapter,
  type ScenarioRepository,
  type StoredScenarioRecord,
} from "../../scenarios/persistence";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  builtInScenarioTemplateReference,
  type ScenarioTemplateDocument,
} from "../../scenarios/templates";
import { hashCanonical, hashSimulationSnapshot } from "../../simulation/replay";
import { createSimulationSnapshot, type SimulationBody } from "../../simulation/core";
import {
  cancelScenarioWorkspaceEdit,
  createScenarioWorkspaceMount,
  markScenarioWorkspaceDirty,
  mountScenarioWorkspace,
  type ScenarioWorkspaceDocumentKind,
  type ScenarioWorkspaceKind,
  type ScenarioWorkspaceMount,
  type ScenarioWorkspaceMode,
} from "../../workspaces/scenario";
import {
  compareScenarioExecutions,
  compileScenarioBranchExecution,
  compileScenarioExecution,
  createScenarioExecutionSourceEnvelope,
  createScenarioExecutionBranch,
  executeScenario,
  validateScenarioExecutionSourceEnvelope,
  type ScenarioExecutionBranch,
  type ScenarioExecutionAuthority,
  type ScenarioExecutionSourceEnvelope,
} from "./scenarioExecution";
import {
  createScenarioFoundryPersistence,
  createScenarioFoundryStoredEnvelope,
  sealScenarioFoundryArtifact,
  type ScenarioFoundryIsolatedArtifact,
  type ScenarioFoundryPersistence,
  type ScenarioFoundryRetainedArtifact,
  type ScenarioFoundryStoredEnvelope,
} from "./scenarioFoundryStorage";
import {
  createScenarioFoundryRetainedDocument,
  validateScenarioFoundryRetainedDocument,
  type ScenarioFoundryRetainedDocument,
  type ScenarioFoundryRetainedDocumentKind,
} from "./scenarioFoundryDocuments";
import { runScenarioOptimizationStudy, runScenarioUncertaintyStudy } from "./scenarioFoundryStudies";
import {
  ScenarioFoundryLabPackTarget,
  type ScenarioFoundryLabPackTargetState,
} from "./scenarioFoundryLabPackTarget";
import {
  applyScenarioFoundryPortableImport,
  createScenarioFoundryPortableInventory,
  exportScenarioFoundryPortableInventory,
  portableTargetDocuments,
  refreshScenarioFoundryPortableSession,
  updateScenarioFoundryPortableDocument,
  type ScenarioFoundryPortableDocument,
  type ScenarioFoundryPortableInventory,
} from "./scenarioFoundryPortableAuthority";

export interface ScenarioFoundryClock {
  now(): string;
}

export interface NewScenarioInput {
  readonly id?: string;
  readonly title: string;
  readonly summary: string;
  readonly preset: "circularization" | "raising-transfer" | "lowering-transfer" | "escape-capture" | "bounded-rendezvous-intercept";
  readonly initialRadiusKilometres?: number;
  readonly targetRadiusKilometres?: number;
  readonly wetMassKilograms?: number;
  readonly dryAndPayloadMassKilograms?: number;
  readonly specificImpulseSeconds?: number;
}

export interface ScenarioFoundryControllerSnapshot {
  readonly initialized: boolean;
  readonly busy: boolean;
  readonly profileId: string;
  readonly repositoryId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly outputGeneration: number;
  readonly durable: boolean;
  readonly documents: readonly ScenarioDocument[];
  readonly activeScenario: ScenarioDocument | null;
  readonly history: ScenarioAuthoringHistory | null;
  /** Compatibility pointer for the exact Scenario authoring mount. */
  readonly mount: ScenarioWorkspaceMount | null;
  readonly mounts: readonly ScenarioWorkspaceMount[];
  readonly activeMountId: string | null;
  readonly retainedDocuments: readonly ScenarioFoundryRetainedDocument[];
  readonly portableInventory: ScenarioFoundryPortableInventory | null;
  readonly artifacts: readonly ScenarioFoundryRetainedArtifact[];
  readonly status: string;
}

export interface CreateScenarioFoundryControllerOptions {
  readonly profileId: string;
  readonly persistence?: ScenarioFoundryPersistence;
  readonly clock?: ScenarioFoundryClock;
  readonly workspaceId?: string;
}

interface AuthorityGuard {
  readonly profileId: string;
  readonly repositoryId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly outputGeneration: number;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
}

export class ScenarioFoundryController {
  private readonly profileId: string;
  private readonly storageId: string;
  private readonly repositoryId: string;
  private readonly workspaceId: string;
  private readonly persistence: ScenarioFoundryPersistence;
  private readonly clock: ScenarioFoundryClock;
  private readonly listeners = new Set<() => void>();
  private repository: ScenarioRepository | null = null;
  private records: readonly StoredScenarioRecord[] = [];
  private artifacts: readonly ScenarioFoundryRetainedArtifact[] = [];
  private retainedDocuments: readonly ScenarioFoundryRetainedDocument[] = [];
  private portableInventory: ScenarioFoundryPortableInventory | null = null;
  private isolatedArtifacts: readonly ScenarioFoundryIsolatedArtifact[] = [];
  private sessionGeneration = 0;
  private outputGeneration = 0;
  private activeScenarioId: string | null = null;
  private persistenceTimestamp = "1970-01-01T00:00:00.000Z";
  private studyAbort: AbortController | null = null;
  private snapshot: ScenarioFoundryControllerSnapshot;

  public constructor(options: CreateScenarioFoundryControllerOptions) {
    this.profileId = requireIdentifier(options.profileId, "profile id");
    this.storageId = `scenario-storage:${this.profileId}`;
    this.repositoryId = `scenario-repository:${this.profileId}`;
    this.workspaceId = requireIdentifier(options.workspaceId ?? `scenario-workspace:${this.profileId}`, "workspace id");
    this.persistence = options.persistence ?? createScenarioFoundryPersistence();
    this.clock = options.clock ?? { now: () => new Date().toISOString() };
    this.snapshot = this.makeSnapshot({
      initialized: false,
      busy: false,
      documents: [],
      activeScenario: null,
      history: null,
      mount: null,
      mounts: [],
      activeMountId: null,
      status: "Opening the profile-scoped Scenario repository…",
    });
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  public getSnapshot = (): ScenarioFoundryControllerSnapshot => this.snapshot;

  public activateMount(mountId: string): void {
    const mount = this.snapshot.mounts.find((candidate) => candidate.id === mountId);
    if (!mount || mount.profileId !== this.profileId || mount.storageId !== this.storageId ||
        mount.workspaceId !== this.workspaceId || mount.sessionGeneration !== this.sessionGeneration) {
      throw new Error("Scenario Foundry refused a stale, foreign, or unavailable workspace mount.");
    }
    this.update({ activeMountId: mount.id, status: mount.statusAnnouncement });
  }

  public async initialize(): Promise<void> {
    if (this.snapshot.initialized || this.snapshot.busy) return;
    const observedTimestamp = this.operationTime();
    this.update({ busy: true, status: "Opening the profile-scoped Scenario repository…" });
    try {
      const stored = await this.persistence.load(this.profileId);
      if (stored && (stored.storageId !== this.storageId || stored.repositoryId !== this.repositoryId)) {
        throw new Error("Persisted Scenario Foundry profile has incompatible repository or storage authority.");
      }
      const timestamp = stored && Date.parse(stored.updatedAt) > Date.parse(observedTimestamp)
        ? stored.updatedAt
        : observedTimestamp;
      this.records = stored?.records ?? [];
      this.artifacts = stored?.artifacts ?? [];
      this.retainedDocuments = stored?.retainedDocuments ?? [];
      this.portableInventory = stored?.portableInventory ?? null;
      this.isolatedArtifacts = stored?.isolatedArtifacts ?? [];
      this.activeScenarioId = stored?.activeScenarioId ?? null;
      this.outputGeneration = stored?.outputGeneration ?? 0;
      this.sessionGeneration = (stored?.sessionGeneration ?? 0) + 1;
      if (this.portableInventory) {
        this.portableInventory = refreshScenarioFoundryPortableSession(this.portableInventory, this.sessionGeneration);
      }
      this.persistenceTimestamp = timestamp;
      if (this.portableInventory) this.refreshPortableDerivedAuthority(timestamp);
      this.repository = createScenarioRepository({
        repositoryId: this.repositoryId,
        initialRecords: this.records,
        persistence: this.repositoryAdapter(),
      });
      const documents = await this.repository.list({ includeRecoverable: true });
      let active = this.activeScenarioId ? await this.repository.get(this.activeScenarioId) : null;
      if (active?.availability !== "active") active = null;
      this.activeScenarioId = active?.id ?? null;
      await this.persist(timestamp);
      this.update({
        initialized: true,
        busy: false,
        documents,
        activeScenario: active,
        history: active ? createScenarioAuthoringHistory(active) : null,
        mount: active ? this.mount(active, timestamp) : null,
        mounts: this.mounts(active, timestamp),
        activeMountId: active ? `scenario-mount:${this.profileId}` : null,
        status: active
          ? `Reopened exact Scenario ${active.id} from profile ${this.profileId}.`
          : "This profile has no mutable Scenario. Create one or clone a qualified template.",
      });
    } catch (error) {
      this.update({ initialized: false, busy: false, status: message(error) });
      throw error;
    }
  }

  public async createScenario(input: NewScenarioInput): Promise<ScenarioDocument> {
    this.requireReady();
    const timestamp = this.operationTime();
    this.update({ busy: true, status: "Creating a distinct mutable Scenario…" });
    try {
      const document = createPresetScenario(this.profileId, input, timestamp);
      this.persistenceTimestamp = timestamp;
      const saved = await this.repository!.save(document, null, null);
      this.activeScenarioId = saved.id;
      this.sessionGeneration += 1;
      await this.persist(timestamp);
      await this.refresh(saved, timestamp, `Created and saved Scenario ${saved.id}.`);
      return cloneScenarioDocument(saved);
    } catch (error) {
      this.update({ busy: false, status: message(error) });
      throw error;
    }
  }

  public async openScenario(id: string): Promise<void> {
    this.requireReady();
    const timestamp = this.operationTime();
    const document = await this.repository!.get(id);
    if (!document || document.availability !== "active") throw new Error(`Scenario '${id}' is unavailable or recoverable.`);
    this.activeScenarioId = document.id;
    this.sessionGeneration += 1;
    await this.persist(timestamp);
    await this.refresh(document, timestamp, `Opened exact Scenario ${document.id}.`);
  }

  public applyCommand(command: ScenarioAuthoringCommand): void {
    const timestamp = this.operationTime();
    const history = this.requireHistory();
    const next = applyScenarioAuthoringCommand(
      history.present,
      command,
      history.present.revision,
      history.present.generation,
      timestamp,
    );
    if (next.contentHash === history.present.contentHash) {
      this.update({ status: "No Scenario change was staged." });
      return;
    }
    const nextHistory: ScenarioAuthoringHistory = {
      ...history,
      past: [...history.past, cloneScenarioDocument(history.present)].slice(-64),
      present: next,
      future: [],
      cancelled: false,
      announcement: `Scenario revision ${next.revision} staged for CAS save.`,
    };
    this.update({
      history: nextHistory,
      activeScenario: next,
      mount: this.snapshot.mount ? markScenarioWorkspaceDirty(this.snapshot.mount) : null,
      status: nextHistory.announcement,
    });
  }

  public undo(): void {
    const history = undoScenarioAuthoring(this.requireHistory());
    this.update({
      history,
      activeScenario: history.present,
      mount: this.snapshot.mount ? markScenarioWorkspaceDirty(this.snapshot.mount) : null,
      status: history.announcement,
    });
  }

  public redo(): void {
    const history = redoScenarioAuthoring(this.requireHistory());
    this.update({
      history,
      activeScenario: history.present,
      mount: this.snapshot.mount ? markScenarioWorkspaceDirty(this.snapshot.mount) : null,
      status: history.announcement,
    });
  }

  public cancel(): void {
    const history = cancelScenarioAuthoring(this.requireHistory());
    const retained = this.snapshot.documents.find((document) => document.id === history.present.id);
    const reset = retained ? createScenarioAuthoringHistory(retained) : history;
    this.update({
      history: reset,
      activeScenario: reset.present,
      mount: this.snapshot.mount ? cancelScenarioWorkspaceEdit(this.snapshot.mount) : null,
      status: "Staged edits cancelled; durable Scenario authority is unchanged.",
    });
  }

  public async save(): Promise<ScenarioDocument> {
    const timestamp = this.operationTime();
    const history = this.requireHistory();
    const retained = await this.repository!.get(history.present.id);
    if (!retained) throw new Error("Scenario save cannot find its retained repository authority.");
    if (history.present.contentHash === retained.contentHash) {
      this.update({ status: `Scenario ${retained.id} is already durably saved.` });
      return retained;
    }
    if (history.present.revision !== retained.revision + 1) {
      throw new Error("Save requires one bounded staged revision; save or cancel before applying another command.");
    }
    const guard = this.guard(retained);
    const updatesPortableTarget = this.portableInventory?.documents.some((document) =>
      document.kind === "scenario" && document.id === retained.id && document.mutability === "mutable" && !document.builtIn) === true;
    this.update({ busy: true, status: `Saving Scenario revision ${history.present.revision}…` });
    try {
      this.assertGuard(guard, retained);
      this.persistenceTimestamp = timestamp;
      const saved = await this.repository!.save(history.present, retained.revision, retained.generation);
      if (updatesPortableTarget) {
        this.assertStaticGuardExceptOutput(guard);
        if (this.outputGeneration !== guard.outputGeneration + 1) {
          throw new Error("Target Scenario save did not advance exactly one portable authority generation.");
        }
      } else this.assertStaticGuard(guard);
      await this.persist(timestamp);
      await this.refresh(saved, timestamp, `Saved Scenario revision ${saved.revision} through exact revision/generation CAS.`);
      return saved;
    } catch (error) {
      this.update({ busy: false, status: `Save failed; durable authority is unchanged and retryable. ${message(error)}` });
      throw error;
    }
  }

  public async cloneActive(id: string, title: string): Promise<ScenarioDocument> {
    const timestamp = this.operationTime();
    const source = this.requireScenario();
    this.persistenceTimestamp = timestamp;
    const clone = await this.repository!.clone(source.id, id, title, timestamp);
    this.activeScenarioId = clone.id;
    this.sessionGeneration += 1;
    await this.persist(timestamp);
    await this.refresh(clone, timestamp, `Cloned ${source.id} into independent Scenario ${clone.id}.`);
    return clone;
  }

  public async moveActiveToRecovery(): Promise<void> {
    const timestamp = this.operationTime();
    const source = this.requireScenario();
    this.persistenceTimestamp = timestamp;
    await this.repository!.moveToRecovery(source.id, source.revision, source.generation, timestamp);
    this.activeScenarioId = null;
    this.sessionGeneration += 1;
    await this.persist(timestamp);
    await this.refresh(null, timestamp, `Moved ${source.id} to recoverable authority.`);
  }

  public async restore(id: string): Promise<void> {
    const timestamp = this.operationTime();
    const source = await this.repository!.get(id);
    if (!source) throw new Error(`Recoverable Scenario '${id}' is unavailable.`);
    this.persistenceTimestamp = timestamp;
    const restored = await this.repository!.restore(id, source.revision, source.generation, timestamp);
    this.activeScenarioId = restored.id;
    this.sessionGeneration += 1;
    await this.persist(timestamp);
    await this.refresh(restored, timestamp, `Recovered and opened ${restored.id}.`);
  }

  public async execute(): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const guard = this.guard(scenario);
    const executionId = `execution:${scenario.id.slice("scenario:".length)}:${compactTimestamp(timestamp)}`;
    const authority = compileScenarioExecution(scenario, executionId);
    this.update({ busy: true, status: `Executing exact Scenario revision ${scenario.revision}…` });
    try {
      const result = await executeScenario(authority, { now: () => timestamp });
      this.assertGuard(guard, scenario);
      const artifact = sealScenarioFoundryArtifact({
        kind: "execution",
        id: result.id,
        scenarioId: scenario.id,
        scenarioRevision: scenario.revision,
        scenarioGeneration: scenario.generation,
        scenarioContentHash: scenario.contentHash,
        createdAt: timestamp,
        payload: { authority, result },
      });
      await this.retain(artifact, timestamp, `Retained execution ${result.resultHash} and replay ${result.replayHash}.`);
      return artifact;
    } catch (error) {
      this.update({ busy: false, status: message(error) });
      throw error;
    }
  }

  public async retainReplay(executionId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const execution = this.executionArtifact(executionId);
    const payload = execution.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const artifact = sealScenarioFoundryArtifact({
      kind: "replay",
      id: `replay:${execution.id}`,
      scenarioId: execution.scenarioId,
      scenarioRevision: execution.scenarioRevision,
      scenarioGeneration: execution.scenarioGeneration,
      scenarioContentHash: execution.scenarioContentHash,
      createdAt: timestamp,
      payload: {
        executionId: payload.result.id,
        resultHash: payload.result.resultHash,
        replayHash: payload.result.replayHash,
        definition: payload.result.definition,
        snapshot: payload.result.snapshot,
      },
    });
    await this.retain(artifact, timestamp, `Retained deterministic replay ${payload.result.replayHash}.`);
    return artifact;
  }

  public async retainCheckpoint(executionId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const execution = this.executionArtifact(executionId);
    const payload = execution.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const checkpointBase = {
      schemaVersion: MISSION_EXECUTION_CHECKPOINT_SCHEMA_VERSION,
      missionPlanId: payload.result.missionPlanId,
      missionDefinitionHash: payload.result.missionDefinitionHash,
      sourceHash: payload.result.sourceHash,
      unitSystemHash: payload.result.unitSystemHash,
      compilerVersion: payload.result.compilerVersion,
      scheduleHash: payload.result.scheduleHash,
      definition: payload.result.definition,
      snapshot: payload.result.snapshot,
      logicalStep: payload.result.logicalStep,
      nextCommandIndex: payload.result.appliedCommandIds.length,
      appliedCommandIds: payload.result.appliedCommandIds,
      appliedNodeIds: payload.result.appliedNodeIds,
      events: payload.result.events,
      ledger: payload.result.ledger,
      hashVersion: MISSION_CHECKPOINT_HASH_VERSION,
    };
    const checkpoint = payload.result.checkpoint ?? { ...checkpointBase, hash: hashMissionCheckpoint(checkpointBase) };
    const artifact = sealScenarioFoundryArtifact({
      kind: "checkpoint",
      id: `checkpoint:${execution.id}`,
      scenarioId: execution.scenarioId,
      scenarioRevision: execution.scenarioRevision,
      scenarioGeneration: execution.scenarioGeneration,
      scenarioContentHash: execution.scenarioContentHash,
      createdAt: timestamp,
      payload: checkpoint,
    });
    await this.retain(artifact, timestamp, `Retained checkpoint for ${payload.result.id}.`);
    return artifact;
  }

  public async branch(executionId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const execution = this.executionArtifact(executionId);
    const payload = execution.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const branch = createScenarioExecutionBranch(
      payload.authority,
      payload.result,
      `branch:${execution.id}:${compactTimestamp(timestamp)}`,
      timestamp,
    );
    const artifact = sealScenarioFoundryArtifact({
      kind: "branch",
      id: branch.id,
      scenarioId: execution.scenarioId,
      scenarioRevision: execution.scenarioRevision,
      scenarioGeneration: execution.scenarioGeneration,
      scenarioContentHash: execution.scenarioContentHash,
      createdAt: timestamp,
      payload: { branch, authority: payload.authority },
    });
    await this.retain(artifact, timestamp, `Retained branch ${branch.branchHash}.`);
    return artifact;
  }

  public async executeBranch(branchId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const branchArtifact = this.artifacts.find((candidate) => candidate.kind === "branch" && candidate.id === branchId);
    if (!branchArtifact) throw new Error(`Exact retained branch '${branchId}' is unavailable.`);
    const payload = branchArtifact.payload as { branch: ScenarioExecutionBranch; authority: ScenarioExecutionAuthority };
    const authority = compileScenarioBranchExecution(
      payload.authority,
      payload.branch,
      `execution:branch:${compactTimestamp(timestamp)}`,
    );
    const result = await executeScenario(authority, { now: () => timestamp });
    const artifact = sealScenarioFoundryArtifact({
      kind: "execution",
      id: result.id,
      scenarioId: branchArtifact.scenarioId,
      scenarioRevision: branchArtifact.scenarioRevision,
      scenarioGeneration: branchArtifact.scenarioGeneration,
      scenarioContentHash: branchArtifact.scenarioContentHash,
      createdAt: timestamp,
      payload: { authority, result, sourceBranchId: branchId, sourceBranchHash: payload.branch.branchHash },
    });
    await this.retain(artifact, timestamp, `Executed retained branch ${branchId} as ${result.resultHash}.`);
    return artifact;
  }

  public async compare(controlExecutionId: string, variantExecutionId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const control = this.executionSource(this.executionArtifact(controlExecutionId));
    const variant = this.executionSource(this.executionArtifact(variantExecutionId));
    assertComparisonSourceMatchesScenario(control, scenario, "control");
    const relationship = sameComparisonAuthority(control, variant)
      ? "same-scenario" as const
      : assertPromotionComparisonLineage(variant, scenario, this.artifacts);
    const comparison = compareScenarioExecutions(
      `comparison:${compactTimestamp(timestamp)}`,
      control.result,
      variant.result,
    );
    const artifact = sealScenarioFoundryArtifact({
      kind: "comparison",
      id: comparison.id,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      createdAt: timestamp,
      payload: { comparison, controlSource: control, variantSource: variant, relationship },
    });
    await this.retain(artifact, timestamp, `Retained comparison ${comparison.comparisonHash}.`);
    return artifact;
  }

  public async runUncertainty(input: {
    readonly sampleCount?: number;
    readonly workerCount?: number;
    readonly seed?: string;
    readonly resumeArtifactId?: string;
  } = {}): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const resumeArtifact = input.resumeArtifactId
      ? this.artifacts.find((candidate) => candidate.id === input.resumeArtifactId && candidate.kind === "uncertainty")
      : undefined;
    if (input.resumeArtifactId && !resumeArtifact) {
      const reason = "Exact retained uncertainty resume authority is unavailable.";
      this.update({ status: reason });
      throw new Error(reason);
    }
    if (resumeArtifact && (resumeArtifact.scenarioContentHash !== scenario.contentHash || resumeArtifact.scenarioGeneration !== scenario.generation)) {
      const reason = "Uncertainty resume refused stale Scenario generation or content authority.";
      this.update({ status: reason });
      throw new Error(reason);
    }
    const resumeEvidence = resumeArtifact
      ? (resumeArtifact.payload as {
        result: MissionUncertaintyResult;
        definition: { sampleCount: number; createdAt: string; seed: string };
        binding: { executionAuthorityHash: string };
      })
      : undefined;
    const execution = resumeEvidence
      ? this.artifacts.find((candidate) => candidate.kind === "execution" &&
        candidate.scenarioContentHash === scenario.contentHash &&
        candidate.scenarioGeneration === scenario.generation &&
        (candidate.payload as { authority?: { authorityHash?: string } }).authority?.authorityHash === resumeEvidence.binding.executionAuthorityHash)
      : this.latestCompatibleExecution(scenario);
    if (!execution) {
      const reason = "Uncertainty resume refused unavailable exact execution authority.";
      this.update({ status: reason });
      throw new Error(reason);
    }
    const payload = execution.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const resume = resumeEvidence?.result;
    const sampleCount = input.sampleCount ?? resumeEvidence?.definition.sampleCount ?? 8;
    const guard = this.guard(scenario);
    const abort = new AbortController();
    this.studyAbort?.abort();
    this.studyAbort = abort;
    this.update({ busy: true, status: "Starting bounded uncertainty study…" });
    try {
      const evidence = await runScenarioUncertaintyStudy({
        scenario,
        authority: payload.authority,
        timestamp,
        definitionCreatedAt: resumeEvidence?.definition.createdAt,
        sampleCount,
        workerCount: input.workerCount ?? 2,
        seed: input.seed ?? resumeEvidence?.definition.seed ?? "seed:scenario-foundry-mounted",
        signal: abort.signal,
        resume,
        onPartial: (partial) => this.update({ status: `Uncertainty progress ${partial.samples.length}/${sampleCount}; partial evidence retained in operation authority.` }),
      });
      this.assertGuard(guard, scenario);
      const artifact = sealScenarioFoundryArtifact({
        kind: "uncertainty",
        id: evidence.result.id,
        scenarioId: scenario.id,
        scenarioRevision: scenario.revision,
        scenarioGeneration: scenario.generation,
        scenarioContentHash: scenario.contentHash,
        createdAt: timestamp,
        payload: evidence,
      });
      await this.retain(artifact, timestamp, evidence.result.cancelled
        ? `Retained partial uncertainty result with ${evidence.result.samples.length}/${sampleCount} ordered samples.`
        : `Retained completed uncertainty result ${evidence.result.resultHash}.`);
      return artifact;
    } catch (error) {
      this.update({ busy: false, status: message(error) });
      throw error;
    } finally {
      if (this.studyAbort === abort) this.studyAbort = null;
    }
  }

  public cancelStudy(): void {
    if (!this.studyAbort) {
      this.update({ status: "No active Scenario study is available to cancel." });
      return;
    }
    this.studyAbort.abort();
    this.update({ status: "Cancellation requested; completed partial items will be retained in deterministic order." });
  }

  public async runOptimization(input: { readonly steps?: number; readonly workerCount?: number } = {}): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const execution = this.latestCompatibleExecution(scenario);
    const payload = execution.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const guard = this.guard(scenario);
    const abort = new AbortController();
    this.studyAbort?.abort();
    this.studyAbort = abort;
    this.update({ busy: true, status: "Starting bounded optimization…" });
    try {
      const evidence = await runScenarioOptimizationStudy({
        scenario,
        authority: payload.authority,
        timestamp,
        steps: input.steps ?? 3,
        workerCount: input.workerCount ?? 2,
        signal: abort.signal,
        onPartial: (partial) => this.update({ status: `Optimization progress ${partial.candidates.length}/${partial.totalCandidateCount}; exact candidates remain ordered.` }),
      });
      this.assertGuard(guard, scenario);
      const artifact = sealScenarioFoundryArtifact({
        kind: "optimization",
        id: evidence.result.id,
        scenarioId: scenario.id,
        scenarioRevision: scenario.revision,
        scenarioGeneration: scenario.generation,
        scenarioContentHash: scenario.contentHash,
        createdAt: timestamp,
        payload: evidence,
      });
      await this.retain(artifact, timestamp, `Retained optimization ${evidence.result.resultHash}; ${evidence.result.paretoCandidateIds.length} nondominated candidate(s), no global-optimality claim.`);
      return artifact;
    } catch (error) {
      this.update({ busy: false, status: message(error) });
      throw error;
    } finally {
      if (this.studyAbort === abort) this.studyAbort = null;
    }
  }

  public async promoteCandidate(optimizationArtifactId: string, candidateId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const artifact = this.artifacts.find((candidate) => candidate.id === optimizationArtifactId && candidate.kind === "optimization");
    if (!artifact || artifact.scenarioContentHash !== scenario.contentHash || artifact.scenarioGeneration !== scenario.generation) {
      throw new Error("Optimization promotion refused stale or unavailable exact authority.");
    }
    const evidence = artifact.payload as {
      result: MissionOptimizationResult;
      definition: MissionOptimizationDefinition;
      definitionHash: string;
      binding: { bindingHash: string };
    };
    const candidate = evidence.result.candidates.find((entry) => entry.candidateId === candidateId);
    if (!candidate || candidate.status !== "completed" || candidate.feasible !== true ||
        candidate.executionResultHash === null || candidate.replayHash === null) {
      throw new Error("Only a completed feasible exact optimization candidate can be promoted.");
    }
    const promotedScenario = createPromotedScenario(scenario, evidence.definition, candidate, timestamp);
    this.persistenceTimestamp = timestamp;
    const savedPromotion = await this.repository!.save(promotedScenario, null, null);
    const promotion = {
      version: "scenario-foundry.optimization-promotion/1",
      sourceScenarioId: scenario.id,
      sourceScenarioContentHash: scenario.contentHash,
      optimizationResultId: evidence.result.id,
      optimizationResultHash: evidence.result.resultHash,
      definitionHash: evidence.definitionHash,
      bindingHash: evidence.binding.bindingHash,
      candidate,
      promotedBranchId: `branch:promotion:${candidate.candidateIndex}:${compactTimestamp(timestamp)}`,
      promotedScenarioId: savedPromotion.id,
      promotedScenarioContentHash: savedPromotion.contentHash,
      promotedMissionPlanId: savedPromotion.missionPlan.id,
      promotedMissionDefinitionHash: hashMissionDefinition(savedPromotion.missionPlan),
    } as const;
    const retained = sealScenarioFoundryArtifact({
      kind: "promotion",
      id: promotion.promotedBranchId,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      createdAt: timestamp,
      payload: { ...promotion, promotedScenario: savedPromotion, promotionHash: hashCanonical(promotion) },
    });
    await this.retain(retained, timestamp, `Promoted feasible candidate ${candidate.candidateId} with exact result and replay provenance.`);
    await this.refresh(scenario, timestamp, `Promoted feasible candidate ${candidate.candidateId} into independent Scenario ${savedPromotion.id}.`);
    return retained;
  }

  public async executePromotion(promotionArtifactId: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const promotion = this.artifacts.find((candidate) => candidate.kind === "promotion" && candidate.id === promotionArtifactId);
    if (!promotion) throw new Error(`Exact retained promotion '${promotionArtifactId}' is unavailable.`);
    const promotedScenario = (promotion.payload as { promotedScenario?: ScenarioDocument }).promotedScenario;
    if (!promotedScenario) throw new Error("Promotion does not retain an executable independent Scenario branch.");
    const reopened = await this.repository!.get(promotedScenario.id);
    if (!reopened || reopened.contentHash !== promotedScenario.contentHash) {
      throw new Error("Promoted Scenario branch is stale, unavailable, or forged.");
    }
    const authority = compileScenarioExecution(reopened, `execution:promotion:${compactTimestamp(timestamp)}`);
    const result = await executeScenario(authority, { now: () => timestamp });
    const artifact = sealScenarioFoundryArtifact({
      kind: "execution",
      id: result.id,
      scenarioId: reopened.id,
      scenarioRevision: reopened.revision,
      scenarioGeneration: reopened.generation,
      scenarioContentHash: reopened.contentHash,
      createdAt: timestamp,
      payload: { authority, result, sourcePromotionId: promotion.id, sourcePromotionHash: promotion.artifactHash },
    });
    await this.retain(artifact, timestamp, `Executed promoted Scenario ${reopened.id} as ${result.resultHash}.`);
    return artifact;
  }

  public async composeLabScript(source: string): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const sourceScenario = this.requireSavedScenario();
    const guard = this.guard(sourceScenario);
    const parsed = parseLabScript(source);
    if (!parsed.ok) {
      throw new Error(parsed.diagnostics.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`).join(" "));
    }
    const context = {
      unitContexts: [{ id: sourceScenario.missionPlan.unitContext.id, hash: sourceScenario.missionPlan.unitContextHash }],
      bodyIds: [],
      spacecraft: [],
      maneuvers: [],
      extensionIds: [],
    };
    const adapters = createDeclarativeLabScriptAdapters();
    const dryRun = dryRunLabScript(parsed.document, context, adapters);
    const compiled = compileLabScript(parsed.document, context, adapters);
    if (dryRun.compiledHash !== compiled.compiledHash) throw new Error("LabScript dry run and executable compilation hashes diverged.");
    const authority: ScenarioLabScriptAuthority = {
      profileId: this.profileId,
      repositoryId: this.repositoryId,
      storageId: this.storageId,
      workspaceId: this.workspaceId,
      workspaceGeneration: this.sessionGeneration,
      registryHash: hashCanonical(adapters.map((adapter) => ({ id: adapter.id, version: adapter.version }))),
      outputGeneration: this.outputGeneration,
    };
    const adapter = createScenarioLabScriptTransactionAdapter({
      repository: this.repository!,
      expectedAuthority: authority,
      currentAuthority: () => ({
        ...authority,
        workspaceGeneration: this.sessionGeneration,
        outputGeneration: this.outputGeneration,
      }),
      resolveScenario: (id, contentHash) => id === sourceScenario.id && contentHash === sourceScenario.contentHash
        ? sourceScenario
        : null,
      commitTransaction: (input) => this.commitLabScriptTransaction(input, timestamp),
    });
    this.update({ busy: true, status: "Executing one bounded isolated LabScript composition transaction…" });
    const evidence = await executeLabScriptTransaction(compiled, { revision: 0, scenario: null }, 0, adapter);
    if (evidence.status !== "completed" || evidence.resultingRevision === null) {
      this.update({ busy: false, status: evidence.error ?? `LabScript ${evidence.status}.` });
      throw new Error(evidence.error ?? `LabScript transaction ended with '${evidence.status}'.`);
    }
    if (this.sessionGeneration !== guard.sessionGeneration || this.outputGeneration !== guard.outputGeneration + 1) {
      throw new Error("LabScript atomic publication changed unexpected profile, session, or output authority.");
    }
    const scenarioOperation = compiled.operations.find((operation) => operation.statementKind === "scenario");
    const scenarioPayload = scenarioOperation?.effect.kind === "document-operation"
      ? scenarioOperation.effect.value as { id?: unknown }
      : null;
    const outputId = typeof scenarioPayload?.id === "string" ? scenarioPayload.id : "";
    const composed = outputId ? await this.repository!.get(outputId) : null;
    if (!composed) throw new Error("LabScript completed without a reopenable exact Scenario document.");
    let editor: LabScriptEditorDocument = createLabScriptEditorDocument(composed.id.slice("scenario:".length), source);
    editor = appendLabScriptRunHistory(editor, {
      id: `run:${compactTimestamp(timestamp)}`,
      startedAt: timestamp,
      completedAt: timestamp,
      evidence,
    });
    const artifact = sealScenarioFoundryArtifact({
      kind: "labscript",
      id: editor.id,
      scenarioId: composed.id,
      scenarioRevision: composed.revision,
      scenarioGeneration: composed.generation,
      scenarioContentHash: composed.contentHash,
      createdAt: timestamp,
      payload: {
        editor,
        dryRun: { compiledHash: dryRun.compiledHash, resources: dryRun.resources },
        evidence,
        sourceScenarioId: sourceScenario.id,
        sourceScenarioContentHash: sourceScenario.contentHash,
        outputScenarioContentHash: composed.contentHash,
      },
    });
    this.activeScenarioId = composed.id;
    this.sessionGeneration += 1;
    await this.retain(artifact, timestamp, `Retained LabScript ${evidence.evidenceHash} and opened composed Scenario ${composed.id}.`);
    await this.refresh(composed, timestamp, `Retained LabScript ${evidence.evidenceHash} and opened composed Scenario ${composed.id}.`);
    return artifact;
  }

  public async curateReport(): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const selected = latestCompatibleArtifacts(this.artifacts, scenario, [
      "execution", "replay", "checkpoint", "branch", "comparison", "uncertainty", "optimization", "promotion", "labscript",
    ]);
    if (!selected.some((artifact) => artifact.kind === "execution")) {
      throw new Error("A compatible retained execution is required before curating a multi-source report.");
    }
    const sources = selected.map((artifact) => reportSourceForArtifact(scenario, artifact));
    const base = createDefaultScenarioReportLayout();
    const rows: ScenarioReportLayoutRow[] = [
      ...base.rows,
      ...sources.map((source, index) => ({
        id: `row:${source.kind}:${index}`,
        order: base.rows.length + index,
        category: reportCategory(source.kind),
        label: `Retained ${source.kind} authority`,
        sourceId: source.id,
        expectedSourceKind: source.kind,
        selector: "retained-payload" as const,
        unitId: null,
        required: true,
      })),
    ];
    const layout = createScenarioReportLayout({
      schemaVersion: base.schemaVersion,
      id: `report-layout:${scenario.id.slice("scenario:".length)}:${compactTimestamp(timestamp)}`,
      title: `${scenario.title} exact retained-source layout`,
      version: 1,
      rows,
    });
    const report = buildScenarioEvidenceReport(scenario, layout, {
      id: `report:${scenario.id.slice("scenario:".length)}:${compactTimestamp(timestamp)}`,
      title: `${scenario.title} retained laboratory evidence`,
      createdAt: timestamp,
      expectedScenarioContentHash: scenario.contentHash,
      sources,
    });
    const reportHash = renderEvidenceReportJson(report).reportHash;
    const artifact = sealScenarioFoundryArtifact({
      kind: "report",
      id: report.id,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      createdAt: timestamp,
      payload: { layout, sources, report, reportHash },
    });
    await this.retain(artifact, timestamp, `Retained report ${reportHash} from ${sources.length + 3} exact compatible sources.`);
    return artifact;
  }

  public async publishGuidedBook(): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const executionArtifact = this.latestCompatibleExecution(scenario);
    const executionPayload = executionArtifact.payload as { authority: ScenarioExecutionAuthority; result: MissionExecutionResult };
    const related = latestCompatibleArtifacts(this.artifacts, scenario, ["uncertainty", "optimization", "promotion", "labscript", "report"]);
    if (!related.some((artifact) => artifact.kind === "report")) {
      throw new Error("Curate and retain an exact compatible report before publishing a guided book.");
    }
    const draft = createScenarioGuidedBook(scenario, timestamp, {
      execution: {
        reference: {
          id: "scenario-execution",
          kind: "scenario-execution",
          documentId: executionPayload.result.id,
          hash: executionPayload.result.resultHash,
          version: "scenario-execution/1",
        },
        scenarioId: scenario.id,
        scenarioRevision: scenario.revision,
        scenarioGeneration: scenario.generation,
        scenarioContentHash: scenario.contentHash,
        missionPlanId: scenario.missionPlan.id,
        executionAuthorityHash: executionPayload.authority.authorityHash,
        resultHash: executionPayload.result.resultHash,
      },
      additionalReferences: related.map(bookReferenceForArtifact),
    });
    const publication = publishScenarioGuidedBook(
      draft,
      `published-book:${scenario.id.slice("scenario:".length)}:${compactTimestamp(timestamp)}`,
      timestamp,
    );
    const progress = createLearnerProgress(publication.book, {
      id: `learner-progress:${scenario.id.slice("scenario:".length)}`,
      learnerSessionId: `learner-session:${this.profileId}`,
      timestamp,
    });
    const artifact = sealScenarioFoundryArtifact({
      kind: "book",
      id: publication.id,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      createdAt: timestamp,
      payload: { draft, publication, progress },
    });
    await this.retain(artifact, timestamp, `Published immutable guided book ${publication.publishedHash} with independent learner progress.`);
    return artifact;
  }

  public async advanceLearner(): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const artifact = latestCompatibleArtifacts(this.artifacts, scenario, ["book"]).at(-1);
    if (!artifact) throw new Error("Publish an exact compatible guided book before updating learner progress.");
    const payload = artifact.payload as {
      draft: unknown;
      publication: ReturnType<typeof publishScenarioGuidedBook>;
      progress: LearnerProgressDocument;
    };
    const available = payload.progress.stepStates.find((state) => state.status === "available");
    if (!available) throw new Error("All guided-book learner steps are already complete or acknowledged.");
    const evaluation = evaluateLabBookStep(payload.publication.book, available.stepId, {
      artifact: (reference) => learnerArtifact(this.artifacts, reference),
      metric: () => null,
      eventCount: () => null,
    });
    const progress = applyLabBookStepEvaluation(
      payload.publication.book,
      payload.progress,
      available.stepId,
      evaluation,
      payload.progress.revision,
      timestamp,
    );
    const retained = sealScenarioFoundryArtifact({
      kind: "book",
      id: artifact.id,
      scenarioId: artifact.scenarioId,
      scenarioRevision: artifact.scenarioRevision,
      scenarioGeneration: artifact.scenarioGeneration,
      scenarioContentHash: artifact.scenarioContentHash,
      createdAt: timestamp,
      payload: { ...payload, progress },
    });
    await this.retain(retained, timestamp, `Learner step ${available.stepId} is ${evaluation.status}; progress revision ${progress.revision} persisted independently.`);
    return retained;
  }

  public async exportRetainedLaboratory(): Promise<ScenarioFoundryRetainedArtifact> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const executionArtifact = this.latestCompatibleExecution(scenario);
    const execution = (executionArtifact.payload as { result: MissionExecutionResult }).result;
    const scriptArtifact = latestCompatibleArtifacts(this.artifacts, scenario, ["labscript"]).at(-1);
    const reportArtifact = latestCompatibleArtifacts(this.artifacts, scenario, ["report"]).at(-1);
    const bookArtifact = latestCompatibleArtifacts(this.artifacts, scenario, ["book"]).at(-1);
    if (!scriptArtifact || !reportArtifact || !bookArtifact) {
      throw new Error("Package export requires exact compatible LabScript, report, book, and learner-progress authority.");
    }
    const scriptPayload = scriptArtifact.payload as { editor: LabScriptEditorDocument; outputScenarioContentHash: string };
    const reportPayload = reportArtifact.payload as {
      layout: Parameters<typeof buildScenarioEvidenceReport>[1];
      report: ReturnType<typeof buildScenarioEvidenceReport>;
    };
    const bookPayload = bookArtifact.payload as {
      publication: ReturnType<typeof publishScenarioGuidedBook>;
      progress: LearnerProgressDocument;
    };
    const template = templateForScenario(scenario);
    const executionDocument = createMissionArtifactDocument({
      id: `artifact:${execution.id}`,
      kind: "execution-result",
      missionPlanId: scenario.missionPlan.id,
      createdAt: executionArtifact.createdAt,
      payload: execution,
    });
    const additionalMissionArtifacts = retainedStudyMissionArtifacts(this.artifacts, scenario);
    const retainedDocuments = this.retainedDocuments.filter((document) =>
      (document.authority.scenarioId === scenario.id &&
        document.authority.scenarioRevision === scenario.revision &&
        document.authority.scenarioGeneration === scenario.generation &&
        document.authority.scenarioContentHash === scenario.contentHash) ||
      (document.kind === "execution" &&
        (document.payload as ScenarioExecutionSourceEnvelope).sourcePromotionId !== null &&
        this.artifacts.some((artifact) => artifact.kind === "promotion" &&
          artifact.id === (document.payload as ScenarioExecutionSourceEnvelope).sourcePromotionId &&
          artifact.scenarioId === scenario.id && artifact.scenarioContentHash === scenario.contentHash)));
    const complete = createRetainedScenarioLabPack({
      scenario,
      template,
      executionArtifact: executionDocument,
      additionalMissionArtifacts,
      script: scriptPayload.editor,
      scriptScenarioContentHash: scriptPayload.outputScenarioContentHash,
      layout: reportPayload.layout,
      report: reportPayload.report,
      publication: bookPayload.publication,
      progress: bookPayload.progress,
      timestamp,
      namespace: `${scenario.id.slice("scenario:".length)}-${compactTimestamp(timestamp)}`,
      retainedDocuments,
    });
    const payload = {
      pack: complete.pack,
      scenarioContentHash: complete.scenarioContentHash,
      executionResultHash: complete.executionResultHash,
      reportHash: complete.reportHash,
      publicationHash: complete.publicationHash,
      learnerProgressId: complete.learnerProgressId,
      missionArtifactIds: [executionDocument.id, ...additionalMissionArtifacts.map((document) => document.id)],
      retainedDocumentIds: retainedDocuments.map((document) => `${document.kind}:${document.id}`),
    };
    const artifact = sealScenarioFoundryArtifact({
      kind: "package",
      id: complete.pack.container.manifest.id,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      createdAt: timestamp,
      payload,
    });
    await this.retain(artifact, timestamp, `Exported exact retained laboratory ${complete.pack.container.manifest.packHash} with ${complete.pack.container.manifest.entries.length} documents.`);
    return artifact;
  }

  public async importLatestLaboratory(
    resolution: LabPackConflictResolution = "clone",
  ): Promise<StagedLabPackImport> {
    const timestamp = this.operationTime();
    const scenario = this.requireSavedScenario();
    const sourceArtifact = [...this.artifacts].reverse().find((artifact) => artifact.kind === "package" &&
      artifact.scenarioId === scenario.id &&
      typeof (artifact.payload as { pack?: unknown }).pack === "object" &&
      (artifact.payload as { targetState?: unknown }).targetState === undefined);
    const bookArtifact = latestCompatibleArtifacts(this.artifacts, scenario, ["book"]).at(-1);
    if (!sourceArtifact || !bookArtifact) throw new Error("Export an exact retained laboratory before starting mounted import.");
    const source = sourceArtifact.payload as { pack: LabPackExportResult };
    const publication = (bookArtifact.payload as { publication: ReturnType<typeof publishScenarioGuidedBook> }).publication;
    const registry = createScenarioLabPackRegistry(publication.book);
    const targetProfileId = `${this.profileId}:import-target`;
    let targetEnvelope = await this.persistence.load(targetProfileId);
    if (!targetEnvelope) {
      targetEnvelope = await this.initializeIndependentTargetProfile(targetProfileId, timestamp);
    }
    let targetState = independentTargetState(targetEnvelope, targetProfileId);
    let stagedForCommit: StagedLabPackImport | null = null;
    const target = new ScenarioFoundryLabPackTarget(
      () => structuredClone(targetState),
      async (nextState) => {
        if (!stagedForCommit || !targetEnvelope!.portableInventory) {
          throw new Error("Independent target commit has no exact staged schema-3 portable authority.");
        }
        const portableInventory = applyScenarioFoundryPortableImport({
          profileId: targetProfileId,
          repositoryId: `scenario-repository:${targetProfileId}`,
          storageId: `scenario-storage:${targetProfileId}`,
          workspaceId: `scenario-workspace:${targetProfileId}`,
          sessionGeneration: targetEnvelope!.sessionGeneration,
          current: targetEnvelope!.portableInventory,
          nextDocuments: nextState.documents,
          staged: stagedForCommit,
          sourceManifest: source.pack.container.manifest,
          updatedAt: timestamp,
        });
        targetEnvelope = await this.commitIndependentTargetProfile({
          targetProfileId,
          previous: targetEnvelope!,
          portableInventory,
          timestamp,
        });
        targetState = independentTargetState(targetEnvelope, targetProfileId);
      },
    );
    let staged = await stageLabPackImport(source.pack.text, registry, target, { applicationVersion: "4.0.0" });
    if (staged.conflicts.length > 0) {
      const resolutions: Record<string, LabPackConflictResolution> = {};
      const cloneIds: Record<string, string> = {};
      for (const conflict of staged.conflicts) {
        const selected = conflict.allowedResolutions.includes(resolution) ? resolution
          : conflict.allowedResolutions.includes("skip") ? "skip"
            : "cancel";
        resolutions[conflict.key] = selected;
        if (selected === "clone") {
          cloneIds[conflict.key] = mountedCloneId(conflict.importedId, timestamp);
        }
      }
      staged = await stageLabPackImport(source.pack.text, registry, target, {
        applicationVersion: "4.0.0",
        resolutions,
        cloneIds,
      });
    }
    if (staged.cancelled || !staged.readyToCommit) {
      this.update({ status: staged.cancelled
        ? "Mounted Lab Pack import was cancelled without mutation."
        : "Mounted Lab Pack import still has unresolved conflict authority." });
      return staged;
    }
    stagedForCommit = staged;
    await commitStagedLabPackImport(staged, target, {
      sourceText: source.pack.text,
      registry,
      applicationVersion: "4.0.0",
    });
    const targetController = createScenarioFoundryController({
      profileId: targetProfileId,
      persistence: this.persistence,
      clock: { now: () => timestamp },
    });
    await targetController.initialize();
    if (!targetController.getSnapshot().activeScenario || targetController.getSnapshot().mounts.length < 3) {
      throw new Error("Independent target profile committed but did not reload exact Scenario and workspace authority.");
    }
    this.update({
      status: `Imported into independent profile ${targetProfileId}; reloaded ${targetState.documents.length} exact target documents at generation ${targetState.generation}.`,
    });
    return staged;
  }

  public async openImportedTarget(): Promise<ScenarioFoundryController> {
    const target = createScenarioFoundryController({
      profileId: `${this.profileId}:import-target`,
      persistence: this.persistence,
      clock: this.clock,
    });
    await target.initialize();
    if (!target.getSnapshot().activeScenario || !target.getSnapshot().portableInventory || target.getSnapshot().mounts.length < 3) {
      throw new Error("Independent imported target is unavailable or did not reload exact portable workspace authority.");
    }
    return target;
  }

  public async openIndependentProfile(profileId: string): Promise<ScenarioFoundryController> {
    requireIdentifier(profileId, "independent profile id");
    if (profileId === this.profileId) throw new Error("Independent profile must differ from the active profile.");
    const target = createScenarioFoundryController({
      profileId,
      persistence: this.persistence,
      clock: this.clock,
    });
    await target.initialize();
    if (!target.getSnapshot().activeScenario || !target.getSnapshot().portableInventory || target.getSnapshot().mounts.length < 3) {
      throw new Error("Independent profile did not reload exact portable Scenario authority.");
    }
    return target;
  }

  public async importLaboratoryTextIntoNewProfile(
    sourceText: string,
    targetProfileId: string,
    resolution: LabPackConflictResolution = "clone",
  ): Promise<StagedLabPackImport> {
    this.requireReady();
    requireIdentifier(targetProfileId, "new target profile id");
    if (await this.persistence.load(targetProfileId)) {
      throw new Error(`Portable import target '${targetProfileId}' already exists; a second clean profile is required.`);
    }
    return this.importLaboratoryTextIntoProfile(sourceText, targetProfileId, resolution);
  }

  public async importLaboratoryTextIntoProfile(
    sourceText: string,
    targetProfileId: string,
    resolution: LabPackConflictResolution = "clone",
  ): Promise<StagedLabPackImport> {
    this.requireReady();
    requireIdentifier(targetProfileId, "target profile id");
    if (targetProfileId === this.profileId) throw new Error("Portable import target must be independent from the active source profile.");
    const timestamp = this.operationTime();
    const parsed = parseLabPackText(sourceText);
    if (!parsed.ok) throw new Error(parsed.error);
    const bookEntry = parsed.value.manifest.entries.find((entry) => entry.kind === "immutable-catalog");
    const bookValue = bookEntry ? parsed.value.documents[bookEntry.path] : null;
    const book = validateLabBookDocument(bookValue);
    if (!book.ok || book.value.origin !== "built-in") {
      throw new Error("Portable target import requires its exact immutable guided-book Catalog authority.");
    }
    const registry = createScenarioLabPackRegistry(book.value);
    let targetEnvelope = await this.persistence.load(targetProfileId);
    if (!targetEnvelope) targetEnvelope = await this.initializeIndependentTargetProfile(targetProfileId, timestamp);
    let targetState = independentTargetState(targetEnvelope, targetProfileId);
    let stagedForCommit: StagedLabPackImport | null = null;
    const target = new ScenarioFoundryLabPackTarget(
      () => structuredClone(targetState),
      async (nextState) => {
        if (!stagedForCommit || !targetEnvelope!.portableInventory) {
          throw new Error("Independent target commit has no exact staged schema-3 portable authority.");
        }
        const portableInventory = applyScenarioFoundryPortableImport({
          profileId: targetProfileId,
          repositoryId: `scenario-repository:${targetProfileId}`,
          storageId: `scenario-storage:${targetProfileId}`,
          workspaceId: `scenario-workspace:${targetProfileId}`,
          sessionGeneration: targetEnvelope!.sessionGeneration,
          current: targetEnvelope!.portableInventory,
          nextDocuments: nextState.documents,
          staged: stagedForCommit,
          sourceManifest: parsed.value.manifest,
          updatedAt: timestamp,
        });
        targetEnvelope = await this.commitIndependentTargetProfile({
          targetProfileId,
          previous: targetEnvelope!,
          portableInventory,
          timestamp,
        });
        targetState = independentTargetState(targetEnvelope, targetProfileId);
      },
    );
    let staged = await stageLabPackImport(sourceText, registry, target, { applicationVersion: "4.0.0" });
    if (staged.conflicts.length > 0) {
      const resolutions: Record<string, LabPackConflictResolution> = {};
      const cloneIds: Record<string, string> = {};
      for (const conflict of staged.conflicts) {
        const selected = conflict.allowedResolutions.includes(resolution) ? resolution
          : conflict.allowedResolutions.includes("skip") ? "skip" : "cancel";
        resolutions[conflict.key] = selected;
        if (selected === "clone") cloneIds[conflict.key] = mountedCloneId(conflict.importedId, timestamp);
      }
      staged = await stageLabPackImport(sourceText, registry, target, {
        applicationVersion: "4.0.0",
        resolutions,
        cloneIds,
      });
    }
    if (staged.cancelled || !staged.readyToCommit) return staged;
    stagedForCommit = staged;
    await commitStagedLabPackImport(staged, target, {
      sourceText,
      registry,
      applicationVersion: "4.0.0",
    });
    const reloaded = createScenarioFoundryController({
      profileId: targetProfileId,
      persistence: this.persistence,
      clock: { now: () => timestamp },
    });
    await reloaded.initialize();
    if (!reloaded.getSnapshot().activeScenario || !reloaded.getSnapshot().portableInventory || reloaded.getSnapshot().mounts.length < 3) {
      throw new Error("Independent second target did not reload exact portable Scenario and workspace authority.");
    }
    this.update({ status: `Imported target-owned Lab Pack into independent profile ${targetProfileId} at generation ${targetState.generation}.` });
    return staged;
  }

  public reExportImportedLaboratory(): {
    readonly text: string;
    readonly packHash: string;
    readonly packId: string;
    readonly sourcePackId: string;
    readonly sourcePackHash: string;
    readonly targetProfileId: string;
    readonly targetGeneration: number;
  } {
    if (!this.portableInventory || this.portableInventory.profileId !== this.profileId || !this.portableInventory.sourceManifest) {
      throw new Error("This profile has no target-owned portable laboratory authority to re-export.");
    }
    const exported = exportScenarioFoundryPortableInventory(this.portableInventory);
    return {
      text: exported.text,
      packHash: exported.container.manifest.packHash,
      packId: exported.container.manifest.id,
      sourcePackId: this.portableInventory.sourceManifest.id,
      sourcePackHash: this.portableInventory.sourceManifest.packHash,
      targetProfileId: this.profileId,
      targetGeneration: this.portableInventory.generation,
    };
  }

  public async evaluateImportedLearnerProgress(): Promise<LearnerProgressDocument> {
    this.requireReady();
    const inventory = this.portableInventory;
    if (!inventory) throw new Error("This profile has no target-owned portable learner authority.");
    const learnerId = inventory.resolvedEntries.find((entry) => entry.kind === "learner-progress")?.finalDocumentId;
    const bookId = inventory.resolvedEntries.find((entry) => entry.kind === "immutable-catalog")?.finalDocumentId;
    const learner = learnerId ? inventory.documents.find((document) => document.kind === "learner-progress" && document.id === learnerId) : null;
    const bookDocument = bookId ? inventory.documents.find((document) => document.kind === "immutable-catalog" && document.id === bookId) : null;
    if (!learner || !bookDocument) throw new Error("Target portable learner progress or exact book authority is unavailable.");
    const book = validateLabBookDocument(bookDocument.document);
    if (!book.ok) throw new Error(book.error);
    const progress = learner.document as unknown as LearnerProgressDocument;
    const available = progress.stepStates.find((state) => state.status === "available");
    if (!available) throw new Error("Target portable learner progress has no available step to evaluate.");
    const timestamp = this.operationTime();
    const evaluation = evaluateLabBookStep(book.value, available.stepId, {
      artifact: (reference) => targetPortableArtifact(inventory, reference),
      metric: () => null,
      eventCount: () => null,
    });
    const next = applyLabBookStepEvaluation(
      book.value,
      progress,
      available.stepId,
      evaluation,
      progress.revision,
      timestamp,
    );
    const beforeInventory = this.portableInventory;
    const beforeDocuments = this.retainedDocuments;
    const beforeArtifacts = this.artifacts;
    const beforeGeneration = this.outputGeneration;
    try {
      this.portableInventory = updateScenarioFoundryPortableDocument({
        current: inventory,
        kind: "learner-progress",
        id: learner.id,
        document: JSON.parse(JSON.stringify(next)) as Parameters<typeof updateScenarioFoundryPortableDocument>[0]["document"],
        sessionGeneration: this.sessionGeneration,
        updatedAt: timestamp,
      });
      this.refreshPortableDerivedAuthority(timestamp);
      await this.persist(timestamp);
      const mounts = this.mounts(this.snapshot.activeScenario, timestamp);
      this.update({
        artifacts: this.artifacts,
        retainedDocuments: this.retainedDocuments,
        mounts,
        status: `Evaluated target-owned learner step ${available.stepId}; portable generation ${this.outputGeneration} is durable.`,
      });
      return structuredClone(next);
    } catch (error) {
      this.portableInventory = beforeInventory;
      this.retainedDocuments = beforeDocuments;
      this.artifacts = beforeArtifacts;
      this.outputGeneration = beforeGeneration;
      throw error;
    }
  }

  private async initializeIndependentTargetProfile(
    targetProfileId: string,
    timestamp: string,
  ): Promise<ScenarioFoundryStoredEnvelope> {
    const builtIn = createQualifiedBuiltInScenario();
    const serializedDocument = serializeScenarioDocument(builtIn);
    const targetState = qualifiedBuiltInTargetState();
    const portableInventory = createScenarioFoundryPortableInventory({
      profileId: targetProfileId,
      repositoryId: `scenario-repository:${targetProfileId}`,
      storageId: `scenario-storage:${targetProfileId}`,
      workspaceId: `scenario-workspace:${targetProfileId}`,
      sessionGeneration: 0,
      documents: targetState.documents,
      updatedAt: timestamp,
    });
    const envelope = createScenarioFoundryStoredEnvelope({
      profileId: targetProfileId,
      storageId: `scenario-storage:${targetProfileId}`,
      repositoryId: `scenario-repository:${targetProfileId}`,
      activeScenarioId: builtIn.id,
      sessionGeneration: 0,
      outputGeneration: 0,
      records: [{
        id: builtIn.id,
        revision: builtIn.revision,
        generation: builtIn.generation,
        contentHash: builtIn.contentHash,
        serializedDocument,
      }],
      artifacts: [],
      retainedDocuments: [],
      portableInventory,
      isolatedArtifacts: [],
      updatedAt: timestamp,
    });
    await this.persistence.commit(envelope);
    return envelope;
  }

  private async commitIndependentTargetProfile(input: {
    readonly targetProfileId: string;
    readonly previous: ScenarioFoundryStoredEnvelope;
    readonly portableInventory: ScenarioFoundryPortableInventory;
    readonly timestamp: string;
  }): Promise<ScenarioFoundryStoredEnvelope> {
    const portableInventory = input.portableInventory;
    if (portableInventory.profileId !== input.targetProfileId || !portableInventory.sourceManifest) {
      throw new Error("Independent target commit received foreign or incomplete portable authority.");
    }
    const scenarios = portableInventory.documents.flatMap((document) => {
      if (document.kind !== "scenario") return [];
      const validated = validateScenarioDocument(document.document);
      if (!validated.ok) throw new Error(`Independent target Scenario is invalid: ${validated.error}`);
      return [validated.value];
    });
    const sourceRetainedDocuments = portableInventory.documents.flatMap((document) => {
      if (document.kind !== "scenario-authority") return [];
      return [validateScenarioFoundryRetainedDocument(document.document)];
    });
    const active = scenarios.find((document) => document.source.kind !== "built-in") ?? scenarios[0];
    if (!active) throw new Error("Independent target import produced no reopenable Scenario authority.");
    const targetRepositoryId = `retained-repository:${input.targetProfileId}`;
    const retainedSnapshots = sourceRetainedDocuments.map((document) => createScenarioFoundryRetainedDocument({
      repositoryId: targetRepositoryId,
      kind: document.kind,
      id: document.id,
      revision: document.revision,
      generation: document.generation,
      mutability: document.mutability,
      builtIn: document.builtIn,
      availability: document.availability,
      authority: document.authority,
      source: {
        artifactId: document.id,
        artifactHash: document.contentHash,
        label: `Imported exact source ${document.kind} authority`,
      },
      createdAt: document.createdAt,
      updatedAt: input.timestamp,
      payload: document.payload,
    }));
    const targetExport = exportScenarioFoundryPortableInventory(portableInventory);
    const retainedDocuments = materializePortableRetainedDocuments(
      targetRepositoryId,
      active,
      portableInventory,
      targetExport,
      retainedSnapshots,
      input.timestamp,
    );
    const targetArtifact = sealScenarioFoundryArtifact({
      kind: "package",
      id: `package-target:${input.targetProfileId}`,
      scenarioId: active.id,
      scenarioRevision: active.revision,
      scenarioGeneration: active.generation,
      scenarioContentHash: active.contentHash,
      createdAt: input.timestamp,
      payload: {
        portableInventoryHash: portableInventory.inventoryHash,
        targetGeneration: portableInventory.generation,
        sourcePackId: portableInventory.sourceManifest.id,
        sourcePackHash: portableInventory.sourceManifest.packHash,
        targetPackId: targetExport.container.manifest.id,
        targetPackHash: targetExport.container.manifest.packHash,
        targetProfileId: input.targetProfileId,
        targetStorageId: `scenario-storage:${input.targetProfileId}`,
        targetRepositoryId: `scenario-repository:${input.targetProfileId}`,
      },
    });
    const envelope = createScenarioFoundryStoredEnvelope({
      profileId: input.targetProfileId,
      storageId: `scenario-storage:${input.targetProfileId}`,
      repositoryId: `scenario-repository:${input.targetProfileId}`,
      activeScenarioId: active.id,
      sessionGeneration: input.previous.sessionGeneration,
      outputGeneration: portableInventory.generation,
      records: scenarios.map((document) => ({
        id: document.id,
        revision: document.revision,
        generation: document.generation,
        contentHash: document.contentHash,
        serializedDocument: serializeScenarioDocument(document),
      })),
      artifacts: [...input.previous.artifacts.filter((artifact) => artifact.id !== targetArtifact.id), targetArtifact],
      retainedDocuments,
      portableInventory,
      isolatedArtifacts: input.previous.isolatedArtifacts,
      updatedAt: input.timestamp,
    });
    await this.persistence.commit(envelope);
    return envelope;
  }

  private async commitLabScriptTransaction(
    input: ScenarioLabScriptAtomicTransactionInput,
    timestamp: string,
  ): Promise<{ readonly revision: number; readonly scenarioContentHash: string; readonly linkedCommitHash: string }> {
    if (input.expectedRevision !== 0 || input.expectedGeneration !== null) {
      throw new Error("Mounted LabScript composition requires a genuinely absent Scenario create target.");
    }
    let stagedRecords: readonly StoredScenarioRecord[] | null = null;
    const stagingRepository = createScenarioRepository({
      repositoryId: this.repositoryId,
      initialRecords: this.records,
      persistence: {
        commit: async (records) => {
          stagedRecords = records.map((record) => ({ ...record }));
        },
      },
    });
    if (await stagingRepository.get(input.scenario.id)) {
      throw new Error("Mounted LabScript strict create refused an existing Scenario target.");
    }
    const saved = await stagingRepository.save(input.scenario, null, null);
    if (!stagedRecords) throw new Error("Mounted LabScript staging repository did not produce bounded records.");
    const linkedCommitHash = hashCanonical({
      version: "scenario-foundry.labscript-linked-commit/1",
      scenarioContentHash: saved.contentHash,
      compiledHash: input.compiledHash,
      authorityHash: input.authorityHash,
      linkedRequests: input.linkedRequests,
    });
    const linkedDocuments = createLinkedRequestDocuments(
      `retained-repository:${this.profileId}`,
      saved,
      input.linkedRequests,
      input.compiledHash,
      linkedCommitHash,
      timestamp,
    );
    const retainedDocuments = mergeRetainedDocuments(this.retainedDocuments, linkedDocuments);
    const nextOutputGeneration = this.outputGeneration + 1;
    const envelope = createScenarioFoundryStoredEnvelope({
      profileId: this.profileId,
      storageId: this.storageId,
      repositoryId: this.repositoryId,
      activeScenarioId: saved.id,
      sessionGeneration: this.sessionGeneration,
      outputGeneration: nextOutputGeneration,
      records: stagedRecords,
      artifacts: this.artifacts,
      retainedDocuments,
      portableInventory: this.portableInventory,
      isolatedArtifacts: this.isolatedArtifacts,
      updatedAt: timestamp,
    });
    await this.persistence.commit(envelope);
    this.records = stagedRecords;
    this.retainedDocuments = retainedDocuments;
    this.outputGeneration = nextOutputGeneration;
    this.activeScenarioId = saved.id;
    this.persistenceTimestamp = timestamp;
    this.repository = createScenarioRepository({
      repositoryId: this.repositoryId,
      initialRecords: this.records,
      persistence: this.repositoryAdapter(),
    });
    return { revision: saved.revision, scenarioContentHash: saved.contentHash, linkedCommitHash };
  }

  private async retain(artifact: ScenarioFoundryRetainedArtifact, timestamp: string, status: string): Promise<void> {
    const before = this.artifacts;
    const beforeDocuments = this.retainedDocuments;
    const beforeGeneration = this.outputGeneration;
    const scenario = await this.repository!.get(artifact.scenarioId);
    if (!scenario || scenario.revision !== artifact.scenarioRevision ||
        scenario.generation !== artifact.scenarioGeneration || scenario.contentHash !== artifact.scenarioContentHash) {
      throw new Error("Retained artifact publication refused unavailable or stale exact Scenario authority.");
    }
    const stagedDocuments = retainedDocumentsForArtifact(
      `retained-repository:${this.profileId}`,
      scenario,
      artifact,
    );
    this.artifacts = [...this.artifacts.filter((candidate) => candidate.id !== artifact.id), artifact];
    this.retainedDocuments = mergeRetainedDocuments(this.retainedDocuments, stagedDocuments);
    this.outputGeneration += 1;
    try {
      await this.persist(timestamp);
      const mounts = this.mounts(this.snapshot.activeScenario, timestamp);
      this.update({
        busy: false,
        artifacts: this.artifacts,
        retainedDocuments: this.retainedDocuments,
        mounts,
        activeMountId: mounts.some((mount) => mount.id === this.snapshot.activeMountId)
          ? this.snapshot.activeMountId
          : mounts[0]?.id ?? null,
        status,
      });
    } catch (error) {
      this.artifacts = before;
      this.retainedDocuments = beforeDocuments;
      this.outputGeneration = beforeGeneration;
      this.update({ busy: false, status: `Artifact commit failed and was rolled back. ${message(error)}` });
      throw error;
    }
  }

  private executionArtifact(id: string): ScenarioFoundryRetainedArtifact {
    const artifact = this.artifacts.find((candidate) => candidate.id === id && candidate.kind === "execution");
    if (!artifact) throw new Error(`Exact retained execution '${id}' is unavailable.`);
    return artifact;
  }

  private executionSource(artifact: ScenarioFoundryRetainedArtifact): ScenarioExecutionSourceEnvelope {
    if (artifact.kind !== "execution" || artifact.id !== (artifact.payload as { result?: { id?: unknown } }).result?.id) {
      throw new Error("Retained execution artifact identity does not match its result authority.");
    }
    const payload = artifact.payload as {
      authority: ScenarioExecutionAuthority;
      result: MissionExecutionResult;
      sourceBranchId?: string;
      sourceBranchHash?: string;
      sourcePromotionId?: string;
      sourcePromotionHash?: string;
    };
    const source = createScenarioExecutionSourceEnvelope({
      artifactId: artifact.id,
      artifactHash: artifact.artifactHash,
      authority: payload.authority,
      result: payload.result,
      sourceBranchId: payload.sourceBranchId,
      sourceBranchHash: payload.sourceBranchHash,
      sourcePromotionId: payload.sourcePromotionId,
      sourcePromotionHash: payload.sourcePromotionHash,
    });
    if (source.scenarioId !== artifact.scenarioId || source.scenarioRevision !== artifact.scenarioRevision ||
        source.scenarioGeneration !== artifact.scenarioGeneration ||
        source.scenarioContentHash !== artifact.scenarioContentHash || source.artifactHash !== artifact.artifactHash) {
      throw new Error("Retained execution artifact envelope does not match its exact execution source authority.");
    }
    return validateScenarioExecutionSourceEnvelope(source);
  }

  private latestCompatibleExecution(scenario: ScenarioDocument): ScenarioFoundryRetainedArtifact {
    const artifact = [...this.artifacts].reverse().find((candidate) => candidate.kind === "execution" &&
      candidate.scenarioId === scenario.id && candidate.scenarioContentHash === scenario.contentHash &&
      candidate.scenarioGeneration === scenario.generation);
    if (!artifact) throw new Error("Run and retain an exact compatible Scenario execution before starting a study.");
    return artifact;
  }

  private requireSavedScenario(): ScenarioDocument {
    const scenario = this.requireScenario();
    const retained = this.snapshot.documents.find((candidate) => candidate.id === scenario.id);
    if (!retained || retained.contentHash !== scenario.contentHash) {
      throw new Error("Save the exact current Scenario authority before producing downstream evidence.");
    }
    return retained;
  }

  private requireScenario(): ScenarioDocument {
    if (!this.snapshot.activeScenario) throw new Error("No exact Scenario authority is mounted.");
    return cloneScenarioDocument(this.snapshot.activeScenario);
  }

  private requireHistory(): ScenarioAuthoringHistory {
    this.requireReady();
    if (!this.snapshot.history) throw new Error("No mutable Scenario authoring history is mounted.");
    return this.snapshot.history;
  }

  private requireReady(): void {
    if (!this.snapshot.initialized || !this.repository) throw new Error("Scenario Foundry controller is not initialized.");
  }

  private async refresh(active: ScenarioDocument | null, timestamp: string, status: string): Promise<void> {
    const documents = await this.repository!.list({ includeRecoverable: true });
    this.update({
      initialized: true,
      busy: false,
      documents,
      activeScenario: active,
      history: active ? createScenarioAuthoringHistory(active) : null,
      mount: active ? this.mount(active, timestamp) : null,
      mounts: this.mounts(active, timestamp),
      activeMountId: active ? `scenario-mount:${this.profileId}` : null,
      artifacts: this.artifacts,
      retainedDocuments: this.retainedDocuments,
      portableInventory: this.portableInventory,
      status,
    });
  }

  private mount(document: ScenarioDocument, timestamp: string): ScenarioWorkspaceMount {
    return mountScenarioWorkspace(document, {
      id: `scenario-mount:${this.profileId}`,
      workspaceKind: "scenario-authoring",
      repositoryId: this.repositoryId,
      profileId: this.profileId,
      storageId: this.storageId,
      workspaceId: this.workspaceId,
      sessionGeneration: this.sessionGeneration,
      mountedAt: timestamp,
    });
  }

  private mounts(active: ScenarioDocument | null, timestamp: string): readonly ScenarioWorkspaceMount[] {
    const mounts: ScenarioWorkspaceMount[] = [];
    if (active) {
      mounts.push(this.mount(active, timestamp));
      for (const workspaceKind of ["spacecraft-propulsion", "maneuver-timeline"] as const) {
        mounts.push(mountScenarioWorkspace(active, {
          id: `${workspaceKind}-mount:${this.profileId}`,
          workspaceKind,
          repositoryId: this.repositoryId,
          profileId: this.profileId,
          storageId: this.storageId,
          workspaceId: this.workspaceId,
          sessionGeneration: this.sessionGeneration,
          mountedAt: timestamp,
        }));
      }
    }
    for (const document of this.retainedDocuments) {
      const mapping = retainedDocumentWorkspace(document);
      if (!mapping || (active && document.authority.scenarioId !== active.id)) continue;
      mounts.push(createScenarioWorkspaceMount({
        id: `retained-mount:${document.kind}:${document.id}`,
        workspaceKind: mapping.workspaceKind,
        repositoryId: document.repositoryId,
        documentKind: mapping.documentKind,
        documentId: document.id,
        documentRevision: document.revision,
        documentContentHash: document.contentHash,
        profileId: this.profileId,
        storageId: this.storageId,
        workspaceId: this.workspaceId,
        sessionGeneration: this.sessionGeneration,
        authorityGeneration: document.generation,
        mode: retainedDocumentMode(document),
        mountedAt: timestamp,
      }));
    }
    if (mounts.length > 64) throw new Error("Scenario Foundry exact workspace mount count bound was exceeded.");
    return mounts;
  }

  private guard(scenario: ScenarioDocument): AuthorityGuard {
    return {
      profileId: this.profileId,
      repositoryId: this.repositoryId,
      storageId: this.storageId,
      workspaceId: this.workspaceId,
      sessionGeneration: this.sessionGeneration,
      outputGeneration: this.outputGeneration,
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
    };
  }

  private assertStaticGuard(guard: AuthorityGuard): void {
    this.assertStaticGuardExceptOutput(guard);
    if (guard.outputGeneration !== this.outputGeneration) {
      throw new Error("Scenario publication refused stale profile/repository/storage/workspace/session/output authority.");
    }
  }

  private assertStaticGuardExceptOutput(guard: AuthorityGuard): void {
    if (guard.profileId !== this.profileId || guard.repositoryId !== this.repositoryId ||
        guard.storageId !== this.storageId || guard.workspaceId !== this.workspaceId ||
        guard.sessionGeneration !== this.sessionGeneration) {
      throw new Error("Scenario publication refused stale profile/repository/storage/workspace/session authority.");
    }
  }

  private assertGuard(guard: AuthorityGuard, scenario: ScenarioDocument): void {
    this.assertStaticGuard(guard);
    if (guard.scenarioId !== scenario.id || guard.scenarioRevision !== scenario.revision ||
        guard.scenarioGeneration !== scenario.generation || guard.scenarioContentHash !== scenario.contentHash) {
      throw new Error("Scenario publication refused stale document revision/generation/content authority.");
    }
  }

  private repositoryAdapter(): ScenarioPersistenceAdapter {
    return {
      commit: async (records) => {
        const before = this.records;
        const beforePortable = this.portableInventory;
        const beforeDocuments = this.retainedDocuments;
        const beforeArtifacts = this.artifacts;
        const beforeGeneration = this.outputGeneration;
        this.records = records.map((record) => ({ ...record }));
        try {
          if (this.portableInventory) {
            for (const record of this.records) {
              const portable = this.portableInventory.documents.find((document) =>
                document.kind === "scenario" && document.id === record.id);
              if (!portable) continue;
              const parsed = validateScenarioDocument(JSON.parse(record.serializedDocument) as unknown);
              if (!parsed.ok) throw new Error(`Target portable Scenario record is invalid: ${parsed.error}`);
              const document = JSON.parse(record.serializedDocument) as Parameters<typeof updateScenarioFoundryPortableDocument>[0]["document"];
              if (hashLabPackDocument(document) !== portable.contentHash) {
                this.portableInventory = updateScenarioFoundryPortableDocument({
                  current: this.portableInventory,
                  kind: "scenario",
                  id: record.id,
                  document,
                  sessionGeneration: this.sessionGeneration,
                  updatedAt: this.persistenceTimestamp,
                });
              }
            }
            if (this.portableInventory !== beforePortable) this.refreshPortableDerivedAuthority(this.persistenceTimestamp);
          }
          await this.persist(this.persistenceTimestamp);
        } catch (error) {
          this.records = before;
          this.portableInventory = beforePortable;
          this.retainedDocuments = beforeDocuments;
          this.artifacts = beforeArtifacts;
          this.outputGeneration = beforeGeneration;
          throw error;
        }
      },
    };
  }

  private refreshPortableDerivedAuthority(timestamp: string): void {
    const inventory = this.portableInventory;
    if (!inventory || !inventory.sourceManifest) return;
    const activeRecord = this.records.find((record) => record.id === this.activeScenarioId) ??
      this.records.find((record) => inventory.documents.some((document) =>
        document.kind === "scenario" && document.id === record.id && !document.builtIn));
    if (!activeRecord) throw new Error("Target portable authority has no active Scenario record.");
    const activeValidation = validateScenarioDocument(JSON.parse(activeRecord.serializedDocument) as unknown);
    if (!activeValidation.ok) throw new Error(`Target portable active Scenario is invalid: ${activeValidation.error}`);
    const active = activeValidation.value;
    const retainedSnapshots = targetRetainedSnapshotsFromPortable(
      `retained-repository:${this.profileId}`,
      inventory,
      timestamp,
    );
    const targetExport = exportScenarioFoundryPortableInventory(inventory);
    this.retainedDocuments = materializePortableRetainedDocuments(
      `retained-repository:${this.profileId}`,
      active,
      inventory,
      targetExport,
      retainedSnapshots,
      timestamp,
    );
    const targetArtifact = sealScenarioFoundryArtifact({
      kind: "package",
      id: `package-target:${this.profileId}`,
      scenarioId: active.id,
      scenarioRevision: active.revision,
      scenarioGeneration: active.generation,
      scenarioContentHash: active.contentHash,
      createdAt: timestamp,
      payload: {
        portableInventoryHash: inventory.inventoryHash,
        targetGeneration: inventory.generation,
        sourcePackId: inventory.sourceManifest.id,
        sourcePackHash: inventory.sourceManifest.packHash,
        targetPackId: targetExport.container.manifest.id,
        targetPackHash: targetExport.container.manifest.packHash,
        targetProfileId: this.profileId,
        targetStorageId: this.storageId,
        targetRepositoryId: this.repositoryId,
      },
    });
    this.artifacts = [...this.artifacts.filter((artifact) => artifact.id !== targetArtifact.id), targetArtifact];
    this.outputGeneration = inventory.generation;
  }

  private async persist(timestamp: string): Promise<void> {
    const envelope = createScenarioFoundryStoredEnvelope({
      profileId: this.profileId,
      storageId: this.storageId,
      repositoryId: this.repositoryId,
      activeScenarioId: this.activeScenarioId,
      sessionGeneration: this.sessionGeneration,
      outputGeneration: this.outputGeneration,
      records: this.records,
      artifacts: this.artifacts,
      retainedDocuments: this.retainedDocuments,
      portableInventory: this.portableInventory,
      isolatedArtifacts: this.isolatedArtifacts,
      updatedAt: timestamp,
    });
    await this.persistence.commit(envelope);
  }

  private operationTime(): string {
    const value = this.clock.now();
    if (typeof value !== "string" || !value.endsWith("Z") || !Number.isFinite(Date.parse(value))) {
      throw new Error("Scenario Foundry clock must return a valid UTC ISO timestamp.");
    }
    return value;
  }

  private makeSnapshot(
    values: Pick<ScenarioFoundryControllerSnapshot,
      "initialized" | "busy" | "documents" | "activeScenario" | "history" | "mount" | "mounts" |
      "activeMountId" | "status">,
  ): ScenarioFoundryControllerSnapshot {
    return {
      ...values,
      profileId: this.profileId,
      repositoryId: this.repositoryId,
      storageId: this.storageId,
      workspaceId: this.workspaceId,
      sessionGeneration: this.sessionGeneration,
      outputGeneration: this.outputGeneration,
      durable: this.persistence.durable,
      artifacts: this.artifacts,
      retainedDocuments: this.retainedDocuments,
      portableInventory: this.portableInventory,
    };
  }

  private update(values: Partial<ScenarioFoundryControllerSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...values,
      sessionGeneration: this.sessionGeneration,
      outputGeneration: this.outputGeneration,
      artifacts: values.artifacts ?? this.artifacts,
      retainedDocuments: values.retainedDocuments ?? this.retainedDocuments,
      portableInventory: this.portableInventory,
    };
    for (const listener of this.listeners) listener();
  }
}

export function createScenarioFoundryController(options: CreateScenarioFoundryControllerOptions): ScenarioFoundryController {
  return new ScenarioFoundryController(options);
}

function createQualifiedBuiltInScenario(): ScenarioDocument {
  const timestamp = "2026-08-24T18:00:00.000Z";
  const base = createPresetScenario("qualified-built-in", {
    id: "scenario:custom-orbital-transfer",
    title: "Qualified built-in orbital transfer",
    summary: "Protected built-in Scenario authority for independent profile import conflict validation.",
    preset: "raising-transfer",
  }, timestamp);
  return createScenarioDocument({
    id: base.id,
    title: base.title,
    summary: base.summary,
    tags: ["built-in", "qualified", "orbital-transfer"],
    source: { kind: "built-in", label: "Physics Sandbox OS qualified built-in Scenario", uri: null, contentHash: null },
    assumptions: base.assumptions,
    limitations: base.limitations,
    createdAt: timestamp,
    model: base.model,
    missionPlan: base.missionPlan,
    templateRefs: base.templateRefs,
  });
}

function independentTargetState(
  envelope: ScenarioFoundryStoredEnvelope,
  targetProfileId: string,
): ScenarioFoundryLabPackTargetState {
  if (envelope.portableInventory) {
    if (envelope.portableInventory.profileId !== targetProfileId) {
      throw new Error("Independent target portable inventory belongs to another profile.");
    }
    return {
      generation: envelope.portableInventory.generation,
      documents: portableTargetDocuments(envelope.portableInventory),
      lastPlanHash: envelope.portableInventory.lastPlanHash,
    };
  }
  throw new Error("Independent target retains schema-2 compatibility history but has no schema-3 portable authority.");
}

function qualifiedBuiltInTargetState(): ScenarioFoundryLabPackTargetState {
  const builtInScenario = createQualifiedBuiltInScenario();
  const builtInLabScript = createQualifiedBuiltInLabScript();
  const documents: LabPackTargetDocument[] = [
    {
      kind: "scenario",
      id: builtInScenario.id,
      contentHash: hashLabPackDocument(builtInScenario),
      mutability: "mutable",
      builtIn: true,
      document: JSON.parse(JSON.stringify(builtInScenario)) as LabPackTargetDocument["document"],
    },
    {
      kind: "labscript",
      id: builtInLabScript.id,
      contentHash: hashLabPackDocument(builtInLabScript),
      mutability: "mutable",
      builtIn: true,
      document: JSON.parse(JSON.stringify(builtInLabScript)) as LabPackTargetDocument["document"],
    },
    ...BUILT_IN_SCENARIO_TEMPLATES.map((template): LabPackTargetDocument => ({
      kind: "scenario-template",
      id: template.id,
      contentHash: hashLabPackDocument(template),
      mutability: "immutable",
      builtIn: true,
      document: JSON.parse(JSON.stringify(template)) as LabPackTargetDocument["document"],
    })),
  ];
  return { generation: 0, documents, lastPlanHash: null };
}

function createPresetScenario(
  profileId: string,
  input: NewScenarioInput,
  timestamp: string,
): ScenarioDocument {
  const raising = input.preset === "raising-transfer" || input.preset === "escape-capture" ||
    input.preset === "bounded-rendezvous-intercept";
  const initialRadius = input.initialRadiusKilometres ?? (raising ? 7_000 : 42_164);
  const targetRadius = input.targetRadiusKilometres ?? (raising ? 42_164 : 7_000);
  const suffix = compactTimestamp(timestamp);
  const id = requireIdentifier(input.id ?? `scenario:${profileId}:${suffix}`, "scenario id");
  const plan = planEarthTransferMission({
    initialRadiusKilometres: initialRadius,
    targetRadiusKilometres: targetRadius,
    wetMassKilograms: input.wetMassKilograms ?? 10_000,
    dryAndPayloadMassKilograms: input.dryAndPayloadMassKilograms ?? 3_000,
    specificImpulseSeconds: input.specificImpulseSeconds ?? 450,
  }, `execution:draft-${suffix}`, `mission-plan:${profileId}:${suffix}`);
  let missionPlan = createEarthTransferMissionPlanDocument(
    plan,
    createEarthManeuverTimeline(plan),
    timestamp,
    `${input.title} mission authority`,
  );
  if (input.preset === "escape-capture") missionPlan = escapeCapturePlan(missionPlan, timestamp);
  const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === `template:${input.preset}`);
  if (!template) throw new Error(`Qualified Scenario template '${input.preset}' is unavailable.`);
  return createScenarioDocument({
    id,
    title: input.title,
    summary: input.summary,
    tags: [input.preset, "mounted-authoring"],
    source: { kind: "user-authored", label: "Mounted Scenario Foundry authoring", uri: null, contentHash: null },
    assumptions: [...template.assumptions],
    limitations: [...template.limitations],
    createdAt: timestamp,
    model: { family: "planar-n-body", version: "scenario-foundry.planar/1", helperRegime: input.preset },
    missionPlan,
    templateRefs: [builtInScenarioTemplateReference(template)],
  });
}

function escapeCapturePlan(sourcePlan: MissionPlanDocument, timestamp: string): MissionPlanDocument {
  const maneuver = {
    ...sourcePlan.maneuvers[0],
    id: "maneuver:escape-injection",
    label: "Bounded escape injection",
    sequence: 0,
    simulationTime: 0,
    coreStep: 0,
    deltaVelocity: { x: 0, y: 4.25 },
  };
  const sourceBase = { ...sourcePlan.source, timelineHash: hashCanonical([maneuver]) };
  return cloneMissionPlanDocument({
    ...sourcePlan,
    updatedAt: timestamp,
    title: `${sourcePlan.title} escape/capture variant`,
    source: { ...sourceBase, sourceHash: hashMissionSourceIdentity(sourceBase) },
    engines: sourcePlan.engines.map((engine) => ({ ...engine, label: "Bounded escape engine" })),
    spacecraft: sourcePlan.spacecraft.map((craft) => ({ ...craft, label: "Escape demonstrator" })),
    maneuvers: [maneuver],
    objectives: [{
      id: "objective:maximize-final-mass",
      kind: "maximize",
      metric: "final-mass",
      bodyIds: ["spacecraft"],
      target: null,
      weight: 1,
    }],
    constraints: [sourcePlan.constraints[0]],
    predictions: [],
  });
}

function createPromotedScenario(
  source: ScenarioDocument,
  definition: MissionOptimizationDefinition,
  candidate: MissionOptimizationResult["candidates"][number],
  timestamp: string,
): ScenarioDocument {
  const variable = definition.variables.find((entry) => Object.hasOwn(candidate.values, entry.id));
  if (!variable || variable.target.kind !== "body-state" || variable.target.component !== "velocity-x") {
    throw new Error("Mounted promotion supports only its exact bounded spacecraft velocity-x decision variable.");
  }
  const targetBodyId = variable.target.bodyId;
  const scalar = candidate.values[variable.id];
  if (scalar.dimension !== "velocity" || scalar.unitId !== "simulation.velocity-unit" || !Number.isFinite(scalar.value)) {
    throw new Error("Promotion candidate velocity value is incompatible with the Scenario simulation unit authority.");
  }
  const updateBodies = (bodies: readonly SimulationBody[]): SimulationBody[] => bodies.map((body) =>
    body.id === targetBodyId ? { ...body, velocity: { ...body.velocity, x: scalar.value } } : { ...body });
  if (!source.missionPlan.baseline.snapshot.bodies.some((body) => body.id === targetBodyId)) {
    throw new Error("Promotion candidate target body is unavailable in the exact source Scenario.");
  }
  const baselineDefinition = {
    ...source.missionPlan.baseline.definition,
    bodies: updateBodies(source.missionPlan.baseline.definition.bodies),
  };
  const snapshot = {
    ...source.missionPlan.baseline.snapshot,
    bodies: updateBodies(source.missionPlan.baseline.snapshot.bodies),
  };
  const plan = cloneMissionPlanDocument({
    ...source.missionPlan,
    id: `mission-plan:promotion:${candidate.candidateIndex}:${compactTimestamp(timestamp)}`,
    title: `${source.missionPlan.title} promoted candidate ${candidate.candidateIndex}`,
    revision: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    baseline: {
      ...source.missionPlan.baseline,
      definition: baselineDefinition,
      snapshot,
      definitionHash: hashMissionBaselineDefinition(baselineDefinition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
  });
  return createScenarioDocument({
    id: `scenario:promotion:${candidate.candidateIndex}:${compactTimestamp(timestamp)}`,
    title: `${source.title} promoted candidate ${candidate.candidateIndex}`,
    summary: `Independent feasible branch promoted from ${source.id} without a global-optimality claim.`,
    tags: [...source.tags, "optimization-promotion"],
    source: { kind: "user-authored", label: "Mounted optimization promotion", uri: null, contentHash: null },
    assumptions: source.assumptions,
    limitations: [...source.limitations, "Promotion preserves bounded candidate provenance and makes no global-optimality claim."],
    createdAt: timestamp,
    model: source.model,
    missionPlan: plan,
    templateRefs: source.templateRefs,
    helperRefs: source.helperRefs,
    linkedDocuments: source.linkedDocuments,
  });
}

export function createMountedScenarioLabScriptSource(scenario: ScenarioDocument, outputScenarioId: string): string {
  requireIdentifier(outputScenarioId, "LabScript output scenario id");
  const blankMissionPlan = createBlankCompositionMissionPlan(scenario);
  const expectedMissionPlan = assembleCompositionMissionPlan(blankMissionPlan, scenario);
  return [
    "labscript 1;",
    `units ${JSON.stringify({ action: "use", contextId: scenario.missionPlan.unitContext.id, contextHash: scenario.missionPlan.unitContextHash })};`,
    `scenario ${JSON.stringify({ action: "create", id: outputScenarioId, definition: {
      title: `${scenario.title} scripted composition`,
      summary: `Independent bounded composition derived through mounted LabScript from ${scenario.id}.`,
      tags: [...scenario.tags, "labscript-composed"],
      source: { kind: "user-authored", label: "Mounted LabScript composition", uri: null, contentHash: null },
      assumptions: scenario.assumptions,
      limitations: scenario.limitations,
      createdAt: scenario.createdAt,
      model: { ...scenario.model, helperRegime: "manual" },
      helperRefs: scenario.helperRefs,
      linkedDocuments: scenario.linkedDocuments,
      sourceScenarioId: scenario.id,
      sourceContentHash: scenario.contentHash,
    } })};`,
    `reference ${JSON.stringify({ action: "create", id: `reference:${outputScenarioId}`, definition: {
      missionPlan: blankMissionPlan,
      expectedMissionDefinitionHash: hashMissionDefinition(expectedMissionPlan),
    } })};`,
    ...scenario.missionPlan.baseline.snapshot.bodies.map((body) =>
      `body ${JSON.stringify({ action: "create", id: body.id, definition: body })};`),
    ...scenario.missionPlan.engines.map((engine) =>
      `engine ${JSON.stringify({ action: "create", id: engine.id, definition: engine })};`),
    ...scenario.missionPlan.spacecraft.map((spacecraft) =>
      `spacecraft ${JSON.stringify({ action: "attach", id: spacecraft.id, bodyId: spacecraft.bodyId, definition: spacecraft })};`),
    ...scenario.missionPlan.objectives.map((objective) =>
      `objective ${JSON.stringify({ action: "create", id: objective.id, definition: objective })};`),
    ...scenario.missionPlan.constraints.map((constraint) =>
      `constraint ${JSON.stringify({ action: "create", id: constraint.id, definition: constraint })};`),
    ...scenario.missionPlan.maneuvers.map((maneuver) =>
      `maneuver ${JSON.stringify({ action: "add", id: maneuver.id, spacecraftId: maneuver.spacecraftId, bodyId: maneuver.bodyId, coreStep: maneuver.coreStep, simulationTime: maneuver.simulationTime, definition: maneuver })};`),
    `template ${JSON.stringify({ action: "create", id: `template-binding:${outputScenarioId}`, definition: { references: scenario.templateRefs } })};`,
    "",
  ].join("\n");
}

function createBlankCompositionMissionPlan(scenario: ScenarioDocument): MissionPlanDocument {
  const definition = { ...scenario.missionPlan.baseline.definition, bodies: [] };
  const snapshot = createSimulationSnapshot(definition, [], {
    time: scenario.missionPlan.baseline.snapshot.time,
    step: scenario.missionPlan.baseline.snapshot.step,
  });
  return cloneMissionPlanDocument({
    ...scenario.missionPlan,
    baseline: {
      ...scenario.missionPlan.baseline,
      definition,
      snapshot,
      definitionHash: hashMissionBaselineDefinition(definition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
    engines: [],
    spacecraft: [],
    maneuvers: [],
    objectives: [],
    constraints: [],
    predictions: [],
    artifactRefs: { execution: [], uncertainty: [], optimization: [] },
    decisionProvenance: null,
  });
}

function assembleCompositionMissionPlan(blank: MissionPlanDocument, source: ScenarioDocument): MissionPlanDocument {
  const definition = { ...blank.baseline.definition, bodies: structuredClone(source.missionPlan.baseline.definition.bodies) };
  const snapshot = {
    ...source.missionPlan.baseline.snapshot,
    metrics: createSimulationSnapshot(definition, source.missionPlan.baseline.snapshot.selectedBodyIds, {
      time: source.missionPlan.baseline.snapshot.time,
      step: source.missionPlan.baseline.snapshot.step,
    }).metrics,
  };
  return cloneMissionPlanDocument({
    ...blank,
    baseline: {
      ...blank.baseline,
      definition,
      snapshot,
      definitionHash: hashMissionBaselineDefinition(definition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
    engines: source.missionPlan.engines,
    spacecraft: source.missionPlan.spacecraft,
    maneuvers: source.missionPlan.maneuvers,
    objectives: source.missionPlan.objectives,
    constraints: source.missionPlan.constraints,
  });
}

function latestCompatibleArtifacts(
  artifacts: readonly ScenarioFoundryRetainedArtifact[],
  scenario: ScenarioDocument,
  kinds: readonly ScenarioFoundryRetainedArtifact["kind"][],
): ScenarioFoundryRetainedArtifact[] {
  return kinds.flatMap((kind) => {
    const artifact = [...artifacts].reverse().find((candidate) => candidate.kind === kind &&
      candidate.scenarioId === scenario.id && candidate.scenarioRevision === scenario.revision &&
      candidate.scenarioGeneration === scenario.generation && candidate.scenarioContentHash === scenario.contentHash);
    return artifact ? [artifact] : [];
  });
}

function retainedDocumentsForArtifact(
  repositoryId: string,
  scenario: ScenarioDocument,
  artifact: ScenarioFoundryRetainedArtifact,
): readonly ScenarioFoundryRetainedDocument[] {
  const authority = {
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash,
    scenarioScientificDefinitionHash: scenario.scientificDefinitionHash,
    missionPlanId: scenario.missionPlan.id,
    missionDefinitionHash: hashMissionDefinition(scenario.missionPlan),
    unitContextHash: scenario.missionPlan.unitContextHash,
  };
  const create = (
    kind: ScenarioFoundryRetainedDocumentKind,
    id: string,
    payload: unknown,
    mutability: "mutable" | "immutable" = "immutable",
    builtIn = false,
  ): ScenarioFoundryRetainedDocument => createScenarioFoundryRetainedDocument({
    repositoryId,
    kind,
    id,
    revision: documentRevision(payload, artifact.scenarioRevision),
    generation: mutability === "mutable" ? documentGeneration(payload, artifact.scenarioGeneration) : 0,
    mutability,
    builtIn,
    availability: "active",
    authority,
    source: { artifactId: artifact.id, artifactHash: artifact.artifactHash, label: `Retained ${artifact.kind} authority` },
    createdAt: artifact.createdAt,
    updatedAt: artifact.createdAt,
    payload,
  });
  const template = templateForScenario(scenario);
  const documents: ScenarioFoundryRetainedDocument[] = [
    create("mission-plan", scenario.missionPlan.id, scenario.missionPlan, "mutable"),
    create("scenario-template", template.id, template, "immutable", true),
  ];
  switch (artifact.kind) {
    case "execution":
      documents.push(create("execution", artifact.id, executionSourceForRetainedArtifact(artifact)));
      break;
    case "replay": documents.push(create("replay", artifact.id, artifact.payload)); break;
    case "checkpoint": documents.push(create("checkpoint", artifact.id, artifact.payload)); break;
    case "branch": documents.push(create("branch", artifact.id, artifact.payload)); break;
    case "comparison": documents.push(create("comparison", artifact.id, artifact.payload)); break;
    case "uncertainty": {
      const payload = artifact.payload as { definition: unknown; result: unknown };
      documents.push(create("uncertainty-definition", `${artifact.id}:definition`, payload.definition, "mutable"));
      documents.push(create("uncertainty-result", artifact.id, payload.result));
      break;
    }
    case "optimization": {
      const payload = artifact.payload as { definition: unknown; result: unknown };
      documents.push(create("optimization-definition", `${artifact.id}:definition`, payload.definition, "mutable"));
      documents.push(create("optimization-result", artifact.id, payload.result));
      break;
    }
    case "promotion": documents.push(create("promotion", artifact.id, artifact.payload)); break;
    case "labscript": {
      const payload = artifact.payload as {
        editor: LabScriptEditorDocument;
        dryRun: { compiledHash: string };
        evidence: unknown;
        linkedRequests?: readonly unknown[];
      };
      documents.push(create("labscript-editor", payload.editor.id, payload.editor, "mutable"));
      documents.push(create("labscript-run", `${payload.editor.id}:run`, {
        evidence: payload.evidence,
        compiledHash: payload.dryRun.compiledHash,
        linkedRequests: payload.linkedRequests ?? [],
      }));
      break;
    }
    case "report": {
      const payload = artifact.payload as { layout: { id: string }; report: { id: string } };
      documents.push(create("report-layout", payload.layout.id, payload.layout, "mutable"));
      documents.push(create("evidence-report", payload.report.id, payload.report));
      break;
    }
    case "book": {
      const payload = artifact.payload as {
        draft: { id: string };
        publication: { id: string };
        progress: { id: string };
      };
      documents.push(create("authored-book", payload.draft.id, payload.draft, "mutable"));
      documents.push(create("published-book", payload.publication.id, payload.publication));
      documents.push(create("learner-progress", payload.progress.id, payload.progress, "mutable"));
      break;
    }
    case "package": {
      const payload = artifact.payload as { pack?: { container?: unknown } };
      if (payload.pack?.container) {
        documents.push(create("lab-pack", artifact.id, payload.pack));
        documents.push(create("catalog-entry", `catalog:${artifact.id}`, {
          id: `catalog:${artifact.id}`,
          kind: "lab-pack",
          documentId: artifact.id,
          contentHash: artifact.artifactHash,
        }, "mutable"));
      }
      break;
    }
  }
  return documents;
}

function materializePortableRetainedDocuments(
  repositoryId: string,
  scenario: ScenarioDocument,
  inventory: ScenarioFoundryPortableInventory,
  targetExport: LabPackExportResult,
  retainedSnapshots: readonly ScenarioFoundryRetainedDocument[],
  timestamp: string,
): readonly ScenarioFoundryRetainedDocument[] {
  const authority = {
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash,
    scenarioScientificDefinitionHash: scenario.scientificDefinitionHash,
    missionPlanId: scenario.missionPlan.id,
    missionDefinitionHash: hashMissionDefinition(scenario.missionPlan),
    unitContextHash: scenario.missionPlan.unitContextHash,
  };
  const materialized: ScenarioFoundryRetainedDocument[] = [...retainedSnapshots];
  const create = (
    portable: ScenarioFoundryPortableDocument,
    kind: ScenarioFoundryRetainedDocumentKind,
    id: string,
    payload: unknown,
    mutability: "mutable" | "immutable" = portable.mutability,
    builtIn = portable.builtIn,
  ): void => {
    materialized.push(createScenarioFoundryRetainedDocument({
      repositoryId,
      kind,
      id,
      revision: portable.revision,
      generation: portable.generation,
      mutability,
      builtIn,
      availability: portable.availability,
      authority,
      source: {
        artifactId: portable.source.sourcePackId ?? portable.id,
        artifactHash: portable.source.sourcePackHash ?? portable.contentHash,
        label: `Target-owned ${portable.kind} materialization (${portable.source.resolution})`,
      },
      createdAt: inventory.sourceManifest?.createdAt ?? timestamp,
      updatedAt: timestamp,
      payload,
    }));
  };
  for (const portable of inventory.documents) {
    if (portable.kind === "scenario-template") create(portable, "scenario-template", portable.id, portable.document);
    else if (portable.kind === "mission-artifact") create(portable, "mission-artifact", portable.id, portable.document);
    else if (portable.kind === "report-layout") create(portable, "report-layout", portable.id, portable.document);
    else if (portable.kind === "evidence-report") create(portable, "evidence-report", portable.id, portable.document);
    else if (portable.kind === "immutable-catalog") create(portable, "immutable-catalog", portable.id, portable.document, "immutable");
    else if (portable.kind === "learner-progress") create(portable, "learner-progress", portable.id, portable.document, "mutable");
    else if (portable.kind === "labscript") {
      const editor = portable.document as unknown as LabScriptEditorDocument;
      create(portable, "labscript-editor", portable.id, editor, portable.mutability, portable.builtIn);
      const run = editor.runHistory.at(-1);
      if (run) {
        create(portable, "labscript-run", `${portable.id}:run`, {
          evidence: run.evidence,
          compiledHash: run.evidence.compiledHash,
          linkedRequests: [],
        }, "immutable", portable.builtIn);
      }
    }
  }
  const packSource = {
    artifactId: targetExport.container.manifest.id,
    artifactHash: targetExport.container.manifest.packHash,
    label: "Current target-owned Lab Pack export",
  };
  materialized.push(createScenarioFoundryRetainedDocument({
    repositoryId,
    kind: "lab-pack",
    id: targetExport.container.manifest.id,
    revision: inventory.generation,
    generation: inventory.generation,
    mutability: "immutable",
    builtIn: false,
    availability: "active",
    authority,
    source: packSource,
    createdAt: targetExport.container.manifest.createdAt,
    updatedAt: timestamp,
    payload: targetExport,
  }));
  for (const entry of inventory.catalog.entries) {
    materialized.push(createScenarioFoundryRetainedDocument({
      repositoryId,
      kind: "catalog-entry",
      id: entry.key,
      revision: entry.revision,
      generation: inventory.generation,
      mutability: "mutable",
      builtIn: entry.installState === "built-in",
      availability: entry.availability === "unavailable" ? "unavailable" : entry.availability,
      authority,
      source: packSource,
      createdAt: inventory.sourceManifest?.createdAt ?? timestamp,
      updatedAt: timestamp,
      payload: { ...entry, id: entry.key },
    }));
  }
  return mergeRetainedDocuments([], materialized);
}

function targetRetainedSnapshotsFromPortable(
  repositoryId: string,
  inventory: ScenarioFoundryPortableInventory,
  timestamp: string,
): readonly ScenarioFoundryRetainedDocument[] {
  return inventory.documents.flatMap((portable) => {
    if (portable.kind !== "scenario-authority") return [];
    const document = validateScenarioFoundryRetainedDocument(portable.document);
    return [createScenarioFoundryRetainedDocument({
      repositoryId,
      kind: document.kind,
      id: document.id,
      revision: document.revision,
      generation: document.generation,
      mutability: document.mutability,
      builtIn: document.builtIn,
      availability: document.availability,
      authority: document.authority,
      source: {
        artifactId: portable.source.sourcePackId ?? document.id,
        artifactHash: portable.source.sourcePackHash ?? document.contentHash,
        label: `Imported exact source ${document.kind} authority`,
      },
      createdAt: document.createdAt,
      updatedAt: timestamp,
      payload: document.payload,
    })];
  });
}

function createLinkedRequestDocuments(
  repositoryId: string,
  scenario: ScenarioDocument,
  requests: readonly ScenarioLabScriptLinkedRequest[],
  compiledHash: string,
  linkedCommitHash: string,
  timestamp: string,
): readonly ScenarioFoundryRetainedDocument[] {
  const authority = {
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash,
    scenarioScientificDefinitionHash: scenario.scientificDefinitionHash,
    missionPlanId: scenario.missionPlan.id,
    missionDefinitionHash: hashMissionDefinition(scenario.missionPlan),
    unitContextHash: scenario.missionPlan.unitContextHash,
  };
  const source = {
    artifactId: `transaction:${compiledHash}`,
    artifactHash: linkedCommitHash,
    label: "Atomic LabScript Scenario and linked-request commit",
  };
  const missionPlan = createScenarioFoundryRetainedDocument({
    repositoryId,
    kind: "mission-plan",
    id: scenario.missionPlan.id,
    revision: scenario.missionPlan.revision,
    generation: scenario.generation,
    mutability: "mutable",
    builtIn: false,
    availability: "active",
    authority,
    source,
    createdAt: timestamp,
    updatedAt: timestamp,
    payload: scenario.missionPlan,
  });
  return [
    missionPlan,
    ...requests.map((request) => createScenarioFoundryRetainedDocument({
      repositoryId,
      kind: "linked-request",
      id: `request:${request.kind}:${request.id}`,
      revision: 0,
      generation: 0,
      mutability: "mutable",
      builtIn: false,
      availability: "active",
      authority,
      source,
      createdAt: timestamp,
      updatedAt: timestamp,
      payload: { ...request, status: "preparation-only" },
    })),
  ];
}

function executionSourceForRetainedArtifact(artifact: ScenarioFoundryRetainedArtifact): ScenarioExecutionSourceEnvelope {
  const payload = artifact.payload as {
    authority: ScenarioExecutionAuthority;
    result: MissionExecutionResult;
    sourceBranchId?: string;
    sourceBranchHash?: string;
    sourcePromotionId?: string;
    sourcePromotionHash?: string;
  };
  return createScenarioExecutionSourceEnvelope({
    artifactId: artifact.id,
    artifactHash: artifact.artifactHash,
    authority: payload.authority,
    result: payload.result,
    sourceBranchId: payload.sourceBranchId,
    sourceBranchHash: payload.sourceBranchHash,
    sourcePromotionId: payload.sourcePromotionId,
    sourcePromotionHash: payload.sourcePromotionHash,
  });
}

function mergeRetainedDocuments(
  current: readonly ScenarioFoundryRetainedDocument[],
  staged: readonly ScenarioFoundryRetainedDocument[],
): readonly ScenarioFoundryRetainedDocument[] {
  const documents = new Map(current.map((document) => [`${document.repositoryId}\u0000${document.kind}\u0000${document.id}`, document]));
  for (const document of staged) documents.set(`${document.repositoryId}\u0000${document.kind}\u0000${document.id}`, document);
  return [...documents.values()].sort((left, right) =>
    left.repositoryId.localeCompare(right.repositoryId) || left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id));
}

function documentRevision(payload: unknown, fallback: number): number {
  return typeof (payload as { revision?: unknown })?.revision === "number" &&
    Number.isSafeInteger((payload as { revision: number }).revision) && (payload as { revision: number }).revision >= 0
    ? (payload as { revision: number }).revision
    : fallback;
}

function documentGeneration(payload: unknown, fallback: number): number {
  return typeof (payload as { generation?: unknown })?.generation === "number" &&
    Number.isSafeInteger((payload as { generation: number }).generation) && (payload as { generation: number }).generation >= 0
    ? (payload as { generation: number }).generation
    : fallback;
}

function retainedDocumentWorkspace(document: ScenarioFoundryRetainedDocument): {
  readonly workspaceKind: ScenarioWorkspaceKind;
  readonly documentKind: ScenarioWorkspaceDocumentKind;
} | null {
  const kind = document.kind;
  if (kind === "uncertainty-definition" || kind === "uncertainty-result" ||
      kind === "optimization-definition" || kind === "optimization-result") {
    return { workspaceKind: "study-definition-results", documentKind: "study" };
  }
  if (kind === "labscript-editor" || kind === "labscript-run") return { workspaceKind: "labscript", documentKind: "script" };
  if (kind === "scenario-template") return { workspaceKind: "template-extension", documentKind: "scenario-template" };
  if (kind === "report-layout") return { workspaceKind: "report-layout-report", documentKind: "report-layout" };
  if (kind === "evidence-report") return { workspaceKind: "report-layout-report", documentKind: "report" };
  if (kind === "lab-pack") return { workspaceKind: "lab-pack-catalog", documentKind: "lab-pack" };
  if (kind === "catalog-entry") return { workspaceKind: "lab-pack-catalog", documentKind: "catalog-entry" };
  if (kind === "authored-book") return { workspaceKind: "lab-book-author", documentKind: "lab-book" };
  if (kind === "published-book") return { workspaceKind: "published-book", documentKind: "published-book" };
  if (kind === "immutable-catalog") return { workspaceKind: "published-book", documentKind: "published-book" };
  if (kind === "learner-progress") return { workspaceKind: "learner-preview-progress", documentKind: "learner-progress" };
  if (kind === "linked-request") {
    const requestKind = (document.payload as { kind?: unknown }).kind;
    if (requestKind === "study" || requestKind === "sweep") return { workspaceKind: "study-definition-results", documentKind: "study" };
    if (requestKind === "report-layout") return { workspaceKind: "report-layout-report", documentKind: "report-layout" };
    if (requestKind === "report") return { workspaceKind: "report-layout-report", documentKind: "report" };
    if (requestKind === "book") return { workspaceKind: "lab-book-author", documentKind: "lab-book" };
    if (requestKind === "package") return { workspaceKind: "lab-pack-catalog", documentKind: "lab-pack" };
  }
  return null;
}

function retainedDocumentMode(document: ScenarioFoundryRetainedDocument): ScenarioWorkspaceMode {
  if (document.availability === "recoverable") return "recoverable";
  if (document.availability === "unavailable") return "unavailable";
  if (document.builtIn) return "built-in-read-only";
  if (document.mutability === "mutable") return "active-mutable";
  if (document.kind === "published-book") return "published-immutable";
  return "imported-immutable-read-only";
}

function assertComparisonSourceMatchesScenario(
  source: ScenarioExecutionSourceEnvelope,
  scenario: ScenarioDocument,
  label: "control" | "variant",
): void {
  if (source.scenarioId !== scenario.id || source.scenarioRevision !== scenario.revision ||
      source.scenarioGeneration !== scenario.generation || source.scenarioContentHash !== scenario.contentHash ||
      source.scenarioScientificDefinitionHash !== scenario.scientificDefinitionHash ||
      source.missionPlanId !== scenario.missionPlan.id ||
      source.missionDefinitionHash !== hashMissionDefinition(scenario.missionPlan) ||
      source.unitContextHash !== scenario.missionPlan.unitContextHash) {
    throw new Error(`Scenario comparison ${label} source does not match the exact mounted Scenario, mission, or unit authority.`);
  }
}

function sameComparisonAuthority(
  control: ScenarioExecutionSourceEnvelope,
  variant: ScenarioExecutionSourceEnvelope,
): boolean {
  const keys: readonly (keyof ScenarioExecutionSourceEnvelope)[] = [
    "scenarioId", "scenarioRevision", "scenarioGeneration", "scenarioContentHash",
    "scenarioScientificDefinitionHash", "missionPlanId", "missionDefinitionHash", "unitContextHash",
  ];
  return keys.every((key) => control[key] === variant[key]);
}

function assertPromotionComparisonLineage(
  variant: ScenarioExecutionSourceEnvelope,
  sourceScenario: ScenarioDocument,
  artifacts: readonly ScenarioFoundryRetainedArtifact[],
): "promotion-lineage" {
  if (variant.sourcePromotionId === null || variant.sourcePromotionHash === null) {
    assertComparisonSourceMatchesScenario(variant, sourceScenario, "variant");
    throw new Error("Scenario comparison refuses cross-Scenario or stale source authority.");
  }
  const artifact = artifacts.find((candidate) =>
    candidate.kind === "promotion" && candidate.id === variant.sourcePromotionId);
  if (!artifact || artifact.artifactHash !== variant.sourcePromotionHash ||
      artifact.scenarioId !== sourceScenario.id || artifact.scenarioRevision !== sourceScenario.revision ||
      artifact.scenarioGeneration !== sourceScenario.generation || artifact.scenarioContentHash !== sourceScenario.contentHash) {
    throw new Error("Scenario comparison refused stale or forged promotion lineage authority.");
  }
  const payload = artifact.payload as {
    version?: unknown;
    sourceScenarioId?: unknown;
    sourceScenarioContentHash?: unknown;
    optimizationResultId?: unknown;
    optimizationResultHash?: unknown;
    definitionHash?: unknown;
    bindingHash?: unknown;
    candidate?: unknown;
    promotedBranchId?: unknown;
    promotedScenarioId?: unknown;
    promotedScenarioContentHash?: unknown;
    promotedMissionPlanId?: unknown;
    promotedMissionDefinitionHash?: unknown;
    promotedScenario?: unknown;
    promotionHash?: unknown;
  };
  const promoted = validateScenarioDocument(payload.promotedScenario);
  if (!promoted.ok) throw new Error("Scenario comparison promotion lineage contains an invalid promoted Scenario.");
  const promotionBase = {
    version: payload.version,
    sourceScenarioId: payload.sourceScenarioId,
    sourceScenarioContentHash: payload.sourceScenarioContentHash,
    optimizationResultId: payload.optimizationResultId,
    optimizationResultHash: payload.optimizationResultHash,
    definitionHash: payload.definitionHash,
    bindingHash: payload.bindingHash,
    candidate: payload.candidate,
    promotedBranchId: payload.promotedBranchId,
    promotedScenarioId: payload.promotedScenarioId,
    promotedScenarioContentHash: payload.promotedScenarioContentHash,
    promotedMissionPlanId: payload.promotedMissionPlanId,
    promotedMissionDefinitionHash: payload.promotedMissionDefinitionHash,
  };
  if (payload.version !== "scenario-foundry.optimization-promotion/1" ||
      payload.sourceScenarioId !== sourceScenario.id || payload.sourceScenarioContentHash !== sourceScenario.contentHash ||
      payload.promotedBranchId !== artifact.id || payload.promotionHash !== hashCanonical(promotionBase) ||
      payload.promotedScenarioId !== promoted.value.id || payload.promotedScenarioContentHash !== promoted.value.contentHash ||
      payload.promotedMissionPlanId !== promoted.value.missionPlan.id ||
      payload.promotedMissionDefinitionHash !== hashMissionDefinition(promoted.value.missionPlan) ||
      variant.scenarioId !== promoted.value.id || variant.scenarioRevision !== promoted.value.revision ||
      variant.scenarioGeneration !== promoted.value.generation || variant.scenarioContentHash !== promoted.value.contentHash ||
      variant.scenarioScientificDefinitionHash !== promoted.value.scientificDefinitionHash ||
      variant.missionPlanId !== promoted.value.missionPlan.id ||
      variant.missionDefinitionHash !== hashMissionDefinition(promoted.value.missionPlan) ||
      variant.unitContextHash !== promoted.value.missionPlan.unitContextHash) {
    throw new Error("Scenario comparison refused mismatched promoted Scenario, mission, unit, or lineage authority.");
  }
  const optimization = artifacts.find((candidate) => candidate.kind === "optimization" &&
    candidate.id === payload.optimizationResultId && candidate.scenarioId === sourceScenario.id &&
    candidate.scenarioContentHash === sourceScenario.contentHash);
  const optimizationPayload = optimization?.payload as {
    result?: { resultHash?: unknown; candidates?: unknown[] };
    definitionHash?: unknown;
    binding?: { bindingHash?: unknown };
  } | undefined;
  if (!optimization || !optimizationPayload?.result ||
      optimizationPayload.result.resultHash !== payload.optimizationResultHash ||
      optimizationPayload.definitionHash !== payload.definitionHash ||
      optimizationPayload.binding?.bindingHash !== payload.bindingHash ||
      !(optimizationPayload.result.candidates ?? []).some((candidate) =>
        hashCanonical(candidate) === hashCanonical(payload.candidate))) {
    throw new Error("Scenario comparison refused promotion lineage without its exact optimization candidate authority.");
  }
  return "promotion-lineage";
}

function reportSourceForArtifact(
  scenario: ScenarioDocument,
  artifact: ScenarioFoundryRetainedArtifact,
): ScenarioReportRetainedSource {
  const kind = reportSourceKind(artifact.kind);
  return createScenarioReportRetainedSource({
    id: `source:${kind}`,
    kind,
    documentId: artifact.id,
    sourceHash: semanticArtifactHash(artifact),
    version: `scenario-foundry-${kind}/1`,
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash,
    missionPlanId: scenario.missionPlan.id,
    unitContextHash: scenario.missionPlan.unitContextHash,
    reliability: ["comparison", "uncertainty", "optimization"].includes(kind) ? "numerical-estimate" : "exact-discrete-state",
    locator: {
      simulationTime: null,
      coreStep: null,
      executionId: artifact.kind === "execution" ? artifact.id : null,
      eventId: null,
      maneuverId: null,
      bodyIds: scenario.missionPlan.baseline.snapshot.bodies.map((body) => body.id),
    },
    assumptions: scenario.assumptions,
    limitations: scenario.limitations,
    payload: artifact.payload,
  });
}

function semanticArtifactHash(artifact: ScenarioFoundryRetainedArtifact): string {
  if (artifact.kind === "execution") return (artifact.payload as { result: MissionExecutionResult }).result.resultHash;
  if (artifact.kind === "replay") return (artifact.payload as { replayHash: string }).replayHash;
  if (artifact.kind === "uncertainty") return (artifact.payload as { result: MissionUncertaintyResult }).result.resultHash;
  if (artifact.kind === "optimization") return (artifact.payload as { result: MissionOptimizationResult }).result.resultHash;
  if (artifact.kind === "report") return (artifact.payload as { reportHash: string }).reportHash;
  return artifact.artifactHash;
}

function reportSourceKind(kind: ScenarioFoundryRetainedArtifact["kind"]): ScenarioReportSourceKind {
  if (kind === "promotion") return "candidate-promotion";
  if (["execution", "replay", "checkpoint", "branch", "comparison", "uncertainty", "optimization", "labscript", "report", "book", "package"].includes(kind)) {
    return kind as ScenarioReportSourceKind;
  }
  throw new Error(`Artifact kind '${kind}' cannot be selected by a Scenario report layout.`);
}

function reportCategory(kind: ScenarioReportSourceKind): ScenarioReportLayoutRow["category"] {
  if (["execution", "replay", "checkpoint"].includes(kind)) return "execution";
  if (kind === "branch" || kind === "candidate-promotion") return "maneuver";
  if (kind === "comparison" || kind === "uncertainty" || kind === "optimization") return "chart";
  return "state";
}

function bookReferenceForArtifact(artifact: ScenarioFoundryRetainedArtifact): LabBookReference {
  const kind: LabBookReference["kind"] = artifact.kind === "labscript" ? "labscript"
    : artifact.kind === "report" ? "evidence-report"
      : artifact.kind === "uncertainty" || artifact.kind === "optimization" ? "study"
        : "comparison";
  const reportHash = artifact.kind === "report"
    ? (artifact.payload as { reportHash?: string }).reportHash
    : undefined;
  return {
    id: `scenario-${artifact.kind}`,
    kind,
    documentId: artifact.id,
    hash: reportHash ?? artifact.artifactHash,
    version: `scenario-foundry-${artifact.kind}/1`,
  };
}

function learnerArtifact(
  artifacts: readonly ScenarioFoundryRetainedArtifact[],
  reference: LabBookReference,
): { readonly hash: string } | null {
  if (reference.kind === "scenario-execution") {
    const artifact = artifacts.find((candidate) => candidate.kind === "execution" &&
      (candidate.payload as { result?: { id?: string } }).result?.id === reference.documentId);
    return artifact ? { hash: (artifact.payload as { result: MissionExecutionResult }).result.resultHash } : null;
  }
  const artifact = artifacts.find((candidate) => candidate.id === reference.documentId);
  return artifact ? { hash: artifact.artifactHash } : null;
}

function targetPortableArtifact(
  inventory: ScenarioFoundryPortableInventory,
  reference: LabBookReference,
): { readonly hash: string } | null {
  const document = inventory.documents.find((candidate) =>
    (candidate.id === reference.documentId || containsExactString(candidate.document, reference.documentId)) &&
    containsExactString(candidate.document, reference.hash));
  return document ? { hash: reference.hash } : null;
}

function containsExactString(value: unknown, expected: string, depth = 0): boolean {
  if (depth > 64) return false;
  if (value === expected) return true;
  if (Array.isArray(value)) return value.some((child) => containsExactString(child, expected, depth + 1));
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value as Record<string, unknown>).some((child) => containsExactString(child, expected, depth + 1));
}

function templateForScenario(scenario: ScenarioDocument): ScenarioTemplateDocument {
  const reference = scenario.templateRefs[0];
  const template = reference
    ? BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === reference.documentId && candidate.definitionHash === reference.contentHash)
    : undefined;
  if (!template) throw new Error("Exact qualified immutable Scenario template authority is unavailable for package export.");
  return template;
}

function retainedStudyMissionArtifacts(
  artifacts: readonly ScenarioFoundryRetainedArtifact[],
  scenario: ScenarioDocument,
): MissionArtifactDocument[] {
  const uncertainty = latestCompatibleArtifacts(artifacts, scenario, ["uncertainty"]).at(-1);
  const optimization = latestCompatibleArtifacts(artifacts, scenario, ["optimization"]).at(-1);
  if (!uncertainty || !optimization) {
    throw new Error("Package export requires completed exact uncertainty and optimization authority.");
  }
  const uncertaintyPayload = uncertainty.payload as {
    definition: Parameters<typeof createMissionArtifactDocument>[0]["payload"];
    result: MissionUncertaintyResult;
  };
  const optimizationPayload = optimization.payload as {
    definition: Parameters<typeof createMissionArtifactDocument>[0]["payload"];
    result: MissionOptimizationResult;
  };
  if (uncertaintyPayload.result.cancelled || uncertaintyPayload.result.completedAt === null ||
      optimizationPayload.result.cancelled || optimizationPayload.result.completedAt === null) {
    throw new Error("Package export refuses partial or cancelled study authority.");
  }
  return [
    createMissionArtifactDocument({ id: `artifact:${uncertainty.id}:definition`, kind: "uncertainty-definition", missionPlanId: scenario.missionPlan.id, createdAt: uncertainty.createdAt, payload: uncertaintyPayload.definition }),
    createMissionArtifactDocument({ id: `artifact:${uncertainty.id}:result`, kind: "uncertainty-result", missionPlanId: scenario.missionPlan.id, createdAt: uncertainty.createdAt, payload: uncertaintyPayload.result }),
    createMissionArtifactDocument({ id: `artifact:${optimization.id}:definition`, kind: "optimization-definition", missionPlanId: scenario.missionPlan.id, createdAt: optimization.createdAt, payload: optimizationPayload.definition }),
    createMissionArtifactDocument({ id: `artifact:${optimization.id}:result`, kind: "optimization-result", missionPlanId: scenario.missionPlan.id, createdAt: optimization.createdAt, payload: optimizationPayload.result }),
  ];
}

function compactTimestamp(timestamp: string): string {
  return timestamp.replace(/[-:.TZ]/gu, "").slice(0, 17);
}

function mountedCloneId(sourceId: string, timestamp: string): string {
  const suffix = `:copy:${compactTimestamp(timestamp)}`;
  return `${sourceId.slice(0, 240 - suffix.length)}${suffix}`;
}

function requireIdentifier(value: string, label: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value)) throw new Error(`Scenario Foundry ${label} is invalid.`);
  return value;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "Scenario Foundry operation failed.";
}
