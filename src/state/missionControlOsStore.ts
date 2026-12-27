import { create } from "zustand";
import {
  rebuildLibraryIndex,
  createPortableLibraryBackup,
  createLibraryOrganization,
  recordLibraryRecent,
  searchLibraryIndex,
  serializePortableLibraryBackup,
  stagePortableLibraryRestore,
  upsertLibraryCollection,
  updateLibraryOrganizationItem,
  validateStagedPortableLibraryRestore,
  validateLibraryOrganization,
  type AuthoritativeLibraryDescriptor,
  type LibraryIndexDocument,
  type LibraryOrganizationDocument,
  type LibrarySearchResult,
  type PortableDocumentValidator,
  type StagedPortableLibraryRestore
} from "../library";
import {
  applyWorkspaceSaveResult,
  captureWorkspaceOperationGuard,
  closeWorkspaceTab as closeWorkspaceTabInLayout,
  createWorkspaceLayout,
  markWorkspaceMutated,
  openWorkspaceTab,
  restoreClosedWorkspaceTab as restoreClosedWorkspaceTabInLayout,
  switchWorkspaceTab,
  validateWorkspaceLayout,
  type WorkspaceDocumentKind,
  type WorkspaceLayoutDocument,
  type WorkspaceOperationGuard,
  type WorkspaceType
} from "../workspaces";
import {
  CommandRegistry,
  moveCommandPaletteHighlight,
  moveQuickOpenHighlight,
  searchQuickOpen,
  type CommandPaletteState,
  type CommandDefinition,
  type CommandSearchResult,
  type QuickOpenResult,
  type QuickOpenState
} from "../commands";
import {
  analyzeLabScript,
  appendLabScriptRunHistory,
  compileLabScript,
  createDeclarativeLabScriptAdapters,
  createLabScriptEditorDocument,
  DEFAULT_MISSION_CONTROL_SCRIPT,
  dryRunLabScript,
  executeLabScriptTransaction,
  LABSCRIPT_EXECUTION_VERSION,
  parseLabScript,
  updateLabScriptEditor,
  type LabScriptAnalysisContext,
  type LabScriptDiagnostic,
  type LabScriptEditorDocument,
  type LabScriptExecutionEvidence,
  type LabScriptRunHistoryEntry,
  type LabScriptResourceEstimate,
  type LabScriptTransactionAdapter
} from "../labscript";
import {
  applyLabScriptMissionOperation,
  createLabScriptMissionAuthority,
  validateLabScriptMissionAuthority,
  type LabScriptMissionAuthority,
} from "../labscript/missionControlAuthority";
import {
  createLabScriptExecutionArtifact,
  createLabScriptExecutionRunId,
  createLabScriptNumericalExecutionEvidence,
  createLabScriptRunMissionInput,
  labScriptExecutionArtifactId,
  labScriptExecutionArtifactPrefix,
  type LabScriptNumericalExecutionEvidence,
} from "../labscript/missionExecutionAuthority";
import {
  createExtensionRegistry,
  evaluateRegisteredExtension,
  extensionDefinitionHash,
  type ExtensionDocument,
  type ExtensionDocumentEvaluation,
  type ExtensionRegistry
} from "../extensions";
import {
  LabPackAdapterRegistry,
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  coreLabPackAdapters,
  evidenceReportLabPackAdapter,
  encodeLabPackShareFragment,
  estimateLabPackShareFragment,
  exportLabPack,
  hashLabPackDocument,
  immutableCatalogLabPackAdapter,
  stageLabPackImport,
  type LabPackShareEstimate,
  type LabPackImportTarget,
  type LabPackImportOptions,
  type LabPackDocumentAdapter,
  type LabPackDocumentKind,
  type LabPackTargetDocument,
  type StagedLabPackImport
} from "../labpacks";
import {
  applyLabBookStepEvaluation,
  createGuidedHohmannEvidenceReference,
  createGuidedHohmannEvidenceResolver,
  createGuidedLabBook,
  createLearnerProgress,
  evaluateLabBookStep,
  validateLearnerProgress,
  type LabBookDocument,
  type LearnerProgressDocument
} from "../labbooks";
import {
  buildEvidenceReport,
  createMissionExecutionEvidenceAdapter,
  createMissionPlanEvidenceAdapter,
  createMissionStudyEvidenceAdapter,
  renderEvidenceReportCsv,
  renderEvidenceReportHtml,
  renderEvidenceReportJson,
  renderEvidenceReportMarkdown,
  type EvidenceReportDocument,
  type RenderedEvidenceReport
} from "../reports";
import {
  EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION,
  EARTH_MISSION_UNIT_CONTEXT,
  createEarthManeuverTimeline,
  planEarthTransferMission,
  qualifyEarthManeuverTimeline,
} from "../missions/ui";
import {
  executeMission,
  validateMissionExecutionResult,
  type MissionExecutionResult,
} from "../missions/execution";
import {
  OFFLINE_CAPABILITY_SCHEMA_VERSION,
  assessOfflineCapability,
  beginPwaCandidateInstall,
  beginPwaUpdateCheck,
  cacheNameForVersion,
  completePwaCandidateInstall,
  createMissionControlManifest,
  createPwaCachePolicy,
  MISSION_CONTROL_ASSET_VERSION,
  MISSION_CONTROL_PRECACHE_MANIFEST_PATH,
  createPwaUpdateState,
  planPwaActivation,
  validateOfflineCapabilityObservation,
  type OfflineCapabilityObservation,
  type OfflineCapabilityStatus,
  type PwaCachePolicy,
  type PwaUpdateState,
  type WebAppManifestDefinition
} from "../pwa";
import {
  DIMENSIONS,
  SI_UNIT_CONTEXT,
  unitContextHash,
  unitQualifiedScalar
} from "../units";
import { hashCanonical } from "../simulation/replay";
import {
  createMissionArtifactRepository,
  validateMissionArtifactDocument,
  type MissionArtifactDocument,
  type MissionArtifactRepository
} from "../missions/persistence";
import type { MissionPlanDocument } from "../missions/model";

export const MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION = 2 as const;
export const MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES = 2 * 1024 * 1024;
export { DEFAULT_MISSION_CONTROL_SCRIPT } from "../labscript";

const INITIAL_TIME = "2026-08-16T00:00:00.000Z";
const DEFAULT_PROFILE_ID = "default";
const LIBRARY_INDEX_ID = "mission-control-library-index";
const EARTH_TRANSFER_SCRIPT_UNIT_HASH = unitContextHash(EARTH_MISSION_UNIT_CONTEXT);
const MAX_REPORT_MISSION_ARTIFACTS = 512;
let scriptTransactionGeneration = 0;
let scriptMissionReopenGeneration = 0;
let packImportOperationGeneration = 0;
let reportOperationGeneration = 0;
let guidedBookOperationGeneration = 0;
let scriptMissionExecutionGeneration = 0;
let activeScriptMissionExecution: {
  readonly generation: number;
  readonly runId: string;
  readonly controller: AbortController;
} | null = null;
export type MissionControlOsSection =
  | "mission"
  | "foundry"
  | "library"
  | "script"
  | "extensions"
  | "packs"
  | "books"
  | "reports"
  | "offline"
  | "diagnostics";

export interface MissionControlScriptDryRun {
  readonly compiledHash: string;
  readonly operationCount: number;
  readonly resources: LabScriptResourceEstimate;
}

export interface MissionControlPackExport {
  readonly filename: string;
  readonly text: string;
  readonly packHash: string;
  readonly integrityNotice: string;
  readonly shareEstimate: LabPackShareEstimate;
  readonly shareFragment: string | null;
}

export interface MissionControlPersistenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

interface MissionControlOsPersistedState {
  readonly schemaVersion: typeof MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION;
  readonly profileId: string;
  readonly selectedSection: MissionControlOsSection;
  readonly workspaceLayout: WorkspaceLayoutDocument;
  readonly libraryOrganization: LibraryOrganizationDocument;
  readonly learnerProgress: LearnerProgressDocument;
  readonly scriptSource: string;
  readonly scriptRunHistory: readonly LabScriptRunHistoryEntry[];
  readonly scriptAuthority: LabScriptMissionAuthority;
  readonly scriptAuthorityRevision: number;
  readonly lastScriptEvidence: LabScriptExecutionEvidence | null;
  readonly packInventoryDocuments: readonly LabPackTargetDocument[];
  readonly recoverablePackDocuments: readonly LabPackTargetDocument[];
  readonly savedAt: string;
}

interface MissionControlOsData {
  activeProfileId: string;
  activePersistenceStorage: MissionControlPersistenceStorage | undefined;
  selectedSection: MissionControlOsSection;
  workspaceLayout: WorkspaceLayoutDocument;
  libraryOrganization: LibraryOrganizationDocument;
  libraryIndex: LibraryIndexDocument;
  libraryQuery: string;
  libraryResults: readonly LibrarySearchResult[];
  libraryStatus: string;
  libraryIncludeArchived: boolean;
  libraryBackupText: string;
  libraryRestoreText: string;
  stagedLibraryRestore: StagedPortableLibraryRestore | null;
  commandPalette: CommandPaletteState;
  commandResults: readonly CommandSearchResult[];
  quickOpen: QuickOpenState;
  quickOpenResults: readonly QuickOpenResult[];
  scriptEditor: LabScriptEditorDocument;
  scriptDiagnostics: readonly LabScriptDiagnostic[];
  scriptDryRun: MissionControlScriptDryRun | null;
  scriptAuthority: LabScriptMissionAuthority;
  scriptAuthorityRevision: number;
  lastScriptEvidence: LabScriptExecutionEvidence | null;
  scriptNumericalExecution: LabScriptNumericalExecutionEvidence | null;
  scriptNumericalExecutionStatus: string;
  scriptNumericalExecutionBusy: boolean;
  scriptNumericalExecutionActiveRequests: number;
  extensionRegistry: ExtensionRegistry;
  extensionEvaluation: ExtensionDocumentEvaluation | null;
  packExport: MissionControlPackExport | null;
  packImportText: string;
  stagedPack: StagedLabPackImport | null;
  packTarget: MemoryLabPackImportTarget;
  packInventoryDocuments: readonly LabPackTargetDocument[];
  recoverablePackDocuments: readonly LabPackTargetDocument[];
  importedPackDocuments: number;
  packStatus: string;
  guidedBook: LabBookDocument;
  learnerProgress: LearnerProgressDocument;
  guidedEvidenceRepository: MissionArtifactRepository;
  report: EvidenceReportDocument | null;
  renderedReport: RenderedEvidenceReport | null;
  reportStatus: string;
  pwaManifest: WebAppManifestDefinition;
  pwaPolicy: PwaCachePolicy;
  pwaUpdateState: PwaUpdateState;
  offlineObservation: OfflineCapabilityObservation;
  offlineStatus: OfflineCapabilityStatus;
  pwaRuntimeWired: boolean;
  persistenceStatus: string;
}

interface MissionControlOsActions {
  selectSection: (section: MissionControlOsSection) => void;
  activateWorkspaceTab: (tabId: string) => boolean;
  closeWorkspaceTab: (tabId: string, confirmed?: boolean) => boolean;
  restoreClosedWorkspaceTab: (tabId: string) => boolean;
  setLibraryQuery: (query: string) => void;
  openLibraryDocument: (documentKey: string) => boolean;
  toggleLibraryPin: (documentKey: string) => void;
  setLibraryIncludeArchived: (include: boolean) => void;
  setLibraryTags: (documentKey: string, tags: readonly string[]) => boolean;
  addLibraryDocumentToCoreCollection: (documentKey: string) => boolean;
  setLibraryArchived: (documentKey: string, archived: boolean) => boolean;
  duplicateLibraryDocument: (documentKey: string, duplicateId: string) => boolean;
  deleteLibraryDocument: (documentKey: string) => boolean;
  restoreLibraryDocument: (documentKey: string) => boolean;
  exportWholeLibraryBackup: (profileId?: string) => string | null;
  setLibraryRestoreText: (text: string) => void;
  stageWholeLibraryRestore: (profileId?: string) => boolean;
  commitWholeLibraryRestore: (storage?: MissionControlPersistenceStorage, profileId?: string) => boolean;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  setCommandQuery: (query: string) => void;
  moveCommandHighlight: (direction: 1 | -1) => void;
  executeHighlightedCommand: () => boolean;
  executeCommandAt: (index: number) => boolean;
  openQuickOpen: () => void;
  closeQuickOpen: () => void;
  setQuickOpenQuery: (query: string) => void;
  moveQuickOpenHighlight: (direction: 1 | -1) => void;
  activateHighlightedQuickOpen: () => boolean;
  activateQuickOpenAt: (index: number) => boolean;
  updateScriptSource: (source: string) => void;
  analyzeScript: () => boolean;
  executeScript: () => Promise<LabScriptExecutionEvidence | null>;
  executeScriptMission: () => Promise<LabScriptNumericalExecutionEvidence | null>;
  cancelScriptMissionExecution: () => boolean;
  reopenScriptMissionExecution: () => Promise<boolean>;
  evaluateBuiltInExtension: (distance: number, duration: number) => void;
  exportGuidedPack: () => MissionControlPackExport;
  exportRepositoryPack: () => MissionControlPackExport | null;
  setPackImportText: (text: string) => void;
  stagePackImport: (options?: MissionControlLabPackStageOptions) => Promise<boolean>;
  commitPackImport: () => Promise<boolean>;
  advanceGuidedBook: () => Promise<boolean>;
  restoreGuidedProgress: (storage?: MissionControlPersistenceStorage, profileId?: string) => boolean;
  buildTraceableReport: () => Promise<EvidenceReportDocument | null>;
  renderReport: (format: "json" | "markdown" | "html" | "csv") => RenderedEvidenceReport | null;
  observeOfflineCapability: (observation: OfflineCapabilityObservation, runtimeWired: boolean) => boolean;
  previewPwaUpdateSafety: (assetVersion?: string) => void;
  rebuildDerivedIndexes: () => boolean;
  clearRecoveryState: (storage?: MissionControlPersistenceStorage, profileId?: string) => boolean;
  persistShell: (storage?: MissionControlPersistenceStorage, profileId?: string) => boolean;
  restoreShell: (storage?: MissionControlPersistenceStorage, profileId?: string) => boolean;
}

export type MissionControlOsState = MissionControlOsData & MissionControlOsActions;

export type MissionControlLabPackStageOptions = Pick<LabPackImportOptions, "resolutions" | "cloneIds">;

export const missionControlSectionLabels: Readonly<Record<MissionControlOsSection, string>> = {
  mission: "Mission",
  foundry: "Scenario Foundry",
  library: "Library",
  script: "LabScript",
  extensions: "Extensions",
  packs: "Lab Packs",
  books: "Lab Books",
  reports: "Reports",
  offline: "Offline & updates",
  diagnostics: "Recovery & diagnostics"
};

export function missionControlLibraryDocumentAvailability(
  kind: AuthoritativeLibraryDescriptor["documentKind"]
): { readonly available: boolean; readonly reason: string | null } {
  const mapped = workspaceForLibraryKind(kind);
  return mapped.documentKind === null || sectionForWorkspace(mapped.workspaceType) === null
    ? { available: false, reason: `${kind} workspaces are indexed for discovery but are not mounted in the Mission Control OS shell.` }
    : { available: true, reason: null };
}

export function missionControlActiveRepositoryDocument(
  state: Pick<MissionControlOsState, "workspaceLayout" | "packInventoryDocuments">,
): LabPackTargetDocument | null {
  const active = state.workspaceLayout.tabs.find((tab) => tab.id === state.workspaceLayout.activeTabId);
  const reference = active?.document;
  if (!reference?.repositoryId.startsWith("repository:")) return null;
  const kind = reference.repositoryId.slice("repository:".length);
  return state.packInventoryDocuments.find((document) => document.kind === kind && document.id === reference.id) ?? null;
}

const quickOpenCommand: CommandDefinition = {
    schemaVersion: 1,
    id: "shell.quick-open",
    label: "Open Quick Open",
    category: "Mission Control",
    keywords: ["documents", "tabs", "search"],
    workspaceTypes: [],
    documentKinds: [],
    requiredCapabilities: [],
    mutationClass: "shell-state",
    confirmationPolicy: "none",
    allowInFormFields: false,
    keyboard: { key: "p", ctrl: true, alt: false, shift: false, meta: false }
};

const shellCommandDefinitions: readonly CommandDefinition[] = [
  ...(Object.entries(missionControlSectionLabels) as Array<[MissionControlOsSection, string]>).map(
    ([section, label]) => sectionCommand(section, label)
  ),
  quickOpenCommand
];

const shellCommandRegistry = new CommandRegistry(
  shellCommandDefinitions.map((definition) => ({ definition }))
);

function sectionCommand(section: MissionControlOsSection, label: string): CommandDefinition {
  return {
    schemaVersion: 1,
    id: `shell.section.${section}`,
    label: `Open ${label}`,
    category: "Mission Control",
    keywords: [section, "workspace", "navigate"],
    workspaceTypes: [],
    documentKinds: [],
    requiredCapabilities: [],
    mutationClass: "shell-state",
    confirmationPolicy: "none",
    allowInFormFields: false,
    keyboard: null
  };
}

