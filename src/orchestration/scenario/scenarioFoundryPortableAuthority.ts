import { rebuildScenarioCatalog, validateCatalog, type ScenarioCatalogDocument, type ScenarioCatalogEntry, type ScenarioCatalogKind } from "../../catalog";
import { createLibraryOrganization, rebuildLibraryIndex, validateLibraryIndex, type AuthoritativeLibraryDescriptor, type LibraryDocumentKind, type LibraryIndexDocument } from "../../library";
import { LabPackAdapterRegistry, type LabPackDocumentAdapter } from "../../labpacks/adapters";
import { canonicalJson, cloneJson, type JsonValue } from "../../labpacks/canonicalize";
import {
  createLearnerProgressLabPackAdapter,
  evidenceReportLabPackAdapter,
  immutableCatalogLabPackAdapter,
  labScriptLabPackAdapter,
  missionArtifactLabPackAdapter,
  scenarioLabPackAdapter,
  scenarioReportLayoutLabPackAdapter,
  scenarioTemplateLabPackAdapter,
} from "../../labpacks/coreAdapters";
import { exportLabPack, type LabPackExportResult } from "../../labpacks/export";
import { hashLabPackDocument } from "../../labpacks/integrity";
import type { LabPackTargetDocument, StagedLabPackImport } from "../../labpacks/import";
import { validateLabPackManifest, type LabPackDocumentKind, type LabPackManifest } from "../../labpacks/manifest";
import { scenarioAuthorityLabPackAdapter } from "../../labpacks/scenarioAuthorityAdapter";
import { validateLabBookDocument } from "../../labbooks/labBook";
import { hashCanonical } from "../../simulation/replay";

export const SCENARIO_FOUNDRY_PORTABLE_INVENTORY_SCHEMA_VERSION = 1 as const;
export const SCENARIO_FOUNDRY_PORTABLE_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_FOUNDRY_PORTABLE_DOCUMENTS = 256;
export const MAX_SCENARIO_FOUNDRY_PORTABLE_BYTES = 32 * 1024 * 1024;

export type ScenarioFoundryPortableResolution =
  | "built-in"
  | "insert"
  | "clone"
  | "replace"
  | "deduplicate"
  | "skip"
  | "target-mutation"
  | "target-created";

export interface ScenarioFoundryPortableSource {
  readonly sourcePackId: string | null;
  readonly sourcePackHash: string | null;
  readonly sourceEntryId: string | null;
  readonly sourceDocumentId: string | null;
  readonly sourceContentHash: string | null;
  readonly importPlanHash: string | null;
  readonly resolution: ScenarioFoundryPortableResolution;
}

export interface ScenarioFoundryPortableDocument {
  readonly schemaVersion: typeof SCENARIO_FOUNDRY_PORTABLE_DOCUMENT_SCHEMA_VERSION;
  readonly targetProfileId: string;
  readonly targetRepositoryId: string;
  readonly targetStorageId: string;
  readonly targetWorkspaceId: string;
  readonly targetSessionGeneration: number;
  readonly kind: LabPackDocumentKind;
  readonly id: string;
  readonly documentSchemaVersion: number;
  readonly revision: number;
  readonly generation: number;
  readonly contentHash: string;
  readonly mutability: "immutable" | "mutable";
  readonly builtIn: boolean;
  readonly availability: "active" | "recoverable" | "unavailable";
  readonly source: ScenarioFoundryPortableSource;
  readonly document: JsonValue;
  readonly authorityHash: string;
}

export interface ScenarioFoundryPortableResolvedEntry {
  readonly sourceEntryId: string;
  readonly kind: LabPackDocumentKind;
  readonly sourceDocumentId: string;
  readonly sourceContentHash: string;
  readonly finalDocumentId: string | null;
  readonly finalContentHash: string | null;
  readonly resolution: Exclude<ScenarioFoundryPortableResolution, "built-in" | "target-mutation" | "target-created">;
  readonly importPlanHash: string;
  readonly entryHash: string;
}

export interface ScenarioFoundryPortableInventory {
  readonly schemaVersion: typeof SCENARIO_FOUNDRY_PORTABLE_INVENTORY_SCHEMA_VERSION;
  readonly profileId: string;
  readonly repositoryId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly generation: number;
  readonly lastPlanHash: string | null;
  readonly sourceManifest: LabPackManifest | null;
  readonly documents: readonly ScenarioFoundryPortableDocument[];
  readonly resolvedEntries: readonly ScenarioFoundryPortableResolvedEntry[];
  readonly libraryIndex: LibraryIndexDocument;
  readonly catalog: ScenarioCatalogDocument;
  readonly updatedAt: string;
  readonly inventoryHash: string;
}

