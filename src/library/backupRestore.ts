import { canonicalStringify } from "../units/canonical";
import {
  validateLibraryDescriptor,
  type AuthoritativeLibraryDescriptor,
  type LibraryDocumentKind,
  type LibraryMutability
} from "./libraryItem";

export const LIBRARY_BACKUP_SCHEMA_VERSION = 1 as const;
export const LIBRARY_BACKUP_RECORD_SCHEMA_VERSION = 1 as const;
export const LIBRARY_RESTORE_PLAN_SCHEMA_VERSION = 1 as const;
export const LIBRARY_RESTORE_PLAN_HASH_VERSION = "mission-control.library-restore-plan/1" as const;
export const LIBRARY_RESTORE_AUTHORITY_HASH_VERSION = "mission-control.library-restore-authority/1" as const;
export const MAX_LIBRARY_BACKUP_RECORDS = 10_000;
export const MAX_LIBRARY_BACKUP_BYTES = 64 * 1024 * 1024;
export const MAX_LIBRARY_BACKUP_RECORD_BYTES = 8 * 1024 * 1024;
export const MAX_LIBRARY_BACKUP_DEPTH = 48;

export interface LibraryBackupRecord {
  readonly schemaVersion: typeof LIBRARY_BACKUP_RECORD_SCHEMA_VERSION;
  readonly documentKey: string;
  readonly repositoryId: string;
  readonly documentKind: LibraryDocumentKind;
  readonly documentId: string;
  readonly documentSchemaVersion: number;
  readonly mutability: LibraryMutability;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly serializedDocument: string;
}

export interface LibraryBackupDocument {
  readonly schemaVersion: typeof LIBRARY_BACKUP_SCHEMA_VERSION;
  readonly id: string;
  readonly appVersion: string;
  readonly createdAt: string;
  readonly sourceLibraryGeneration: number;
  readonly totalBytes: number;
  readonly records: readonly LibraryBackupRecord[];
  readonly backupHash: string;
}

export interface LibraryBackupRecordInput {
  readonly documentKey: string;
  readonly repositoryId: string;
  readonly documentKind: LibraryDocumentKind;
  readonly documentId: string;
  readonly documentSchemaVersion: number;
  readonly mutability: LibraryMutability;
  readonly serializedDocument: string;
}

export interface LibrarySchemaCompatibility {
  readonly documentKind: LibraryDocumentKind;
  readonly minimumSchemaVersion: number;
  readonly maximumSchemaVersion: number;
}

export interface LibraryRestoreDocumentAdapter {
  readonly id: string;
  readonly version: string;
  readonly documentKind: LibraryDocumentKind;
  /** Strict domain validator; normalized output must remain canonically identical to the input. */
  validate(document: unknown):
    | { readonly ok: true; readonly value: unknown; readonly documentId: string; readonly schemaVersion: number }
    | { readonly ok: false; readonly error: string };
  /** Required only when the caller offers the duplicate conflict decision. */
  cloneWithId?: (document: unknown, documentId: string) => unknown;
}

export interface LibraryRestoreAuthority {
  readonly backup: LibraryBackupDocument;
  readonly currentDescriptors: readonly AuthoritativeLibraryDescriptor[];
  readonly compatibility: readonly LibrarySchemaCompatibility[];
  readonly adapters: readonly LibraryRestoreDocumentAdapter[];
}

export type LibraryRestoreOperationAction =
  | "create"
  | "replace"
  | "duplicate"
  | "keep-existing"
  | "deduplicate-immutable";

export interface LibraryRestoreOperation {
  /** Backup identity from which this operation was derived. */
  readonly documentKey: string;
  /** Authoritative target identity; differs only for an explicit deep duplicate. */
  readonly targetDocumentKey: string;
  readonly action: LibraryRestoreOperationAction;
  readonly record: LibraryBackupRecord;
  readonly existingDocumentKey: string | null;
  readonly duplicateDocumentId: string | null;
}

export interface LibraryRestoreConflict {
  readonly documentKey: string;
  readonly reason: "mutable-identity" | "content-mismatch" | "incompatible-schema";
  readonly existingDocumentKey: string | null;
  readonly record: LibraryBackupRecord;
  readonly allowedDecisions: readonly ("keep-existing" | "replace" | "duplicate" | "cancel")[];
}

export interface StagedLibraryRestore {
  readonly schemaVersion: typeof LIBRARY_RESTORE_PLAN_SCHEMA_VERSION;
  readonly id: string;
  readonly sourceBackupId: string;
  readonly backupHash: string;
  readonly authorityHash: string;
  readonly expectedLibraryGeneration: number;
  readonly status: "requires-decisions" | "ready" | "cancelled";
  readonly operations: readonly LibraryRestoreOperation[];
  readonly conflicts: readonly LibraryRestoreConflict[];
  readonly totalWriteBytes: number;
  readonly planHash: string;
}

export interface LibraryConflictDecision {
  readonly documentKey: string;
  readonly decision: "keep-existing" | "replace" | "duplicate" | "cancel";
  readonly duplicateDocumentId?: string;
  readonly duplicateDocumentKey?: string;
}