export const useMissionControlOsStore = create<MissionControlOsState>((set, get) => ({
  ...createInitialData(),
  selectSection: (selectedSection) => set({ selectedSection }),
  activateWorkspaceTab: (tabId) => {
    const state = get();
    const currentTab = state.workspaceLayout.tabs.find((candidate) => candidate.id === tabId);
    const section = currentTab ? sectionForWorkspace(currentTab.workspaceType) : null;
    if (!currentTab || section === null) {
      set({ libraryStatus: "That document type is indexed for discovery but its isolated workspace is not mounted in Mission Control." });
      return false;
    }
    const switched = switchWorkspaceTab(state.workspaceLayout, tabId, now());
    if (!switched.ok) return false;
    set({
      workspaceLayout: switched.value,
      selectedSection: section,
      renderedReport: null,
      libraryStatus: `Opened '${currentTab.title}' in its supported isolated workspace.`
    });
    return true;
  },
  closeWorkspaceTab: (tabId, confirmed = false) => {
    const state = get();
    const outcome = closeWorkspaceTabInLayout(state.workspaceLayout, tabId, confirmed, now());
    if (!outcome.ok) {
      set({ libraryStatus: outcome.error });
      return false;
    }
    const activeTab = outcome.value.tabs.find((tab) => tab.id === outcome.value.activeTabId);
    set({
      workspaceLayout: outcome.value,
      selectedSection: activeTab ? sectionForWorkspace(activeTab.workspaceType) ?? state.selectedSection : state.selectedSection,
      renderedReport: null,
      libraryStatus: `Closed workspace '${tabId}'. Its bounded recovery record remains available.`,
    });
    return true;
  },
  restoreClosedWorkspaceTab: (tabId) => {
    const state = get();
    const outcome = restoreClosedWorkspaceTabInLayout(state.workspaceLayout, tabId, now());
    if (!outcome.ok) {
      set({ libraryStatus: outcome.error });
      return false;
    }
    const restored = outcome.value.tabs.find((tab) => tab.id === tabId);
    set({
      workspaceLayout: outcome.value,
      selectedSection: restored ? sectionForWorkspace(restored.workspaceType) ?? state.selectedSection : state.selectedSection,
      renderedReport: null,
      libraryStatus: `Restored workspace '${tabId}' in a new session generation.`,
    });
    return true;
  },
  setLibraryQuery: (libraryQuery) => {
    const bounded = libraryQuery.slice(0, 512);
    set((state) => ({
      libraryQuery: bounded,
      libraryResults: searchLibraryIndex(
        state.libraryIndex,
        bounded,
        state.libraryIncludeArchived ? {} : { archived: false },
        "relevance",
        128,
      )
    }));
  },
  openLibraryDocument: (documentKey) => openLibraryDocument(set, get, documentKey),
  toggleLibraryPin: (documentKey) => {
    const state = get();
    const entry = state.libraryIndex.entries.find((candidate) => candidate.documentKey === documentKey);
    if (!entry) return;
    const organization = updateLibraryOrganizationItem(
      state.libraryOrganization,
      documentKey,
      { pinned: !entry.pinned },
      now()
    );
    set({
      ...rebuildLibraryState(state, organization),
      workspaceLayout: markAuthoritativeWorkspaceMutation(state.workspaceLayout, [entry.documentId]),
    });
  },
  setLibraryIncludeArchived: (libraryIncludeArchived) => set((state) => ({
    libraryIncludeArchived,
    libraryResults: searchLibraryIndex(
      state.libraryIndex,
      state.libraryQuery,
      libraryIncludeArchived ? {} : { archived: false },
      "relevance",
      128,
    ),
  })),
  setLibraryTags: (documentKey, tags) => mutateLibraryOrganization(set, get, documentKey, {
    tags: [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))].slice(0, 32),
  }),
  addLibraryDocumentToCoreCollection: (documentKey) => addToCoreCollection(set, get, documentKey),
  setLibraryArchived: (documentKey, archived) => mutateLibraryOrganization(set, get, documentKey, { archived }),
  duplicateLibraryDocument: (documentKey, duplicateId) => duplicateRepositoryDocument(set, get, documentKey, duplicateId),
  deleteLibraryDocument: (documentKey) => deleteRepositoryDocument(set, get, documentKey),
  restoreLibraryDocument: (documentKey) => restoreRepositoryDocument(set, get, documentKey),
  exportWholeLibraryBackup: (profileId) => exportWholeLibrary(set, get, profileId ?? get().activeProfileId),
  setLibraryRestoreText: (libraryRestoreText) => set({
    libraryRestoreText: libraryRestoreText.slice(0, 32 * 1024 * 1024),
    stagedLibraryRestore: null,
    libraryStatus: "Backup text changed; validate and stage it before an atomic restore.",
  }),
  stageWholeLibraryRestore: (profileId) => stageWholeLibrary(set, get, profileId ?? get().activeProfileId),
  commitWholeLibraryRestore: (storage, profileId) => commitWholeLibrary(
    set,
    get,
    storage ?? get().activePersistenceStorage ?? browserStorage(),
    profileId ?? get().activeProfileId,
  ),
  openCommandPalette: () => {
    const state = get();
    set({
      commandPalette: { open: true, query: "", highlightedIndex: 0 },
      commandResults: searchCommands(state.workspaceLayout, "")
    });
  },
  closeCommandPalette: () => set((state) => ({ commandPalette: { ...state.commandPalette, open: false } })),
  setCommandQuery: (query) => {
    const bounded = query.slice(0, 512);
    set((state) => ({
      commandPalette: { open: true, query: bounded, highlightedIndex: 0 },
      commandResults: searchCommands(state.workspaceLayout, bounded)
    }));
  },
  moveCommandHighlight: (direction) => set((state) => ({
    commandPalette: moveCommandPaletteHighlight(state.commandPalette, direction, state.commandResults.length)
  })),
  executeHighlightedCommand: () => executeCommandAt(set, get, get().commandPalette.highlightedIndex),
  executeCommandAt: (index) => executeCommandAt(set, get, index),
  openQuickOpen: () => {
    const state = get();
    set({
      quickOpen: { open: true, query: "", highlightedIndex: 0 },
      quickOpenResults: searchQuickOpen(state.workspaceLayout, state.libraryIndex, "")
    });
  },
  closeQuickOpen: () => set((state) => ({ quickOpen: { ...state.quickOpen, open: false } })),
  setQuickOpenQuery: (query) => {
    const bounded = query.slice(0, 512);
    set((state) => ({
      quickOpen: { open: true, query: bounded, highlightedIndex: 0 },
      quickOpenResults: searchQuickOpen(state.workspaceLayout, state.libraryIndex, bounded)
    }));
  },
  moveQuickOpenHighlight: (direction) => set((state) => ({
    quickOpen: moveQuickOpenHighlight(state.quickOpen, direction, state.quickOpenResults.length)
  })),
  activateHighlightedQuickOpen: () => activateQuickOpen(set, get, get().quickOpen.highlightedIndex),
  activateQuickOpenAt: (index) => activateQuickOpen(set, get, index),
  updateScriptSource: (source) => {
    const parsed = parseLabScript(source);
    const diagnostics = parsed.ok ? [] : parsed.diagnostics;
    set((state) => {
      const scriptEditor = updateLabScriptEditor(state.scriptEditor, source, source.length, source.length, diagnostics);
      const target = targetDocumentFromAdapter("labscript", scriptEditor, true);
      return {
        ...upsertActiveRepositoryDocument(state, target),
        workspaceLayout: markAuthoritativeWorkspaceMutation(state.workspaceLayout, [scriptEditor.id]),
        scriptEditor,
        scriptDiagnostics: diagnostics,
        scriptDryRun: null,
        stagedPack: null,
        packStatus: "LabScript repository content changed; stage any pending Lab Pack again.",
      };
    });
  },
  analyzeScript: () => analyzeCurrentScript(set, get),
  executeScript: async () => executeCurrentScript(set, get),
  executeScriptMission: async () => executeScriptMissionAuthority(set, get),
  cancelScriptMissionExecution: () => cancelScriptMissionExecution(set),
  reopenScriptMissionExecution: async () => reopenScriptMissionExecution(set, get),
  evaluateBuiltInExtension: (distance, duration) => {
    const state = get();
    set({
      extensionEvaluation: evaluateRegisteredExtension(state.extensionRegistry, "builtin.speed", {
        distance: { value: distance, dimension: DIMENSIONS.length, unitId: "si.meter" },
        duration: { value: duration, dimension: DIMENSIONS.time, unitId: "si.second" }
      })
    });
  },
  exportGuidedPack: () => {
    const next = createGuidedPack(get().guidedBook);
    packImportOperationGeneration += 1;
    set({
      packExport: next,
      packImportText: next.text,
      stagedPack: null,
      packStatus: "Canonical .pslab export prepared locally; integrity hashes detect change but do not authenticate a publisher."
    });
    return next;
  },
  exportRepositoryPack: () => {
    try {
      const next = createRepositoryPack(get());
      packImportOperationGeneration += 1;
      set({
        packExport: next,
        packImportText: next.text,
        stagedPack: null,
        packStatus: `Exported ${get().packInventoryDocuments.length} validated repository document(s). Integrity hashes do not authenticate a publisher.`,
      });
      return next;
    } catch (error) {
      set({ packStatus: error instanceof Error ? error.message : "Repository Lab Pack export failed." });
      return null;
    }
  },
  setPackImportText: (text) => {
    packImportOperationGeneration += 1;
    set({
      packImportText: text.slice(0, 32 * 1024 * 1024),
      stagedPack: null,
      packStatus: "Import text changed; stage and validate it before any commit."
    });
  },
  stagePackImport: async (options) => stageCurrentPack(set, get, options),
  commitPackImport: async () => commitCurrentPack(set, get),
  advanceGuidedBook: () => advanceBook(set, get),
  restoreGuidedProgress: (storage, profileId) => restoreGuidedProgressState(
    set,
    get,
    storage ?? get().activePersistenceStorage ?? browserStorage(),
    profileId ?? get().activeProfileId,
  ),
  buildTraceableReport: () => buildLatestEvidenceReport(set, get),
  renderReport: (format) => {
    const state = get();
    const activeDocument = missionControlActiveRepositoryDocument(state);
    const activeReport = activeDocument?.kind === "evidence-report"
      ? evidenceReportLabPackAdapter.validate(activeDocument.document)
      : null;
    if (activeReport && !activeReport.ok) {
      set({ renderedReport: null, reportStatus: activeReport.error });
      return null;
    }
    const report = activeReport?.ok ? activeReport.value : state.report;
    if (!report) return null;
    const rendered = format === "json" ? renderEvidenceReportJson(report)
      : format === "markdown" ? renderEvidenceReportMarkdown(report)
        : format === "html" ? renderEvidenceReportHtml(report)
          : renderEvidenceReportCsv(report);
    set({ renderedReport: rendered });
    return rendered;
  },
  observeOfflineCapability: (observation, pwaRuntimeWired) => {
    const parsed = validateOfflineCapabilityObservation(observation);
    if (!parsed.ok) return false;
    set((state) => ({
      offlineObservation: parsed.value,
      offlineStatus: assessOfflineCapability(state.pwaPolicy, parsed.value),
      pwaRuntimeWired
    }));
    return true;
  },
  previewPwaUpdateSafety: (assetVersion = "3.0.1-mission-control-preview") => {
    const state = get();
    const check = beginPwaUpdateCheck(state.pwaUpdateState, now());
    const installing = beginPwaCandidateInstall(check, {
      assetVersion,
      cacheName: cacheNameForVersion(assetVersion),
      minimumDocumentSchemaVersion: 1,
      maximumDocumentSchemaVersion: 4
    }, now());
    const available = completePwaCandidateInstall(installing, now());
    const dirty = state.workspaceLayout.tabs.filter((tab) => tab.dirtyState === "dirty").map((tab) => tab.id);
    const plan = planPwaActivation(available, dirty, now());
    set({ pwaUpdateState: plan.state });
  },
  rebuildDerivedIndexes: () => {
    try {
      const state = get();
      set({
        ...rebuildLibraryState(state, state.libraryOrganization),
        libraryStatus: "Derived Library and Quick Open projections rebuilt from current authoritative repositories.",
      });
      return true;
    } catch (error) {
      set({ libraryStatus: error instanceof Error ? error.message : "Derived index rebuild failed." });
      return false;
    }
  },
  clearRecoveryState: (storage, profileId) => clearMissionControlRecoveryState(
    set,
    get,
    storage ?? get().activePersistenceStorage ?? browserStorage(),
    profileId ?? get().activeProfileId,
  ),
  persistShell: (storage, profileId) => persistShellState(
    set,
    get,
    storage ?? get().activePersistenceStorage ?? browserStorage(),
    profileId ?? get().activeProfileId,
  ),
  restoreShell: (storage, profileId) => restoreShellState(
    set,
    get,
    storage ?? get().activePersistenceStorage ?? browserStorage(),
    profileId ?? get().activeProfileId,
  )
}));

export function resetMissionControlOsStore(): void {
  activeScriptMissionExecution?.controller.abort();
  activeScriptMissionExecution = null;
  scriptTransactionGeneration += 1;
  scriptMissionReopenGeneration += 1;
  packImportOperationGeneration += 1;
  reportOperationGeneration += 1;
  guidedBookOperationGeneration += 1;
  scriptMissionExecutionGeneration += 1;
  useMissionControlOsStore.setState(createInitialData());
}

export function missionControlOsStorageKey(profileId: string): string {
  if (!isIdentifier(profileId)) throw new Error("Mission Control profile id is invalid.");
  return `physics-sandbox-os.mission-control-shell.v2:${profileId}`;
}

export function validateMissionControlOsPersistedText(text: string, expectedProfileId: string): void {
  if (typeof text !== "string" || new TextEncoder().encode(text).byteLength > MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES) {
    throw new Error("Saved Mission Control shell state exceeds its byte bound.");
  }
  const parsed = validatePersistedState(JSON.parse(text) as unknown, createDefaultGuidedBook(), expectedProfileId);
  if (!parsed.ok) throw new Error(parsed.error);
}

function createInitialData(): MissionControlOsData {
  const scriptEditor = createLabScriptEditorDocument("mission-control-script-editor", DEFAULT_MISSION_CONTROL_SCRIPT);
  const scriptAuthority = createInitialScriptAuthority();
  const guidedBook = createDefaultGuidedBook();
  const extensionRegistry = createExtensionRegistry([builtInSpeedExtension()], []);
  const packInventoryDocuments = createInitialRepositoryDocuments(scriptEditor, extensionRegistry.entries[0], guidedBook);
  const recoverablePackDocuments: readonly LabPackTargetDocument[] = [];
  const libraryOrganization = createLibraryOrganization("mission-control-library", INITIAL_TIME);
  const libraryIndex = rebuildLibraryIndex(
    authoritativeLibraryDescriptors(packInventoryDocuments, recoverablePackDocuments, scriptAuthority, 0),
    libraryOrganization,
    {
    id: LIBRARY_INDEX_ID,
    generation: 1,
    builtAt: INITIAL_TIME
    },
  ).index;
  const workspaceResult = openWorkspaceTab(createWorkspaceLayout("mission-control-layout", INITIAL_TIME), {
    id: "tab-mission-control",
    workspaceType: "mission-control",
    title: "Earth transfer mission",
    document: { kind: "mission", id: scriptAuthority.missionPlanId, repositoryId: "mission-authority" }
  }, INITIAL_TIME);
  if (!workspaceResult.ok) throw new Error(workspaceResult.error);
  const learnerProgress = createLearnerProgress(guidedBook, {
    id: "progress-hohmann-default",
    learnerSessionId: "learner-local-default",
    timestamp: INITIAL_TIME
  });
  const pwaPolicy = createPwaCachePolicy(MISSION_CONTROL_ASSET_VERSION, [
    { path: "/", kind: "shell", revision: MISSION_CONTROL_ASSET_VERSION },
    { path: "/index.html", kind: "shell", revision: MISSION_CONTROL_ASSET_VERSION },
    { path: "/manifest.webmanifest", kind: "manifest", revision: MISSION_CONTROL_ASSET_VERSION },
    { path: "/mission-control-icon.svg", kind: "icon", revision: MISSION_CONTROL_ASSET_VERSION },
    { path: MISSION_CONTROL_PRECACHE_MANIFEST_PATH, kind: "immutable-catalog", revision: MISSION_CONTROL_ASSET_VERSION }
  ]);
  const offlineObservation: OfflineCapabilityObservation = {
    schemaVersion: OFFLINE_CAPABILITY_SCHEMA_VERSION,
    serviceWorkerControlled: false,
    activeCacheName: null,
    cachedAssetPaths: [],
    requiredRuntimeAssetPaths: [],
    runtimeAssetsComplete: false,
    indexedDbStorageAvailable: false,
    indexedDbStorageProbe: "not-run",
    localProfileStorageAvailable: false,
    localProfileStorageProbe: "not-run",
    volatileSessionAvailable: true,
    observedAt: INITIAL_TIME
  };
  return {
    activeProfileId: DEFAULT_PROFILE_ID,
    activePersistenceStorage: undefined,
    selectedSection: "mission",
    workspaceLayout: workspaceResult.value,
    libraryOrganization,
    libraryIndex,
    libraryQuery: "",
    libraryResults: searchLibraryIndex(libraryIndex, "", { archived: false }, "relevance", 128),
    libraryStatus: "Choose a supported document to open an isolated workspace. Unmounted document types remain explicitly unavailable.",
    libraryIncludeArchived: false,
    libraryBackupText: "",
    libraryRestoreText: "",
    stagedLibraryRestore: null,
    commandPalette: { open: false, query: "", highlightedIndex: 0 },
    commandResults: searchCommands(workspaceResult.value, ""),
    quickOpen: { open: false, query: "", highlightedIndex: 0 },
    quickOpenResults: searchQuickOpen(workspaceResult.value, libraryIndex, ""),
    scriptEditor,
    scriptDiagnostics: [],
    scriptDryRun: null,
    scriptAuthority,
    scriptAuthorityRevision: 0,
    lastScriptEvidence: null,
    scriptNumericalExecution: null,
    scriptNumericalExecutionStatus: "Commit a successful qualified transaction before numerical execution.",
    scriptNumericalExecutionBusy: false,
    scriptNumericalExecutionActiveRequests: 0,
    extensionRegistry,
    extensionEvaluation: null,
    packExport: null,
    packImportText: "",
    stagedPack: null,
    packTarget: new MemoryLabPackImportTarget(packInventoryDocuments),
    packInventoryDocuments,
    recoverablePackDocuments,
    importedPackDocuments: 0,
    packStatus: "No Lab Pack has been exported or staged in this session.",
    guidedBook,
    learnerProgress,
    guidedEvidenceRepository: createMissionArtifactRepository({ profileId: DEFAULT_PROFILE_ID }),
    report: null,
    renderedReport: null,
    reportStatus: "No report has been built from retained evidence in this session.",
    pwaManifest: createMissionControlManifest(),
    pwaPolicy,
    pwaUpdateState: createPwaUpdateState({
      id: "mission-control-pwa-update",
      currentAssetVersion: MISSION_CONTROL_ASSET_VERSION,
      currentCacheName: cacheNameForVersion(MISSION_CONTROL_ASSET_VERSION),
      activeDocumentSchemaVersion: 4,
      now: INITIAL_TIME
    }),
    offlineObservation,
    offlineStatus: assessOfflineCapability(pwaPolicy, offlineObservation),
    pwaRuntimeWired: false,
    persistenceStatus: "Shell state has not been persisted during this session."
  };
}