interface TargetAuthority {
  readonly profileId: string;
  readonly repositoryId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
}

export function createScenarioFoundryPortableInventory(input: TargetAuthority & {
  readonly documents: readonly LabPackTargetDocument[];
  readonly updatedAt: string;
}): ScenarioFoundryPortableInventory {
  const documents = input.documents.map((document) => sealDocument({
    authority: input,
    generation: 0,
    target: document,
    source: emptySource(document.builtIn ? "built-in" : "target-created"),
  }));
  return sealInventory({
    authority: input,
    generation: 0,
    lastPlanHash: null,
    sourceManifest: null,
    documents,
    resolvedEntries: [],
    updatedAt: input.updatedAt,
  });
}

export function applyScenarioFoundryPortableImport(input: TargetAuthority & {
  readonly current: ScenarioFoundryPortableInventory;
  readonly nextDocuments: readonly LabPackTargetDocument[];
  readonly staged: StagedLabPackImport;
  readonly sourceManifest: LabPackManifest;
  readonly updatedAt: string;
}): ScenarioFoundryPortableInventory {
  const current = validateScenarioFoundryPortableInventory(input.current);
  if (current.profileId !== input.profileId || current.repositoryId !== input.repositoryId ||
      current.storageId !== input.storageId || current.workspaceId !== input.workspaceId ||
      current.generation !== input.staged.targetGeneration || !input.staged.readyToCommit || input.staged.cancelled ||
      input.staged.packHash !== input.sourceManifest.packHash) {
    throw new Error("Scenario Foundry portable import refused stale target or staged source authority.");
  }
  const sourceManifest = requireManifest(input.sourceManifest);
  const nextGeneration = current.generation + 1;
  const resolvedEntries = sourceManifest.entries.map((entry): ScenarioFoundryPortableResolvedEntry => {
    const operation = input.staged.operations.find((candidate) => candidate.kind === entry.kind && candidate.sourceId === entry.documentId);
    const deduplicated = input.staged.deduplicated.find((candidate) => candidate.entryId === entry.id);
    const skipped = input.staged.skipped.includes(`${entry.kind}:${entry.documentId}`);
    const resolution = operation
      ? operation.id !== entry.documentId ? "clone" as const : operation.action
      : deduplicated ? "deduplicate" as const : skipped ? "skip" as const : null;
    if (!resolution) throw new Error(`Portable import entry '${entry.id}' has no exact committed resolution.`);
    const finalDocumentId = operation?.id ?? deduplicated?.existingId ?? null;
    const finalContentHash = operation?.contentHash ?? deduplicated?.contentHash ?? null;
    const base = {
      sourceEntryId: entry.id,
      kind: entry.kind,
      sourceDocumentId: entry.documentId,
      sourceContentHash: entry.contentHash,
      finalDocumentId,
      finalContentHash,
      resolution,
      importPlanHash: input.staged.planHash,
    };
    return { ...base, entryHash: hashCanonical({ version: "scenario-foundry.portable-resolution/1", entry: base }) };
  });
  const prior = new Map(current.documents.map((document) => [`${document.kind}\u0000${document.id}`, document]));
  const documents = input.nextDocuments.map((target) => {
    const resolution = resolvedEntries.find((entry) => entry.kind === target.kind && entry.finalDocumentId === target.id);
    const previous = prior.get(`${target.kind}\u0000${target.id}`);
    const source: ScenarioFoundryPortableSource = resolution ? {
      sourcePackId: sourceManifest.id,
      sourcePackHash: sourceManifest.packHash,
      sourceEntryId: resolution.sourceEntryId,
      sourceDocumentId: resolution.sourceDocumentId,
      sourceContentHash: resolution.sourceContentHash,
      importPlanHash: resolution.importPlanHash,
      resolution: resolution.resolution,
    } : previous?.source ?? emptySource(target.builtIn ? "built-in" : "target-created");
    return sealDocument({ authority: input, generation: nextGeneration, target, source });
  });
  return sealInventory({
    authority: input,
    generation: nextGeneration,
    lastPlanHash: input.staged.planHash,
    sourceManifest,
    documents,
    resolvedEntries,
    updatedAt: input.updatedAt,
  });
}