export class LibraryStorageError extends Error {
  public constructor(
    public readonly code: "quota" | "blocked" | "interrupted" | "write-failure",
    message: string
  ) {
    super(message);
    this.name = "LibraryStorageError";
  }
}

export interface LibraryRestoreCommitter {
  readonly storageKind: "memory" | "indexeddb";
  readonly durable: boolean;
  getGeneration(): Promise<number>;
  commitAtomic(request: LibraryRestoreAtomicCommitRequest): Promise<void>;
}

export interface LibraryRestoreAtomicCommitRequest {
  readonly expectedGeneration: number;
  readonly planHash: string;
  readonly plan: StagedLibraryRestore;
}

export interface LibraryRestoreCommitEvidence {
  readonly authority: LibraryRestoreAuthority;
  readonly decisions: readonly LibraryConflictDecision[];
}

export type LibraryRestoreExecutionResult =
  | { readonly ok: true; readonly status: "committed"; readonly durable: boolean; readonly storageKind: "memory" | "indexeddb" }
  | {
      readonly ok: false;
      readonly status: "failed" | "recovery-required";
      readonly code: "quota" | "blocked" | "interrupted" | "write-failure" | "stale-generation";
      readonly error: string;
      readonly retryable: boolean;
    };

export function createLibraryBackup(input: {
  readonly id: string;
  readonly appVersion: string;
  readonly createdAt: string;
  readonly sourceLibraryGeneration: number;
  readonly authoritativeInventoryKeys: readonly string[];
  readonly records: readonly LibraryBackupRecordInput[];
}): LibraryBackupDocument {
  if (input.records.length > MAX_LIBRARY_BACKUP_RECORDS || input.authoritativeInventoryKeys.length > MAX_LIBRARY_BACKUP_RECORDS) {
    throw new Error(`Library backup cannot exceed ${MAX_LIBRARY_BACKUP_RECORDS} records.`);
  }
  const inventory = [...input.authoritativeInventoryKeys].sort();
  const recordKeys = input.records.map((record) => record.documentKey).sort();
  if (new Set(inventory).size !== inventory.length || new Set(recordKeys).size !== recordKeys.length ||
    inventory.length !== recordKeys.length || inventory.some((key, index) => key !== recordKeys[index])) {
    throw new Error("Library backup records must exactly match the complete authoritative inventory.");
  }
  const records = input.records.map(createBackupRecord).sort((left, right) => left.documentKey.localeCompare(right.documentKey));
  const totalBytes = records.reduce((total, record) => total + record.byteLength, 0);
  if (!Number.isSafeInteger(totalBytes) || totalBytes > MAX_LIBRARY_BACKUP_BYTES) throw new Error(`Library backup exceeds ${MAX_LIBRARY_BACKUP_BYTES} bytes.`);
  const unsigned = {
    schemaVersion: LIBRARY_BACKUP_SCHEMA_VERSION,
    id: input.id,
    appVersion: input.appVersion,
    createdAt: input.createdAt,
    sourceLibraryGeneration: input.sourceLibraryGeneration,
    totalBytes,
    records
  };
  const candidate: LibraryBackupDocument = { ...unsigned, backupHash: hashBackupValue(unsigned) };
  const validated = validateLibraryBackup(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

export function validateLibraryBackup(value: unknown):
  | { readonly ok: true; readonly value: LibraryBackupDocument }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "appVersion", "createdAt", "sourceLibraryGeneration", "totalBytes", "records", "backupHash"]) ||
    value.schemaVersion !== LIBRARY_BACKUP_SCHEMA_VERSION || !isIdentifier(value.id) || !isText(value.appVersion, 80) || !isIsoTimestamp(value.createdAt) ||
    !isNonnegativeSafeInteger(value.sourceLibraryGeneration) || !isNonnegativeSafeInteger(value.totalBytes) ||
    !Array.isArray(value.records) || value.records.length > MAX_LIBRARY_BACKUP_RECORDS || !isText(value.backupHash, 256)) {
    return { ok: false, error: "Library backup is malformed or exceeds its record bounds." };
  }
  const records: LibraryBackupRecord[] = [];
  for (const candidate of value.records) {
    const parsed = validateBackupRecord(candidate);
    if (!parsed.ok) return parsed;
    records.push(parsed.value);
  }
  if (new Set(records.map((record) => record.documentKey)).size !== records.length) return { ok: false, error: "Backup document keys must be unique." };
  const totalBytes = records.reduce((total, record) => total + record.byteLength, 0);
  if (totalBytes !== value.totalBytes || totalBytes > MAX_LIBRARY_BACKUP_BYTES) return { ok: false, error: "Backup totalBytes does not match its records." };
  const unsigned = {
    schemaVersion: LIBRARY_BACKUP_SCHEMA_VERSION,
    id: value.id,
    appVersion: value.appVersion,
    createdAt: value.createdAt,
    sourceLibraryGeneration: value.sourceLibraryGeneration,
    totalBytes,
    records
  };
  if (hashBackupValue(unsigned) !== value.backupHash) return { ok: false, error: "Backup hash verification failed." };
  return { ok: true, value: { ...unsigned, backupHash: value.backupHash } };
}

