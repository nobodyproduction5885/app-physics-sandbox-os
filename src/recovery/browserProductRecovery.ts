import { loadLaunchpadOnboarding, launchpadOnboardingStorageKey, validateOnboardingDocument, type LaunchpadStorage } from "../launchpad";
import { canonicalJson } from "../labpacks/canonicalize";
import {
  parseMissionArtifactDocumentText,
  serializeMissionArtifactDocument,
  type MissionArtifactDocument,
  type MissionArtifactRepository,
} from "../missions/persistence";
import {
  SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION,
  createScenarioFoundryStoredEnvelope,
  createScenarioFoundryPersistence,
  validateScenarioFoundryStoredEnvelope,
  type ScenarioFoundryPersistence,
  type ScenarioFoundryStoredEnvelope,
} from "../orchestration/scenario/scenarioFoundryStorage";
import { MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME } from "../pwa";
import { hashCanonical } from "../simulation/replay";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import {
  MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
  missionControlOsStorageKey,
  resetMissionControlOsStore,
  useMissionControlOsStore,
  validateMissionControlOsPersistedText,
  type MissionControlPersistenceStorage,
} from "../state/missionControlOsStore";
import {
  commitProductRestore,
  createProductBackup,
  serializeProductBackup,
  stageProductRestore,
  validateProductBackup,
  type ProductBackupDocument,
  type ProductRestoreAdapter,
  type ProductRestoreExecutionResult,
  type ProductRestoreTargetSnapshot,
  type StagedProductRestore,
} from "./productBackup";
import type { ResetExecutor, ResetInventoryItem } from "./resetPlans";

export const BROWSER_PRODUCT_REPOSITORY_IDS = Object.freeze({
  missionControl: "repository:mission-control-profile",
  missionArtifacts: "repository:mission-artifacts",
  scenarioFoundry: "repository:scenario-foundry",
  onboarding: "repository:launchpad-onboarding",
});
export const BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION = 1 as const;

const BROWSER_PRODUCT_REPOSITORY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  [BROWSER_PRODUCT_REPOSITORY_IDS.missionControl]: "mission control profile",
  [BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts]: "mission artifact profile",
  [BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry]: "scenario foundry profile",
  [BROWSER_PRODUCT_REPOSITORY_IDS.onboarding]: "launchpad onboarding profile",
});

type BrowserProductStorage = MissionControlPersistenceStorage & LaunchpadStorage;

interface ScenarioRepositorySnapshot {
  readonly schemaVersion: typeof BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION;
  readonly profileId: string;
  readonly sourceSchemaVersion: typeof SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION;
  readonly envelope: ScenarioFoundryStoredEnvelope | null;
}

interface MissionArtifactRepositorySnapshot {
  readonly schemaVersion: typeof BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION;
  readonly profileId: string;
  readonly documents: readonly MissionArtifactDocument[];
}

export interface BrowserProductRecoveryDependencies {
  readonly storage?: BrowserProductStorage | null;
  readonly scenarioPersistence?: ScenarioFoundryPersistence;
  readonly missionArtifactRepository?: MissionArtifactRepository;
  readonly cacheStorage?: Pick<CacheStorage, "keys" | "delete"> | null;
}

export interface BrowserProductBackupResult {
  readonly backup: ProductBackupDocument;
  readonly text: string;
  readonly filename: string;
  /** Live reset authority; archival backup-record hashes use their own versioned contract. */
  readonly inventory: readonly ResetInventoryItem[];
}

export interface PreparedBrowserProductRestore {
  readonly staged: StagedProductRestore;
  readonly adapters: readonly ProductRestoreAdapter[];
  readonly targetSnapshots: readonly ProductRestoreTargetSnapshot[];
}