function authoritativeLibraryDescriptors(
  activeDocuments: readonly LabPackTargetDocument[],
  recoverableDocuments: readonly LabPackTargetDocument[],
  authority: LabScriptMissionAuthority,
  authorityRevision: number,
): readonly AuthoritativeLibraryDescriptor[] {
  const descriptors = [
    missionAuthorityDescriptor(authority, authorityRevision),
    ...activeDocuments.map((document) => descriptorFromRepositoryDocument(document, "active")),
    ...recoverableDocuments.map((document) => descriptorFromRepositoryDocument(document, "recoverable")),
  ];
  return descriptors.sort((left, right) => left.documentKey.localeCompare(right.documentKey));
}

function createInitialRepositoryDocuments(
  script: LabScriptEditorDocument,
  extension: ExtensionDocument,
  book: LabBookDocument,
): readonly LabPackTargetDocument[] {
  return [
    targetDocumentFromAdapter("labscript", script, true),
    targetDocumentFromAdapter("extension", extension, true),
    targetDocumentFromAdapter("immutable-catalog", book, true),
  ];
}

function targetDocumentFromAdapter(
  kind: LabPackDocumentKind,
  document: unknown,
  builtIn: boolean,
): LabPackTargetDocument {
  const adapter = new LabPackAdapterRegistry(coreLabPackAdapters).get(kind);
  if (!adapter) throw new Error(`No repository adapter is registered for '${kind}'.`);
  const parsed = adapter.validate(document);
  if (!parsed.ok) throw new Error(parsed.error);
  const normalized = clonePlain(parsed.value) as LabPackTargetDocument["document"];
  return {
    kind,
    id: adapter.documentId(parsed.value),
    contentHash: hashLabPackDocument(normalized),
    mutability: adapter.mutability,
    builtIn,
    document: normalized,
  };
}

function validateRepositoryDocument(target: LabPackTargetDocument): ReturnType<PortableDocumentValidator> {
  const adapter = new LabPackAdapterRegistry(coreLabPackAdapters).get(target.kind);
  if (!adapter) return { ok: false, error: `No repository adapter is registered for '${target.kind}'.` };
  const parsed = adapter.validate(target.document);
  if (!parsed.ok) return parsed;
  if (adapter.documentId(parsed.value) !== target.id || adapter.mutability !== target.mutability ||
      hashLabPackDocument(parsed.value as LabPackTargetDocument["document"]) !== target.contentHash) {
    return { ok: false, error: `Repository document '${target.kind}:${target.id}' has inconsistent identity, mutability, or hash.` };
  }
  return { ok: true };
}

function descriptorFromRepositoryDocument(
  target: LabPackTargetDocument,
  availability: "active" | "recoverable",
): AuthoritativeLibraryDescriptor {
  const validation = validateRepositoryDocument(target);
  if (!validation.ok) throw new Error(validation.error);
  const document = target.document as Record<string, unknown>;
  const documentKind = libraryKindForPackKind(target.kind);
  const extensionTitle = isRecord(document.source) ? document.source.title : null;
  const title = boundedTitle(document.title ?? extensionTitle, defaultRepositoryTitle(target.kind, target.id));
  const createdAt = readTimestamp(document.createdAt) ?? INITIAL_TIME;
  const updatedAt = readTimestamp(document.updatedAt) ?? createdAt;
  return {
    schemaVersion: 1,
    documentKey: `${target.kind}:${target.id}`,
    repositoryId: `repository:${target.kind}`,
    documentKind,
    documentId: target.id,
    title,
    summary: repositoryDocumentSummary(target.kind, target.builtIn),
    createdAt,
    updatedAt,
    revision: isNonNegativeSafeInteger(document.revision) ? document.revision : 0,
    contentHash: target.contentHash,
    byteLength: new TextEncoder().encode(JSON.stringify(target.document)).byteLength,
    mutability: target.mutability === "immutable" ? "immutable-content-addressed" : "mutable",
    availability,
    facets: repositoryFacets(target),
  };
}

function missionAuthorityDescriptor(authority: LabScriptMissionAuthority, authorityRevision: number): AuthoritativeLibraryDescriptor {
  const bodyIds = authority.missionInput.initialSnapshot.bodies.map((body) => body.id).slice(0, 32);
  return {
    schemaVersion: 1,
    documentKey: `mission-authority:${authority.missionPlanId}`,
    repositoryId: "mission-authority",
    documentKind: "mission",
    documentId: authority.missionPlanId,
    title: "Earth transfer mission authority",
    summary: "Validated qualified Mission Control authority; portable MissionPlan export remains explicitly unavailable.",
    createdAt: INITIAL_TIME,
    updatedAt: INITIAL_TIME,
    revision: authorityRevision,
    contentHash: authority.authorityHash,
    byteLength: new TextEncoder().encode(JSON.stringify(authority)).byteLength,
    mutability: "mutable",
    availability: "active",
    facets: {
      bodies: bodyIds,
      spacecraft: authority.spacecraft.map((craft) => craft.id).slice(0, 32),
      objectives: ["Earth transfer"],
      scripts: ["mission-control-script-editor"],
      times: ["offline"],
    },
  };
}

function libraryKindForPackKind(kind: LabPackDocumentKind): AuthoritativeLibraryDescriptor["documentKind"] {
  switch (kind) {
    case "scenario": return "scenario";
    case "scenario-template": return "scenario-template";
    case "scenario-authority": return "reference-catalog";
    case "report-layout": return "report";
    case "experiment": return "experiment";
    case "universe-studio":
    case "timeline": return "studio";
    case "mission-plan": return "mission";
    case "mission-artifact": return "mission-execution";
    case "labscript": return "script";
    case "extension": return "extension";
    case "study": return "study";
    case "comparison": return "comparison";
    case "story": return "story";
    case "lab-book":
    case "immutable-catalog": return "lab-book";
    case "evidence-report": return "report";
    case "learner-progress":
    case "unit-context": return "reference-catalog";
  }
}

function repositoryFacets(target: LabPackTargetDocument): AuthoritativeLibraryDescriptor["facets"] {
  const document = target.document as Record<string, unknown>;
  const bodies = readIdList(document.bodies ?? (document.initialUniverse as Record<string, unknown> | undefined)?.bodies ??
    (document.baseline as Record<string, unknown> | undefined)?.snapshot);
  const spacecraft = readIdList(document.spacecraft);
  const objectives = readLabelList(document.objectives);
  return {
    bodies,
    spacecraft,
    objectives,
    scripts: target.kind === "labscript" ? [target.id] : [],
    times: ["offline"],
  };
}

function readIdList(value: unknown): readonly string[] {
  const source = isRecord(value) && Array.isArray(value.bodies) ? value.bodies : value;
  if (!Array.isArray(source)) return [];
  return source.flatMap((candidate) => isRecord(candidate) && isIdentifier(candidate.id) ? [candidate.id] : []).slice(0, 32);
}

function readLabelList(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((candidate) => isRecord(candidate)
    ? [typeof candidate.label === "string" ? candidate.label : typeof candidate.id === "string" ? candidate.id : ""]
    : []).filter(Boolean).slice(0, 32);
}

function repositoryDocumentSummary(kind: LabPackDocumentKind, builtIn: boolean): string {
  const source = builtIn ? "built-in repository" : "portable repository";
  return `Validated ${source} ${humanizeKind(kind, "document")} with exact identity and content hash.`;
}

function defaultRepositoryTitle(kind: LabPackDocumentKind, id: string): string {
  if (kind === "labscript") return "Mission Control LabScript";
  if (kind === "universe-studio") return "Universe Studio document";
  if (kind === "evidence-report") return "Mission evidence report";
  return humanizeKind(kind, id);
}

function humanizeKind(kind: string, fallback: string): string {
  const label = kind.replaceAll("-", " ");
  return `${label.charAt(0).toUpperCase()}${label.slice(1)} ${fallback}`.slice(0, 240);
}

function boundedTitle(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0 ? value.slice(0, 240) : fallback.slice(0, 240);
}

function readTimestamp(value: unknown): string | null {
  return isIsoTimestamp(value) ? value : null;
}

function openLibraryDocument(
  set: (partial: Partial<MissionControlOsState> | ((state: MissionControlOsState) => Partial<MissionControlOsState>)) => void,
  get: () => MissionControlOsState,
  documentKey: string
): boolean {
  const state = get();
  const entry = state.libraryIndex.entries.find((candidate) => candidate.documentKey === documentKey);
  if (!entry) return false;
  if (entry.availability !== "active") {
    set({ libraryStatus: `${entry.title} is recoverable but cannot open until it is restored.` });
    return false;
  }
  const mapped = workspaceForLibraryKind(entry.documentKind);
  const section = sectionForWorkspace(mapped.workspaceType);
  if (section === null || mapped.documentKind === null) {
    set({
      libraryStatus: `${entry.title} is indexed for discovery, but ${entry.documentKind} workspaces are not mounted in the Mission Control OS shell.`
    });
    return false;
  }
  const result = openWorkspaceTab(state.workspaceLayout, {
    id: `tab:${entry.documentKey}`,
    workspaceType: mapped.workspaceType,
    title: entry.title,
    document: mapped.documentKind ? { kind: mapped.documentKind, id: entry.documentId, repositoryId: entry.repositoryId } : null
  }, now());
  if (!result.ok) return false;
  const organization = recordLibraryRecent(state.libraryOrganization, documentKey, now());
  const rebuilt = rebuildLibraryState(state, organization);
  set({
    ...rebuilt,
    workspaceLayout: result.value,
    selectedSection: section,
    renderedReport: null,
    libraryStatus: mapped.documentKind === "repository"
      ? `Opened '${entry.title}' in the bounded read-only repository inspector.`
      : `Opened '${entry.title}' in its supported isolated workspace.`,
    quickOpen: { ...state.quickOpen, open: false }
  });
  return true;
}

function executeCommandAt(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  index: number
): boolean {
  const state = get();
  if (!Number.isSafeInteger(index) || index < 0 || index >= state.commandResults.length) return false;
  const result = state.commandResults[index];
  if (!result.availability.enabled) return false;
  if (result.definition.id === "shell.quick-open") {
    set({
      commandPalette: { ...state.commandPalette, open: false, highlightedIndex: index },
      quickOpen: { open: true, query: "", highlightedIndex: 0 },
      quickOpenResults: searchQuickOpen(state.workspaceLayout, state.libraryIndex, "")
    });
    return true;
  }
  const section = parseSectionCommand(result.definition.id);
  if (!section) return false;
  set({
    selectedSection: section,
    commandPalette: { ...state.commandPalette, open: false, highlightedIndex: index }
  });
  return true;
}

function activateQuickOpen(
  set: (partial: Partial<MissionControlOsState> | ((state: MissionControlOsState) => Partial<MissionControlOsState>)) => void,
  get: () => MissionControlOsState,
  index: number
): boolean {
  const state = get();
  if (!Number.isSafeInteger(index) || index < 0 || index >= state.quickOpenResults.length) return false;
  const result = state.quickOpenResults[index];
  if (!result) return false;
  if (result.kind === "library-document") return openLibraryDocument(set, get, result.documentKey);
  const currentTab = state.workspaceLayout.tabs.find((candidate) => candidate.id === result.tabId);
  const section = currentTab ? sectionForWorkspace(currentTab.workspaceType) : null;
  if (!currentTab || section === null) {
    set({ libraryStatus: "That quick-open result has no mounted isolated workspace." });
    return false;
  }
  const switched = switchWorkspaceTab(state.workspaceLayout, result.tabId, now());
  if (!switched.ok) return false;
  set({
    workspaceLayout: switched.value,
    selectedSection: section,
    renderedReport: null,
    quickOpen: { ...state.quickOpen, open: false, highlightedIndex: index },
    libraryStatus: `Opened '${currentTab.title}' in its supported isolated workspace.`
  });
  return true;
}

function rebuildLibraryState(
  state: Pick<MissionControlOsState,
    "libraryIndex" | "libraryQuery" | "libraryIncludeArchived" | "packInventoryDocuments" |
    "recoverablePackDocuments" | "scriptAuthority" | "scriptAuthorityRevision">,
  libraryOrganization: LibraryOrganizationDocument
): Pick<MissionControlOsData, "libraryOrganization" | "libraryIndex" | "libraryResults"> {
  const libraryIndex = rebuildLibraryIndex(authoritativeLibraryDescriptors(
    state.packInventoryDocuments,
    state.recoverablePackDocuments,
    state.scriptAuthority,
    state.scriptAuthorityRevision,
  ), libraryOrganization, {
    id: LIBRARY_INDEX_ID,
    generation: state.libraryIndex.generation + 1,
    builtAt: now()
  }).index;
  return {
    libraryOrganization,
    libraryIndex,
    libraryResults: searchLibraryIndex(
      libraryIndex,
      state.libraryQuery,
      state.libraryIncludeArchived ? {} : { archived: false },
      "relevance",
      128,
    )
  };
}

function clearMissionControlRecoveryState(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string,
): boolean {
  const previous = get();
  try {
    const layout = validateWorkspaceLayout({
      ...previous.workspaceLayout,
      revision: previous.workspaceLayout.revision + 1,
      tabs: previous.workspaceLayout.tabs.map((tab) => ({ ...tab, recoveryState: "none", lastError: null })),
      closedTabs: [],
      updatedAt: now(),
    });
    if (!layout.ok) throw new Error(layout.error);
    const candidate = {
      recoverablePackDocuments: [] as readonly LabPackTargetDocument[],
      workspaceLayout: layout.value,
    };
    set({
      ...candidate,
      ...rebuildLibraryState({ ...previous, ...candidate }, previous.libraryOrganization),
      libraryStatus: "Recoverable repository records and closed-workspace recovery history were cleared; active user documents remain unchanged.",
    });
    if (!persistShellState(set, get, storage, profileId)) {
      set({
        recoverablePackDocuments: previous.recoverablePackDocuments,
        workspaceLayout: previous.workspaceLayout,
        libraryOrganization: previous.libraryOrganization,
        libraryIndex: previous.libraryIndex,
        libraryResults: previous.libraryResults,
        libraryStatus: "Recovery-state reset was rolled back because durable profile persistence failed.",
      });
      return false;
    }
    return true;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Recovery-state reset failed." });
    return false;
  }
}

function mutateLibraryOrganization(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  documentKey: string,
  patch: Partial<Pick<LibraryOrganizationDocument["items"][number], "tags" | "collectionIds" | "archived">>,
): boolean {
  const state = get();
  if (!state.libraryIndex.entries.some((entry) => entry.documentKey === documentKey)) return false;
  try {
    const organization = updateLibraryOrganizationItem(state.libraryOrganization, documentKey, patch, now());
    const entry = state.libraryIndex.entries.find((candidate) => candidate.documentKey === documentKey)!;
    set({
      ...rebuildLibraryState(state, organization),
      workspaceLayout: markAuthoritativeWorkspaceMutation(state.workspaceLayout, [entry.documentId]),
      libraryStatus: "Library organization metadata updated.",
    });
    return true;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Library organization update failed." });
    return false;
  }
}

function addToCoreCollection(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  documentKey: string,
): boolean {
  const state = get();
  if (!state.libraryIndex.entries.some((entry) => entry.documentKey === documentKey)) return false;
  try {
    const timestamp = now();
    const organization = upsertLibraryCollection(state.libraryOrganization, {
      id: "collection:mission-core",
      label: "Mission core",
      description: "Pinned working set for the current qualified mission journey.",
      createdAt: state.libraryOrganization.collections.find((item) => item.id === "collection:mission-core")?.createdAt ?? timestamp,
      updatedAt: timestamp,
    });
    const existing = organization.items.find((item) => item.documentKey === documentKey);
    const collectionIds = [...new Set([...(existing?.collectionIds ?? []), "collection:mission-core"])];
    const updated = updateLibraryOrganizationItem(organization, documentKey, { collectionIds }, timestamp);
    const entry = state.libraryIndex.entries.find((candidate) => candidate.documentKey === documentKey)!;
    set({
      ...rebuildLibraryState(state, updated),
      workspaceLayout: markAuthoritativeWorkspaceMutation(state.workspaceLayout, [entry.documentId]),
      libraryStatus: "Document added to the Mission core collection.",
    });
    return true;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Library collection update failed." });
    return false;
  }
}

