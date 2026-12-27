import { hashCanonical } from "../../simulation/replay";
import type { StoredScenarioRecord } from "../../scenarios/persistence";
import {
  MAX_SCENARIO_FOUNDRY_RETAINED_DOCUMENTS,
  validateScenarioFoundryRetainedDocument,
  type ScenarioFoundryRetainedDocument,
} from "./scenarioFoundryDocuments";
import {
  validateScenarioFoundryPortableInventory,
  type ScenarioFoundryPortableInventory,
} from "./scenarioFoundryPortableAuthority";

export const SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION = 3 as const;
export const MAX_SCENARIO_FOUNDRY_STORAGE_BYTES = 48_000_000;
export const MAX_SCENARIO_FOUNDRY_ISOLATED_ARTIFACTS = 64;
const DATABASE_VERSION = 3;
const STORE_NAME = "scenario-foundry-profiles";
const DEFAULT_DATABASE_NAME = "physics-sandbox-scenario-foundry";

export interface ScenarioFoundryRetainedArtifact {
  readonly kind:
    | "execution"
    | "replay"
    | "checkpoint"
    | "branch"
    | "comparison"
    | "uncertainty"
    | "optimization"
    | "promotion"
    | "labscript"
    | "report"
    | "book"
    | "package";
  readonly id: string;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly artifactHash: string;
  readonly createdAt: string;
  readonly payload: unknown;
}

export interface ScenarioFoundryStoredEnvelope {
  readonly schemaVersion: typeof SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION;
  readonly profileId: string;
  readonly storageId: string;
  readonly repositoryId: string;
  readonly activeScenarioId: string | null;
  readonly sessionGeneration: number;
  readonly outputGeneration: number;
  readonly records: readonly StoredScenarioRecord[];
  /** Valid v1/v2 artifacts are retained as immutable compatibility history only. */
  readonly artifacts: readonly ScenarioFoundryRetainedArtifact[];
  readonly retainedDocuments: readonly ScenarioFoundryRetainedDocument[];
  readonly portableInventory: ScenarioFoundryPortableInventory | null;
  readonly isolatedArtifacts: readonly ScenarioFoundryIsolatedArtifact[];
  readonly updatedAt: string;
  readonly envelopeHash: string;
}

export interface ScenarioFoundryIsolatedArtifact {
  readonly id: string;
  readonly legacyArtifactHash: string | null;
  readonly reason: string;
}

interface LegacyScenarioFoundryStoredEnvelope {
  readonly schemaVersion: 1;
  readonly profileId: string;
  readonly storageId: string;
  readonly repositoryId: string;
  readonly activeScenarioId: string | null;
  readonly sessionGeneration: number;
  readonly outputGeneration: number;
  readonly records: readonly StoredScenarioRecord[];
  readonly artifacts: readonly unknown[];
  readonly updatedAt: string;
  readonly envelopeHash: string;
}

interface Schema2ScenarioFoundryStoredEnvelope {
  readonly schemaVersion: 2;
  readonly profileId: string;
  readonly storageId: string;
  readonly repositoryId: string;
  readonly activeScenarioId: string | null;
  readonly sessionGeneration: number;
  readonly outputGeneration: number;
  readonly records: readonly StoredScenarioRecord[];
  readonly artifacts: readonly ScenarioFoundryRetainedArtifact[];
  readonly retainedDocuments: readonly ScenarioFoundryRetainedDocument[];
  readonly isolatedArtifacts: readonly ScenarioFoundryIsolatedArtifact[];
  readonly updatedAt: string;
  readonly envelopeHash: string;
}

export interface ScenarioFoundryPersistence {
  readonly storageKind: "memory" | "indexeddb";
  readonly durable: boolean;
  load(profileId: string): Promise<ScenarioFoundryStoredEnvelope | null>;
  commit(envelope: ScenarioFoundryStoredEnvelope): Promise<void>;
  /** Optional exact-profile deletion used only by explicit product restore/reset flows. */
  delete?(profileId: string): Promise<void>;
}

export interface CreateScenarioFoundryPersistenceOptions {
  readonly databaseName?: string;
  readonly indexedDBFactory?: IDBFactory | null;
  readonly preferIndexedDb?: boolean;
}

