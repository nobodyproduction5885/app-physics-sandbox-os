import { canonicalJson } from "../labpacks/canonicalize";
import { hashCanonical } from "../simulation/replay";
import { assessApplicationCompatibility, APPLICATION_COMPATIBILITY_VERSION } from "../versioning";

export const PRODUCT_BACKUP_SCHEMA_VERSION = 1 as const;
export const PRODUCT_RESTORE_PLAN_SCHEMA_VERSION = 1 as const;
export const MAX_PRODUCT_BACKUP_REPOSITORIES = 16;
export const MAX_PRODUCT_BACKUP_BYTES = 64 * 1024 * 1024;

export interface ProductBackupRepositoryRecord {
  readonly repositoryId: string;
  readonly family: string;
  readonly schemaVersion: number;
  readonly generation: number;
  readonly recordCount: number;
  readonly byteLength: number;
  readonly contentHash: string;
  readonly serializedDocument: string;
}

export interface ProductBackupDocument {
  readonly schemaVersion: typeof PRODUCT_BACKUP_SCHEMA_VERSION;
  readonly id: string;
  readonly profileId: string;
  readonly applicationCompatibilityVersion: string;
  readonly createdAt: string;
  readonly repositories: readonly ProductBackupRepositoryRecord[];
  readonly backupHash: string;
}

export interface ProductBackupSource {
  readonly repositoryId: string;
  readonly family: string;
  readonly schemaVersion: number;
  readonly generation: number;
  readonly recordCount: number;
  readonly serializedDocument: string;
}

export interface ProductRestoreTargetSnapshot {
  readonly repositoryId: string;
  readonly generation: number;
  readonly contentHash: string | null;
}

export interface ProductRestoreOperation {
  readonly repositoryId: string;
  readonly family: string;
  readonly sourceGeneration: number;
  readonly expectedTargetGeneration: number;
  readonly action: "create" | "replace" | "skip";
  readonly sourceContentHash: string;
}

export interface StagedProductRestore {
  readonly schemaVersion: typeof PRODUCT_RESTORE_PLAN_SCHEMA_VERSION;
  readonly targetProfileId: string;
  readonly targetApplicationVersion: string;
  readonly backup: ProductBackupDocument;
  readonly operations: readonly ProductRestoreOperation[];
  readonly planHash: string;
}

export interface ProductRestoreAdapter {
  readonly repositoryId: string;
  validate(serializedDocument: string, expectedSchemaVersion: number): void | Promise<void>;
  snapshot(profileId: string): Promise<{ readonly generation: number; readonly serializedDocument: string | null }>;
  commit(profileId: string, serializedDocument: string, expectedGeneration: number): Promise<void>;
  rollback(profileId: string, snapshot: { readonly generation: number; readonly serializedDocument: string | null }): Promise<void>;
}

export type ProductRestoreExecutionResult =
  | { readonly ok: true; readonly committedRepositoryIds: readonly string[]; readonly planHash: string }
  | { readonly ok: false; readonly error: string; readonly rolledBackRepositoryIds: readonly string[] };

export function createProductBackup(input: {
  readonly id: string;
  readonly profileId: string;
  readonly createdAt: string;
  readonly repositories: readonly ProductBackupSource[];
}): ProductBackupDocument {
  requireIdentifier(input.id, "backup id");
  requireIdentifier(input.profileId, "profile id");
  requireTimestamp(input.createdAt);
  if (input.repositories.length === 0 || input.repositories.length > MAX_PRODUCT_BACKUP_REPOSITORIES) {
    throw new Error("Product backup repository count is invalid.");
  }
  const repositories = input.repositories.map((source): ProductBackupRepositoryRecord => {
    requireIdentifier(source.repositoryId, "repository id");
    requireIdentifier(source.family, "repository family");
    requireInteger(source.schemaVersion, "repository schema version");
    requireInteger(source.generation, "repository generation");
    requireInteger(source.recordCount, "repository record count");
    validateSerializedJson(source.serializedDocument);
    const byteLength = bytes(source.serializedDocument);
    if (byteLength > MAX_PRODUCT_BACKUP_BYTES) throw new Error("Product backup repository exceeds its byte bound.");
    return {
      ...source,
      byteLength,
      contentHash: hashCanonical({ version: "physics-sandbox-os.backup-record/1", family: source.family, document: source.serializedDocument }),
    };
  }).sort((left, right) => left.repositoryId.localeCompare(right.repositoryId));
  if (new Set(repositories.map((entry) => entry.repositoryId)).size !== repositories.length) {
    throw new Error("Product backup repository identities must be unique.");
  }
  const base = {
    schemaVersion: PRODUCT_BACKUP_SCHEMA_VERSION,
    id: input.id,
    profileId: input.profileId,
    applicationCompatibilityVersion: APPLICATION_COMPATIBILITY_VERSION,
    createdAt: input.createdAt,
    repositories,
  };
  const document = { ...base, backupHash: hashCanonical({ version: "physics-sandbox-os.product-backup/1", backup: base }) };
  if (bytes(canonicalJson(document)) > MAX_PRODUCT_BACKUP_BYTES) throw new Error("Product backup exceeds its byte bound.");
  return document;
}