export function stageLibraryRestore(input: {
  readonly id: string;
  readonly backup: LibraryBackupDocument;
  readonly currentDescriptors: readonly AuthoritativeLibraryDescriptor[];
  readonly compatibility: readonly LibrarySchemaCompatibility[];
  readonly adapters: readonly LibraryRestoreDocumentAdapter[];
  readonly expectedLibraryGeneration: number;
}): StagedLibraryRestore {
  const backup = validateLibraryBackup(input.backup);
  if (!backup.ok) throw new Error(backup.error);
  if (!isIdentifier(input.id) || !isNonnegativeSafeInteger(input.expectedLibraryGeneration)) throw new Error("Restore plan identity or generation is invalid.");
  if (input.currentDescriptors.length > MAX_LIBRARY_BACKUP_RECORDS) throw new Error(`Current library cannot exceed ${MAX_LIBRARY_BACKUP_RECORDS} descriptors.`);
  const descriptors = input.currentDescriptors.map((descriptor) => validateLibraryDescriptor(descriptor));
  const invalidDescriptor = descriptors.find((descriptor) => !descriptor.ok);
  if (invalidDescriptor && !invalidDescriptor.ok) throw new Error(invalidDescriptor.error);
  const normalizedDescriptors = descriptors.flatMap((descriptor) => descriptor.ok ? [descriptor.value] : []);
  if (new Set(normalizedDescriptors.map((descriptor) => descriptor.documentKey)).size !== normalizedDescriptors.length) {
    throw new Error("Current library descriptors must have unique document keys.");
  }
  if (!validateCompatibilityEntries(input.compatibility)) throw new Error("Library restore compatibility ranges are malformed or duplicated.");
  const adapters = validateAdapterRegistry(input.adapters);
  for (const record of backup.value.records) validateRecordWithAdapter(record, adapters);
  const current = new Map(normalizedDescriptors.map((descriptor) => [descriptor.documentKey, descriptor]));
  const compatibility = new Map(input.compatibility.map((item) => [item.documentKind, item]));
  const operations: LibraryRestoreOperation[] = [];
  const conflicts: LibraryRestoreConflict[] = [];
  for (const record of backup.value.records) {
    const supported = compatibility.get(record.documentKind);
    const existing = current.get(record.documentKey) ?? null;
    if (!supported || record.documentSchemaVersion < supported.minimumSchemaVersion || record.documentSchemaVersion > supported.maximumSchemaVersion) {
      conflicts.push({
        documentKey: record.documentKey,
        reason: "incompatible-schema",
        existingDocumentKey: existing?.documentKey ?? null,
        record,
        allowedDecisions: ["keep-existing", "cancel"]
      });
      continue;
    }
    if (!existing) {
      const immutableMatch = record.mutability === "immutable-content-addressed" ? normalizedDescriptors.find((descriptor) =>
        descriptor.documentKind === record.documentKind && descriptor.mutability === "immutable-content-addressed" &&
        descriptor.contentHash === record.contentHash) ?? null : null;
      if (immutableMatch) {
        operations.push({
          documentKey: record.documentKey,
          targetDocumentKey: record.documentKey,
          action: "deduplicate-immutable",
          record,
          existingDocumentKey: immutableMatch.documentKey,
          duplicateDocumentId: null
        });
        continue;
      }
      operations.push({
        documentKey: record.documentKey,
        targetDocumentKey: record.documentKey,
        action: "create",
        record,
        existingDocumentKey: null,
        duplicateDocumentId: null
      });
      continue;
    }
    if (existing.contentHash === record.contentHash && record.mutability === "immutable-content-addressed" &&
      existing.mutability === "immutable-content-addressed") {
      operations.push({
        documentKey: record.documentKey,
        targetDocumentKey: record.documentKey,
        action: "deduplicate-immutable",
        record,
        existingDocumentKey: existing.documentKey,
        duplicateDocumentId: null
      });
      continue;
    }
    conflicts.push({
      documentKey: record.documentKey,
      reason: existing.contentHash === record.contentHash ? "mutable-identity" : "content-mismatch",
      existingDocumentKey: existing.documentKey,
      record,
      allowedDecisions: record.mutability === "mutable" && existing.mutability === "mutable"
        ? ["keep-existing", "replace", "duplicate", "cancel"]
        : ["keep-existing", "duplicate", "cancel"]
    });
  }
  const authorityHash = hashRestoreAuthority({
    backup: backup.value,
    currentDescriptors: normalizedDescriptors,
    compatibility: input.compatibility,
    adapters: input.adapters,
  });
  const unsigned = {
    schemaVersion: LIBRARY_RESTORE_PLAN_SCHEMA_VERSION,
    id: input.id,
    sourceBackupId: backup.value.id,
    backupHash: backup.value.backupHash,
    authorityHash,
    expectedLibraryGeneration: input.expectedLibraryGeneration,
    status: conflicts.length === 0 ? "ready" : "requires-decisions",
    operations,
    conflicts,
    totalWriteBytes: writeBytes(operations)
  } as const;
  const plan: StagedLibraryRestore = { ...unsigned, planHash: hashRestorePlan(unsigned) };
  const validatedPlan = validateStagedLibraryRestore(plan);
  if (!validatedPlan.ok) throw new Error(validatedPlan.error);
  return validatedPlan.value;
}