export function createScenarioFoundryPersistence(
  options: CreateScenarioFoundryPersistenceOptions = {},
): ScenarioFoundryPersistence {
  const factory = Object.prototype.hasOwnProperty.call(options, "indexedDBFactory")
    ? options.indexedDBFactory ?? null
    : typeof indexedDB === "undefined" ? null : indexedDB;
  if (options.preferIndexedDb === false || factory === null) return new MemoryScenarioFoundryPersistence();
  return new IndexedDbScenarioFoundryPersistence(factory, options.databaseName ?? DEFAULT_DATABASE_NAME);
}

export class MemoryScenarioFoundryPersistence implements ScenarioFoundryPersistence {
  public readonly storageKind = "memory" as const;
  public readonly durable = false;
  private readonly envelopes = new Map<string, ScenarioFoundryStoredEnvelope>();

  public async load(profileId: string): Promise<ScenarioFoundryStoredEnvelope | null> {
    const envelope = this.envelopes.get(requireIdentifier(profileId, "profile id"));
    return envelope ? cloneEnvelope(envelope) : null;
  }

  public async commit(envelope: ScenarioFoundryStoredEnvelope): Promise<void> {
    const validated = validateScenarioFoundryStoredEnvelope(envelope);
    this.envelopes.set(validated.profileId, cloneEnvelope(validated));
  }

  public async delete(profileId: string): Promise<void> {
    this.envelopes.delete(requireIdentifier(profileId, "profile id"));
  }
}

class IndexedDbScenarioFoundryPersistence implements ScenarioFoundryPersistence {
  public readonly storageKind = "indexeddb" as const;
  public readonly durable = true;
  private databasePromise: Promise<IDBDatabase> | null = null;

  public constructor(
    private readonly factory: IDBFactory,
    private readonly databaseName: string,
  ) {
    requireIdentifier(databaseName, "database name");
  }

  public async load(profileId: string): Promise<ScenarioFoundryStoredEnvelope | null> {
    const key = requireIdentifier(profileId, "profile id");
    const database = await this.database();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readonly");
      const request = transaction.objectStore(STORE_NAME).get(key);
      request.onerror = () => reject(request.error ?? new Error("Scenario Foundry storage read failed."));
      request.onsuccess = () => {
        if (request.result === undefined) {
          resolve(null);
          return;
        }
        try {
          resolve(validateScenarioFoundryStoredEnvelope(request.result));
        } catch (error) {
          reject(error);
        }
      };
    });
  }

  public async commit(envelope: ScenarioFoundryStoredEnvelope): Promise<void> {
    const validated = validateScenarioFoundryStoredEnvelope(envelope);
    const database = await this.database();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Scenario Foundry storage commit failed."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Scenario Foundry storage commit was aborted."));
      transaction.objectStore(STORE_NAME).put(cloneEnvelope(validated), validated.profileId);
    });
  }

  public async delete(profileId: string): Promise<void> {
    const key = requireIdentifier(profileId, "profile id");
    const database = await this.database();
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error("Scenario Foundry storage deletion failed."));
      transaction.onabort = () => reject(transaction.error ?? new Error("Scenario Foundry storage deletion was aborted."));
      transaction.objectStore(STORE_NAME).delete(key);
    });
  }

  private database(): Promise<IDBDatabase> {
    if (this.databasePromise === null) {
      this.databasePromise = new Promise((resolve, reject) => {
        const request = this.factory.open(this.databaseName, DATABASE_VERSION);
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) database.createObjectStore(STORE_NAME);
        };
        request.onerror = () => reject(request.error ?? new Error("Scenario Foundry database open failed."));
        request.onblocked = () => reject(new Error("Scenario Foundry database upgrade is blocked."));
        request.onsuccess = () => resolve(request.result);
      });
    }
    return this.databasePromise;
  }
}

export function createScenarioFoundryStoredEnvelope(input: Omit<ScenarioFoundryStoredEnvelope, "schemaVersion" | "envelopeHash">): ScenarioFoundryStoredEnvelope {
  const candidate = { schemaVersion: SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION, ...input, envelopeHash: "" };
  const sealed = { ...candidate, envelopeHash: envelopeHash(candidate) };
  return validateScenarioFoundryStoredEnvelope(sealed);
}