function duplicateRepositoryDocument(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  documentKey: string,
  duplicateId: string,
): boolean {
  const state = get();
  if (!isIdentifier(duplicateId)) {
    set({ libraryStatus: "Duplicate document id is invalid." });
    return false;
  }
  const source = state.packInventoryDocuments.find((document) => `${document.kind}:${document.id}` === documentKey);
  if (!source || source.mutability !== "mutable" || source.builtIn) {
    set({ libraryStatus: "Only a mutable non-built-in repository document can be deep-duplicated." });
    return false;
  }
  if ([...state.packInventoryDocuments, ...state.recoverablePackDocuments]
    .some((document) => document.kind === source.kind && document.id === duplicateId)) {
    set({ libraryStatus: `Repository identity '${source.kind}:${duplicateId}' already exists.` });
    return false;
  }
  const adapter = new LabPackAdapterRegistry(coreLabPackAdapters).get(source.kind);
  if (!adapter?.cloneWithId) {
    set({ libraryStatus: `Repository adapter '${source.kind}' does not support deep-independent duplication.` });
    return false;
  }
  try {
    const parsed = adapter.validate(source.document);
    if (!parsed.ok) throw new Error(parsed.error);
    const cloned = adapter.cloneWithId(parsed.value, duplicateId);
    const duplicate = targetDocumentFromAdapter(source.kind, cloned, false);
    return commitRepositoryCandidate(set, get, [...state.packInventoryDocuments, duplicate], state.recoverablePackDocuments,
      `Deep-independent duplicate '${source.kind}:${duplicateId}' committed durably.`);
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Repository duplication failed." });
    return false;
  }
}

function deleteRepositoryDocument(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  documentKey: string,
): boolean {
  const state = get();
  const source = state.packInventoryDocuments.find((document) => `${document.kind}:${document.id}` === documentKey);
  if (!source || source.builtIn) {
    set({ libraryStatus: "Built-in or non-repository documents cannot be deleted." });
    return false;
  }
  const tabs = state.workspaceLayout.tabs.filter((tab) => tab.document?.id === source.id);
  if (tabs.length > 0) {
    set({ libraryStatus: `Close the ${tabs.length} open workspace tab(s) for '${source.id}' before deleting it.` });
    return false;
  }
  return commitRepositoryCandidate(
    set,
    get,
    state.packInventoryDocuments.filter((document) => document !== source),
    [...state.recoverablePackDocuments, source],
    `Document '${documentKey}' moved to recoverable deletion storage.`,
  );
}

function restoreRepositoryDocument(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  documentKey: string,
): boolean {
  const state = get();
  const source = state.recoverablePackDocuments.find((document) => `${document.kind}:${document.id}` === documentKey);
  if (!source) {
    set({ libraryStatus: "Only a recoverable repository document can be restored." });
    return false;
  }
  return commitRepositoryCandidate(
    set,
    get,
    [...state.packInventoryDocuments, source],
    state.recoverablePackDocuments.filter((document) => document !== source),
    `Document '${documentKey}' restored to the active repository.`,
  );
}

function commitRepositoryCandidate(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  activeDocuments: readonly LabPackTargetDocument[],
  recoverableDocuments: readonly LabPackTargetDocument[],
  success: string,
  storage?: MissionControlPersistenceStorage,
  profileId?: string,
): boolean {
  try {
    const previous = get();
    const effectiveStorage = storage ?? previous.activePersistenceStorage ?? browserStorage();
    const effectiveProfileId = profileId ?? previous.activeProfileId;
    new MemoryLabPackImportTarget(activeDocuments);
    new MemoryLabPackImportTarget(recoverableDocuments);
    for (const document of [...activeDocuments, ...recoverableDocuments]) {
      const validation = validateRepositoryDocument(document);
      if (!validation.ok) throw new Error(validation.error);
    }
    const candidate = {
      packTarget: new MemoryLabPackImportTarget(activeDocuments),
      packInventoryDocuments: clonePlain(activeDocuments),
      recoverablePackDocuments: clonePlain(recoverableDocuments),
    };
    const rebuilt = rebuildLibraryState({ ...previous, ...candidate }, previous.libraryOrganization);
    set({
      ...candidate,
      ...rebuilt,
      workspaceLayout: markAuthoritativeWorkspaceMutation(previous.workspaceLayout),
      importedPackDocuments: activeDocuments.filter((document) => !document.builtIn).length,
      stagedPack: null,
      packStatus: "Repository inventory changed; stage any pending Lab Pack again.",
    });
    if (!persistShellState(set, get, effectiveStorage, effectiveProfileId)) {
      set({
        packTarget: previous.packTarget,
        packInventoryDocuments: previous.packInventoryDocuments,
        recoverablePackDocuments: previous.recoverablePackDocuments,
        libraryOrganization: previous.libraryOrganization,
        libraryIndex: previous.libraryIndex,
        libraryResults: previous.libraryResults,
        workspaceLayout: previous.workspaceLayout,
        importedPackDocuments: previous.importedPackDocuments,
        stagedPack: previous.stagedPack,
        packStatus: previous.packStatus,
        libraryStatus: "Repository mutation was rolled back because durable profile persistence failed.",
      });
      return false;
    }
    set({ libraryStatus: success });
    return true;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Repository mutation failed." });
    return false;
  }
}

function upsertActiveRepositoryDocument(
  state: MissionControlOsState,
  target: LabPackTargetDocument,
): Pick<MissionControlOsData,
  "packTarget" | "packInventoryDocuments" | "libraryIndex" | "libraryOrganization" | "libraryResults" | "importedPackDocuments"> {
  const documents = [
    ...state.packInventoryDocuments.filter((document) => !(document.kind === target.kind && document.id === target.id)),
    target,
  ];
  const packTarget = new MemoryLabPackImportTarget(documents);
  const rebuilt = rebuildLibraryState({ ...state, packInventoryDocuments: documents }, state.libraryOrganization);
  return {
    packTarget,
    packInventoryDocuments: documents,
    importedPackDocuments: documents.filter((document) => !document.builtIn).length,
    ...rebuilt,
  };
}

function exportWholeLibrary(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  profileId: string,
): string | null {
  try {
    const state = get();
    const backup = createPortableLibraryBackup({
      id: `library-backup:${state.libraryIndex.generation}`,
      profileId,
      createdAt: now(),
      sourceGeneration: state.libraryIndex.generation,
      organization: state.libraryOrganization,
      activeDocuments: state.packInventoryDocuments,
      recoverableDocuments: state.recoverablePackDocuments,
      validateDocument: validateRepositoryDocument,
    });
    const text = serializePortableLibraryBackup(backup);
    set({
      libraryBackupText: text,
      libraryRestoreText: text,
      stagedLibraryRestore: null,
      stagedPack: null,
      packStatus: "Whole-library restore changed repository authority; pending Lab Pack staging was cleared.",
      libraryStatus: `Whole-library backup prepared for profile '${profileId}' with ${backup.activeDocuments.length} active and ${backup.recoverableDocuments.length} recoverable document(s).`,
    });
    return text;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Whole-library backup failed." });
    return null;
  }
}

function stageWholeLibrary(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  profileId: string,
): boolean {
  const state = get();
  try {
    const stagedLibraryRestore = stagePortableLibraryRestore({
      id: `library-restore:${state.libraryIndex.generation}`,
      text: state.libraryRestoreText,
      profileId,
      expectedGeneration: state.libraryIndex.generation,
      validateDocument: validateRepositoryDocument,
    });
    set({
      stagedLibraryRestore,
      libraryStatus: `Whole-library restore staged for profile '${profileId}'; no repository data changed.`,
    });
    return true;
  } catch (error) {
    set({ stagedLibraryRestore: null, libraryStatus: error instanceof Error ? error.message : "Whole-library restore staging failed." });
    return false;
  }
}

function commitWholeLibrary(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string,
): boolean {
  const state = get();
  const staged = state.stagedLibraryRestore;
  if (!staged) return false;
  const validated = validateStagedPortableLibraryRestore(staged, validateRepositoryDocument);
  if (!validated.ok || validated.value.profileId !== profileId || validated.value.expectedGeneration !== state.libraryIndex.generation) {
    set({ libraryStatus: validated.ok ? "Library changed after restore staging; restage before commit." : validated.error });
    return false;
  }
  const backup = validated.value.backup;
  const descriptors = authoritativeLibraryDescriptors(
    backup.activeDocuments,
    backup.recoverableDocuments,
    state.scriptAuthority,
    state.scriptAuthorityRevision,
  );
  const referenceError = validateAuthoritativeWorkspaceReferences(state.workspaceLayout, descriptors);
  if (referenceError) {
    set({ libraryStatus: `Atomic restore refused: ${referenceError}` });
    return false;
  }
  const previous = state;
  try {
    const scriptTarget = backup.activeDocuments.find((document) =>
      document.kind === "labscript" && document.id === "mission-control-script-editor");
    const parsedScript = scriptTarget ? new LabPackAdapterRegistry(coreLabPackAdapters).get("labscript")?.validate(scriptTarget.document) : null;
    if (!parsedScript?.ok) throw new Error(parsedScript?.error ?? "Whole-library backup is missing the mounted LabScript editor document.");
    const restoredScriptEditor = clonePlain(parsedScript.value) as LabScriptEditorDocument;
    const index = rebuildLibraryIndex(descriptors, backup.organization, {
      id: LIBRARY_INDEX_ID,
      generation: state.libraryIndex.generation + 1,
      builtAt: now(),
    }).index;
    const next = {
      packTarget: new MemoryLabPackImportTarget(backup.activeDocuments),
      packInventoryDocuments: clonePlain(backup.activeDocuments),
      recoverablePackDocuments: clonePlain(backup.recoverableDocuments),
      importedPackDocuments: backup.activeDocuments.filter((document) => !document.builtIn).length,
      libraryOrganization: backup.organization,
      libraryIndex: index,
      libraryResults: searchLibraryIndex(index, "", { archived: false }, "relevance", 128),
      libraryQuery: "",
      libraryIncludeArchived: false,
      stagedLibraryRestore: null,
      scriptEditor: restoredScriptEditor,
      scriptDiagnostics: restoredScriptEditor.diagnostics,
      scriptDryRun: null,
      workspaceLayout: markAuthoritativeWorkspaceMutation(
        state.workspaceLayout,
        [restoredScriptEditor.id],
      ),
    };
    set(next);
    if (!persistShellState(set, get, storage, profileId)) {
      set({
        packTarget: previous.packTarget,
        packInventoryDocuments: previous.packInventoryDocuments,
        recoverablePackDocuments: previous.recoverablePackDocuments,
        importedPackDocuments: previous.importedPackDocuments,
        libraryOrganization: previous.libraryOrganization,
        libraryIndex: previous.libraryIndex,
        libraryResults: previous.libraryResults,
        libraryQuery: previous.libraryQuery,
        libraryIncludeArchived: previous.libraryIncludeArchived,
        stagedLibraryRestore: previous.stagedLibraryRestore,
        stagedPack: previous.stagedPack,
        packStatus: previous.packStatus,
        scriptEditor: previous.scriptEditor,
        scriptDiagnostics: previous.scriptDiagnostics,
        scriptDryRun: previous.scriptDryRun,
        workspaceLayout: previous.workspaceLayout,
        libraryStatus: "Whole-library restore was rolled back because durable profile persistence failed.",
      });
      return false;
    }
    set({ libraryStatus: `Whole-library restore committed atomically and durably for profile '${profileId}'.` });
    return true;
  } catch (error) {
    set({ libraryStatus: error instanceof Error ? error.message : "Whole-library restore failed." });
    return false;
  }
}

function searchCommands(layout: WorkspaceLayoutDocument, query: string): readonly CommandSearchResult[] {
  return shellCommandRegistry.search(query, {
    layoutId: layout.id,
    activeTab: layout.tabs.find((tab) => tab.id === layout.activeTabId) ?? null,
    formFieldFocused: false,
    trigger: "palette",
    capabilities: []
  });
}

function parseSectionCommand(commandId: string): MissionControlOsSection | null {
  const section = commandId.replace("shell.section.", "");
  return isSection(section) ? section : null;
}

function analyzeCurrentScript(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState
): boolean {
  const source = get().scriptEditor.current.source;
  const parsed = parseLabScript(source);
  if (!parsed.ok) {
    set({ scriptDiagnostics: parsed.diagnostics, scriptDryRun: null });
    return false;
  }
  const context = scriptContext(get().scriptAuthority);
  const analysis = analyzeLabScript(parsed.document, context);
  if (!analysis.ok) {
    set({ scriptDiagnostics: analysis.diagnostics, scriptDryRun: null });
    return false;
  }
  try {
    const compiled = dryRunLabScript(parsed.document, context, createDeclarativeLabScriptAdapters());
    set({
      scriptDiagnostics: analysis.diagnostics,
      scriptDryRun: {
        compiledHash: compiled.compiledHash,
        operationCount: compiled.operations.length,
        resources: compiled.resources
      },
      stagedPack: null,
      packStatus: "LabScript run evidence changed repository content; stage any pending Lab Pack again.",
    });
    return true;
  } catch (error) {
    set({ scriptDiagnostics: [syntheticDiagnostic(error)], scriptDryRun: null });
    return false;
  }
}

async function executeCurrentScript(
  set: (partial: Partial<MissionControlOsState> | ((state: MissionControlOsState) => Partial<MissionControlOsState>)) => void,
  get: () => MissionControlOsState
): Promise<LabScriptExecutionEvidence | null> {
  const state = get();
  const generation = ++scriptTransactionGeneration;
  const repository = state.guidedEvidenceRepository;
  const profileId = state.activeProfileId;
  const persistenceStorage = state.activePersistenceStorage;
  const editor = state.scriptEditor;
  const source = editor.current.source;
  const packTarget = state.packTarget;
  const libraryGeneration = state.libraryIndex.generation;
  const parsed = parseLabScript(state.scriptEditor.current.source);
  if (!parsed.ok) {
    set({ scriptDiagnostics: parsed.diagnostics, scriptDryRun: null });
    return null;
  }
  let compiled;
  try {
    compiled = compileLabScript(parsed.document, scriptContext(state.scriptAuthority), createDeclarativeLabScriptAdapters());
  } catch (error) {
    set({ scriptDiagnostics: [syntheticDiagnostic(error)], scriptDryRun: null });
    return null;
  }
  const expectedRevision = state.scriptAuthorityRevision;
  const authoritative = state.scriptAuthority;
  const expectedAuthorityHash = authoritative.authorityHash;
  let commitApplied = false;
  let expectedPostAuthority = authoritative;
  let expectedPostRevision = expectedRevision;
  let expectedPostLibraryGeneration = libraryGeneration;
  const transaction: LabScriptTransactionAdapter<LabScriptMissionAuthority> = {
    apply: applyLabScriptMissionOperation,
    validate(candidate) {
      const validation = validateLabScriptMissionAuthority(candidate);
      return validation.ok ? { ok: true as const } : { ok: false as const, error: validation.error };
    },
    async commitAtomically(input) {
      await Promise.resolve();
      const current = get();
      if (!scriptTransactionContextMatches(current, {
        generation,
        repository,
        profileId,
        persistenceStorage,
        editor,
        source,
        packTarget,
        libraryGeneration,
        authority: authoritative,
        authorityRevision: input.expectedRevision,
        authorityHash: expectedAuthorityHash,
      })) {
        return { ok: false as const, error: "Qualified mission authority revision or hash changed before atomic commit." };
      }
      const validation = validateLabScriptMissionAuthority(input.candidate);
      if (!validation.ok || hashCanonical(validation.value) !== input.candidateHash) {
        return { ok: false as const, error: validation.ok
          ? "Qualified mission authority candidate hash changed before atomic commit."
          : validation.error };
      }
      const revision = input.expectedRevision + 1;
      const rebuilt = rebuildLibraryState(
        { ...current, scriptAuthority: validation.value, scriptAuthorityRevision: revision },
        current.libraryOrganization,
      );
      set((latest) => {
        if (!scriptTransactionContextMatches(latest, {
          generation,
          repository,
          profileId,
          persistenceStorage,
          editor,
          source,
          packTarget,
          libraryGeneration,
          authority: authoritative,
          authorityRevision: input.expectedRevision,
          authorityHash: expectedAuthorityHash,
        })) return {};
        commitApplied = true;
        expectedPostAuthority = validation.value;
        expectedPostRevision = revision;
        expectedPostLibraryGeneration = rebuilt.libraryIndex.generation;
        return {
          scriptAuthority: validation.value,
          scriptAuthorityRevision: revision,
          scriptNumericalExecution: null,
          scriptNumericalExecutionStatus: "Qualified transaction committed. Numerical execution is available as a separate bounded action.",
          ...rebuilt,
        };
      });
      if (!commitApplied) {
        return { ok: false as const, error: "Qualified mission transaction detached before atomic commit." };
      }
      return { ok: true as const, revision, committedHash: input.candidateHash };
    }
  };
  const startedAt = now();
  const evidence = await executeLabScriptTransaction(compiled, authoritative, expectedRevision, transaction);
  const completedAt = now();
  let mounted = false;
  set((current) => {
    if (!scriptTransactionContextMatches(current, {
      generation,
      repository,
      profileId,
      persistenceStorage,
      editor,
      source,
      packTarget,
      libraryGeneration: expectedPostLibraryGeneration,
      authority: expectedPostAuthority,
      authorityRevision: expectedPostRevision,
      authorityHash: expectedPostAuthority.authorityHash,
    })) return {};
    const scriptEditor = appendLabScriptRunHistory(current.scriptEditor, {
      id: `run-${current.scriptEditor.runHistory.length + 1}-${evidence.evidenceHash.slice(-8)}`,
      startedAt,
      completedAt,
      evidence
    });
    mounted = true;
    return {
      ...upsertActiveRepositoryDocument(current, targetDocumentFromAdapter("labscript", scriptEditor, true)),
      workspaceLayout: markAuthoritativeWorkspaceMutation(current.workspaceLayout, [scriptEditor.id]),
      lastScriptEvidence: evidence,
      scriptEditor,
      scriptDiagnostics: [],
      scriptDryRun: {
        compiledHash: compiled.compiledHash,
        operationCount: compiled.operations.length,
        resources: compiled.resources
      }
    };
  });
  return mounted ? evidence : null;
}

interface ScriptTransactionContext {
  readonly generation: number;
  readonly repository: MissionArtifactRepository;
  readonly profileId: string;
  readonly persistenceStorage: MissionControlPersistenceStorage | undefined;
  readonly editor: LabScriptEditorDocument;
  readonly source: string;
  readonly packTarget: MemoryLabPackImportTarget;
  readonly libraryGeneration: number;
  readonly authority: LabScriptMissionAuthority;
  readonly authorityRevision: number;
  readonly authorityHash: string;
}