export async function createBrowserProductBackup(input: {
  readonly id: string;
  readonly profileId: string;
  readonly createdAt: string;
  readonly dependencies?: BrowserProductRecoveryDependencies;
}): Promise<BrowserProductBackupResult> {
  const authority = resolveAuthority(input.profileId, input.dependencies);
  const state = useMissionControlOsStore.getState();
  if (state.activeProfileId !== input.profileId) throw new Error("Product backup requires the exact active profile authority.");
  if (!state.persistShell(authority.storage, input.profileId)) throw new Error("Mission Control profile authority could not be persisted before backup.");
  const missionText = authority.storage.getItem(missionControlOsStorageKey(input.profileId));
  if (!missionText) throw new Error("Mission Control profile authority is absent after persistence.");
  validateMissionControlOsPersistedText(missionText, input.profileId);

  const scenarioEnvelope = await authority.scenarioPersistence.load(input.profileId);
  const scenarioText = serializeScenarioSnapshot(input.profileId, scenarioEnvelope);
  const missionArtifacts = await authority.missionArtifactRepository.list();
  const missionArtifactText = serializeMissionArtifactSnapshot(input.profileId, missionArtifacts);
  const onboarding = loadLaunchpadOnboarding(authority.storage, input.profileId, input.createdAt).document;
  const onboardingText = canonicalJson(onboarding);
  const sources = [
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.missionControl,
      family: "mission-control-profile",
      schemaVersion: MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
      generation: generationForText(missionText),
      recordCount: state.packInventoryDocuments.length + state.recoverablePackDocuments.length + 2,
      serializedDocument: missionText,
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts,
      family: "mission-artifact-profile",
      schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION,
      generation: generationForText(missionArtifactText),
      recordCount: missionArtifacts.length,
      serializedDocument: missionArtifactText,
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry,
      family: "scenario-foundry-profile",
      schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION,
      generation: generationForText(scenarioText),
      recordCount: scenarioRecordCount(scenarioEnvelope),
      serializedDocument: scenarioText,
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.onboarding,
      family: "launchpad-onboarding-profile",
      schemaVersion: onboarding.schemaVersion,
      generation: onboarding.revision,
      recordCount: 1,
      serializedDocument: onboardingText,
    },
  ];
  const backup = createProductBackup({ id: input.id, profileId: input.profileId, createdAt: input.createdAt, repositories: sources });
  const text = serializeProductBackup(backup);
  return {
    backup,
    text,
    filename: `physics-sandbox-os-profile-${safeFilename(input.profileId)}-${input.createdAt.slice(0, 10)}-${backup.backupHash.slice(-8)}.psbackup.json`,
    inventory: await collectBrowserProductInventory(input.profileId, authority),
  };
}

export async function prepareBrowserProductRestore(input: {
  readonly sourceText: string;
  readonly targetProfileId: string;
  readonly resolutions: Readonly<Record<string, "replace" | "skip" | "cancel">>;
  readonly dependencies?: BrowserProductRecoveryDependencies;
}): Promise<PreparedBrowserProductRestore> {
  const parsed = parseBackupText(input.sourceText);
  if (parsed.profileId !== input.targetProfileId) {
    throw new Error("Cross-profile product restore is not authorized; restore into the exact source profile or use a reviewed portable import.");
  }
  const authority = resolveAuthority(input.targetProfileId, input.dependencies);
  const adapters = createAdapters(input.targetProfileId, authority);
  const targetSnapshots = await Promise.all(adapters.map(async (adapter): Promise<ProductRestoreTargetSnapshot> => {
    const snapshot = await adapter.snapshot(input.targetProfileId);
    return {
      repositoryId: adapter.repositoryId,
      generation: snapshot.generation,
      contentHash: snapshot.serializedDocument === null ? null : hashCanonical({ repositoryId: adapter.repositoryId, document: snapshot.serializedDocument }),
    };
  }));
  const staged = await stageProductRestore({
    sourceText: input.sourceText,
    targetProfileId: input.targetProfileId,
    targets: targetSnapshots,
    adapters,
    resolutions: input.resolutions,
  });
  return { staged, adapters, targetSnapshots };
}

export function commitBrowserProductRestore(prepared: PreparedBrowserProductRestore): Promise<ProductRestoreExecutionResult> {
  return commitProductRestore(prepared.staged, prepared.adapters);
}