export function updateScenarioFoundryPortableDocument(input: {
  readonly current: ScenarioFoundryPortableInventory;
  readonly kind: LabPackDocumentKind;
  readonly id: string;
  readonly document: JsonValue;
  readonly sessionGeneration: number;
  readonly updatedAt: string;
}): ScenarioFoundryPortableInventory {
  const current = validateScenarioFoundryPortableInventory(input.current);
  const index = current.documents.findIndex((candidate) => candidate.kind === input.kind && candidate.id === input.id);
  if (index < 0) throw new Error(`Target portable document '${input.kind}:${input.id}' is unavailable.`);
  const previous = current.documents[index];
  if (previous.mutability !== "mutable" || previous.builtIn || previous.availability !== "active") {
    throw new Error(`Target portable document '${input.kind}:${input.id}' is not mutable authority.`);
  }
  const contentHash = hashLabPackDocument(input.document);
  if (contentHash === previous.contentHash) return current;
  const generation = current.generation + 1;
  const target: LabPackTargetDocument = {
    kind: previous.kind,
    id: previous.id,
    contentHash,
    mutability: previous.mutability,
    builtIn: false,
    document: cloneJson(input.document),
  };
  const authority = { ...current, sessionGeneration: input.sessionGeneration };
  const documents = current.documents.map((candidate, candidateIndex) => candidateIndex === index
    ? sealDocument({ authority, generation, target, source: { ...previous.source, resolution: "target-mutation" } })
    : resealDocument(candidate, authority));
  const resolvedEntries = current.resolvedEntries.map((entry) => {
    if (entry.kind !== input.kind || entry.finalDocumentId !== input.id) return entry;
    const { entryHash, ...base } = entry;
    void entryHash;
    return sealResolvedEntry({ ...base, finalContentHash: contentHash });
  });
  return sealInventory({
    authority,
    generation,
    lastPlanHash: current.lastPlanHash,
    sourceManifest: current.sourceManifest,
    documents,
    resolvedEntries,
    updatedAt: input.updatedAt,
  });
}

export function updateScenarioFoundryPortableAvailability(input: {
  readonly current: ScenarioFoundryPortableInventory;
  readonly kind: LabPackDocumentKind;
  readonly id: string;
  readonly availability: "active" | "recoverable" | "unavailable";
  readonly sessionGeneration: number;
  readonly updatedAt: string;
}): ScenarioFoundryPortableInventory {
  const current = validateScenarioFoundryPortableInventory(input.current);
  const index = current.documents.findIndex((candidate) => candidate.kind === input.kind && candidate.id === input.id);
  if (index < 0) throw new Error(`Target portable document '${input.kind}:${input.id}' is unavailable.`);
  const previous = current.documents[index];
  if (previous.availability === input.availability) return current;
  const authority = { ...current, sessionGeneration: input.sessionGeneration };
  const generation = current.generation + 1;
  const documents = current.documents.map((candidate, candidateIndex) => {
    if (candidateIndex !== index) return resealDocument(candidate, authority);
    const base = {
      ...candidate,
      targetSessionGeneration: input.sessionGeneration,
      generation,
      availability: input.availability,
    };
    return { ...base, authorityHash: documentAuthorityHash(base) };
  });
  return sealInventory({
    authority,
    generation,
    lastPlanHash: current.lastPlanHash,
    sourceManifest: current.sourceManifest,
    documents,
    resolvedEntries: current.resolvedEntries,
    updatedAt: input.updatedAt,
  });
}

export function refreshScenarioFoundryPortableSession(
  currentValue: ScenarioFoundryPortableInventory,
  sessionGeneration: number,
): ScenarioFoundryPortableInventory {
  const current = validateScenarioFoundryPortableInventory(currentValue);
  if (current.sessionGeneration === sessionGeneration) return current;
  const authority = { ...current, sessionGeneration };
  return sealInventory({
    authority,
    generation: current.generation,
    lastPlanHash: current.lastPlanHash,
    sourceManifest: current.sourceManifest,
    documents: current.documents.map((document) => resealDocument(document, authority)),
    resolvedEntries: current.resolvedEntries,
    updatedAt: current.updatedAt,
  });
}

export function exportScenarioFoundryPortableInventory(currentValue: ScenarioFoundryPortableInventory): LabPackExportResult {
  const current = validateScenarioFoundryPortableInventory(currentValue);
  const manifest = current.sourceManifest;
  if (!manifest || current.resolvedEntries.length === 0) throw new Error("Target portable authority has no committed import to export.");
  const registry = registryFor(current.documents);
  const selected = current.resolvedEntries.flatMap((entry) => {
    if (entry.finalDocumentId === null) return [];
    const document = current.documents.find((candidate) => candidate.kind === entry.kind && candidate.id === entry.finalDocumentId);
    if (!document || document.contentHash !== entry.finalContentHash || document.availability === "unavailable") {
      throw new Error(`Target export refused missing or stale '${entry.kind}:${entry.finalDocumentId}'.`);
    }
    const adapter = registry.get(document.kind);
    if (!adapter) throw new Error(`Target export has no bounded adapter for '${document.kind}'.`);
    return [{ kind: document.kind, adapter, document: cloneJson(document.document) }];
  });
  return exportLabPack({
    id: targetPackId(current.profileId),
    title: `Target-owned ${manifest.title}`,
    packVersion: manifest.packVersion,
    createdAt: manifest.createdAt,
    minimumApplicationVersion: manifest.minimumApplicationVersion,
    documents: selected,
  });
}