function scriptTransactionContextMatches(
  current: MissionControlOsState,
  context: ScriptTransactionContext,
): boolean {
  return scriptTransactionGeneration === context.generation &&
    missionEvidenceRepositoryContextMatches(
      current,
      context.repository,
      context.profileId,
      context.persistenceStorage,
    ) &&
    current.scriptEditor === context.editor &&
    current.scriptEditor.current.source === context.source &&
    current.packTarget === context.packTarget &&
    current.libraryIndex.generation === context.libraryGeneration &&
    current.scriptAuthority === context.authority &&
    current.scriptAuthorityRevision === context.authorityRevision &&
    current.scriptAuthority.authorityHash === context.authorityHash;
}

async function executeScriptMissionAuthority(
  set: (partial: Partial<MissionControlOsState> | ((state: MissionControlOsState) => Partial<MissionControlOsState>)) => void,
  get: () => MissionControlOsState,
): Promise<LabScriptNumericalExecutionEvidence | null> {
  const state = get();
  if (state.scriptNumericalExecutionBusy || activeScriptMissionExecution) {
    set({ scriptNumericalExecutionStatus: "A bounded LabScript mission execution is already active." });
    return null;
  }
  if (state.scriptAuthorityRevision === 0) {
    set({
      scriptNumericalExecutionStatus: "Numerical execution is unavailable until a successful atomic LabScript transaction creates a committed authority revision.",
    });
    return null;
  }
  const authority = validateLabScriptMissionAuthority(state.scriptAuthority);
  if (!authority.ok) {
    set({ scriptNumericalExecutionStatus: authority.error });
    return null;
  }
  const authorityRevision = state.scriptAuthorityRevision;
  const repository = state.guidedEvidenceRepository;
  const profileId = state.activeProfileId;
  const persistenceStorage = state.activePersistenceStorage;
  let runId: string;
  try {
    runId = createLabScriptExecutionRunId();
  } catch (error) {
    set({
      scriptNumericalExecutionStatus: error instanceof Error
        ? error.message
        : "A unique LabScript execution run identity could not be generated; numerical execution was not started.",
    });
    return null;
  }
  const generation = ++scriptMissionExecutionGeneration;
  const controller = new AbortController();
  activeScriptMissionExecution = { generation, runId, controller };
  set({
    scriptNumericalExecution: null,
    scriptNumericalExecutionBusy: true,
    scriptNumericalExecutionActiveRequests: 1,
    scriptNumericalExecutionStatus: "Executing the validated MissionExecutionInput through the deterministic mission executor…",
  });

  try {
    const result = await executeMission(
      createLabScriptRunMissionInput(authority.value, runId),
      { signal: controller.signal },
    );
    if (!currentScriptMissionExecution(generation)) return null;
    const current = get();
    if (current.scriptAuthorityRevision !== authorityRevision ||
        current.scriptAuthority.authorityHash !== authority.value.authorityHash ||
        current.guidedEvidenceRepository !== repository) {
      set({
        scriptNumericalExecutionStatus: "The authority revision, hash, or evidence repository changed during numerical execution; no result was persisted or relabeled current.",
      });
      return null;
    }

    let manualArtifacts: MissionArtifactDocument[] = [];
    let manualArtifactsReadError: string | null = null;
    try {
      manualArtifacts = await repository.list();
    } catch (error) {
      manualArtifactsReadError = error instanceof Error
        ? error.message
        : "Retained manual mission execution evidence could not be enumerated.";
    }
    if (!scriptMissionExecutionContextMatches(
      get,
      generation,
      authorityRevision,
      authority.value.authorityHash,
      repository,
      profileId,
      persistenceStorage,
    )) return null;
    const artifactId = labScriptExecutionArtifactId(authority.value, authorityRevision, runId);
    const existing = await repository.get(artifactId);
    if (!scriptMissionExecutionContextMatches(
      get,
      generation,
      authorityRevision,
      authority.value.authorityHash,
      repository,
      profileId,
      persistenceStorage,
    )) return null;
    const artifact = createLabScriptExecutionArtifact({
      authority: authority.value,
      authorityRevision,
      runId,
      result,
      existing,
      updatedAt: now(),
    });

    try {
      if (!scriptMissionExecutionContextMatches(
        get,
        generation,
        authorityRevision,
        authority.value.authorityHash,
        repository,
        profileId,
        persistenceStorage,
      )) return null;
      await repository.save(artifact, null);
      if (!scriptMissionExecutionContextMatches(
        get,
        generation,
        authorityRevision,
        authority.value.authorityHash,
        repository,
        profileId,
        persistenceStorage,
      )) return null;
      const reopened = await repository.get(artifact.id);
      if (!reopened || reopened.kind !== "execution-result" ||
          reopened.payloadHash !== result.resultHash ||
          (reopened.payload as { readonly replayHash?: unknown }).replayHash !== result.replayHash) {
        throw new Error("Persisted LabScript execution could not be re-read with the exact result and replay hashes.");
      }
      if (!scriptMissionExecutionContextMatches(
        get,
        generation,
        authorityRevision,
        authority.value.authorityHash,
        repository,
        profileId,
        persistenceStorage,
      )) return null;
      const evidence = createLabScriptNumericalExecutionEvidence({
        authority: authority.value,
        authorityRevision,
        artifact: reopened,
        manualArtifacts,
        manualArtifactsReadError,
        repositoryStorageKind: repository.storageKind,
        repositoryDurable: repository.durable,
        persistence: "persisted",
      });
      set({
        scriptNumericalExecution: evidence,
        scriptNumericalExecutionStatus: result.status === "completed"
          ? `Numerical mission execution completed and was re-read from ${repository.durable ? "durable" : "volatile"} ${repository.storageKind} storage.`
          : `Numerical mission execution ended with status '${result.status}' and its exact checkpoint-bearing result was re-read from ${repository.storageKind} storage.`,
      });
      return evidence;
    } catch (error) {
      if (!scriptMissionExecutionContextMatches(
        get,
        generation,
        authorityRevision,
        authority.value.authorityHash,
        repository,
        profileId,
        persistenceStorage,
      )) return null;
      const message = error instanceof Error ? error.message : "Mission execution artifact persistence failed.";
      const evidence = createLabScriptNumericalExecutionEvidence({
        authority: authority.value,
        authorityRevision,
        artifact,
        manualArtifacts,
        manualArtifactsReadError,
        repositoryStorageKind: repository.storageKind,
        repositoryDurable: repository.durable,
        persistence: "failed",
        persistenceError: message,
      });
      set({
        scriptNumericalExecution: evidence,
        scriptNumericalExecutionStatus: `Numerical result exists, but persistence failed: ${message} No durable/reopen success is claimed.`,
      });
      return evidence;
    }
  } catch (error) {
    if (scriptMissionExecutionContextMatches(
      get,
      generation,
      authorityRevision,
      authority.value.authorityHash,
      repository,
      profileId,
      persistenceStorage,
    )) {
      set({
        scriptNumericalExecution: null,
        scriptNumericalExecutionStatus: error instanceof Error ? error.message : "LabScript numerical mission execution failed.",
      });
    }
    return null;
  } finally {
    if (currentScriptMissionExecution(generation)) {
      const current = get();
      const authorityStillMatches = current.scriptAuthorityRevision === authorityRevision &&
        current.scriptAuthority.authorityHash === authority.value.authorityHash;
      const contextStillMatches = scriptMissionExecutionContextMatches(
        get,
        generation,
        authorityRevision,
        authority.value.authorityHash,
        repository,
        profileId,
        persistenceStorage,
      );
      activeScriptMissionExecution = null;
      set({
        scriptNumericalExecutionBusy: false,
        scriptNumericalExecutionActiveRequests: 0,
        ...(!contextStillMatches && authorityStillMatches
          ? {
              scriptNumericalExecution: null,
              scriptNumericalExecutionStatus: "The active profile, storage, or evidence repository changed; the prior numerical execution was detached and no result was mounted.",
            }
          : {}),
      });
    }
  }
}

function scriptMissionExecutionContextMatches(
  get: () => MissionControlOsState,
  generation: number,
  authorityRevision: number,
  authorityHash: string,
  repository: MissionArtifactRepository,
  profileId: string,
  persistenceStorage: MissionControlPersistenceStorage | undefined,
): boolean {
  if (!currentScriptMissionExecution(generation)) return false;
  const current = get();
  return current.scriptAuthorityRevision === authorityRevision &&
    current.scriptAuthority.authorityHash === authorityHash &&
    current.guidedEvidenceRepository === repository &&
    current.activeProfileId === profileId &&
    current.activePersistenceStorage === persistenceStorage;
}

function cancelScriptMissionExecution(
  set: (partial: Partial<MissionControlOsState>) => void,
): boolean {
  if (!activeScriptMissionExecution) return false;
  activeScriptMissionExecution.controller.abort();
  set({ scriptNumericalExecutionStatus: "Cancellation requested; the deterministic executor will retain only its exact cancelled result and checkpoint evidence." });
  return true;
}

async function reopenScriptMissionExecution(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
): Promise<boolean> {
  const state = get();
  const generation = ++scriptMissionReopenGeneration;
  const authority = validateLabScriptMissionAuthority(state.scriptAuthority);
  if (!authority.ok) {
    set({ scriptNumericalExecutionStatus: authority.error });
    return false;
  }
  const repository = state.guidedEvidenceRepository;
  const profileId = state.activeProfileId;
  const persistenceStorage = state.activePersistenceStorage;
  const authorityReference = state.scriptAuthority;
  const authorityRevision = state.scriptAuthorityRevision;
  const contextMatches = (): boolean => {
    const current = get();
    return scriptMissionReopenGeneration === generation &&
      missionEvidenceRepositoryContextMatches(current, repository, profileId, persistenceStorage) &&
      current.scriptAuthority === authorityReference &&
      current.scriptAuthorityRevision === authorityRevision &&
      current.scriptAuthority.authorityHash === authority.value.authorityHash;
  };
  try {
    const artifacts = await repository.list(authority.value.missionInput.missionPlanId);
    if (!contextMatches()) return false;
    const artifactPrefix = labScriptExecutionArtifactPrefix(authority.value, authorityRevision);
    const latest = artifacts
      .filter((artifact) => artifact.kind === "execution-result" && artifact.id.startsWith(artifactPrefix))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.id.localeCompare(left.id))[0];
    if (!latest) {
      if (!contextMatches()) return false;
      set({ scriptNumericalExecutionStatus: "No persisted numerical result exists for the current authority revision and hash." });
      return false;
    }
    const artifact = await repository.get(latest.id);
    if (!contextMatches()) return false;
    if (!artifact) throw new Error(`Persisted LabScript numerical result '${latest.id}' disappeared while reopening it.`);
    const evidence = createLabScriptNumericalExecutionEvidence({
      authority: authority.value,
      authorityRevision,
      artifact,
      manualArtifacts: artifacts,
      repositoryStorageKind: repository.storageKind,
      repositoryDurable: repository.durable,
      persistence: "persisted",
    });
    if (!contextMatches()) return false;
    set({
      scriptNumericalExecution: evidence,
      scriptNumericalExecutionStatus: `Reopened exact numerical execution result '${artifact.id}' from ${repository.durable ? "durable" : "volatile"} ${repository.storageKind} storage.`,
    });
    return true;
  } catch (error) {
    if (!contextMatches()) return false;
    set({
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: error instanceof Error ? error.message : "LabScript numerical execution could not be reopened.",
    });
    return false;
  }
}

function currentScriptMissionExecution(generation: number): boolean {
  return activeScriptMissionExecution?.generation === generation;
}

function createInitialScriptAuthority(): LabScriptMissionAuthority {
  const planned = planEarthTransferMission({
    initialRadiusKilometres: 7_000,
    targetRadiusKilometres: 42_164,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 3_000,
    specificImpulseSeconds: 450,
  }, "mission-execution:labscript-authority");
  return createLabScriptMissionAuthority({
    id: "labscript-authority:earth-hohmann",
    unitContext: EARTH_MISSION_UNIT_CONTEXT,
    missionInput: planned.executionInput,
  });
}

function scriptContext(authority: LabScriptMissionAuthority): LabScriptAnalysisContext {
  return {
    unitContexts: [{ id: EARTH_MISSION_UNIT_CONTEXT.id, hash: EARTH_TRANSFER_SCRIPT_UNIT_HASH }],
    bodyIds: [...new Set([
      ...authority.missionInput.initialSnapshot.bodies.map((body) => body.id),
      ...authority.declaredBodies.map((body) => body.id),
    ])],
    spacecraft: authority.spacecraft.map((craft) => ({ id: craft.id, bodyId: craft.bodyId })),
    maneuvers: authority.maneuvers.map((maneuver) => ({
      id: maneuver.id,
      spacecraftId: maneuver.spacecraftId,
      bodyId: maneuver.bodyId,
      executionPrepared: authority.maneuverPreparations.some((preparation) => preparation.maneuverId === maneuver.id),
    })),
    extensionIds: ["builtin.speed"],
  };
}

function syntheticDiagnostic(error: unknown): LabScriptDiagnostic {
  return {
    severity: "error",
    code: "LSUI01",
    message: error instanceof Error ? error.message : "LabScript analysis failed.",
    span: {
      start: { offset: 0, line: 1, column: 1 },
      end: { offset: 0, line: 1, column: 1 }
    }
  };
}

function builtInSpeedExtension(): ExtensionDocument {
  const unsigned: Omit<ExtensionDocument, "definitionHash"> = {
    schemaVersion: 1,
    id: "builtin.speed",
    kind: "measurement",
    version: "1.0.0",
    compatibility: { apiVersion: "mission-control.extension-api/1", minimumAppMajor: 3, maximumAppMajor: 3 },
    source: {
      kind: "built-in",
      publisher: "Physics Sandbox OS",
      title: "Qualified scalar speed",
      sourceVersion: "3.0.0",
      sourceUri: null
    },
    dependencies: [],
    inputs: [
      { id: "distance", label: "Distance", dimension: DIMENSIONS.length, unitId: "si.meter" },
      { id: "duration", label: "Duration", dimension: DIMENSIONS.time, unitId: "si.second" }
    ],
    output: { id: "speed", label: "Speed", dimension: DIMENSIONS.velocity, unitId: "si.meter-per-second" },
    expression: {
      kind: "binary",
      operator: "divide",
      left: { kind: "input", inputId: "distance" },
      right: { kind: "input", inputId: "duration" }
    },
    availability: {
      kind: "binary",
      operator: "greater-than",
      left: { kind: "input", inputId: "duration" },
      right: { kind: "constant", value: 0, dimension: DIMENSIONS.time, unitId: "si.second" }
    },
    assumptions: ["Distance and duration are expressed in one explicit unit context."],
    limitations: ["Duration must be positive; this expression does not infer a frame or trajectory." ]
  };
  return { ...unsigned, definitionHash: extensionDefinitionHash(unsigned) };
}

function createDefaultGuidedBook(): LabBookDocument {
  return createGuidedLabBook({
    guidedLabId: "guided:hohmann-transfer-v1",
    bookId: "book-guided-hohmann",
    unitContext: SI_UNIT_CONTEXT,
    evidenceReference: createGuidedHohmannEvidenceReference(),
    timestamp: INITIAL_TIME
  });
}

async function advanceBook(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState
): Promise<boolean> {
  const generation = ++guidedBookOperationGeneration;
  const state = get();
  const available = state.learnerProgress.stepStates.find((candidate) => candidate.status === "available");
  if (!available) return false;
  const repository = state.guidedEvidenceRepository;
  const profileId = state.activeProfileId;
  const persistenceStorage = state.activePersistenceStorage;
  let artifacts: MissionArtifactDocument[] = [];
  try {
    artifacts = await repository.list();
  } catch {
    artifacts = [];
  }
  const current = get();
  if (guidedBookOperationGeneration !== generation ||
      !missionEvidenceRepositoryContextMatches(current, repository, profileId, persistenceStorage) ||
      current.learnerProgress.revision !== state.learnerProgress.revision ||
      !current.learnerProgress.stepStates.some((candidate) => candidate.stepId === available.stepId && candidate.status === "available")) {
    return false;
  }
  const evaluation = evaluateLabBookStep(
    current.guidedBook,
    available.stepId,
    createGuidedHohmannEvidenceResolver(artifacts),
  );
  const next = applyLabBookStepEvaluation(
    current.guidedBook,
    current.learnerProgress,
    available.stepId,
    evaluation,
    current.learnerProgress.revision,
    now()
  );
  set({
    learnerProgress: next,
    workspaceLayout: markAuthoritativeWorkspaceMutation(current.workspaceLayout, [current.guidedBook.id]),
  });
  persistGuidedProgressState(set, get, persistenceStorage ?? browserStorage(), profileId);
  return evaluation.status === "satisfied" || evaluation.status === "acknowledgement-only";
}

function createGuidedPack(book: LabBookDocument): MissionControlPackExport {
  const exported = exportLabPack({
    id: "pack-guided-hohmann",
    title: "Guided Hohmann Transfer",
    packVersion: "1.0.0",
    createdAt: INITIAL_TIME,
    minimumApplicationVersion: "3.0.0",
    documents: [{ kind: "immutable-catalog", adapter: immutableCatalogLabPackAdapter, document: book }]
  });
  const shareEstimate = estimateLabPackShareFragment(exported.container);
  return {
    filename: exported.filename,
    text: exported.text,
    packHash: exported.container.manifest.packHash,
    integrityNotice: exported.container.manifest.integrity.disclaimer,
    shareEstimate,
    shareFragment: shareEstimate.allowed ? encodeLabPackShareFragment(exported.container) : null
  };
}