export function validateScenarioFoundryStoredEnvelope(value: unknown): ScenarioFoundryStoredEnvelope {
  if (record(value) && value.schemaVersion === 1) return migrateLegacyEnvelope(value);
  if (record(value) && value.schemaVersion === 2) return migrateSchema2Envelope(value);
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "profileId", "storageId", "repositoryId", "activeScenarioId",
    "sessionGeneration", "outputGeneration", "records", "artifacts", "retainedDocuments",
    "portableInventory", "isolatedArtifacts", "updatedAt", "envelopeHash",
  ]) || value.schemaVersion !== SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION ||
      !identifier(value.profileId) || !identifier(value.storageId) || !identifier(value.repositoryId) ||
      (value.activeScenarioId !== null && !identifier(value.activeScenarioId)) ||
      !safeInteger(value.sessionGeneration) || !safeInteger(value.outputGeneration) ||
      !isoDate(value.updatedAt) || !hash(value.envelopeHash) || !Array.isArray(value.records) ||
      !Array.isArray(value.artifacts) || !Array.isArray(value.retainedDocuments) ||
      !(value.portableInventory === null || record(value.portableInventory)) || !Array.isArray(value.isolatedArtifacts)) {
    throw new Error("Scenario Foundry persisted envelope is malformed or incompatible.");
  }
  if (containsUnsafeKey(value) || jsonDepth(value) > 64 || byteLength(JSON.stringify(value)) > MAX_SCENARIO_FOUNDRY_STORAGE_BYTES) {
    throw new Error("Scenario Foundry persisted envelope exceeds its security or resource bounds.");
  }
  if (value.retainedDocuments.length > MAX_SCENARIO_FOUNDRY_RETAINED_DOCUMENTS ||
      value.isolatedArtifacts.length > MAX_SCENARIO_FOUNDRY_ISOLATED_ARTIFACTS) {
    throw new Error("Scenario Foundry persisted document or recovery count bound was exceeded.");
  }
  for (const candidate of value.records) {
    if (!record(candidate) || !exactKeys(candidate, ["id", "revision", "generation", "contentHash", "serializedDocument"]) ||
        !identifier(candidate.id) || !safeInteger(candidate.revision) || !safeInteger(candidate.generation) ||
        !hash(candidate.contentHash) || typeof candidate.serializedDocument !== "string") {
      throw new Error("Scenario Foundry persisted record is malformed.");
    }
  }
  for (const candidate of value.artifacts) validateArtifact(candidate);
  for (const candidate of value.retainedDocuments) validateScenarioFoundryRetainedDocument(candidate);
  if (value.portableInventory !== null) {
    const inventory = validateScenarioFoundryPortableInventory(value.portableInventory);
    if (inventory.profileId !== value.profileId || inventory.repositoryId !== value.repositoryId ||
        inventory.storageId !== value.storageId) {
      throw new Error("Scenario Foundry portable inventory belongs to another profile, repository, or storage authority.");
    }
  }
  for (const candidate of value.isolatedArtifacts) validateIsolatedArtifact(candidate);
  const envelope = value as unknown as ScenarioFoundryStoredEnvelope;
  if (envelope.envelopeHash !== envelopeHash(envelope)) throw new Error("Scenario Foundry persisted envelope hash is forged or stale.");
  return cloneEnvelope(envelope);
}

function migrateLegacyEnvelope(value: Record<string, unknown>): ScenarioFoundryStoredEnvelope {
  if (!exactKeys(value, [
    "schemaVersion", "profileId", "storageId", "repositoryId", "activeScenarioId",
    "sessionGeneration", "outputGeneration", "records", "artifacts", "updatedAt", "envelopeHash",
  ]) || !identifier(value.profileId) || !identifier(value.storageId) || !identifier(value.repositoryId) ||
      (value.activeScenarioId !== null && !identifier(value.activeScenarioId)) ||
      !safeInteger(value.sessionGeneration) || !safeInteger(value.outputGeneration) ||
      !Array.isArray(value.records) || !Array.isArray(value.artifacts) || !isoDate(value.updatedAt) ||
      !hash(value.envelopeHash)) {
    throw new Error("Scenario Foundry v1 persisted envelope is malformed or incompatible.");
  }
  if (containsUnsafeKey(value) || jsonDepth(value) > 64 || byteLength(JSON.stringify(value)) > MAX_SCENARIO_FOUNDRY_STORAGE_BYTES) {
    throw new Error("Scenario Foundry v1 persisted envelope exceeds its security or resource bounds.");
  }
  const legacy = value as unknown as LegacyScenarioFoundryStoredEnvelope;
  if (legacy.envelopeHash !== legacyEnvelopeHash(legacy)) {
    throw new Error("Scenario Foundry v1 persisted envelope hash is forged or stale.");
  }
  for (const recordValue of legacy.records) validateStoredRecord(recordValue);
  const artifacts: ScenarioFoundryRetainedArtifact[] = [];
  const isolatedArtifacts: ScenarioFoundryIsolatedArtifact[] = [];
  legacy.artifacts.forEach((candidate, index) => {
    try {
      validateArtifact(candidate);
      artifacts.push(structuredClone(candidate));
    } catch (error) {
      const candidateHash = record(candidate) && hash(candidate.artifactHash) ? candidate.artifactHash : null;
      isolatedArtifacts.push({
        id: `legacy-artifact:${index}`,
        legacyArtifactHash: candidateHash,
        reason: (error instanceof Error ? error.message : "Legacy retained artifact validation failed.").slice(0, 512),
      });
    }
  });
  return createScenarioFoundryStoredEnvelope({
    profileId: legacy.profileId,
    storageId: legacy.storageId,
    repositoryId: legacy.repositoryId,
    activeScenarioId: legacy.activeScenarioId,
    sessionGeneration: legacy.sessionGeneration,
    outputGeneration: legacy.outputGeneration,
    records: legacy.records.map((entry) => ({ ...entry })),
    artifacts,
    retainedDocuments: [],
    portableInventory: null,
    isolatedArtifacts,
    updatedAt: legacy.updatedAt,
  });
}