export function portableTargetDocuments(currentValue: ScenarioFoundryPortableInventory): readonly LabPackTargetDocument[] {
  const current = validateScenarioFoundryPortableInventory(currentValue);
  return current.documents.map((document) => ({
    kind: document.kind,
    id: document.id,
    contentHash: document.contentHash,
    mutability: document.mutability,
    builtIn: document.builtIn,
    document: cloneJson(document.document),
  }));
}

export function validateScenarioFoundryPortableInventory(value: unknown): ScenarioFoundryPortableInventory {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "profileId", "repositoryId", "storageId", "workspaceId", "sessionGeneration",
    "generation", "lastPlanHash", "sourceManifest", "documents", "resolvedEntries", "libraryIndex",
    "catalog", "updatedAt", "inventoryHash",
  ]) || value.schemaVersion !== SCENARIO_FOUNDRY_PORTABLE_INVENTORY_SCHEMA_VERSION ||
      !identifier(value.profileId) || !identifier(value.repositoryId) || !identifier(value.storageId) ||
      !identifier(value.workspaceId) || !safeInteger(value.sessionGeneration) || !safeInteger(value.generation) ||
      !(value.lastPlanHash === null || hash(value.lastPlanHash)) || !isoDate(value.updatedAt) || !hash(value.inventoryHash) ||
      !Array.isArray(value.documents) || value.documents.length > MAX_SCENARIO_FOUNDRY_PORTABLE_DOCUMENTS ||
      !Array.isArray(value.resolvedEntries) || value.resolvedEntries.length > MAX_SCENARIO_FOUNDRY_PORTABLE_DOCUMENTS) {
    throw new Error("Scenario Foundry portable inventory is malformed or exceeds its count bound.");
  }
  if (containsUnsafeKey(value) || jsonDepth(value) > 64 || byteLength(JSON.stringify(value)) > MAX_SCENARIO_FOUNDRY_PORTABLE_BYTES) {
    throw new Error("Scenario Foundry portable inventory exceeds its security, depth, or byte bound.");
  }
  const manifest = value.sourceManifest === null ? null : requireManifest(value.sourceManifest);
  const documents = value.documents.map((document) => validatePortableDocument(document, value));
  const keys = documents.map((document) => `${document.kind}:${document.id}`);
  if (new Set(keys).size !== keys.length) throw new Error("Scenario Foundry portable inventory contains duplicate document identities.");
  const registry = registryFor(documents);
  for (const document of documents) validateAdapterDocument(document, registry);
  const resolvedEntries = value.resolvedEntries.map((entry) => validateResolvedEntry(entry));
  if (new Set(resolvedEntries.map((entry) => entry.sourceEntryId)).size !== resolvedEntries.length) {
    throw new Error("Scenario Foundry portable resolved entry ids must be unique.");
  }
  if (manifest === null ? resolvedEntries.length !== 0 : resolvedEntries.length !== manifest.entries.length) {
    throw new Error("Scenario Foundry portable resolutions do not exactly cover the source manifest.");
  }
  for (const entry of resolvedEntries) {
    const source = manifest?.entries.find((candidate) => candidate.id === entry.sourceEntryId);
    if (!source || source.kind !== entry.kind || source.documentId !== entry.sourceDocumentId ||
        source.contentHash !== entry.sourceContentHash || entry.importPlanHash !== value.lastPlanHash) {
      throw new Error("Scenario Foundry portable resolution is not bound to its exact source entry and plan.");
    }
    if (entry.finalDocumentId === null) {
      if (entry.resolution !== "skip" || entry.finalContentHash !== null) throw new Error("Portable skip resolution has target authority.");
    } else {
      const target = documents.find((candidate) => candidate.kind === entry.kind && candidate.id === entry.finalDocumentId);
      if (!target || target.contentHash !== entry.finalContentHash) throw new Error("Portable resolution target is missing or stale.");
      if (entry.resolution === "clone" && entry.finalDocumentId === entry.sourceDocumentId) throw new Error("Portable clone did not change identity.");
    }
  }
  const rebuilt = buildIndexes(value.profileId, value.generation, value.updatedAt, documents);
  const library = validateLibraryIndex(value.libraryIndex);
  if (!library.ok) throw new Error(library.error);
  validateCatalog(value.catalog as ScenarioCatalogDocument);
  if (canonicalJson(value.libraryIndex) !== canonicalJson(rebuilt.libraryIndex) || canonicalJson(value.catalog) !== canonicalJson(rebuilt.catalog)) {
    throw new Error("Scenario Foundry portable Library or Catalog is stale.");
  }
  const normalized = {
    schemaVersion: SCENARIO_FOUNDRY_PORTABLE_INVENTORY_SCHEMA_VERSION,
    profileId: value.profileId,
    repositoryId: value.repositoryId,
    storageId: value.storageId,
    workspaceId: value.workspaceId,
    sessionGeneration: value.sessionGeneration,
    generation: value.generation,
    lastPlanHash: value.lastPlanHash,
    sourceManifest: manifest,
    documents,
    resolvedEntries,
    libraryIndex: rebuilt.libraryIndex,
    catalog: rebuilt.catalog,
    updatedAt: value.updatedAt,
  } as const;
  const expectedHash = inventoryHash(normalized);
  if (value.inventoryHash !== expectedHash) throw new Error("Scenario Foundry portable inventory hash is forged or stale.");
  return structuredClone({ ...normalized, inventoryHash: expectedHash });
}