function createRepositoryPack(state: MissionControlOsState): MissionControlPackExport {
  if (state.packInventoryDocuments.length === 0) throw new Error("The repository has no portable documents to export.");
  const registry = new LabPackAdapterRegistry(coreLabPackAdapters);
  const documents = state.packInventoryDocuments.map((source) => {
    const adapter = registry.get(source.kind);
    if (!adapter) throw new Error(`Repository document '${source.kind}:${source.id}' has no portable adapter.`);
    const validation = validateRepositoryDocument(source);
    if (!validation.ok) throw new Error(validation.error);
    return {
      kind: source.kind,
      adapter: adapter as LabPackDocumentAdapter,
      document: clonePlain(source.document),
    };
  });
  const exported = exportLabPack({
    id: `pack-repository-${state.libraryIndex.generation}`,
    title: "Mission Control Repository",
    packVersion: "1.0.0",
    createdAt: now(),
    minimumApplicationVersion: "3.0.0",
    documents,
  });
  const shareEstimate = estimateLabPackShareFragment(exported.container);
  return {
    filename: exported.filename,
    text: exported.text,
    packHash: exported.container.manifest.packHash,
    integrityNotice: exported.container.manifest.integrity.disclaimer,
    shareEstimate,
    shareFragment: shareEstimate.allowed ? encodeLabPackShareFragment(exported.container) : null,
  };
}

async function stageCurrentPack(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  options: MissionControlLabPackStageOptions = {},
): Promise<boolean> {
  const state = get();
  if (!state.packImportText) return false;
  const generation = ++packImportOperationGeneration;
  const context: PackAsyncContext = {
    generation,
    repository: state.guidedEvidenceRepository,
    profileId: state.activeProfileId,
    persistenceStorage: state.activePersistenceStorage,
    packTarget: state.packTarget,
    importText: state.packImportText,
    libraryGeneration: state.libraryIndex.generation,
  };
  set({ stagedPack: null, packStatus: "Validating the Lab Pack against the current repository inventory." });
  try {
    const inventory = await state.packTarget.readInventory();
    if (!packAsyncContextMatches(get(), context)) return false;
    const stagedPack = await stageLabPackImport(
      state.packImportText,
      new LabPackAdapterRegistry(coreLabPackAdapters),
      state.packTarget,
      { applicationVersion: "3.0.0", ...options }
    );
    if (!packAsyncContextMatches(get(), context) ||
        (stagedPack.targetGeneration !== null && stagedPack.targetGeneration !== inventory.generation)) {
      return false;
    }
    set({
      stagedPack,
      packStatus: describeStagedPack(stagedPack),
    });
    return stagedPack.readyToCommit;
  } catch (error) {
    if (!packAsyncContextMatches(get(), context)) return false;
    set({ stagedPack: null, packStatus: error instanceof Error ? error.message : "Lab Pack staging failed." });
    return false;
  }
}

interface PackAsyncContext {
  readonly generation: number;
  readonly repository: MissionArtifactRepository;
  readonly profileId: string;
  readonly persistenceStorage: MissionControlPersistenceStorage | undefined;
  readonly packTarget: MemoryLabPackImportTarget;
  readonly importText: string;
  readonly libraryGeneration: number;
  readonly stagedPlanHash?: string;
}

function packAsyncContextMatches(
  current: MissionControlOsState,
  context: PackAsyncContext,
): boolean {
  return packImportOperationGeneration === context.generation &&
    missionEvidenceRepositoryContextMatches(
      current,
      context.repository,
      context.profileId,
      context.persistenceStorage,
    ) &&
    current.packTarget === context.packTarget &&
    current.packImportText === context.importText &&
    current.libraryIndex.generation === context.libraryGeneration &&
    (context.stagedPlanHash === undefined || current.stagedPack?.planHash === context.stagedPlanHash);
}

function describeStagedPack(stagedPack: StagedLabPackImport): string {
  if (stagedPack.readyToCommit) {
    return `Staged ${stagedPack.operations.length} atomic operation(s), ${stagedPack.skipped.length} explicit skip(s), and ${stagedPack.deduplicated.length} exact immutable deduplication(s); no authoritative data changed yet.`;
  }
  if (!stagedPack.compatibility.canStage) {
    return "Pack validation completed, but application or document compatibility prevents staging.";
  }
  if (stagedPack.cancelled) {
    return "Pack import was explicitly cancelled; no authoritative data changed.";
  }
  return `Pack validation completed; ${stagedPack.conflicts.length} conflict(s) require an explicit allowed resolution before commit.`;
}

async function commitCurrentPack(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState
): Promise<boolean> {
  const state = get();
  if (!state.stagedPack?.readyToCommit) return false;
  const generation = ++packImportOperationGeneration;
  const storage = state.activePersistenceStorage ?? browserStorage();
  const profileId = state.activeProfileId;
  const stagedPack = state.stagedPack;
  const context: PackAsyncContext = {
    generation,
    repository: state.guidedEvidenceRepository,
    profileId,
    persistenceStorage: state.activePersistenceStorage,
    packTarget: state.packTarget,
    importText: state.packImportText,
    libraryGeneration: state.libraryIndex.generation,
    stagedPlanHash: stagedPack.planHash,
  };
  try {
    const sourceInventory = await state.packTarget.readInventory();
    if (!packAsyncContextMatches(get(), context)) return false;
    if (sourceInventory.generation !== stagedPack.targetGeneration) {
      throw new Error(
        `Lab Pack target generation changed from ${stagedPack.targetGeneration} to ${sourceInventory.generation}.`,
      );
    }
    const isolatedTarget = isolatedLabPackImportTarget(sourceInventory);
    await commitStagedLabPackImport(stagedPack, isolatedTarget, {
      sourceText: state.packImportText,
      registry: new LabPackAdapterRegistry(coreLabPackAdapters),
      applicationVersion: "3.0.0"
    });
    if (!packAsyncContextMatches(get(), context)) return false;
    set({
      packStatus: "Lab Pack commit validated in an isolated transaction; confirming the active profile before mounting it.",
    });
    await Promise.resolve();
    if (!packAsyncContextMatches(get(), context)) return false;
    const inventory = await isolatedTarget.readInventory();
    if (!packAsyncContextMatches(get(), context)) return false;
    const previous = state.packInventoryDocuments;
    const nextDocuments = clonePlain(inventory.documents);
    const nextTarget = new MemoryLabPackImportTarget(nextDocuments);
    const current = get();
    if (!packAsyncContextMatches(current, context)) return false;
    const rebuilt = rebuildLibraryState(
      { ...current, packInventoryDocuments: nextDocuments },
      current.libraryOrganization,
    );
    set({
      ...rebuilt,
      workspaceLayout: markAuthoritativeWorkspaceMutation(
        current.workspaceLayout,
        nextDocuments.map((document) => document.id),
      ),
      packTarget: nextTarget,
      importedPackDocuments: nextDocuments.filter((document) => !document.builtIn).length,
      packInventoryDocuments: nextDocuments,
      stagedPack: null,
    });
    const applied = get();
    if (!missionEvidenceRepositoryContextMatches(
      applied,
      context.repository,
      context.profileId,
      context.persistenceStorage,
    ) || applied.packTarget !== nextTarget || applied.libraryIndex.generation !== rebuilt.libraryIndex.generation) {
      return false;
    }
    if (!persistShellState(set, get, storage, profileId)) {
      const afterFailure = get();
      if (!missionEvidenceRepositoryContextMatches(
        afterFailure,
        context.repository,
        context.profileId,
        context.persistenceStorage,
      ) || afterFailure.activeProfileId !== profileId || afterFailure.packTarget !== nextTarget) {
        return false;
      }
      const rollbackTarget = new MemoryLabPackImportTarget(previous);
      const rollback = rebuildLibraryState(
        { ...afterFailure, packInventoryDocuments: previous },
        state.libraryOrganization,
      );
      set({
        ...rollback,
        packTarget: rollbackTarget,
        packInventoryDocuments: previous,
        importedPackDocuments: previous.filter((document) => !document.builtIn).length,
        workspaceLayout: state.workspaceLayout,
        stagedPack: null,
        packStatus: "Atomic import was rolled back because durable profile persistence failed.",
      });
      return false;
    }
    const persisted = get();
    if (persisted.activeProfileId !== profileId ||
        persisted.activePersistenceStorage !== storage ||
        persisted.guidedEvidenceRepository !== context.repository ||
        persisted.packTarget !== nextTarget) {
      return false;
    }
    set({ packStatus: `Atomic import committed durably for profile '${profileId}' at target generation ${inventory.generation}.` });
    return true;
  } catch (error) {
    if (!packAsyncContextMatches(get(), context)) return false;
    set({ packStatus: error instanceof Error ? error.message : "Atomic Lab Pack commit failed." });
    return false;
  }
}

function isolatedLabPackImportTarget(
  source: Awaited<ReturnType<MemoryLabPackImportTarget["readInventory"]>>,
): LabPackImportTarget {
  const target = new MemoryLabPackImportTarget(source.documents);
  return {
    async readInventory() {
      const inventory = await target.readInventory();
      return {
        generation: source.generation + inventory.generation,
        documents: inventory.documents,
      };
    },
    async commitAtomic(request) {
      const inventory = await target.readInventory();
      const expectedGeneration = source.generation + inventory.generation;
      if (request.expectedGeneration !== expectedGeneration) {
        throw new Error(
          `Atomic import target generation changed from ${request.expectedGeneration} to ${expectedGeneration}.`,
        );
      }
      if (request.operations.length > 0 && source.generation === Number.MAX_SAFE_INTEGER) {
        throw new Error("Atomic import target generation is exhausted.");
      }
      await target.commitAtomic({
        ...request,
        expectedGeneration: inventory.generation,
      });
    },
  };
}

async function buildLatestEvidenceReport(
  set: (partial: Partial<MissionControlOsState> | ((state: MissionControlOsState) => Partial<MissionControlOsState>)) => void,
  get: () => MissionControlOsState,
): Promise<EvidenceReportDocument | null> {
  const state = get();
  const generation = ++reportOperationGeneration;
  const repository = state.guidedEvidenceRepository;
  const profileId = state.activeProfileId;
  const persistenceStorage = state.activePersistenceStorage;
  try {
    const artifacts = await repository.list();
    if (!reportOperationContextMatches(get(), generation, repository, profileId, persistenceStorage)) return null;
    const bundle = selectLatestCompletedMissionEvidence(artifacts);
    if (bundle) {
      const sources = [
        { source: bundle.execution, adapter: createMissionExecutionEvidenceAdapter(bundle.execution, EARTH_MISSION_UNIT_CONTEXT) },
        { source: bundle.plan, adapter: createMissionPlanEvidenceAdapter(bundle.plan, EARTH_MISSION_UNIT_CONTEXT) },
        ...bundle.uncertainty
          ? [{ source: bundle.uncertainty, adapter: createMissionStudyEvidenceAdapter(bundle.uncertainty, EARTH_MISSION_UNIT_CONTEXT) }]
          : [],
        ...bundle.optimization
          ? [{ source: bundle.optimization, adapter: createMissionStudyEvidenceAdapter(bundle.optimization, EARTH_MISSION_UNIT_CONTEXT) }]
          : [],
      ];
      const execution = bundle.execution;
      const report = buildEvidenceReport({
        id: `report:${execution.payloadHash}`,
        title: "Mission Control composite mission evidence",
        createdAt: execution.payload.completedAt!,
        unitContext: EARTH_MISSION_UNIT_CONTEXT,
        methods: [
          "The report composes strictly validated retained mission-plan and mission-execution artifacts.",
          "Compatible retained uncertainty and optimization results are included only when mission definition, plan identity, and unit authority match.",
          "Source identity, version, payload hash, timeline maneuvers, comparisons, events, study rows, and locators remain explicit.",
        ],
        assumptions: ["The Earth transfer workflow uses its persisted kilometre-kilogram-second unit authority."],
        limitations: [
          "Educational scientific evidence only; not operational navigation or engineering certification.",
          ...bundle.uncertainty ? [] : ["No compatible retained uncertainty result was available for this exact mission definition."],
          ...bundle.optimization ? [] : ["No compatible retained optimization result was available for this exact mission definition."],
        ],
      }, sources);
      let mounted = false;
      set((current) => {
        if (!reportOperationContextMatches(current, generation, repository, profileId, persistenceStorage)) return {};
        mounted = true;
        return {
          ...upsertActiveRepositoryDocument(current, targetDocumentFromAdapter("evidence-report", report, false)),
          workspaceLayout: markAuthoritativeWorkspaceMutation(current.workspaceLayout, [report.id]),
          report,
          renderedReport: null,
          stagedPack: null,
          packStatus: "Report evidence changed repository content; stage any pending Lab Pack again.",
          reportStatus: `Report built from newest compatible completed execution artifact '${execution.id}' (${execution.payloadHash}).`,
        };
      });
      return mounted ? report : null;
    }
    const current = get();
    if (!reportOperationContextMatches(current, generation, repository, profileId, persistenceStorage)) return null;
    const report = createLabScriptAuthorityEvidenceReport(current);
    let mounted = false;
    set((latest) => {
      if (!reportOperationContextMatches(latest, generation, repository, profileId, persistenceStorage)) return {};
      mounted = true;
      return {
        ...upsertActiveRepositoryDocument(latest, targetDocumentFromAdapter("evidence-report", report, false)),
        workspaceLayout: markAuthoritativeWorkspaceMutation(latest.workspaceLayout, [report.id]),
        report,
        renderedReport: null,
        stagedPack: null,
        packStatus: "Report evidence changed repository content; stage any pending Lab Pack again.",
        reportStatus: "No compatible strictly validated completed mission execution was available; this report contains qualified atomic LabScript mission-preparation evidence and makes no numerical execution claim.",
      };
    });
    return mounted ? report : null;
  } catch (error) {
    let published = false;
    set((current) => {
      if (!reportOperationContextMatches(current, generation, repository, profileId, persistenceStorage)) return {};
      published = true;
      return {
        reportStatus: error instanceof Error ? error.message : "Retained mission evidence could not be adapted into a report.",
      };
    });
    if (!published) return null;
    return null;
  }
}

function reportOperationContextMatches(
  state: MissionControlOsState,
  generation: number,
  repository: MissionArtifactRepository,
  profileId: string,
  persistenceStorage: MissionControlPersistenceStorage | undefined,
): boolean {
  return reportOperationGeneration === generation &&
    missionEvidenceRepositoryContextMatches(state, repository, profileId, persistenceStorage);
}

function missionEvidenceRepositoryContextMatches(
  state: MissionControlOsState,
  repository: MissionArtifactRepository,
  profileId: string,
  persistenceStorage: MissionControlPersistenceStorage | undefined,
): boolean {
  return state.guidedEvidenceRepository === repository &&
    state.activeProfileId === profileId &&
    state.activePersistenceStorage === persistenceStorage;
}

function selectLatestCompletedMissionEvidence(
  candidates: readonly MissionArtifactDocument[],
): MissionEvidenceBundle | null {
  if (candidates.length > MAX_REPORT_MISSION_ARTIFACTS) {
    throw new Error(`Retained mission evidence exceeds the bounded ${MAX_REPORT_MISSION_ARTIFACTS}-artifact report scan.`);
  }
  const artifacts: MissionArtifactDocument[] = [];
  for (const candidate of candidates) {
    const validation = validateMissionArtifactDocument(candidate);
    if (validation.ok) artifacts.push(validation.value);
  }
  const plansById = new Map<string, MissionArtifactDocument[]>();
  for (const artifact of artifacts) {
    if (artifact.kind !== "mission-plan") continue;
    const plans = plansById.get(artifact.missionPlanId) ?? [];
    plans.push(artifact);
    plansById.set(artifact.missionPlanId, plans);
  }
  const compatible: Array<{ readonly execution: MissionExecutionArtifact; readonly plan: MissionArtifactDocument }> = [];
  for (const artifact of artifacts) {
    if (artifact.kind !== "execution-result") continue;
    const executionArtifact = artifact as MissionExecutionArtifact;
    if (executionArtifact.payload.status !== "completed") continue;
    const plans = plansById.get(artifact.missionPlanId) ?? [];
    const plan = plans.find((candidate) =>
      missionExecutionMatchesRetainedPlan(executionArtifact.payload, candidate.payload as MissionPlanDocument));
    if (plan) compatible.push({ execution: executionArtifact, plan });
  }
  compatible.sort((left, right) =>
    right.execution.payload.completedAt!.localeCompare(left.execution.payload.completedAt!) ||
    right.execution.updatedAt.localeCompare(left.execution.updatedAt) ||
    left.execution.id.localeCompare(right.execution.id));
  const selected = compatible[0];
  if (!selected) return null;
  const matchingStudy = (kind: "uncertainty-result" | "optimization-result") => artifacts
    .filter((artifact) => artifact.kind === kind)
    .filter((artifact) => {
      const study = artifact.payload as {
        readonly missionPlanId: string;
        readonly missionDefinitionHash: string;
        readonly unitSystemHash: string;
      };
      return study.missionPlanId === selected.execution.payload.missionPlanId &&
        study.missionDefinitionHash === selected.execution.payload.missionDefinitionHash &&
        study.unitSystemHash === selected.execution.payload.unitSystemHash;
    })
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id))[0] ?? null;
  return {
    execution: selected.execution,
    plan: selected.plan,
    uncertainty: matchingStudy("uncertainty-result"),
    optimization: matchingStudy("optimization-result"),
  };
}

interface MissionEvidenceBundle {
  readonly execution: MissionExecutionArtifact;
  readonly plan: MissionArtifactDocument;
  readonly uncertainty: MissionArtifactDocument | null;
  readonly optimization: MissionArtifactDocument | null;
}

type MissionExecutionArtifact = Omit<MissionArtifactDocument, "kind" | "payload"> & {
  readonly kind: "execution-result";
  readonly payload: MissionExecutionResult;
};