function migrateSchema2Envelope(value: Record<string, unknown>): ScenarioFoundryStoredEnvelope {
  if (!exactKeys(value, [
    "schemaVersion", "profileId", "storageId", "repositoryId", "activeScenarioId",
    "sessionGeneration", "outputGeneration", "records", "artifacts", "retainedDocuments",
    "isolatedArtifacts", "updatedAt", "envelopeHash",
  ]) || !identifier(value.profileId) || !identifier(value.storageId) || !identifier(value.repositoryId) ||
      (value.activeScenarioId !== null && !identifier(value.activeScenarioId)) ||
      !safeInteger(value.sessionGeneration) || !safeInteger(value.outputGeneration) ||
      !Array.isArray(value.records) || !Array.isArray(value.artifacts) || !Array.isArray(value.retainedDocuments) ||
      !Array.isArray(value.isolatedArtifacts) || !isoDate(value.updatedAt) || !hash(value.envelopeHash)) {
    throw new Error("Scenario Foundry v2 persisted envelope is malformed or incompatible.");
  }
  if (containsUnsafeKey(value) || jsonDepth(value) > 64 || byteLength(JSON.stringify(value)) > MAX_SCENARIO_FOUNDRY_STORAGE_BYTES) {
    throw new Error("Scenario Foundry v2 persisted envelope exceeds its security or resource bounds.");
  }
  const legacy = value as unknown as Schema2ScenarioFoundryStoredEnvelope;
  if (legacy.envelopeHash !== schema2EnvelopeHash(legacy)) {
    throw new Error("Scenario Foundry v2 persisted envelope hash is forged or stale.");
  }
  legacy.records.forEach(validateStoredRecord);
  legacy.artifacts.forEach(validateArtifact);
  legacy.retainedDocuments.forEach(validateScenarioFoundryRetainedDocument);
  legacy.isolatedArtifacts.forEach(validateIsolatedArtifact);
  const compatibility = legacy.artifacts.flatMap((artifact, index): ScenarioFoundryIsolatedArtifact[] =>
    artifact.kind === "package" && record(artifact.payload) && Object.hasOwn(artifact.payload, "targetState")
      ? [{
          id: `schema2-target-state:${index}`,
          legacyArtifactHash: artifact.artifactHash,
          reason: "Schema-2 nested target state retained as compatibility history; it is not silently promoted into schema-3 portable authority.",
        }]
      : []);
  return createScenarioFoundryStoredEnvelope({
    profileId: legacy.profileId,
    storageId: legacy.storageId,
    repositoryId: legacy.repositoryId,
    activeScenarioId: legacy.activeScenarioId,
    sessionGeneration: legacy.sessionGeneration,
    outputGeneration: legacy.outputGeneration,
    records: legacy.records.map((entry) => ({ ...entry })),
    artifacts: legacy.artifacts.map((artifact) => structuredClone(artifact)),
    retainedDocuments: legacy.retainedDocuments.map((document) => structuredClone(document)),
    portableInventory: null,
    isolatedArtifacts: [...legacy.isolatedArtifacts.map((artifact) => structuredClone(artifact)), ...compatibility],
    updatedAt: legacy.updatedAt,
  });
}