function sealInventory(input: {
  readonly authority: TargetAuthority;
  readonly generation: number;
  readonly lastPlanHash: string | null;
  readonly sourceManifest: LabPackManifest | null;
  readonly documents: readonly ScenarioFoundryPortableDocument[];
  readonly resolvedEntries: readonly ScenarioFoundryPortableResolvedEntry[];
  readonly updatedAt: string;
}): ScenarioFoundryPortableInventory {
  const indexes = buildIndexes(input.authority.profileId, input.generation, input.updatedAt, input.documents);
  const base = {
    schemaVersion: SCENARIO_FOUNDRY_PORTABLE_INVENTORY_SCHEMA_VERSION,
    profileId: input.authority.profileId,
    repositoryId: input.authority.repositoryId,
    storageId: input.authority.storageId,
    workspaceId: input.authority.workspaceId,
    sessionGeneration: input.authority.sessionGeneration,
    generation: input.generation,
    lastPlanHash: input.lastPlanHash,
    sourceManifest: input.sourceManifest,
    documents: [...input.documents].sort(compareDocuments),
    resolvedEntries: [...input.resolvedEntries].sort((left, right) => left.sourceEntryId.localeCompare(right.sourceEntryId)),
    libraryIndex: indexes.libraryIndex,
    catalog: indexes.catalog,
    updatedAt: input.updatedAt,
  } as const;
  return validateScenarioFoundryPortableInventory({ ...base, inventoryHash: inventoryHash(base) });
}

function sealDocument(input: {
  readonly authority: TargetAuthority;
  readonly generation: number;
  readonly target: LabPackTargetDocument;
  readonly source: ScenarioFoundryPortableSource;
}): ScenarioFoundryPortableDocument {
  const document = cloneJson(input.target.document);
  const base = {
    schemaVersion: SCENARIO_FOUNDRY_PORTABLE_DOCUMENT_SCHEMA_VERSION,
    targetProfileId: input.authority.profileId,
    targetRepositoryId: input.authority.repositoryId,
    targetStorageId: input.authority.storageId,
    targetWorkspaceId: input.authority.workspaceId,
    targetSessionGeneration: input.authority.sessionGeneration,
    kind: input.target.kind,
    id: input.target.id,
    documentSchemaVersion: Number((document as { schemaVersion?: unknown }).schemaVersion),
    revision: documentInteger(document, "revision"),
    generation: input.generation,
    contentHash: input.target.contentHash,
    mutability: input.target.mutability,
    builtIn: input.target.builtIn,
    availability: "active" as const,
    source: input.source,
    document,
  };
  return { ...base, authorityHash: documentAuthorityHash(base) };
}

function resealDocument(document: ScenarioFoundryPortableDocument, authority: TargetAuthority): ScenarioFoundryPortableDocument {
  return sealDocument({
    authority,
    generation: document.generation,
    target: {
      kind: document.kind,
      id: document.id,
      contentHash: document.contentHash,
      mutability: document.mutability,
      builtIn: document.builtIn,
      document: document.document,
    },
    source: document.source,
  });
}