export function serializeProductBackup(backup: ProductBackupDocument): string {
  const validated = validateProductBackup(backup);
  if (!validated.ok) throw new Error(validated.error);
  return canonicalJson(validated.value);
}

export function validateProductBackup(value: unknown):
  | { readonly ok: true; readonly value: ProductBackupDocument }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || containsUnsafeKey(value) || !exactKeys(value, [
    "schemaVersion", "id", "profileId", "applicationCompatibilityVersion", "createdAt", "repositories", "backupHash",
  ]) || value.schemaVersion !== PRODUCT_BACKUP_SCHEMA_VERSION || !identifier(value.id) || !identifier(value.profileId) ||
      !semanticVersion(value.applicationCompatibilityVersion) || !timestamp(value.createdAt) || !hash(value.backupHash) ||
      !Array.isArray(value.repositories) || value.repositories.length === 0 ||
      value.repositories.length > MAX_PRODUCT_BACKUP_REPOSITORIES) {
    return failure("Product backup identity, schema, compatibility, keys, or repository count is invalid.");
  }
  const repositories: ProductBackupRepositoryRecord[] = [];
  for (const candidate of value.repositories) {
    if (!record(candidate) || !exactKeys(candidate, [
      "repositoryId", "family", "schemaVersion", "generation", "recordCount", "byteLength", "contentHash", "serializedDocument",
    ]) || !identifier(candidate.repositoryId) || !identifier(candidate.family) || !nonnegativeInteger(candidate.schemaVersion) ||
        !nonnegativeInteger(candidate.generation) || !nonnegativeInteger(candidate.recordCount) ||
        !nonnegativeInteger(candidate.byteLength) || !hash(candidate.contentHash) || typeof candidate.serializedDocument !== "string" ||
        bytes(candidate.serializedDocument) !== candidate.byteLength ||
        candidate.contentHash !== hashCanonical({ version: "physics-sandbox-os.backup-record/1", family: candidate.family, document: candidate.serializedDocument })) {
      return failure("Product backup contains an invalid, unbounded, or hash-inconsistent repository record.");
    }
    try { validateSerializedJson(candidate.serializedDocument); } catch (error) { return failure(message(error)); }
    repositories.push(candidate as unknown as ProductBackupRepositoryRecord);
  }
  if (new Set(repositories.map((entry) => entry.repositoryId)).size !== repositories.length) return failure("Product backup repository identities are duplicated.");
  const document = value as unknown as ProductBackupDocument;
  if (bytes(canonicalJson(document)) > MAX_PRODUCT_BACKUP_BYTES) return failure("Product backup exceeds its byte bound.");
  const expected = hashCanonical({ version: "physics-sandbox-os.product-backup/1", backup: withoutBackupHash(document) });
  if (expected !== document.backupHash) return failure("Product backup hash is forged or stale.");
  return { ok: true, value: structuredClone(document) };
}

export async function stageProductRestore(input: {
  readonly sourceText: string;
  readonly targetProfileId: string;
  readonly targetApplicationVersion?: string;
  readonly targets: readonly ProductRestoreTargetSnapshot[];
  readonly adapters: readonly ProductRestoreAdapter[];
  readonly resolutions?: Readonly<Record<string, "replace" | "skip" | "cancel">>;
}): Promise<StagedProductRestore> {
  if (bytes(input.sourceText) > MAX_PRODUCT_BACKUP_BYTES) throw new Error("Product backup exceeds its byte bound.");
  const parsed = validateProductBackup(JSON.parse(input.sourceText) as unknown);
  if (!parsed.ok) throw new Error(parsed.error);
  requireIdentifier(input.targetProfileId, "target profile id");
  const targetApplicationVersion = input.targetApplicationVersion ?? APPLICATION_COMPATIBILITY_VERSION;
  const compatibility = assessApplicationCompatibility(targetApplicationVersion, parsed.value.applicationCompatibilityVersion);
  if (!compatibility.compatible) throw new Error(compatibility.reason);
  const adapters = new Map(input.adapters.map((adapter) => [adapter.repositoryId, adapter]));
  if (adapters.size !== input.adapters.length) throw new Error("Product restore adapters must have unique repository identities.");
  const targets = new Map(input.targets.map((target) => [target.repositoryId, target]));
  if (targets.size !== input.targets.length) throw new Error("Product restore target snapshots must have unique repository identities.");
  const operations: ProductRestoreOperation[] = [];
  for (const repository of parsed.value.repositories) {
    const adapter = adapters.get(repository.repositoryId);
    if (!adapter) throw new Error(`No restore adapter is registered for '${repository.repositoryId}'.`);
    await adapter.validate(repository.serializedDocument, repository.schemaVersion);
    const target = targets.get(repository.repositoryId) ?? { repositoryId: repository.repositoryId, generation: 0, contentHash: null };
    const resolution = target.contentHash === null ? "create" : input.resolutions?.[repository.repositoryId];
    if (resolution === "cancel" || (target.contentHash !== null && resolution === undefined)) {
      throw new Error(`Restore conflict for '${repository.repositoryId}' requires an explicit replace, skip, or cancel decision.`);
    }
    operations.push({
      repositoryId: repository.repositoryId,
      family: repository.family,
      sourceGeneration: repository.generation,
      expectedTargetGeneration: target.generation,
      action: resolution === "skip" ? "skip" : target.contentHash === null ? "create" : "replace",
      sourceContentHash: repository.contentHash,
    });
  }
  const base = {
    schemaVersion: PRODUCT_RESTORE_PLAN_SCHEMA_VERSION,
    targetProfileId: input.targetProfileId,
    targetApplicationVersion,
    backup: parsed.value,
    operations,
  };
  return { ...base, planHash: hashCanonical({ version: "physics-sandbox-os.product-restore-plan/1", plan: base }) };
}