export function validateStagedLibraryRestore(value: unknown):
  | { readonly ok: true; readonly value: StagedLibraryRestore }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "sourceBackupId", "backupHash", "authorityHash", "expectedLibraryGeneration",
    "status", "operations", "conflicts", "totalWriteBytes", "planHash"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== LIBRARY_RESTORE_PLAN_SCHEMA_VERSION || !isIdentifier(value.id) ||
    !isIdentifier(value.sourceBackupId) || !isRestoreHash(value.backupHash) || !isRestoreHash(value.authorityHash) ||
    !isRestoreHash(value.planHash) || !isNonnegativeSafeInteger(value.expectedLibraryGeneration) ||
    !["requires-decisions", "ready", "cancelled"].includes(String(value.status)) || !Array.isArray(value.operations) ||
    value.operations.length > MAX_LIBRARY_BACKUP_RECORDS || !Array.isArray(value.conflicts) || value.conflicts.length > MAX_LIBRARY_BACKUP_RECORDS ||
    !isNonnegativeSafeInteger(value.totalWriteBytes)) {
    return { ok: false, error: "Staged library restore is malformed or exceeds its bounds." };
  }
  const operations: LibraryRestoreOperation[] = [];
  for (const candidate of value.operations) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, [
      "documentKey", "targetDocumentKey", "action", "record", "existingDocumentKey", "duplicateDocumentId"
    ]) || !isIdentifier(candidate.documentKey) || !isIdentifier(candidate.targetDocumentKey) ||
      !RESTORE_ACTIONS.includes(candidate.action as LibraryRestoreOperationAction) ||
      (candidate.existingDocumentKey !== null && !isIdentifier(candidate.existingDocumentKey)) ||
      (candidate.duplicateDocumentId !== null && !isIdentifier(candidate.duplicateDocumentId))) {
      return { ok: false, error: "Staged library restore operation is malformed." };
    }
    const record = validateBackupRecord(candidate.record);
    const duplicate = candidate.action === "duplicate";
    if (!record.ok || record.value.documentKey !== candidate.targetDocumentKey ||
      (duplicate && (candidate.duplicateDocumentId === null || candidate.targetDocumentKey === candidate.documentKey ||
        record.value.documentId !== candidate.duplicateDocumentId)) ||
      (!duplicate && (candidate.duplicateDocumentId !== null || candidate.targetDocumentKey !== candidate.documentKey))) {
      return { ok: false, error: record.ok ? "Restore operation identity or duplicate metadata is inconsistent." : record.error };
    }
    operations.push({
      documentKey: candidate.documentKey,
      targetDocumentKey: candidate.targetDocumentKey,
      action: candidate.action as LibraryRestoreOperationAction,
      record: record.value,
      existingDocumentKey: candidate.existingDocumentKey as string | null,
      duplicateDocumentId: candidate.duplicateDocumentId as string | null
    });
  }
  const conflicts: LibraryRestoreConflict[] = [];
  for (const candidate of value.conflicts) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["documentKey", "reason", "existingDocumentKey", "record", "allowedDecisions"]) ||
      !isIdentifier(candidate.documentKey) || !["mutable-identity", "content-mismatch", "incompatible-schema"].includes(String(candidate.reason)) ||
      (candidate.existingDocumentKey !== null && !isIdentifier(candidate.existingDocumentKey)) ||
      !isDecisionArray(candidate.allowedDecisions)) {
      return { ok: false, error: "Staged library restore conflict is malformed." };
    }
    const record = validateBackupRecord(candidate.record);
    if (!record.ok || record.value.documentKey !== candidate.documentKey) {
      return { ok: false, error: record.ok ? "Restore conflict document identity is inconsistent." : record.error };
    }
    conflicts.push({
      documentKey: candidate.documentKey,
      reason: candidate.reason as LibraryRestoreConflict["reason"],
      existingDocumentKey: candidate.existingDocumentKey as string | null,
      record: record.value,
      allowedDecisions: [...candidate.allowedDecisions] as LibraryRestoreConflict["allowedDecisions"]
    });
  }
  const operationKeys = operations.map((operation) => operation.documentKey);
  const operationTargets = operations.map((operation) => operation.targetDocumentKey);
  const conflictKeys = conflicts.map((conflict) => conflict.documentKey);
  const duplicateIds = operations.flatMap((operation) => operation.duplicateDocumentId === null ? [] : [operation.duplicateDocumentId]);
  if (new Set(operationKeys).size !== operationKeys.length || new Set(operationTargets).size !== operationTargets.length ||
    new Set(conflictKeys).size !== conflictKeys.length ||
    new Set(duplicateIds).size !== duplicateIds.length || operationKeys.some((key) => conflictKeys.includes(key)) ||
    value.totalWriteBytes !== writeBytes(operations) ||
    (value.status === "requires-decisions" && conflicts.length === 0) ||
    (value.status === "ready" && conflicts.length > 0) ||
    (value.status === "cancelled" && (operations.length > 0 || conflicts.length === 0))) {
    return { ok: false, error: "Staged library restore status, identities, or byte accounting is inconsistent." };
  }
  const unsigned = {
    schemaVersion: LIBRARY_RESTORE_PLAN_SCHEMA_VERSION,
    id: value.id,
    sourceBackupId: value.sourceBackupId,
    backupHash: value.backupHash,
    authorityHash: value.authorityHash,
    expectedLibraryGeneration: value.expectedLibraryGeneration as number,
    status: value.status as StagedLibraryRestore["status"],
    operations,
    conflicts,
    totalWriteBytes: value.totalWriteBytes as number
  } as const;
  if (hashRestorePlan(unsigned) !== value.planHash) {
    return { ok: false, error: "Staged library restore plan hash does not match its exact authority, operations, conflicts, and generation." };
  }
  return {
    ok: true,
    value: { ...unsigned, planHash: value.planHash }
  };
}