function validatePortableDocument(value: unknown, inventory: Record<string, unknown>): ScenarioFoundryPortableDocument {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "targetProfileId", "targetRepositoryId", "targetStorageId", "targetWorkspaceId",
    "targetSessionGeneration", "kind", "id", "documentSchemaVersion", "revision", "generation", "contentHash",
    "mutability", "builtIn", "availability", "source", "document", "authorityHash",
  ]) || value.schemaVersion !== SCENARIO_FOUNDRY_PORTABLE_DOCUMENT_SCHEMA_VERSION ||
      value.targetProfileId !== inventory.profileId || value.targetRepositoryId !== inventory.repositoryId ||
      value.targetStorageId !== inventory.storageId || value.targetWorkspaceId !== inventory.workspaceId ||
      value.targetSessionGeneration !== inventory.sessionGeneration || !documentKind(value.kind) || !identifier(value.id) ||
      !safePositiveInteger(value.documentSchemaVersion) || !safeInteger(value.revision) || !safeInteger(value.generation) ||
      Number(value.generation) > Number(inventory.generation) || !hash(value.contentHash) ||
      !["immutable", "mutable"].includes(String(value.mutability)) || typeof value.builtIn !== "boolean" ||
      !["active", "recoverable", "unavailable"].includes(String(value.availability)) || !record(value.document) ||
      value.document.id !== value.id || value.document.schemaVersion !== value.documentSchemaVersion ||
      hashLabPackDocument(value.document) !== value.contentHash || !validSource(value.source) || !hash(value.authorityHash)) {
    throw new Error("Scenario Foundry portable document has wrong identity, schema, hash, or target authority.");
  }
  const document = value as unknown as ScenarioFoundryPortableDocument;
  if (document.authorityHash !== documentAuthorityHash(document)) throw new Error("Scenario Foundry portable document authority hash is stale.");
  return structuredClone(document);
}

function validateResolvedEntry(value: unknown): ScenarioFoundryPortableResolvedEntry {
  if (!record(value) || !exactKeys(value, [
    "sourceEntryId", "kind", "sourceDocumentId", "sourceContentHash", "finalDocumentId", "finalContentHash",
    "resolution", "importPlanHash", "entryHash",
  ]) || !identifier(value.sourceEntryId) || !documentKind(value.kind) || !identifier(value.sourceDocumentId) ||
      !hash(value.sourceContentHash) || !(value.finalDocumentId === null || identifier(value.finalDocumentId)) ||
      !(value.finalContentHash === null || hash(value.finalContentHash)) ||
      !["insert", "clone", "replace", "deduplicate", "skip"].includes(String(value.resolution)) ||
      !hash(value.importPlanHash) || !hash(value.entryHash)) {
    throw new Error("Scenario Foundry portable resolved entry is malformed.");
  }
  const entry = value as unknown as ScenarioFoundryPortableResolvedEntry;
  return sealResolvedEntry(entry);
}

function sealResolvedEntry(value: Omit<ScenarioFoundryPortableResolvedEntry, "entryHash"> | ScenarioFoundryPortableResolvedEntry): ScenarioFoundryPortableResolvedEntry {
  const { entryHash: ignored, ...base } = value as ScenarioFoundryPortableResolvedEntry;
  void ignored;
  const entryHash = hashCanonical({ version: "scenario-foundry.portable-resolution/1", entry: base });
  if ("entryHash" in value && value.entryHash !== entryHash) throw new Error("Scenario Foundry portable resolution hash is stale.");
  return { ...base, entryHash };
}

function registryFor(documents: readonly Pick<ScenarioFoundryPortableDocument, "kind" | "document">[]): LabPackAdapterRegistry {
  const adapters: LabPackDocumentAdapter[] = [
    scenarioLabPackAdapter,
    scenarioTemplateLabPackAdapter,
    scenarioAuthorityLabPackAdapter,
    scenarioReportLayoutLabPackAdapter,
    missionArtifactLabPackAdapter,
    labScriptLabPackAdapter,
    evidenceReportLabPackAdapter,
    immutableCatalogLabPackAdapter,
  ];
  const bookValue = documents.find((document) => document.kind === "immutable-catalog")?.document;
  if (bookValue) {
    const book = validateLabBookDocument(bookValue);
    if (!book.ok || book.value.origin !== "built-in") throw new Error("Target portable immutable Catalog book is invalid.");
    adapters.push(createLearnerProgressLabPackAdapter(book.value));
  }
  return new LabPackAdapterRegistry(adapters);
}

function validateAdapterDocument(document: ScenarioFoundryPortableDocument, registry: LabPackAdapterRegistry): void {
  const adapter = registry.get(document.kind);
  if (!adapter || adapter.currentSchemaVersion !== document.documentSchemaVersion || adapter.mutability !== document.mutability) {
    throw new Error(`Target portable '${document.kind}:${document.id}' has an unsupported kind, schema, or mutability.`);
  }
  const parsed = adapter.validate(document.document);
  if (!parsed.ok || adapter.documentId(parsed.value) !== document.id) {
    throw new Error(parsed.ok ? "Target portable adapter identity is stale." : parsed.error);
  }
}