export async function commitProductRestore(
  staged: StagedProductRestore,
  adapters: readonly ProductRestoreAdapter[],
): Promise<ProductRestoreExecutionResult> {
  const expectedPlanHash = hashCanonical({ version: "physics-sandbox-os.product-restore-plan/1", plan: withoutPlanHash(staged) });
  if (staged.planHash !== expectedPlanHash) return { ok: false, error: "Product restore plan hash is forged or stale.", rolledBackRepositoryIds: [] };
  const adapterMap = new Map(adapters.map((adapter) => [adapter.repositoryId, adapter]));
  const snapshots = new Map<string, Awaited<ReturnType<ProductRestoreAdapter["snapshot"]>>>();
  const committed: string[] = [];
  try {
    for (const operation of staged.operations) {
      if (operation.action === "skip") continue;
      const adapter = adapterMap.get(operation.repositoryId);
      const repository = staged.backup.repositories.find((entry) => entry.repositoryId === operation.repositoryId);
      if (!adapter || !repository) throw new Error(`Restore authority for '${operation.repositoryId}' is unavailable.`);
      const current = await adapter.snapshot(staged.targetProfileId);
      if (current.generation !== operation.expectedTargetGeneration) throw new Error(`Restore target '${operation.repositoryId}' changed after staging.`);
      snapshots.set(operation.repositoryId, current);
      await adapter.commit(staged.targetProfileId, repository.serializedDocument, operation.expectedTargetGeneration);
      committed.push(operation.repositoryId);
    }
    return { ok: true, committedRepositoryIds: committed, planHash: staged.planHash };
  } catch (error) {
    const rolledBack: string[] = [];
    for (const repositoryId of [...committed].reverse()) {
      const adapter = adapterMap.get(repositoryId);
      const snapshot = snapshots.get(repositoryId);
      if (!adapter || !snapshot) continue;
      try { await adapter.rollback(staged.targetProfileId, snapshot); rolledBack.push(repositoryId); } catch { /* surfaced by incomplete rollback list */ }
    }
    return { ok: false, error: message(error), rolledBackRepositoryIds: rolledBack };
  }
}

function validateSerializedJson(text: string): void {
  if (typeof text !== "string" || bytes(text) > MAX_PRODUCT_BACKUP_BYTES) throw new Error("Serialized backup record is invalid or oversized.");
  const parsed = JSON.parse(text) as unknown;
  if (containsUnsafeKey(parsed) || jsonDepth(parsed) > 64) throw new Error("Serialized backup record is unsafe or exceeds its depth bound.");
}

function jsonDepth(value: unknown, depth = 0): number {
  if (depth > 64 || value === null || typeof value !== "object") return depth;
  return Math.max(depth, ...Object.values(value).map((entry) => jsonDepth(entry, depth + 1)));
}

function containsUnsafeKey(value: unknown, depth = 0): boolean {
  if (depth > 64) return true;
  if (Array.isArray(value)) return value.some((entry) => containsUnsafeKey(entry, depth + 1));
  if (!record(value)) return false;
  return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key) || containsUnsafeKey(value[key], depth + 1));
}

function withoutBackupHash(value: ProductBackupDocument): Omit<ProductBackupDocument, "backupHash"> {
  const { backupHash, ...backup } = structuredClone(value);
  void backupHash;
  return backup;
}

function withoutPlanHash(value: StagedProductRestore): Omit<StagedProductRestore, "planHash"> {
  const { planHash, ...plan } = structuredClone(value);
  void planHash;
  return plan;
}

function requireIdentifier(value: string, label: string): void { if (!identifier(value)) throw new Error(`Product ${label} is invalid.`); }
function requireTimestamp(value: string): void { if (!timestamp(value)) throw new Error("Product backup timestamp is invalid."); }
function requireInteger(value: number, label: string): void { if (!nonnegativeInteger(value)) throw new Error(`Product ${label} is invalid.`); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function timestamp(value: unknown): value is string { return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value)); }
function semanticVersion(value: unknown): value is string { return typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(value); }
function nonnegativeInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function bytes(value: string): number { return new TextEncoder().encode(value).byteLength; }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean { const actual = Object.keys(value).sort(); const sorted = [...expected].sort(); return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]); }
function failure(error: string): { readonly ok: false; readonly error: string } { return { ok: false, error }; }
function message(error: unknown): string { return error instanceof Error ? error.message : "Product restore failed."; }