export function resolveLibraryRestoreConflicts(
  plan: StagedLibraryRestore,
  decisions: readonly LibraryConflictDecision[],
  authority: LibraryRestoreAuthority,
): StagedLibraryRestore {
  const validatedPlan = validateStagedLibraryRestore(plan);
  if (!validatedPlan.ok) throw new Error(validatedPlan.error);
  plan = validatedPlan.value;
  const authoritativePlan = restageFromAuthority(plan.id, plan.expectedLibraryGeneration, authority);
  if (!sameCanonicalPlan(plan, authoritativePlan)) {
    throw new Error("Restore plan does not match its exact backup, current library, compatibility, and adapter authority.");
  }
  if (plan.status !== "requires-decisions") throw new Error("Restore plan has no unresolved conflicts.");
  const adapters = validateAdapterRegistry(authority.adapters);
  const occupiedKeys = new Set(authority.currentDescriptors.map((descriptor) => descriptor.documentKey));
  const occupiedIdentities = new Set(authority.currentDescriptors.map((descriptor) =>
    `${descriptor.documentKind}:${descriptor.documentId}`));
  const byKey = new Map(decisions.map((decision) => [decision.documentKey, decision]));
  if (byKey.size !== decisions.length) throw new Error("Restore conflict decisions must have unique document keys.");
  if (decisions.length !== plan.conflicts.length || decisions.some((decision) => !plan.conflicts.some((conflict) => conflict.documentKey === decision.documentKey))) {
    throw new Error("Restore conflict decisions must exactly match the unresolved conflict set.");
  }
  const operations = [...plan.operations];
  for (const conflict of plan.conflicts) {
    const decision = byKey.get(conflict.documentKey);
    if (!decision || !conflict.allowedDecisions.includes(decision.decision)) throw new Error(`Missing or unsupported decision for '${conflict.documentKey}'.`);
    if (decision.decision === "cancel") {
      const cancelled = finalizeRestorePlan({
        ...withoutPlanHash(plan), status: "cancelled" as const, operations: [], totalWriteBytes: 0
      });
      const validatedCancelled = validateStagedLibraryRestore(cancelled);
      if (!validatedCancelled.ok) throw new Error(validatedCancelled.error);
      return validatedCancelled.value;
    }
    if (decision.decision === "duplicate" &&
        (!isIdentifier(decision.duplicateDocumentId) || !isIdentifier(decision.duplicateDocumentKey))) {
      throw new Error(`Duplicate decision for '${conflict.documentKey}' requires a new document id and document key.`);
    }
    let record = conflict.record;
    let targetDocumentKey = conflict.documentKey;
    if (decision.decision === "duplicate") {
      const duplicateDocumentId = decision.duplicateDocumentId!;
      targetDocumentKey = decision.duplicateDocumentKey!;
      const identity = `${conflict.record.documentKind}:${duplicateDocumentId}`;
      if (targetDocumentKey === conflict.documentKey || occupiedKeys.has(targetDocumentKey) ||
          occupiedIdentities.has(identity) || operations.some((operation) =>
            operation.targetDocumentKey === targetDocumentKey ||
            `${operation.record.documentKind}:${operation.record.documentId}` === identity)) {
        throw new Error(`Duplicate target '${targetDocumentKey}' / '${identity}' already exists in the authoritative library or staged operations.`);
      }
      record = duplicateRecordWithAdapter(conflict.record, targetDocumentKey, duplicateDocumentId, adapters);
      occupiedKeys.add(targetDocumentKey);
      occupiedIdentities.add(identity);
    }
    operations.push({
      documentKey: conflict.documentKey,
      targetDocumentKey,
      action: decision.decision,
      record,
      existingDocumentKey: conflict.existingDocumentKey,
      duplicateDocumentId: decision.decision === "duplicate" ? decision.duplicateDocumentId ?? null : null
    });
  }
  const resolved = finalizeRestorePlan({
    ...withoutPlanHash(plan),
    status: "ready" as const,
    operations,
    conflicts: [],
    totalWriteBytes: writeBytes(operations)
  });
  const validatedResolved = validateStagedLibraryRestore(resolved);
  if (!validatedResolved.ok) throw new Error(validatedResolved.error);
  return validatedResolved.value;
}