export async function collectBrowserProductInventory(
  profileId: string,
  dependencies?: BrowserProductRecoveryDependencies,
): Promise<readonly ResetInventoryItem[]> {
  const authority = resolveAuthority(profileId, dependencies);
  const adapters = createAdapters(profileId, authority);
  const inventory = await Promise.all(adapters.map(async (adapter): Promise<ResetInventoryItem> => {
    const snapshot = await adapter.snapshot(profileId);
    const serializedDocument = snapshot.serializedDocument;
    return {
      repositoryId: adapter.repositoryId,
      label: BROWSER_PRODUCT_REPOSITORY_LABELS[adapter.repositoryId] ?? adapter.repositoryId,
      recordCount: repositoryRecordCount(adapter.repositoryId, serializedDocument, profileId),
      byteLength: serializedDocument === null ? 0 : new TextEncoder().encode(serializedDocument).byteLength,
      generation: snapshot.generation,
      contentHash: serializedDocument === null ? null : hashCanonical({ repositoryId: adapter.repositoryId, document: serializedDocument }),
    };
  }));
  return inventory.sort((left, right) => left.repositoryId.localeCompare(right.repositoryId));
}

export function createBrowserResetExecutor(
  profileId: string,
  dependencies?: BrowserProductRecoveryDependencies,
): ResetExecutor {
  const authority = resolveAuthority(profileId, dependencies);
  return {
    inventory: (requestedProfileId) => collectBrowserProductInventory(requestedProfileId, {
      ...dependencies,
      storage: authority.storage,
      scenarioPersistence: authority.scenarioPersistence,
      missionArtifactRepository: authority.missionArtifactRepository,
    }),
    resetPresentation: async () => {
      useLaboratoryUiStore.setState({ presentationMode: false, helpOpen: false, commandPaletteOpen: false });
      const state = useMissionControlOsStore.getState();
      state.closeCommandPalette();
      state.closeQuickOpen();
    },
    rebuildDerivedIndex: async () => {
      if (!useMissionControlOsStore.getState().rebuildDerivedIndexes()) throw new Error("Derived index rebuild failed.");
    },
    clearApplicationCaches: async () => {
      if (!authority.cacheStorage) throw new Error("Application Cache Storage is unavailable in this browser context.");
      const names = await authority.cacheStorage.keys();
      const owned = names.filter((name) => name.startsWith("physics-sandbox-os-assets-") || name === MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
      for (const name of owned) {
        if (!await authority.cacheStorage.delete(name)) throw new Error(`Application cache '${name}' could not be removed.`);
      }
    },
    clearRecoveryState: async () => {
      const missionKey = missionControlOsStorageKey(profileId);
      const missionBefore = authority.storage.getItem(missionKey);
      const scenarioBefore = await authority.scenarioPersistence.load(profileId);
      try {
        if (scenarioBefore?.isolatedArtifacts.length) {
          await authority.scenarioPersistence.commit(resealScenarioEnvelope(scenarioBefore, { isolatedArtifacts: [] }));
        }
        if (!useMissionControlOsStore.getState().clearRecoveryState(authority.storage, profileId)) {
          throw new Error("Mission Control recovery-state reset failed.");
        }
      } catch (error) {
        if (scenarioBefore) await authority.scenarioPersistence.commit(scenarioBefore);
        restoreStorageValue(authority.storage, missionKey, missionBefore);
        useMissionControlOsStore.getState().restoreShell(authority.storage, profileId);
        throw error;
      }
    },
    deleteUserData: async () => {
      await deleteExactProfileAuthority(profileId, authority);
    },
  };
}

interface ResolvedAuthority {
  readonly storage: BrowserProductStorage;
  readonly scenarioPersistence: ScenarioFoundryPersistence;
  readonly missionArtifactRepository: MissionArtifactRepository;
  readonly cacheStorage: Pick<CacheStorage, "keys" | "delete"> | null;
}

function resolveAuthority(profileId: string, dependencies?: BrowserProductRecoveryDependencies): ResolvedAuthority {
  if (!identifier(profileId)) throw new Error("Product recovery profile identity is invalid.");
  const storage = dependencies && Object.hasOwn(dependencies, "storage") ? dependencies.storage : browserStorage();
  if (!storage) throw new Error("Durable local profile storage is unavailable.");
  const stateRepository = useMissionControlOsStore.getState().guidedEvidenceRepository.forProfile(profileId);
  const missionArtifactRepository = dependencies?.missionArtifactRepository?.forProfile(profileId) ?? stateRepository;
  if (missionArtifactRepository.profileId !== profileId) throw new Error("Mission artifact repository belongs to another profile.");
  const cacheStorage = dependencies && Object.hasOwn(dependencies, "cacheStorage")
    ? dependencies.cacheStorage ?? null
    : typeof caches === "undefined" ? null : caches;
  return {
    storage,
    scenarioPersistence: dependencies?.scenarioPersistence ?? createScenarioFoundryPersistence(),
    missionArtifactRepository,
    cacheStorage,
  };
}

function createAdapters(profileId: string, authority: ResolvedAuthority): readonly ProductRestoreAdapter[] {
  const missionKey = missionControlOsStorageKey(profileId);
  const onboardingKey = launchpadOnboardingStorageKey(profileId);
  return [
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.missionControl,
      validate: (text, schemaVersion) => {
        if (schemaVersion !== MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION) throw new Error("Mission Control backup schema is incompatible.");
        validateMissionControlOsPersistedText(text, profileId);
      },
      snapshot: async () => snapshotText(authority.storage.getItem(missionKey)),
      commit: async (_targetProfileId, text) => {
        const previous = authority.storage.getItem(missionKey);
        authority.storage.setItem(missionKey, text);
        if (!useMissionControlOsStore.getState().restoreShell(authority.storage, profileId)) {
          restoreStorageValue(authority.storage, missionKey, previous);
          if (previous) useMissionControlOsStore.getState().restoreShell(authority.storage, profileId);
          throw new Error("Mission Control backup failed its atomic restore boundary.");
        }
      },
      rollback: async (_targetProfileId, snapshot) => {
        restoreStorageValue(authority.storage, missionKey, snapshot.serializedDocument);
        if (snapshot.serializedDocument) useMissionControlOsStore.getState().restoreShell(authority.storage, profileId);
        else resetMissionControlOsStore();
      },
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts,
      validate: (text, schemaVersion) => { if (schemaVersion !== BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION) throw new Error("Mission artifact backup schema is incompatible."); parseMissionArtifactSnapshot(text, profileId); },
      snapshot: async () => snapshotText(serializeMissionArtifactSnapshot(profileId, await authority.missionArtifactRepository.list())),
      commit: async (_targetProfileId, text) => replaceMissionArtifacts(authority.missionArtifactRepository, parseMissionArtifactSnapshot(text, profileId).documents),
      rollback: async (_targetProfileId, snapshot) => replaceMissionArtifacts(authority.missionArtifactRepository, snapshot.serializedDocument ? parseMissionArtifactSnapshot(snapshot.serializedDocument, profileId).documents : []),
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry,
      validate: (text, schemaVersion) => { if (schemaVersion !== BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION) throw new Error("Scenario Foundry backup schema is incompatible."); parseScenarioSnapshot(text, profileId); },
      snapshot: async () => snapshotText(serializeScenarioSnapshot(profileId, await authority.scenarioPersistence.load(profileId))),
      commit: async (_targetProfileId, text) => applyScenarioSnapshot(authority.scenarioPersistence, parseScenarioSnapshot(text, profileId)),
      rollback: async (_targetProfileId, snapshot) => applyScenarioSnapshot(authority.scenarioPersistence, snapshot.serializedDocument ? parseScenarioSnapshot(snapshot.serializedDocument, profileId) : { schemaVersion: 1, profileId, sourceSchemaVersion: SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION, envelope: null }),
    },
    {
      repositoryId: BROWSER_PRODUCT_REPOSITORY_IDS.onboarding,
      validate: (text, schemaVersion) => {
        if (schemaVersion !== 1) throw new Error("Launchpad onboarding backup schema is incompatible.");
        const parsed = validateOnboardingDocument(JSON.parse(text) as unknown);
        if (!parsed.ok || parsed.value.profileId !== profileId) throw new Error(parsed.ok ? "Onboarding backup belongs to another profile." : parsed.error);
      },
      snapshot: async () => snapshotText(authority.storage.getItem(onboardingKey)),
      commit: async (_targetProfileId, text) => { authority.storage.setItem(onboardingKey, text); },
      rollback: async (_targetProfileId, snapshot) => restoreStorageValue(authority.storage, onboardingKey, snapshot.serializedDocument),
    },
  ];
}