export function sealScenarioFoundryArtifact(
  value: Omit<ScenarioFoundryRetainedArtifact, "artifactHash">,
): ScenarioFoundryRetainedArtifact {
  const candidate = { ...value, artifactHash: "" };
  const sealed = { ...candidate, artifactHash: artifactHash(candidate) };
  validateArtifact(sealed);
  return structuredClone(sealed);
}

function validateArtifact(value: unknown): asserts value is ScenarioFoundryRetainedArtifact {
  if (!record(value) || !exactKeys(value, [
    "kind", "id", "scenarioId", "scenarioRevision", "scenarioGeneration", "scenarioContentHash",
    "artifactHash", "createdAt", "payload",
  ]) || !ARTIFACT_KINDS.includes(value.kind as ScenarioFoundryRetainedArtifact["kind"]) ||
      !identifier(value.id) || !identifier(value.scenarioId) || !safeInteger(value.scenarioRevision) ||
      !safeInteger(value.scenarioGeneration) || !hash(value.scenarioContentHash) ||
      !hash(value.artifactHash) || !isoDate(value.createdAt) ||
      value.artifactHash !== artifactHash(value as unknown as ScenarioFoundryRetainedArtifact)) {
    throw new Error("Scenario Foundry retained artifact is malformed, forged, or stale.");
  }
}

function envelopeHash(value: Omit<ScenarioFoundryStoredEnvelope, "envelopeHash"> | ScenarioFoundryStoredEnvelope): string {
  const content = { ...value } as unknown as Record<string, unknown>;
  delete content.envelopeHash;
  return hashCanonical({ version: "scenario-foundry.storage-envelope/3", envelope: content });
}

function schema2EnvelopeHash(value: Schema2ScenarioFoundryStoredEnvelope): string {
  const content = { ...value } as unknown as Record<string, unknown>;
  delete content.envelopeHash;
  return hashCanonical({ version: "scenario-foundry.storage-envelope/2", envelope: content });
}

function legacyEnvelopeHash(value: LegacyScenarioFoundryStoredEnvelope): string {
  const content = { ...value } as unknown as Record<string, unknown>;
  delete content.envelopeHash;
  return hashCanonical({ version: "scenario-foundry.storage-envelope/1", envelope: content });
}

function artifactHash(value: Omit<ScenarioFoundryRetainedArtifact, "artifactHash"> | ScenarioFoundryRetainedArtifact): string {
  const content = { ...value } as unknown as Record<string, unknown>;
  delete content.artifactHash;
  return hashCanonical({ version: "scenario-foundry.retained-artifact/1", artifact: content });
}

function cloneEnvelope(value: ScenarioFoundryStoredEnvelope): ScenarioFoundryStoredEnvelope {
  return structuredClone(value);
}

function validateStoredRecord(candidate: unknown): asserts candidate is StoredScenarioRecord {
  if (!record(candidate) || !exactKeys(candidate, ["id", "revision", "generation", "contentHash", "serializedDocument"]) ||
      !identifier(candidate.id) || !safeInteger(candidate.revision) || !safeInteger(candidate.generation) ||
      !hash(candidate.contentHash) || typeof candidate.serializedDocument !== "string") {
    throw new Error("Scenario Foundry persisted record is malformed.");
  }
}

function validateIsolatedArtifact(value: unknown): asserts value is ScenarioFoundryIsolatedArtifact {
  if (!record(value) || !exactKeys(value, ["id", "legacyArtifactHash", "reason"]) ||
      !identifier(value.id) || (value.legacyArtifactHash !== null && !hash(value.legacyArtifactHash)) ||
      typeof value.reason !== "string" || value.reason.length === 0 || value.reason.length > 512) {
    throw new Error("Scenario Foundry isolated legacy artifact record is malformed.");
  }
}

function requireIdentifier(value: string, label: string): string {
  if (!identifier(value)) throw new Error(`Scenario Foundry ${label} is invalid.`);
  return value;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

function containsUnsafeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!record(value)) return false;
  return Object.entries(value).some(([key, child]) => ["__proto__", "constructor", "prototype"].includes(key) || containsUnsafeKey(child));
}

function jsonDepth(value: unknown, depth = 0): number {
  if (Array.isArray(value)) return value.reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth);
  if (!record(value)) return depth;
  return Object.values(value).reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

const ARTIFACT_KINDS: readonly ScenarioFoundryRetainedArtifact["kind"][] = [
  "execution", "replay", "checkpoint", "branch", "comparison", "uncertainty", "optimization",
  "promotion", "labscript", "report", "book", "package",
];