function buildIndexes(
  profileId: string,
  generation: number,
  updatedAt: string,
  documents: readonly ScenarioFoundryPortableDocument[],
): { readonly libraryIndex: LibraryIndexDocument; readonly catalog: ScenarioCatalogDocument } {
  const descriptors = documents.map((document) => descriptorFor(document, updatedAt));
  const organization = createLibraryOrganization(`library-organization:${profileId}`, updatedAt);
  const library = rebuildLibraryIndex(descriptors, organization, {
    id: `library-index:${profileId}`,
    generation,
    builtAt: updatedAt,
  });
  if (library.errors.length > 0) throw new Error(`Target portable Library rebuild isolated ${library.errors.length} descriptor(s).`);
  const candidates = documents.flatMap((document) => {
    const kind = catalogKind(document);
    if (!kind) return [];
    const descriptor = descriptorFor(document, updatedAt);
    const entry: ScenarioCatalogEntry = {
      key: boundedKey("catalog", document.kind, document.id, document.contentHash),
      kind,
      repositoryId: document.targetRepositoryId,
      documentId: document.id,
      title: descriptor.title,
      summary: descriptor.summary,
      tags: document.kind === "labscript" ? ["labscript", "target-owned"] : ["target-owned"],
      revision: document.revision,
      contentHash: document.contentHash,
      mutability: document.mutability === "mutable" ? "mutable" : "immutable-content-addressed",
      availability: document.availability,
      compatibility: ["physics-sandbox-os/4"],
      migrationStatus: "current",
      installState: document.builtIn && document.mutability === "immutable" ? "built-in" : "installed",
    };
    return [entry];
  });
  const catalog = rebuildScenarioCatalog({
    id: `scenario-catalog:${profileId}`,
    sourceGeneration: generation,
    rebuiltAt: updatedAt,
    candidates,
  });
  if (catalog.issues.length > 0) throw new Error(`Target portable Catalog rebuild isolated ${catalog.issues.length} entry or entries.`);
  return { libraryIndex: library.index, catalog: catalog.catalog };
}

function descriptorFor(document: ScenarioFoundryPortableDocument, fallbackTimestamp: string): AuthoritativeLibraryDescriptor {
  const payload = document.document as Record<string, unknown>;
  const title = text(payload.title) ?? text(payload.label) ?? `${document.kind} ${document.id}`;
  const summary = text(payload.summary) ?? `Target-owned ${document.kind} authority imported into ${document.targetProfileId}.`;
  const createdAt = timestamp(payload.createdAt) ?? fallbackTimestamp;
  const updatedAt = timestamp(payload.updatedAt) ?? createdAt;
  return {
    schemaVersion: 1,
    documentKey: boundedKey("library", document.kind, document.id, document.contentHash),
    repositoryId: document.targetRepositoryId,
    documentKind: libraryKind(document),
    documentId: document.id,
    title: title.slice(0, 240),
    summary: summary.slice(0, 2_048),
    createdAt,
    updatedAt,
    revision: document.revision,
    contentHash: document.contentHash,
    byteLength: byteLength(canonicalJson(document.document)),
    mutability: document.mutability === "mutable" ? "mutable" : "immutable-content-addressed",
    availability: document.availability === "unavailable" ? "deleted" : document.availability,
    facets: {
      bodies: [],
      spacecraft: [],
      objectives: [],
      scripts: document.kind === "labscript" ? [document.id] : [],
      times: [],
    },
  };
}

function libraryKind(document: ScenarioFoundryPortableDocument): LibraryDocumentKind {
  if (document.kind === "scenario") return "scenario";
  if (document.kind === "scenario-template") return "scenario-template";
  if (document.kind === "labscript") return "script";
  if (document.kind === "mission-artifact") return "mission-execution";
  if (document.kind === "evidence-report" || document.kind === "report-layout") return "report";
  if (document.kind === "immutable-catalog" || document.kind === "learner-progress") return "lab-book";
  const retainedKind = document.kind === "scenario-authority" ? String((document.document as { kind?: unknown }).kind) : "";
  if (retainedKind.includes("labscript")) return "script";
  if (retainedKind.includes("template")) return "scenario-template";
  if (retainedKind.includes("report")) return "report";
  if (retainedKind.includes("book") || retainedKind === "learner-progress") return "lab-book";
  if (retainedKind.includes("uncertainty")) return "uncertainty-run";
  if (retainedKind.includes("optimization") || retainedKind === "promotion") return "optimization-run";
  if (retainedKind === "comparison") return "comparison";
  if (retainedKind === "lab-pack") return "lab-pack";
  return "mission";
}