async function deleteExactProfileAuthority(profileId: string, authority: ResolvedAuthority): Promise<void> {
  const missionKey = missionControlOsStorageKey(profileId);
  const onboardingKey = launchpadOnboardingStorageKey(profileId);
  const missionBefore = authority.storage.getItem(missionKey);
  const onboardingBefore = authority.storage.getItem(onboardingKey);
  const scenarioBefore = await authority.scenarioPersistence.load(profileId);
  const artifactsBefore = await authority.missionArtifactRepository.list();
  try {
    if (!authority.storage.removeItem) throw new Error("Local profile storage cannot perform explicit deletion.");
    if (!authority.scenarioPersistence.delete) throw new Error("Scenario Foundry storage cannot perform explicit profile deletion.");
    authority.storage.removeItem(missionKey);
    authority.storage.removeItem(onboardingKey);
    await authority.scenarioPersistence.delete(profileId);
    await replaceMissionArtifacts(authority.missionArtifactRepository, []);
    resetMissionControlOsStore();
    useLaboratoryUiStore.setState({ activeWorkspace: "launchpad", launchpadIntent: null });
  } catch (error) {
    restoreStorageValue(authority.storage, missionKey, missionBefore);
    restoreStorageValue(authority.storage, onboardingKey, onboardingBefore);
    if (scenarioBefore) await authority.scenarioPersistence.commit(scenarioBefore);
    await replaceMissionArtifacts(authority.missionArtifactRepository, artifactsBefore);
    if (missionBefore) useMissionControlOsStore.getState().restoreShell(authority.storage, profileId);
    throw error;
  }
}