export async function executeStagedLibraryRestore(
  plan: StagedLibraryRestore,
  committer: LibraryRestoreCommitter,
  evidence: LibraryRestoreCommitEvidence,
): Promise<LibraryRestoreExecutionResult> {
  const validated = validateStagedLibraryRestore(plan);
  if (!validated.ok || validated.value.status !== "ready") {
    return { ok: false, status: "failed", code: "write-failure", error: validated.ok ? "Restore plan is not ready to commit." : validated.error, retryable: false };
  }
  try {
    const base = restageFromAuthority(validated.value.id, validated.value.expectedLibraryGeneration, evidence.authority);
    const authoritative = base.status === "requires-decisions"
      ? resolveLibraryRestoreConflicts(base, evidence.decisions, evidence.authority)
      : evidence.decisions.length === 0 ? base : null;
    if (!authoritative || !sameCanonicalPlan(validated.value, authoritative)) {
      return {
        ok: false,
        status: "failed",
        code: "write-failure",
        error: "Restore plan is not derived from the exact supplied backup, target inventory, decisions, and adapters.",
        retryable: false
      };
    }
    const generation = await committer.getGeneration();
    if (generation !== validated.value.expectedLibraryGeneration) {
      return { ok: false, status: "failed", code: "stale-generation", error: "Library changed after restore staging.", retryable: true };
    }
    await committer.commitAtomic({
      expectedGeneration: validated.value.expectedLibraryGeneration,
      planHash: validated.value.planHash,
      plan: cloneRestorePlan(validated.value),
    });
    return { ok: true, status: "committed", durable: committer.durable, storageKind: committer.storageKind };
  } catch (error) {
    const failure = error instanceof LibraryStorageError ? error : new LibraryStorageError("write-failure", errorMessage(error));
    return {
      ok: false,
      status: failure.code === "interrupted" ? "recovery-required" : "failed",
      code: failure.code,
      error: failure.message,
      retryable: true
    };
  }
}

export function hashStagedLibraryRestore(
  plan: Omit<StagedLibraryRestore, "planHash"> | StagedLibraryRestore,
): string {
  return hashRestorePlan(withoutPlanHash(plan));
}

function restageFromAuthority(
  id: string,
  expectedLibraryGeneration: number,
  authority: LibraryRestoreAuthority,
): StagedLibraryRestore {
  return stageLibraryRestore({
    id,
    expectedLibraryGeneration,
    backup: authority.backup,
    currentDescriptors: authority.currentDescriptors,
    compatibility: authority.compatibility,
    adapters: authority.adapters,
  });
}

function validateAdapterRegistry(
  adapters: readonly LibraryRestoreDocumentAdapter[],
): ReadonlyMap<LibraryDocumentKind, LibraryRestoreDocumentAdapter> {
  if (!Array.isArray(adapters) || adapters.length === 0 || adapters.length > DOCUMENT_KINDS.length) {
    throw new Error("Library restore requires a bounded nonempty per-kind document adapter registry.");
  }
  const result = new Map<LibraryDocumentKind, LibraryRestoreDocumentAdapter>();
  const identities = new Set<string>();
  for (const adapter of adapters) {
    if (!adapter || !DOCUMENT_KINDS.includes(adapter.documentKind) || !isIdentifier(adapter.id) ||
        !isAdapterVersion(adapter.version) || typeof adapter.validate !== "function" ||
        (adapter.cloneWithId !== undefined && typeof adapter.cloneWithId !== "function") ||
        result.has(adapter.documentKind) || identities.has(`${adapter.id}:${adapter.version}`)) {
      throw new Error("Library restore document adapters are malformed, duplicated, or ambiguous.");
    }
    result.set(adapter.documentKind, adapter);
    identities.add(`${adapter.id}:${adapter.version}`);
  }
  return result;
}

function validateRecordWithAdapter(
  record: LibraryBackupRecord,
  adapters: ReadonlyMap<LibraryDocumentKind, LibraryRestoreDocumentAdapter>,
): { readonly adapter: LibraryRestoreDocumentAdapter; readonly document: unknown } {
  const adapter = adapters.get(record.documentKind);
  if (!adapter) throw new Error(`No authoritative restore adapter is registered for '${record.documentKind}'.`);
  const parsed = parseSerializedDocument(record.serializedDocument);
  const validation = adapter.validate(cloneJsonValue(parsed));
  if (!validation.ok) throw new Error(`Backup record '${record.documentKey}' failed '${adapter.id}' validation: ${validation.error}`);
  if (validation.documentId !== record.documentId || validation.schemaVersion !== record.documentSchemaVersion ||
      canonicalStringify(validation.value) !== canonicalStringify(parsed)) {
    throw new Error(`Backup record '${record.documentKey}' contradicts its authoritative nested document identity, schema, or exact validated content.`);
  }
  return { adapter, document: cloneJsonValue(validation.value) };
}