function missionExecutionMatchesRetainedPlan(
  execution: MissionExecutionResult,
  document: MissionPlanDocument,
): boolean {
  if (execution.status !== "completed" || execution.completedAt === null ||
      execution.missionPlanId !== document.id || execution.unitSystemHash !== document.unitContextHash ||
      execution.unitSystemHash !== EARTH_TRANSFER_SCRIPT_UNIT_HASH) {
    return false;
  }
  const spacecraft = document.spacecraft.find((candidate) => candidate.bodyId === "spacecraft");
  const engine = spacecraft
    ? document.engines.find((candidate) => candidate.id === spacecraft.engineId)
    : undefined;
  const earth = document.baseline.definition.bodies.find((candidate) => candidate.id === "earth");
  const vehicle = document.baseline.definition.bodies.find((candidate) => candidate.id === "spacecraft");
  const targetRadius = uniquePredictedValue(
    execution,
    "arrival-radius",
    "si.kilometer",
    ["earth", "spacecraft"],
  );
  if (!spacecraft || !engine || !earth || !vehicle || targetRadius === null ||
      document.baseline.definition.bodies.length !== 2 || document.maneuvers.length !== 2 ||
      document.maneuvers.some((maneuver) => maneuver.kind !== "impulse")) {
    return false;
  }
  const initialRadius = Math.hypot(
    vehicle.position.x - earth.position.x,
    vehicle.position.y - earth.position.y,
  );
  let sourcePlan;
  try {
    sourcePlan = planEarthTransferMission({
      initialRadiusKilometres: initialRadius,
      targetRadiusKilometres: targetRadius,
      wetMassKilograms: spacecraft.wetMass.value,
      dryAndPayloadMassKilograms: spacecraft.dryMass.value + spacecraft.payloadMass.value,
      specificImpulseSeconds: engine.specificImpulse.value,
    }, execution.id, execution.missionPlanId);
  } catch {
    return false;
  }
  if (hashCanonical(sourcePlan.executionInput.initialDefinition) !==
      hashCanonical(document.baseline.definition) ||
      hashCanonical(sourcePlan.executionInput.initialSnapshot) !==
      hashCanonical(document.baseline.snapshot) ||
      sourcePlan.executionInput.initialLogicalStep !== document.baseline.logicalStep) {
    return false;
  }
  let expectedPlan = sourcePlan;
  if (execution.compilerVersion === "mission-control.timeline-editor/1") {
    const timeline = createEarthManeuverTimeline(sourcePlan);
    const qualification = qualifyEarthManeuverTimeline(sourcePlan, {
      schemaVersion: EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION,
      id: timeline.id,
      sourceMissionPlanId: timeline.sourceMissionPlanId,
      sourceMissionDefinitionHash: timeline.sourceMissionDefinitionHash,
      revision: 0,
      nodes: document.maneuvers.map((maneuver, sequence) => ({
        id: maneuver.id,
        role: sequence === 0 ? "departure" as const : "arrival" as const,
        label: maneuver.label,
        sequence,
        simulationTimeSeconds: maneuver.simulationTime,
        tangentialDeltaVKilometresPerSecond: maneuver.kind === "impulse"
          ? maneuver.deltaVelocity.y
          : 0,
      })),
    }, execution.id, execution.missionPlanId);
    if (!qualification.ok) return false;
    expectedPlan = qualification.value;
  } else if (execution.compilerVersion !== "mission-control.ui-schedule/1") {
    return false;
  }
  const expectedTimeline = createEarthManeuverTimeline(expectedPlan);
  if (document.source.experimentId !== expectedPlan.executionInput.initialDefinition.id ||
      document.source.experimentHash !== hashCanonical({
        definition: expectedPlan.executionInput.initialDefinition,
        snapshot: expectedPlan.executionInput.initialSnapshot,
      }) || document.source.timelineHash !== hashCanonical(expectedTimeline)) {
    return false;
  }
  return validateMissionExecutionResult(execution, expectedPlan.executionInput).ok;
}

function uniquePredictedValue(
  execution: MissionExecutionResult,
  metric: string,
  unitId: string,
  bodyIds: readonly string[],
): number | null {
  const matches = execution.evidence.filter((entry) =>
    entry.metric === metric && entry.unitId === unitId && entry.bodyIds.length === bodyIds.length &&
    entry.bodyIds.every((id, index) => id === bodyIds[index]) &&
    entry.predictedValue !== null && Number.isFinite(entry.predictedValue));
  return matches.length === 1 ? matches[0].predictedValue : null;
}

function createLabScriptAuthorityEvidenceReport(state: MissionControlOsState): EvidenceReportDocument {
  const source = {
    missionPlanId: state.scriptAuthority.missionPlanId,
    missionDefinitionHash: state.scriptAuthority.missionDefinitionHash,
    sourceHash: state.scriptAuthority.sourceHash,
    authorityHash: state.scriptAuthority.authorityHash,
    baselineCheckpointHash: state.scriptAuthority.baselineCheckpoint.hash,
    revision: state.scriptAuthorityRevision,
    commandCount: state.scriptAuthority.commandCount,
    checkpointCount: state.scriptAuthority.checkpointCount,
    reportCount: state.scriptAuthority.reportCount,
    bodyCount: state.scriptAuthority.bodyCount,
    hash: hashCanonical({
      missionPlanId: state.scriptAuthority.missionPlanId,
      missionDefinitionHash: state.scriptAuthority.missionDefinitionHash,
      sourceHash: state.scriptAuthority.sourceHash,
      authorityHash: state.scriptAuthority.authorityHash,
      baselineCheckpointHash: state.scriptAuthority.baselineCheckpoint.hash,
      revision: state.scriptAuthorityRevision,
      commandCount: state.scriptAuthority.commandCount,
      checkpointCount: state.scriptAuthority.checkpointCount,
      reportCount: state.scriptAuthority.reportCount,
      bodyCount: state.scriptAuthority.bodyCount,
    })
  };
  return buildEvidenceReport({
    id: "report-mission-control-shell",
    title: "Mission Control traceable LabScript authority evidence",
    createdAt: now(),
    unitContext: SI_UNIT_CONTEXT,
    methods: ["Read the validated atomic LabScript mission authority and its retained command, checkpoint, and report evidence without claiming a numerical run."],
    assumptions: ["The referenced source hash identifies the exact qualified mission-preparation authority."],
    limitations: ["Prepared LabScript run commands are not executed trajectory evidence. Educational evidence only; no operational navigation, safety, or certification claim is made."]
  }, [{
    source,
    adapter: {
      reference: {
        id: "source-labscript-mission-authority",
        kind: "mission-plan",
        documentId: source.missionPlanId,
        hash: source.hash,
        version: "mission-control.labscript-mission-authority/1"
      },
      authority: {
        validate: (candidate: unknown) => {
          if (!isRecord(candidate) || !hasExactKeys(candidate, [
            "missionPlanId", "missionDefinitionHash", "sourceHash", "authorityHash", "baselineCheckpointHash",
            "revision", "commandCount", "checkpointCount", "reportCount", "bodyCount", "hash",
          ]) || !isIdentifier(candidate.missionPlanId) || !isIdentifier(candidate.missionDefinitionHash) ||
            !isIdentifier(candidate.sourceHash) || !isIdentifier(candidate.authorityHash) ||
            !isIdentifier(candidate.baselineCheckpointHash) ||
            !Number.isSafeInteger(candidate.revision) || (candidate.revision as number) < 0 ||
            !isNonNegativeSafeInteger(candidate.commandCount) || !isNonNegativeSafeInteger(candidate.checkpointCount) ||
            !isNonNegativeSafeInteger(candidate.reportCount) || !isNonNegativeSafeInteger(candidate.bodyCount) ||
            typeof candidate.hash !== "string" || candidate.hash !== hashCanonical({
              missionPlanId: candidate.missionPlanId,
              missionDefinitionHash: candidate.missionDefinitionHash,
              sourceHash: candidate.sourceHash,
              authorityHash: candidate.authorityHash,
              baselineCheckpointHash: candidate.baselineCheckpointHash,
              revision: candidate.revision,
              commandCount: candidate.commandCount,
              checkpointCount: candidate.checkpointCount,
              reportCount: candidate.reportCount,
              bodyCount: candidate.bodyCount,
            })) {
            return { ok: false as const, error: "Mission Control LabScript mission authority is malformed or its hash is stale." };
          }
          return { ok: true as const, value: candidate as unknown as typeof source };
        },
        documentId: (value) => value.missionPlanId,
        version: () => "mission-control.labscript-mission-authority/1",
        hash: (value) => value.hash
      },
      extract: (value) => [{
        id: "labscript-authority-revision",
        category: "execution" as const,
        label: "Atomic mission authority revision",
        value: {
          kind: "quantity" as const,
          quantity: unitQualifiedScalar(value.revision, "dimensionless", "unit.dimensionless.one")
        },
        reliability: "exact-discrete-state" as const,
        sourceReferenceIds: ["source-labscript-mission-authority"],
        locator: {
          simulationTime: unitQualifiedScalar(state.scriptAuthority.baselineCheckpoint.snapshot.time, "time", "si.second"),
          coreStep: state.scriptAuthority.baselineCheckpoint.snapshot.step,
          executionId: state.scriptAuthority.missionInput.executionId,
          eventId: null,
          maneuverId: null,
          bodyIds: state.scriptAuthority.missionInput.initialSnapshot.bodies.map((body) => body.id)
        },
        assumptions: [],
        limitations: ["This is a preparation-authority revision, not a physical trajectory measurement."]
      }, {
        id: "labscript-command-count",
        category: "state" as const,
        label: "Retained qualified mission commands",
        value: {
          kind: "quantity" as const,
          quantity: unitQualifiedScalar(value.commandCount, "dimensionless", "unit.dimensionless.one")
        },
        reliability: "exact-discrete-state" as const,
        sourceReferenceIds: ["source-labscript-mission-authority"],
        locator: {
          simulationTime: null,
          coreStep: null,
          executionId: state.scriptAuthority.missionInput.executionId,
          eventId: null,
          maneuverId: null,
          bodyIds: []
        },
        assumptions: [],
        limitations: ["Prepared run commands are retained declarative authority, not proof that the mission solver executed them."]
      }]
    }
  }]);
}

function persistShellState(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string
): boolean {
  if (!storage) {
    set({ persistenceStatus: "Browser storage is unavailable; shell state remains volatile." });
    return false;
  }
  let saveGuards: readonly WorkspaceOperationGuard[] = [];
  try {
    const state = get();
    saveGuards = captureDirtyWorkspaceGuards(state.workspaceLayout);
    const persistedWorkspaceLayout = applyWorkspacePersistenceResult(
      state.workspaceLayout,
      saveGuards,
      { ok: true },
    );
    const value: MissionControlOsPersistedState = {
      schemaVersion: MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
      profileId,
      selectedSection: state.selectedSection,
      workspaceLayout: persistedWorkspaceLayout,
      libraryOrganization: state.libraryOrganization,
      learnerProgress: state.learnerProgress,
      scriptSource: state.scriptEditor.current.source,
      scriptRunHistory: clonePlain(state.scriptEditor.runHistory),
      scriptAuthority: clonePlain(state.scriptAuthority),
      scriptAuthorityRevision: state.scriptAuthorityRevision,
      lastScriptEvidence: state.lastScriptEvidence ? clonePlain(state.lastScriptEvidence) : null,
      packInventoryDocuments: clonePlain(state.packInventoryDocuments),
      recoverablePackDocuments: clonePlain(state.recoverablePackDocuments),
      savedAt: now()
    };
    const text = JSON.stringify(value);
    if (new TextEncoder().encode(text).byteLength > MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES) {
      throw new Error("Mission Control shell persistence exceeds its byte bound.");
    }
    const parsed = validatePersistedState(value, get().guidedBook, profileId);
    if (!parsed.ok) throw new Error(parsed.error);
    const guidedEvidenceRepository = state.activeProfileId === profileId
      ? state.guidedEvidenceRepository
      : state.guidedEvidenceRepository.forProfile(profileId);
    if (guidedEvidenceRepository.profileId !== profileId) {
      throw new Error("Mission evidence repository did not bind the requested profile authority.");
    }
    storage.setItem(missionControlOsStorageKey(profileId), text);
    reportOperationGeneration += 1;
    const current = get();
    const profileAuthorityChanged = current.activeProfileId !== profileId;
    const detachedActiveExecution = profileAuthorityChanged && activeScriptMissionExecution !== null;
    if (profileAuthorityChanged) {
      activeScriptMissionExecution?.controller.abort();
      activeScriptMissionExecution = null;
      scriptTransactionGeneration += 1;
      scriptMissionReopenGeneration += 1;
      packImportOperationGeneration += 1;
      guidedBookOperationGeneration += 1;
      scriptMissionExecutionGeneration += 1;
    }
    set({
      activeProfileId: profileId,
      activePersistenceStorage: storage,
      guidedEvidenceRepository,
      workspaceLayout: applyWorkspacePersistenceResult(current.workspaceLayout, saveGuards, { ok: true }),
      persistenceStatus: `Shell layout and learner progress saved for profile '${profileId}'.`,
      ...(profileAuthorityChanged
        ? {
            scriptNumericalExecution: null,
            scriptNumericalExecutionStatus: detachedActiveExecution
              ? `The active profile changed; the prior numerical execution was detached and no result was mounted for profile '${profileId}'.`
              : `No numerical result is mounted for profile '${profileId}'; execute or explicitly reopen evidence from this profile.`,
            scriptNumericalExecutionBusy: false,
            scriptNumericalExecutionActiveRequests: 0,
            report: null,
            renderedReport: null,
            reportStatus: `No report has been built from retained evidence for profile '${profileId}'.`,
            stagedPack: null,
            packStatus: `The active profile changed to '${profileId}'; restage any Lab Pack before committing it.`,
          }
        : {}),
    });
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Mission Control shell persistence failed.";
    const current = get();
    set({
      workspaceLayout: applyWorkspacePersistenceResult(current.workspaceLayout, saveGuards, { ok: false, error: message }),
      persistenceStatus: message,
    });
    return false;
  }
}

function persistGuidedProgressState(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string,
): boolean {
  if (!storage) {
    set({ persistenceStatus: "Browser storage is unavailable; learner progress remains volatile." });
    return false;
  }
  try {
    const state = get();
    if (state.activeProfileId !== profileId || state.guidedEvidenceRepository.profileId !== profileId) {
      throw new Error("Learner progress persistence refused a stale profile authority.");
    }
    const progress = validateLearnerProgress(state.learnerProgress, state.guidedBook);
    if (!progress.ok) throw new Error(progress.error);
    const value: MissionControlOsPersistedState = {
      schemaVersion: MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
      profileId,
      selectedSection: state.selectedSection,
      workspaceLayout: state.workspaceLayout,
      libraryOrganization: state.libraryOrganization,
      learnerProgress: progress.value,
      scriptSource: state.scriptEditor.current.source,
      scriptRunHistory: clonePlain(state.scriptEditor.runHistory),
      scriptAuthority: clonePlain(state.scriptAuthority),
      scriptAuthorityRevision: state.scriptAuthorityRevision,
      lastScriptEvidence: state.lastScriptEvidence ? clonePlain(state.lastScriptEvidence) : null,
      packInventoryDocuments: clonePlain(state.packInventoryDocuments),
      recoverablePackDocuments: clonePlain(state.recoverablePackDocuments),
      savedAt: now(),
    };
    const text = JSON.stringify(value);
    if (new TextEncoder().encode(text).byteLength > MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES) {
      throw new Error("Mission Control shell persistence exceeds its byte bound.");
    }
    const parsed = validatePersistedState(value, state.guidedBook, profileId);
    if (!parsed.ok) throw new Error(parsed.error);
    storage.setItem(missionControlOsStorageKey(profileId), text);
    const current = get();
    if (current.activeProfileId !== profileId || current.learnerProgress.revision !== progress.value.revision) {
      throw new Error("Learner progress persistence refused a stale publication.");
    }
    set({
      activePersistenceStorage: storage,
      persistenceStatus: `Learner progress revision ${progress.value.revision} saved for profile '${profileId}' without clearing unrelated dirty work.`,
    });
    return true;
  } catch (error) {
    set({
      persistenceStatus: error instanceof Error
        ? `${error.message} Learner progress remains available only in this session.`
        : "Learner progress persistence failed; progress remains available only in this session.",
    });
    return false;
  }
}

function restoreGuidedProgressState(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string,
): boolean {
  if (!storage) return false;
  try {
    const current = get();
    if (current.activeProfileId !== profileId || current.guidedEvidenceRepository.profileId !== profileId) return false;
    const text = storage.getItem(missionControlOsStorageKey(profileId));
    if (!text) return false;
    if (new TextEncoder().encode(text).byteLength > MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES) {
      throw new Error("Saved Mission Control shell state exceeds its byte bound.");
    }
    const parsed = validatePersistedState(JSON.parse(text) as unknown, current.guidedBook, profileId);
    if (!parsed.ok) throw new Error(parsed.error);
    const latest = get();
    if (latest.activeProfileId !== profileId || latest.guidedEvidenceRepository.profileId !== profileId) return false;
    set({
      activePersistenceStorage: storage,
      learnerProgress: parsed.value.learnerProgress,
      persistenceStatus: `Reopened exact learner progress revision ${parsed.value.learnerProgress.revision} for profile '${profileId}'.`,
    });
    return true;
  } catch (error) {
    set({
      persistenceStatus: error instanceof Error
        ? `${error.message} Existing in-session learner progress was preserved.`
        : "Saved learner progress is invalid; existing in-session learner progress was preserved.",
    });
    return false;
  }
}