function serializeScenarioSnapshot(profileId: string, envelope: ScenarioFoundryStoredEnvelope | null): string {
  if (envelope && envelope.profileId !== profileId) throw new Error("Scenario Foundry source belongs to another profile.");
  return canonicalJson({ schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION, profileId, sourceSchemaVersion: SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION, envelope });
}

function parseScenarioSnapshot(text: string, profileId: string): ScenarioRepositorySnapshot {
  const value = JSON.parse(text) as unknown;
  if (!record(value) || !exactKeys(value, ["schemaVersion", "profileId", "sourceSchemaVersion", "envelope"]) ||
      value.schemaVersion !== BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION || value.profileId !== profileId ||
      value.sourceSchemaVersion !== SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION) throw new Error("Scenario Foundry backup wrapper is invalid or cross-profile.");
  const envelope = value.envelope === null ? null : validateScenarioFoundryStoredEnvelope(value.envelope);
  if (envelope && envelope.profileId !== profileId) throw new Error("Scenario Foundry backup envelope belongs to another profile.");
  return { schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION, profileId, sourceSchemaVersion: SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION, envelope };
}

function serializeMissionArtifactSnapshot(profileId: string, documents: readonly MissionArtifactDocument[]): string {
  const values = documents.map((document) => {
    const parsed = parseMissionArtifactDocumentText(serializeMissionArtifactDocument(document));
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  }).sort((left, right) => left.id.localeCompare(right.id));
  return canonicalJson({ schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION, profileId, documents: values });
}

function parseMissionArtifactSnapshot(text: string, profileId: string): MissionArtifactRepositorySnapshot {
  const value = JSON.parse(text) as unknown;
  if (!record(value) || !exactKeys(value, ["schemaVersion", "profileId", "documents"]) ||
      value.schemaVersion !== BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION || value.profileId !== profileId || !Array.isArray(value.documents)) {
    throw new Error("Mission artifact backup wrapper is invalid or cross-profile.");
  }
  const documents = value.documents.map((document) => {
    const parsed = parseMissionArtifactDocumentText(JSON.stringify(document));
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  });
  if (new Set(documents.map((document) => document.id)).size !== documents.length) throw new Error("Mission artifact backup identities are duplicated.");
  return { schemaVersion: BROWSER_REPOSITORY_WRAPPER_SCHEMA_VERSION, profileId, documents };
}