function duplicateRecordWithAdapter(
  source: LibraryBackupRecord,
  targetDocumentKey: string,
  targetDocumentId: string,
  adapters: ReadonlyMap<LibraryDocumentKind, LibraryRestoreDocumentAdapter>,
): LibraryBackupRecord {
  const validated = validateRecordWithAdapter(source, adapters);
  if (!validated.adapter.cloneWithId) {
    throw new Error(`Restore adapter '${validated.adapter.id}' cannot create deep-independent duplicate identities.`);
  }
  const cloned = validated.adapter.cloneWithId(cloneJsonValue(validated.document), targetDocumentId);
  validateJsonNode(cloned, 0);
  const revalidated = validated.adapter.validate(cloneJsonValue(cloned));
  if (!revalidated.ok || revalidated.documentId !== targetDocumentId ||
      revalidated.schemaVersion !== source.documentSchemaVersion ||
      canonicalStringify(revalidated.value) !== canonicalStringify(cloned)) {
    throw new Error(`Restore adapter '${validated.adapter.id}' produced an invalid or identity-inconsistent duplicate.`);
  }
  return createBackupRecord({
    documentKey: targetDocumentKey,
    repositoryId: source.repositoryId,
    documentKind: source.documentKind,
    documentId: targetDocumentId,
    documentSchemaVersion: source.documentSchemaVersion,
    mutability: source.mutability,
    serializedDocument: canonicalStringify(revalidated.value),
  });
}

function hashRestoreAuthority(authority: LibraryRestoreAuthority): string {
  const backup = validateLibraryBackup(authority.backup);
  if (!backup.ok) throw new Error(backup.error);
  const descriptors = authority.currentDescriptors.map((descriptor) => {
    const parsed = validateLibraryDescriptor(descriptor);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.value;
  }).sort((left, right) => left.documentKey.localeCompare(right.documentKey));
  if (!validateCompatibilityEntries(authority.compatibility)) {
    throw new Error("Library restore compatibility ranges are malformed or duplicated.");
  }
  validateAdapterRegistry(authority.adapters);
  return `${LIBRARY_RESTORE_AUTHORITY_HASH_VERSION}:fnv1a32:${fnv1a32(canonicalStringify({
    backupId: backup.value.id,
    backupHash: backup.value.backupHash,
    descriptors,
    compatibility: [...authority.compatibility].sort((left, right) => left.documentKind.localeCompare(right.documentKind)),
    adapters: authority.adapters.map((adapter) => ({
      id: adapter.id,
      version: adapter.version,
      documentKind: adapter.documentKind,
      duplicateSupported: typeof adapter.cloneWithId === "function",
    })).sort((left, right) => left.documentKind.localeCompare(right.documentKind)),
  }))}`;
}

function hashRestorePlan(plan: Omit<StagedLibraryRestore, "planHash">): string {
  return `${LIBRARY_RESTORE_PLAN_HASH_VERSION}:fnv1a32:${fnv1a32(canonicalStringify(plan))}`;
}

function finalizeRestorePlan(plan: Omit<StagedLibraryRestore, "planHash">): StagedLibraryRestore {
  return { ...plan, planHash: hashRestorePlan(plan) };
}

function withoutPlanHash(
  plan: Omit<StagedLibraryRestore, "planHash"> | StagedLibraryRestore,
): Omit<StagedLibraryRestore, "planHash"> {
  const { planHash: discarded, ...unsigned } = plan as StagedLibraryRestore;
  void discarded;
  return unsigned;
}

function sameCanonicalPlan(left: StagedLibraryRestore, right: StagedLibraryRestore): boolean {
  return canonicalStringify(left) === canonicalStringify(right);
}

function cloneRestorePlan(plan: StagedLibraryRestore): StagedLibraryRestore {
  return cloneJsonValue(plan);
}

function parseSerializedDocument(text: string): unknown {
  validateSerializedJson(text);
  return JSON.parse(text) as unknown;
}

function cloneJsonValue<T>(value: T): T {
  return JSON.parse(canonicalStringify(value)) as T;
}

function validateCompatibilityEntries(value: readonly LibrarySchemaCompatibility[]): boolean {
  return value.length <= DOCUMENT_KINDS.length && value.every((item) => DOCUMENT_KINDS.includes(item.documentKind) &&
    isNonnegativeSafeInteger(item.minimumSchemaVersion) && isNonnegativeSafeInteger(item.maximumSchemaVersion) &&
    item.minimumSchemaVersion <= item.maximumSchemaVersion) && new Set(value.map((item) => item.documentKind)).size === value.length;
}

function isDecisionArray(value: unknown): value is LibraryRestoreConflict["allowedDecisions"] {
  return Array.isArray(value) && value.length > 0 && value.length <= 4 && value.includes("cancel") &&
    value.every((decision) => RESTORE_DECISIONS.includes(decision as LibraryConflictDecision["decision"])) && new Set(value).size === value.length;
}