function restoreShellState(
  set: (partial: Partial<MissionControlOsState>) => void,
  get: () => MissionControlOsState,
  storage: MissionControlPersistenceStorage | undefined,
  profileId: string
): boolean {
  if (!storage) {
    set({ persistenceStatus: "Browser storage is unavailable; no shell state was restored." });
    return false;
  }
  try {
    const text = storage.getItem(missionControlOsStorageKey(profileId));
    if (!text) {
      set({ persistenceStatus: `No saved shell state exists for profile '${profileId}'.` });
      return false;
    }
    if (new TextEncoder().encode(text).byteLength > MAX_MISSION_CONTROL_OS_PERSISTENCE_BYTES) {
      throw new Error("Saved Mission Control shell state exceeds its byte bound.");
    }
    const parsedJson = JSON.parse(text) as unknown;
    const parsed = validatePersistedState(parsedJson, get().guidedBook, profileId);
    if (!parsed.ok) throw new Error(parsed.error);
    const restoredEditor = restoreLabScriptEditor(parsed.value.scriptSource, parsed.value.scriptRunHistory);
    const restoredScriptTarget = targetDocumentFromAdapter("labscript", restoredEditor, true);
    const restoredPackDocuments = clonePlain([
      ...parsed.value.packInventoryDocuments.filter((document) =>
        !(document.kind === "labscript" && document.id === restoredScriptTarget.id)),
      restoredScriptTarget,
    ]);
    const index = rebuildLibraryIndex(authoritativeLibraryDescriptors(
      restoredPackDocuments,
      parsed.value.recoverablePackDocuments,
      parsed.value.scriptAuthority,
      parsed.value.scriptAuthorityRevision,
    ), parsed.value.libraryOrganization, {
      id: LIBRARY_INDEX_ID,
      generation: get().libraryIndex.generation + 1,
      builtAt: now()
    }).index;
    activeScriptMissionExecution?.controller.abort();
    activeScriptMissionExecution = null;
    scriptTransactionGeneration += 1;
    scriptMissionReopenGeneration += 1;
    packImportOperationGeneration += 1;
    reportOperationGeneration += 1;
    guidedBookOperationGeneration += 1;
    scriptMissionExecutionGeneration += 1;
    const currentRepository = get().guidedEvidenceRepository;
    const guidedEvidenceRepository = currentRepository.profileId === profileId
      ? currentRepository
      : currentRepository.forProfile(profileId);
    if (guidedEvidenceRepository.profileId !== profileId) {
      throw new Error("Mission evidence repository did not bind the restored profile authority.");
    }
    set({
      activeProfileId: profileId,
      activePersistenceStorage: storage,
      guidedEvidenceRepository,
      selectedSection: parsed.value.selectedSection,
      workspaceLayout: parsed.value.workspaceLayout,
      libraryOrganization: parsed.value.libraryOrganization,
      libraryIndex: index,
      libraryQuery: "",
      libraryResults: searchLibraryIndex(index, "", { archived: false }, "relevance", 128),
      libraryStatus: "Validated library organization and supported workspace references were restored.",
      libraryIncludeArchived: false,
      libraryBackupText: "",
      libraryRestoreText: "",
      stagedLibraryRestore: null,
      learnerProgress: parsed.value.learnerProgress,
      scriptEditor: restoredEditor,
      scriptDiagnostics: restoredEditor.diagnostics,
      scriptDryRun: null,
      scriptAuthority: clonePlain(parsed.value.scriptAuthority),
      scriptAuthorityRevision: parsed.value.scriptAuthorityRevision,
      lastScriptEvidence: parsed.value.lastScriptEvidence ? clonePlain(parsed.value.lastScriptEvidence) : null,
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: "Shell authority restored. Reopen any numerical LabScript result explicitly from the mission artifact repository.",
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
      report: null,
      renderedReport: null,
      reportStatus: `No report has been built from retained evidence for restored profile '${profileId}'.`,
      packTarget: new MemoryLabPackImportTarget(restoredPackDocuments),
      packInventoryDocuments: restoredPackDocuments,
      recoverablePackDocuments: clonePlain(parsed.value.recoverablePackDocuments),
      importedPackDocuments: restoredPackDocuments.filter((document) => !document.builtIn).length,
      stagedPack: null,
      packStatus: restoredPackDocuments.length > 0
        ? `Restored ${restoredPackDocuments.length} committed Lab Pack document(s) from validated shell persistence.`
        : "No committed Lab Pack documents were present in the restored shell.",
      commandPalette: { open: false, query: "", highlightedIndex: 0 },
      commandResults: searchCommands(parsed.value.workspaceLayout, ""),
      quickOpen: { open: false, query: "", highlightedIndex: 0 },
      quickOpenResults: searchQuickOpen(parsed.value.workspaceLayout, index, ""),
      persistenceStatus: `Validated shell state restored atomically for profile '${profileId}'.`
    });
    return true;
  } catch (error) {
    set({ persistenceStatus: error instanceof Error ? error.message : "Saved Mission Control shell state is invalid." });
    return false;
  }
}

function validatePersistedState(
  value: unknown,
  book: LabBookDocument,
  expectedProfileId: string
): { readonly ok: true; readonly value: MissionControlOsPersistedState } | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "profileId", "selectedSection", "workspaceLayout", "libraryOrganization", "learnerProgress",
    "scriptSource", "scriptRunHistory", "scriptAuthority", "scriptAuthorityRevision", "lastScriptEvidence",
    "packInventoryDocuments", "recoverablePackDocuments", "savedAt"
  ]) || value.schemaVersion !== MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION || value.profileId !== expectedProfileId ||
    !isIdentifier(value.profileId) || !isSection(value.selectedSection) || !isIsoTimestamp(value.savedAt)) {
    return { ok: false, error: "Mission Control persisted shell identity, schema, section, or exact keys are invalid." };
  }
  const layout = validateWorkspaceLayout(value.workspaceLayout);
  if (!layout.ok) return layout;
  const organization = validateLibraryOrganization(value.libraryOrganization);
  if (!organization.ok) return organization;
  const progress = validateLearnerProgress(value.learnerProgress, book);
  if (!progress.ok) return progress;
  const script = validatePersistedScriptState(value);
  if (!script.ok) return script;
  const packInventory = validatePersistedPackInventory(value.packInventoryDocuments);
  if (!packInventory.ok) return packInventory;
  const recoverablePackInventory = validatePersistedPackInventory(value.recoverablePackDocuments);
  if (!recoverablePackInventory.ok) return recoverablePackInventory;
  if (recoverablePackInventory.value.some((document) => document.builtIn) ||
      recoverablePackInventory.value.some((document) => packInventory.value.some((active) =>
        active.kind === document.kind && active.id === document.id))) {
    return { ok: false, error: "Persisted active and recoverable Lab Pack inventories are not identity-isolated." };
  }
  const builtInError = validateRequiredBuiltInRepositoryDocuments(
    packInventory.value,
    restoreLabScriptEditor(script.value.source, script.value.history),
    book,
  );
  if (builtInError) return { ok: false, error: builtInError };
  const referenceError = validateAuthoritativeWorkspaceReferences(layout.value, authoritativeLibraryDescriptors(
    packInventory.value,
    recoverablePackInventory.value,
    script.value.authority,
    script.value.authorityRevision,
  ));
  if (referenceError) return { ok: false, error: referenceError };
  return {
    ok: true,
    value: {
      schemaVersion: MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
      profileId: value.profileId,
      selectedSection: value.selectedSection,
      workspaceLayout: layout.value,
      libraryOrganization: organization.value,
      learnerProgress: progress.value,
      scriptSource: script.value.source,
      scriptRunHistory: script.value.history,
      scriptAuthority: script.value.authority,
      scriptAuthorityRevision: script.value.authorityRevision,
      lastScriptEvidence: script.value.lastEvidence,
      packInventoryDocuments: packInventory.value,
      recoverablePackDocuments: recoverablePackInventory.value,
      savedAt: value.savedAt
    }
  };
}

function validatePersistedScriptState(value: Record<string, unknown>):
  | { readonly ok: true; readonly value: {
      readonly source: string;
      readonly history: readonly LabScriptRunHistoryEntry[];
      readonly authority: LabScriptMissionAuthority;
      readonly authorityRevision: number;
      readonly lastEvidence: LabScriptExecutionEvidence | null;
    } }
  | { readonly ok: false; readonly error: string } {
  if (typeof value.scriptSource !== "string" || !Array.isArray(value.scriptRunHistory) || value.scriptRunHistory.length > 100 ||
      !isNonNegativeSafeInteger(value.scriptAuthorityRevision)) {
    return { ok: false, error: "Persisted LabScript source, authority, revision, or history bounds are invalid." };
  }
  const authority = validateLabScriptMissionAuthority(value.scriptAuthority);
  if (!authority.ok) return authority;
  const history: LabScriptRunHistoryEntry[] = [];
  for (const candidate of value.scriptRunHistory) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["id", "startedAt", "completedAt", "evidence"]) ||
        !isIdentifier(candidate.id) || !isIsoTimestamp(candidate.startedAt) || !isIsoTimestamp(candidate.completedAt) ||
        Date.parse(candidate.completedAt) < Date.parse(candidate.startedAt)) {
      return { ok: false, error: "Persisted LabScript run history contains an invalid entry." };
    }
    const evidence = validateLabScriptEvidence(candidate.evidence);
    if (!evidence) return { ok: false, error: "Persisted LabScript run evidence is malformed or hash-inconsistent." };
    history.push({ id: candidate.id, startedAt: candidate.startedAt, completedAt: candidate.completedAt, evidence });
  }
  if (new Set(history.map((entry) => entry.id)).size !== history.length) {
    return { ok: false, error: "Persisted LabScript run history contains duplicate ids." };
  }
  const lastEvidence = value.lastScriptEvidence === null ? null : validateLabScriptEvidence(value.lastScriptEvidence);
  if (value.lastScriptEvidence !== null && !lastEvidence) {
    return { ok: false, error: "Persisted latest LabScript evidence is malformed or hash-inconsistent." };
  }
  try {
    restoreLabScriptEditor(value.scriptSource, history);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Persisted LabScript editor state is invalid." };
  }
  return {
    ok: true,
    value: {
      source: value.scriptSource,
      history: clonePlain(history),
      authority: clonePlain(authority.value),
      authorityRevision: value.scriptAuthorityRevision,
      lastEvidence: lastEvidence ? clonePlain(lastEvidence) : null
    }
  };
}

function validateLabScriptEvidence(value: unknown): LabScriptExecutionEvidence | null {
  if (!isRecord(value) || !hasExactKeys(value, [
    "version", "compiledHash", "status", "operationsApplied", "candidateHash", "committedHash",
    "resultingRevision", "error", "evidenceHash"
  ]) || value.version !== LABSCRIPT_EXECUTION_VERSION || !isIdentifier(value.compiledHash) ||
      !["completed", "cancelled", "assertion-failed", "runtime-failed", "commit-failed"].includes(String(value.status)) ||
      !isNonNegativeSafeInteger(value.operationsApplied) ||
      (value.candidateHash !== null && !isIdentifier(value.candidateHash)) ||
      (value.committedHash !== null && !isIdentifier(value.committedHash)) ||
      (value.resultingRevision !== null && !isNonNegativeSafeInteger(value.resultingRevision)) ||
      (value.error !== null && (typeof value.error !== "string" || value.error.length > 8_000)) ||
      !isIdentifier(value.evidenceHash)) {
    return null;
  }
  const completed = value.status === "completed";
  if (completed !== (value.candidateHash !== null && value.committedHash !== null && value.resultingRevision !== null && value.error === null)) {
    return null;
  }
  const base = {
    version: value.version,
    compiledHash: value.compiledHash,
    status: value.status,
    operationsApplied: value.operationsApplied,
    candidateHash: value.candidateHash,
    committedHash: value.committedHash,
    resultingRevision: value.resultingRevision,
    error: value.error
  };
  if (hashCanonical(base) !== value.evidenceHash) return null;
  return clonePlain({ ...base, evidenceHash: value.evidenceHash } as LabScriptExecutionEvidence);
}

function restoreLabScriptEditor(
  source: string,
  history: readonly LabScriptRunHistoryEntry[]
): LabScriptEditorDocument {
  let editor = createLabScriptEditorDocument("mission-control-script-editor", source);
  for (const entry of history) editor = appendLabScriptRunHistory(editor, entry);
  return editor;
}

function validatePersistedPackInventory(value: unknown):
  | { readonly ok: true; readonly value: readonly LabPackTargetDocument[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > 512) {
    return { ok: false, error: "Persisted Lab Pack inventory exceeds its document bound." };
  }
  try {
    const documents = clonePlain(value) as LabPackTargetDocument[];
    new MemoryLabPackImportTarget(documents);
    for (const document of documents) {
      const validation = validateRepositoryDocument(document);
      if (!validation.ok) throw new Error(validation.error);
    }
    return { ok: true, value: documents };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Persisted Lab Pack inventory is invalid." };
  }
}

function validateRequiredBuiltInRepositoryDocuments(
  inventory: readonly LabPackTargetDocument[],
  scriptEditor: LabScriptEditorDocument,
  book: LabBookDocument,
): string | null {
  const expected = createInitialRepositoryDocuments(scriptEditor, builtInSpeedExtension(), book);
  const actualBuiltIns = inventory.filter((document) => document.builtIn);
  if (actualBuiltIns.length !== expected.length) {
    return "Persisted repository must contain the exact required built-in document inventory.";
  }
  for (const document of expected) {
    const actual = actualBuiltIns.find((candidate) => candidate.kind === document.kind && candidate.id === document.id);
    if (!actual || actual.mutability !== document.mutability) {
      return `Persisted built-in repository document '${document.kind}:${document.id}' is missing or inconsistent.`;
    }
    if (document.kind === "labscript") {
      const parsed = new LabPackAdapterRegistry(coreLabPackAdapters).get("labscript")?.validate(actual.document);
      if (!parsed?.ok) return parsed?.error ?? "Persisted LabScript repository document is invalid.";
      const stored = parsed.value as LabScriptEditorDocument;
      if (stored.current.source !== scriptEditor.current.source ||
          hashCanonical(stored.runHistory) !== hashCanonical(scriptEditor.runHistory)) {
        return "Persisted LabScript repository source or run history contradicts shell persistence.";
      }
    } else if (actual.contentHash !== document.contentHash) {
      return `Persisted built-in repository document '${document.kind}:${document.id}' is missing or inconsistent.`;
    }
  }
  return null;
}

function validateAuthoritativeWorkspaceReferences(
  layout: WorkspaceLayoutDocument,
  descriptors: readonly AuthoritativeLibraryDescriptor[],
): string | null {
  const tabs = [...layout.tabs, ...layout.closedTabs.map((record) => record.tab)];
  for (const tab of tabs) {
    if (sectionForWorkspace(tab.workspaceType) === null) {
      return `Workspace '${tab.id}' uses unmounted workspace type '${tab.workspaceType}'.`;
    }
    const reference = tab.document;
    if (!reference) continue;
    const resolved = descriptors.find((descriptor) => {
      const mapped = workspaceForLibraryKind(descriptor.documentKind);
      return descriptor.repositoryId === reference.repositoryId &&
        descriptor.documentId === reference.id &&
        mapped.documentKind === reference.kind;
    });
    if (!resolved) {
      return `Workspace '${tab.id}' references stale or unauthorized document '${reference.repositoryId}:${reference.kind}:${reference.id}'.`;
    }
  }
  return null;
}

function workspaceForLibraryKind(kind: AuthoritativeLibraryDescriptor["documentKind"]): {
  readonly workspaceType: WorkspaceType;
  readonly documentKind: WorkspaceDocumentKind | null;
} {
  switch (kind) {
    case "mission": return { workspaceType: "mission-control", documentKind: "mission" };
    case "script": return { workspaceType: "script", documentKind: "script" };
    case "lab-pack": return { workspaceType: "pack", documentKind: "lab-pack" };
    case "lab-book": return { workspaceType: "lab-book", documentKind: "lab-book" };
    case "report": return { workspaceType: "report", documentKind: "report" };
    default: return { workspaceType: "library", documentKind: "repository" };
  }
}

function sectionForWorkspace(workspaceType: WorkspaceType): MissionControlOsSection | null {
  if (workspaceType === "library") return "library";
  if (workspaceType === "script") return "script";
  if (workspaceType === "pack") return "packs";
  if (workspaceType === "lab-book") return "books";
  if (workspaceType === "report") return "reports";
  if (workspaceType === "mission-control") return "mission";
  return null;
}

function markAuthoritativeWorkspaceMutation(
  layout: WorkspaceLayoutDocument,
  documentIds: readonly string[] = [],
): WorkspaceLayoutDocument {
  const targetIds = new Set<string>();
  const root = layout.tabs.find((tab) => tab.id === "tab-mission-control");
  if (root) targetIds.add(root.id);
  for (const tab of layout.tabs) {
    if (tab.document && documentIds.includes(tab.document.id)) targetIds.add(tab.id);
  }
  if (targetIds.size === 0 && layout.activeTabId) targetIds.add(layout.activeTabId);

  let next = layout;
  const timestamp = now();
  for (const tabId of targetIds) {
    const marked = markWorkspaceMutated(next, tabId, timestamp);
    if (marked.ok) next = marked.value;
  }
  return next;
}

function captureDirtyWorkspaceGuards(layout: WorkspaceLayoutDocument): WorkspaceOperationGuard[] {
  return layout.tabs
    .filter((tab) => tab.dirtyState === "dirty")
    .map((tab) => captureWorkspaceOperationGuard(layout, tab.id));
}

function applyWorkspacePersistenceResult(
  layout: WorkspaceLayoutDocument,
  guards: readonly WorkspaceOperationGuard[],
  outcome: { readonly ok: true } | { readonly ok: false; readonly error: string },
): WorkspaceLayoutDocument {
  let next = layout;
  const timestamp = now();
  for (const guard of guards) {
    const applied = applyWorkspaceSaveResult(next, guard, outcome, timestamp);
    if (applied.ok) next = applied.value;
  }
  return next;
}

function browserStorage(): MissionControlPersistenceStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function isSection(value: unknown): value is MissionControlOsSection {
  return typeof value === "string" && Object.hasOwn(missionControlSectionLabels, value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(value);
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function now(): string {
  return new Date().toISOString();
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