async function applyScenarioSnapshot(persistence: ScenarioFoundryPersistence, snapshot: ScenarioRepositorySnapshot): Promise<void> {
  if (snapshot.envelope) await persistence.commit(snapshot.envelope);
  else if (persistence.delete) await persistence.delete(snapshot.profileId);
  else throw new Error("Scenario Foundry persistence cannot restore an exact absent-profile state.");
}

async function replaceMissionArtifacts(repository: MissionArtifactRepository, documents: readonly MissionArtifactDocument[]): Promise<void> {
  if (!repository.replaceAll) throw new Error("Mission artifact repository cannot perform atomic profile replacement.");
  await repository.replaceAll(documents);
}

function resealScenarioEnvelope(
  current: ScenarioFoundryStoredEnvelope,
  patch: Pick<ScenarioFoundryStoredEnvelope, "isolatedArtifacts">,
): ScenarioFoundryStoredEnvelope {
  return createScenarioFoundryStoredEnvelope({
    profileId: current.profileId,
    storageId: current.storageId,
    repositoryId: current.repositoryId,
    activeScenarioId: current.activeScenarioId,
    sessionGeneration: current.sessionGeneration,
    outputGeneration: current.outputGeneration,
    records: current.records,
    artifacts: current.artifacts,
    retainedDocuments: current.retainedDocuments,
    portableInventory: current.portableInventory,
    isolatedArtifacts: patch.isolatedArtifacts,
    updatedAt: current.updatedAt,
  });
}

function parseBackupText(text: string): ProductBackupDocument {
  const parsed = validateProductBackup(JSON.parse(text) as unknown);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function snapshotText(serializedDocument: string | null): { readonly generation: number; readonly serializedDocument: string | null } {
  return { generation: serializedDocument === null ? 0 : generationForText(serializedDocument), serializedDocument };
}

function generationForText(text: string): number {
  return Number.parseInt(hashCanonical({ version: "physics-sandbox-os.repository-generation/1", text }).slice(-8), 16);
}

function repositoryRecordCount(repositoryId: string, serializedDocument: string | null, profileId: string): number {
  if (serializedDocument === null) return 0;
  if (repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.missionControl) {
    validateMissionControlOsPersistedText(serializedDocument, profileId);
    const value = JSON.parse(serializedDocument) as Record<string, unknown>;
    const packCount = Array.isArray(value.packInventoryDocuments) ? value.packInventoryDocuments.length : 0;
    const recoveryCount = Array.isArray(value.recoverablePackDocuments) ? value.recoverablePackDocuments.length : 0;
    return packCount + recoveryCount + 2;
  }
  if (repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts) {
    return parseMissionArtifactSnapshot(serializedDocument, profileId).documents.length;
  }
  if (repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry) {
    return scenarioRecordCount(parseScenarioSnapshot(serializedDocument, profileId).envelope);
  }
  if (repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.onboarding) {
    const parsed = validateOnboardingDocument(JSON.parse(serializedDocument) as unknown);
    if (!parsed.ok || parsed.value.profileId !== profileId) throw new Error(parsed.ok ? "Onboarding inventory belongs to another profile." : parsed.error);
    return 1;
  }
  throw new Error(`Reset inventory repository '${repositoryId}' is unsupported.`);
}

function scenarioRecordCount(envelope: ScenarioFoundryStoredEnvelope | null): number {
  return envelope ? envelope.records.length + envelope.artifacts.length + envelope.retainedDocuments.length + envelope.isolatedArtifacts.length + (envelope.portableInventory ? 1 : 0) : 0;
}

function restoreStorageValue(storage: BrowserProductStorage, key: string, value: string | null): void {
  if (value === null) {
    if (!storage.removeItem) throw new Error("Local profile storage cannot roll back an absent value.");
    storage.removeItem(key);
  } else storage.setItem(key, value);
}

function browserStorage(): BrowserProductStorage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function safeFilename(value: string): string { return value.replace(/[^A-Za-z0-9._-]/gu, "_").slice(0, 80); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean { const actual = Object.keys(value).sort(); const sorted = [...expected].sort(); return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]); }