function createBackupRecord(input: LibraryBackupRecordInput): LibraryBackupRecord {
  if (!isIdentifier(input.documentKey) || !isIdentifier(input.repositoryId) || !isIdentifier(input.documentId) ||
    !DOCUMENT_KINDS.includes(input.documentKind) || !isNonnegativeSafeInteger(input.documentSchemaVersion) ||
    !["mutable", "immutable-content-addressed"].includes(input.mutability)) {
    throw new Error("Backup record identity or schema metadata is invalid.");
  }
  validateSerializedJson(input.serializedDocument);
  const byteLength = new TextEncoder().encode(input.serializedDocument).byteLength;
  if (byteLength > MAX_LIBRARY_BACKUP_RECORD_BYTES) throw new Error(`Backup record '${input.documentKey}' exceeds ${MAX_LIBRARY_BACKUP_RECORD_BYTES} bytes.`);
  return {
    schemaVersion: LIBRARY_BACKUP_RECORD_SCHEMA_VERSION,
    documentKey: input.documentKey,
    repositoryId: input.repositoryId,
    documentKind: input.documentKind,
    documentId: input.documentId,
    documentSchemaVersion: input.documentSchemaVersion,
    mutability: input.mutability,
    contentHash: hashSerializedDocument(input.serializedDocument),
    byteLength,
    serializedDocument: input.serializedDocument
  };
}

function validateBackupRecord(value: unknown):
  | { readonly ok: true; readonly value: LibraryBackupRecord }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "documentKey", "repositoryId", "documentKind", "documentId", "documentSchemaVersion", "mutability", "contentHash",
    "byteLength", "serializedDocument"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== LIBRARY_BACKUP_RECORD_SCHEMA_VERSION ||
    !isIdentifier(value.documentKey) || !isIdentifier(value.repositoryId) || !isIdentifier(value.documentId) ||
    !DOCUMENT_KINDS.includes(value.documentKind as LibraryDocumentKind) || !isNonnegativeSafeInteger(value.documentSchemaVersion) ||
    !["mutable", "immutable-content-addressed"].includes(String(value.mutability)) ||
    !isText(value.contentHash, 256) || !isNonnegativeSafeInteger(value.byteLength) || typeof value.serializedDocument !== "string") {
    return { ok: false, error: "Backup record is malformed." };
  }
  try {
    validateSerializedJson(value.serializedDocument);
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
  const bytes = new TextEncoder().encode(value.serializedDocument).byteLength;
  if (bytes !== value.byteLength || bytes > MAX_LIBRARY_BACKUP_RECORD_BYTES || hashSerializedDocument(value.serializedDocument) !== value.contentHash) {
    return { ok: false, error: "Backup record byte length or content hash is invalid." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: LIBRARY_BACKUP_RECORD_SCHEMA_VERSION,
      documentKey: value.documentKey,
      repositoryId: value.repositoryId,
      documentKind: value.documentKind as LibraryDocumentKind,
      documentId: value.documentId,
      documentSchemaVersion: value.documentSchemaVersion as number,
      mutability: value.mutability as LibraryMutability,
      contentHash: value.contentHash,
      byteLength: bytes,
      serializedDocument: value.serializedDocument
    }
  };
}

function writeBytes(operations: readonly LibraryRestoreOperation[]): number {
  return operations.reduce((total, operation) => operation.action === "keep-existing" || operation.action === "deduplicate-immutable"
    ? total : total + operation.record.byteLength, 0);
}

function validateSerializedJson(text: string): void {
  if (new TextEncoder().encode(text).byteLength > MAX_LIBRARY_BACKUP_RECORD_BYTES) throw new Error("Serialized backup document exceeds its byte bound.");
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Serialized backup document is not valid JSON.");
  }
  validateJsonNode(value, 0);
}

function validateJsonNode(value: unknown, depth: number): void {
  if (depth > MAX_LIBRARY_BACKUP_DEPTH) throw new Error(`Serialized backup document exceeds depth ${MAX_LIBRARY_BACKUP_DEPTH}.`);
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Serialized backup document contains a non-finite number.");
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => validateJsonNode(item, depth + 1));
    return;
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) throw new Error(`Serialized backup document contains unsafe key '${key}'.`);
      validateJsonNode(item, depth + 1);
    }
    return;
  }
  throw new Error(`Serialized backup document contains unsupported ${typeof value} data.`);
}

export function hashSerializedDocument(text: string): string {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new Error("Cannot hash invalid JSON document.");
  }
  return `mission-control.library-document/1:fnv1a32:${fnv1a32(canonicalStringify(value))}`;
}

function hashBackupValue(value: unknown): string {
  return `mission-control.library-backup/1:fnv1a32:${fnv1a32(canonicalStringify(value))}`;
}

function fnv1a32(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value) && Number.isFinite(Date.parse(value));
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 200 && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRestoreHash(value: unknown): value is string {
  return typeof value === "string" &&
    /^mission-control\.library-[a-z-]+\/1:fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function isAdapterVersion(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 &&
    /^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

const DOCUMENT_KINDS: readonly LibraryDocumentKind[] = [
  "experiment", "studio", "comparison", "study", "challenge", "mission", "mission-execution", "uncertainty-run", "optimization-run",
  "script", "extension", "lab-pack", "lab-book", "story", "report", "reference-catalog", "library-organization", "workspace-layout"
];

const RESTORE_ACTIONS: readonly LibraryRestoreOperationAction[] = [
  "create", "replace", "duplicate", "keep-existing", "deduplicate-immutable"
];

const RESTORE_DECISIONS: readonly LibraryConflictDecision["decision"][] = ["keep-existing", "replace", "duplicate", "cancel"];