function catalogKind(document: ScenarioFoundryPortableDocument): ScenarioCatalogKind | null {
  if (document.kind === "scenario") return "scenario";
  if (document.kind === "scenario-template") return "scenario-template";
  if (document.kind === "labscript") return "script";
  if (document.kind === "report-layout") return "report-layout";
  if (document.kind === "evidence-report") return "report";
  if (document.kind === "immutable-catalog") return "published-book";
  const retainedKind = document.kind === "scenario-authority" ? String((document.document as { kind?: unknown }).kind) : "";
  if (retainedKind === "labscript-editor") return "script";
  if (retainedKind === "scenario-template") return "scenario-template";
  if (retainedKind === "report-layout") return "report-layout";
  if (retainedKind === "evidence-report") return "report";
  if (retainedKind === "published-book") return "published-book";
  if (retainedKind === "lab-pack") return "lab-pack";
  return null;
}

function requireManifest(value: unknown): LabPackManifest {
  const manifest = validateLabPackManifest(value);
  if (!manifest.ok) throw new Error(manifest.error);
  return manifest.value;
}

function emptySource(resolution: "built-in" | "target-created"): ScenarioFoundryPortableSource {
  return {
    sourcePackId: null,
    sourcePackHash: null,
    sourceEntryId: null,
    sourceDocumentId: null,
    sourceContentHash: null,
    importPlanHash: null,
    resolution,
  };
}

function validSource(value: unknown): value is ScenarioFoundryPortableSource {
  if (!record(value) || !exactKeys(value, [
    "sourcePackId", "sourcePackHash", "sourceEntryId", "sourceDocumentId", "sourceContentHash", "importPlanHash", "resolution",
  ]) || !["built-in", "insert", "clone", "replace", "deduplicate", "target-mutation", "target-created"].includes(String(value.resolution))) return false;
  const nullSource = value.resolution === "built-in" || value.resolution === "target-created";
  return nullSource
    ? value.sourcePackId === null && value.sourcePackHash === null && value.sourceEntryId === null &&
      value.sourceDocumentId === null && value.sourceContentHash === null && value.importPlanHash === null
    : identifier(value.sourcePackId) && hash(value.sourcePackHash) && identifier(value.sourceEntryId) &&
      identifier(value.sourceDocumentId) && hash(value.sourceContentHash) && hash(value.importPlanHash);
}

function documentAuthorityHash(value: Omit<ScenarioFoundryPortableDocument, "authorityHash"> | ScenarioFoundryPortableDocument): string {
  const base = { ...value } as Record<string, unknown>;
  delete base.authorityHash;
  return hashCanonical({ version: "scenario-foundry.portable-document/1", document: base });
}

function inventoryHash(value: unknown): string {
  const base = { ...(value as Record<string, unknown>) };
  delete base.inventoryHash;
  return hashCanonical({ version: "scenario-foundry.portable-inventory/1", inventory: base });
}

function targetPackId(profileId: string): string {
  return boundedKey("pack-target", "profile", profileId, hashCanonical({ profileId }));
}

function boundedKey(prefix: string, kind: string, id: string, contentHash: string): string {
  const safe = id.replace(/[^A-Za-z0-9._:+-]+/gu, "-");
  return `${prefix}:${kind}:${safe.slice(0, 160)}:${contentHash.slice(-8)}`;
}

function documentInteger(document: JsonValue, key: string): number {
  const value = (document as Record<string, unknown>)[key];
  return safeInteger(value) ? value : 0;
}

function compareDocuments(left: ScenarioFoundryPortableDocument, right: ScenarioFoundryPortableDocument): number {
  return left.kind.localeCompare(right.kind) || left.id.localeCompare(right.id);
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean { const a = Object.keys(value).sort(); const b = [...keys].sort(); return a.length === b.length && a.every((key, index) => key === b[index]); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function safeInteger(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 0; }
function safePositiveInteger(value: unknown): value is number { return Number.isSafeInteger(value) && Number(value) >= 1; }
function isoDate(value: unknown): value is string { return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value)); }
function timestamp(value: unknown): string | null { return isoDate(value) ? value : null; }
function text(value: unknown): string | null { return typeof value === "string" && value.trim().length > 0 ? value : null; }
function byteLength(value: string): number { return new TextEncoder().encode(value).byteLength; }
function documentKind(value: unknown): value is LabPackDocumentKind { return ["scenario", "scenario-template", "scenario-authority", "report-layout", "mission-artifact", "labscript", "evidence-report", "immutable-catalog", "learner-progress"].includes(String(value)); }
function containsUnsafeKey(value: unknown): boolean { if (Array.isArray(value)) return value.some(containsUnsafeKey); if (!record(value)) return false; return Object.entries(value).some(([key, child]) => ["__proto__", "constructor", "prototype"].includes(key) || containsUnsafeKey(child)); }
function jsonDepth(value: unknown, depth = 0): number { if (Array.isArray(value)) return value.reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth); if (!record(value)) return depth; return Object.values(value).reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth); }
