import { describe, expect, it } from "vitest";
import {
  LibraryStorageError,
  createLibraryBackup,
  executeStagedLibraryRestore,
  hashStagedLibraryRestore,
  resolveLibraryRestoreConflicts,
  stageLibraryRestore,
  validateLibraryBackup,
  validateStagedLibraryRestore,
  type LibraryBackupDocument,
  type LibraryConflictDecision,
  type LibraryRestoreAuthority,
  type LibraryRestoreCommitter,
  type LibraryRestoreDocumentAdapter,
  type StagedLibraryRestore
} from "./backupRestore";
import type { AuthoritativeLibraryDescriptor } from "./libraryItem";

const now = "2026-08-16T16:00:00.000Z";

const experimentAdapter: LibraryRestoreDocumentAdapter = {
  id: "test.restore.experiment",
  version: "1",
  documentKind: "experiment",
  validate: (value) => isPlainRecord(value) && Object.keys(value).sort().join(",") === "id,schemaVersion,value" &&
    typeof value.id === "string" && Number.isSafeInteger(value.schemaVersion) &&
    typeof value.value === "number" && Number.isFinite(value.value)
    ? { ok: true, value: { ...value }, documentId: value.id, schemaVersion: value.schemaVersion as number }
    : { ok: false, error: "Experiment fixture is invalid." },
  cloneWithId: (value, id) => isPlainRecord(value) ? ({ ...value, id }) : value
};

const catalogAdapter: LibraryRestoreDocumentAdapter = {
  id: "test.restore.reference-catalog",
  version: "1",
  documentKind: "reference-catalog",
  validate: (value) => isPlainRecord(value) && Object.keys(value).sort().join(",") === "bodies,id,schemaVersion" &&
    typeof value.id === "string" && Number.isSafeInteger(value.schemaVersion) && Array.isArray(value.bodies)
    ? { ok: true, value: { ...value, bodies: [...value.bodies] }, documentId: value.id, schemaVersion: value.schemaVersion as number }
    : { ok: false, error: "Reference catalog fixture is invalid." },
  cloneWithId: (value, id) => isPlainRecord(value) && Array.isArray(value.bodies)
    ? ({ ...value, id, bodies: [...value.bodies] })
    : value
};

function createBackup(): LibraryBackupDocument {
  return createLibraryBackup({
    id: "backup-whole-library",
    appVersion: "3.0.0",
    createdAt: now,
    sourceLibraryGeneration: 8,
    authoritativeInventoryKeys: ["experiments:create", "experiments:immutable", "experiments:mutable"],
    records: [
      {
        documentKey: "experiments:mutable",
        repositoryId: "experiments",
        documentKind: "experiment",
        documentId: "mutable",
        documentSchemaVersion: 2,
        mutability: "mutable",
        serializedDocument: JSON.stringify({ schemaVersion: 2, id: "mutable", value: 2 })
      },
      {
        documentKey: "experiments:immutable",
        repositoryId: "experiments",
        documentKind: "experiment",
        documentId: "immutable",
        documentSchemaVersion: 2,
        mutability: "immutable-content-addressed",
        serializedDocument: JSON.stringify({ schemaVersion: 2, id: "immutable", value: 3 })
      },
      {
        documentKey: "experiments:create",
        repositoryId: "experiments",
        documentKind: "experiment",
        documentId: "create",
        documentSchemaVersion: 2,
        mutability: "mutable",
        serializedDocument: JSON.stringify({ schemaVersion: 2, id: "create", value: 4 })
      }
    ]
  });
}

function currentDescriptor(record: LibraryBackupDocument["records"][number]): AuthoritativeLibraryDescriptor {
  return {
    schemaVersion: 1,
    documentKey: record.documentKey,
    repositoryId: record.repositoryId,
    documentKind: record.documentKind,
    documentId: record.documentId,
    title: record.documentId,
    summary: "Existing document",
    createdAt: now,
    updatedAt: now,
    revision: 1,
    contentHash: record.contentHash,
    byteLength: record.byteLength,
    mutability: record.mutability,
    availability: "active",
    facets: { bodies: [], spacecraft: [], objectives: [], scripts: [], times: [] }
  };
}

function stage(backup = createBackup()): StagedLibraryRestore {
  const authority = restoreAuthority(backup);
  return stageLibraryRestore({
    id: "restore-stage",
    ...authority,
    expectedLibraryGeneration: 12
  });
}

function restoreAuthority(backup = createBackup()): LibraryRestoreAuthority {
  return {
    backup,
    currentDescriptors: [currentDescriptor(backup.records.find((record) => record.documentId === "mutable")!),
      currentDescriptor(backup.records.find((record) => record.documentId === "immutable")!)],
    compatibility: [{ documentKind: "experiment", minimumSchemaVersion: 1, maximumSchemaVersion: 2 }],
    adapters: [experimentAdapter]
  };
}

function readyRestore(decision: LibraryConflictDecision) {
  const authority = restoreAuthority();
  const decisions = [decision];
  const ready = resolveLibraryRestoreConflicts(stage(authority.backup), decisions, authority);
  return { authority, decisions, ready };
}

describe("whole-library backup and staged restore", () => {
  it("requires a complete authoritative inventory and creates a deterministic verified backup", () => {
    const backup = createBackup();
    expect(validateLibraryBackup(backup)).toMatchObject({ ok: true });
    expect(backup.records.map((record) => record.documentKey)).toEqual([
      "experiments:create", "experiments:immutable", "experiments:mutable"
    ]);
    expect(() => createLibraryBackup({
      id: "incomplete", appVersion: "3.0.0", createdAt: now, sourceLibraryGeneration: 1,
      authoritativeInventoryKeys: ["experiments:missing"], records: []
    })).toThrow(/complete authoritative inventory/u);
  });

  it("rejects tampering, unknown keys, and unsafe nested serialized JSON", () => {
    const backup = createBackup();
    expect(validateLibraryBackup({ ...backup, backupHash: "tampered" })).toMatchObject({ ok: false });
    expect(validateLibraryBackup({ ...backup, injected: true })).toMatchObject({ ok: false });
    expect(() => createLibraryBackup({
      id: "unsafe", appVersion: "3.0.0", createdAt: now, sourceLibraryGeneration: 1,
      authoritativeInventoryKeys: ["experiments:unsafe"],
      records: [{
        documentKey: "experiments:unsafe", repositoryId: "experiments", documentKind: "experiment", documentId: "unsafe",
        documentSchemaVersion: 1, mutability: "mutable", serializedDocument: "{\"constructor\":true}"
      }]
    })).toThrow(/unsafe key/u);
  });

  it("preflights creates, immutable deduplication, and mutable conflicts without writing", () => {
    const plan = stage();
    expect(plan.status).toBe("requires-decisions");
    expect(plan.operations.map((operation) => [operation.documentKey, operation.action])).toEqual([
      ["experiments:create", "create"],
      ["experiments:immutable", "deduplicate-immutable"]
    ]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0]).toMatchObject({ documentKey: "experiments:mutable", reason: "mutable-identity" });
    expect(validateStagedLibraryRestore(plan)).toMatchObject({ ok: true });
  });

  it("deduplicates immutable content safely across distinct document keys", () => {
    const backup = createLibraryBackup({
      id: "backup-immutable-copy",
      appVersion: "3.0.0",
      createdAt: now,
      sourceLibraryGeneration: 1,
      authoritativeInventoryKeys: ["catalog:copy"],
      records: [{
        documentKey: "catalog:copy",
        repositoryId: "catalog",
        documentKind: "reference-catalog",
        documentId: "copy",
        documentSchemaVersion: 1,
        mutability: "immutable-content-addressed",
        serializedDocument: JSON.stringify({ schemaVersion: 1, id: "copy", bodies: [] })
      }]
    });
    const existing = {
      ...currentDescriptor(backup.records[0]),
      documentKey: "catalog-existing:copy",
      repositoryId: "catalog-existing"
    };
    const plan = stageLibraryRestore({
      id: "restore-immutable-copy",
      backup,
      currentDescriptors: [existing],
      compatibility: [{ documentKind: "reference-catalog", minimumSchemaVersion: 1, maximumSchemaVersion: 1 }],
      adapters: [catalogAdapter],
      expectedLibraryGeneration: 1
    });
    expect(plan).toMatchObject({
      status: "ready",
      operations: [{ action: "deduplicate-immutable", existingDocumentKey: "catalog-existing:copy" }],
      totalWriteBytes: 0
    });
  });

  it("requires an exact conflict decision set and records deep-duplicate identity", () => {
    const authority = restoreAuthority();
    const plan = stage();
    expect(() => resolveLibraryRestoreConflicts(plan, [], authority)).toThrow(/exactly match|Missing/u);
    expect(() => resolveLibraryRestoreConflicts(plan, [
      { documentKey: "experiments:mutable", decision: "replace" },
      { documentKey: "experiments:extra", decision: "cancel" }
    ], authority)).toThrow(/exactly match/u);
    const resolved = resolveLibraryRestoreConflicts(plan, [{
      documentKey: "experiments:mutable",
      decision: "duplicate",
      duplicateDocumentId: "mutable-restored-copy",
      duplicateDocumentKey: "experiments:mutable-restored-copy"
    }], authority);
    expect(resolved.status).toBe("ready");
    expect(resolved.operations.find((operation) => operation.documentKey === "experiments:mutable")).toMatchObject({
      action: "duplicate",
      targetDocumentKey: "experiments:mutable-restored-copy",
      duplicateDocumentId: "mutable-restored-copy",
      record: { documentKey: "experiments:mutable-restored-copy", documentId: "mutable-restored-copy" }
    });
    const duplicate = resolved.operations.find((operation) => operation.action === "duplicate")!;
    expect(JSON.parse(duplicate.record.serializedDocument)).toMatchObject({ id: "mutable-restored-copy", value: 2 });
    expect(() => resolveLibraryRestoreConflicts(plan, [{
      documentKey: "experiments:mutable",
      decision: "duplicate",
      duplicateDocumentId: "immutable",
      duplicateDocumentKey: "experiments:immutable-copy"
    }], authority)).toThrow(/already exists/u);
    expect(() => resolveLibraryRestoreConflicts(plan, [{
      documentKey: "experiments:mutable",
      decision: "duplicate",
      duplicateDocumentId: "new-copy",
      duplicateDocumentKey: "experiments:immutable"
    }], authority)).toThrow(/already exists/u);
    expect(resolved.totalWriteBytes).toBeGreaterThan(0);
  });

  it("rejects a self-hashed forged public plan that was not rederived from source authority", async () => {
    const { authority, decisions, ready } = readyRestore({ documentKey: "experiments:mutable", decision: "replace" });
    const operations = ready.operations.map((operation) => operation.documentKey === "experiments:mutable"
      ? { ...operation, action: "keep-existing" as const }
      : operation);
    const unsigned = { ...ready, operations, totalWriteBytes: ready.totalWriteBytes - ready.operations
      .find((operation) => operation.documentKey === "experiments:mutable")!.record.byteLength };
    const { planHash: discarded, ...withoutHash } = unsigned;
    void discarded;
    const forged = { ...withoutHash, planHash: hashStagedLibraryRestore(withoutHash) };
    expect(validateStagedLibraryRestore(forged)).toMatchObject({ ok: true });
    const committed: unknown[] = [];
    await expect(executeStagedLibraryRestore(forged, {
      storageKind: "indexeddb",
      durable: true,
      getGeneration: async () => 12,
      commitAtomic: async (request) => { committed.push(request); }
    }, { authority, decisions })).resolves.toMatchObject({
      ok: false,
      code: "write-failure",
      retryable: false
    });
    expect(committed).toEqual([]);
  });

  it("cancels staging without write operations and rejects incompatible-schema replacement", () => {
    const authority = restoreAuthority();
    const cancelled = resolveLibraryRestoreConflicts(stage(), [{ documentKey: "experiments:mutable", decision: "cancel" }], authority);
    expect(cancelled).toMatchObject({ status: "cancelled", operations: [], totalWriteBytes: 0 });
    const backup = createBackup();
    const incompatible = stageLibraryRestore({
      id: "restore-incompatible", backup, currentDescriptors: [],
      compatibility: [{ documentKind: "experiment", minimumSchemaVersion: 3, maximumSchemaVersion: 4 }],
      adapters: [experimentAdapter],
      expectedLibraryGeneration: 1
    });
    expect(incompatible.conflicts).toHaveLength(3);
    expect(incompatible.conflicts.every((conflict) => conflict.allowedDecisions.join(",") === "keep-existing,cancel")).toBe(true);
  });

  it("commits a ready plan atomically only at the staged generation", async () => {
    const { authority, decisions, ready } = readyRestore({ documentKey: "experiments:mutable", decision: "replace" });
    const committed: StagedLibraryRestore[] = [];
    const committer: LibraryRestoreCommitter = {
      storageKind: "indexeddb",
      durable: true,
      getGeneration: async () => 12,
      commitAtomic: async (request) => {
        expect(request.expectedGeneration).toBe(12);
        expect(request.planHash).toBe(request.plan.planHash);
        committed.push(request.plan);
      }
    };
    await expect(executeStagedLibraryRestore(ready, committer, { authority, decisions })).resolves.toEqual({
      ok: true, status: "committed", durable: true, storageKind: "indexeddb"
    });
    expect(committed).toHaveLength(1);
    expect(committed[0]).not.toBe(ready);
    expect(committed[0].operations[0].record).not.toBe(ready.operations[0].record);
    await expect(executeStagedLibraryRestore(ready, { ...committer, getGeneration: async () => 13 }, { authority, decisions })).resolves.toMatchObject({
      ok: false, code: "stale-generation", retryable: true
    });
    expect(committed).toHaveLength(1);
  });

  it.each([
    ["quota", "failed"],
    ["blocked", "failed"],
    ["interrupted", "recovery-required"],
    ["write-failure", "failed"]
  ] as const)("surfaces %s storage failure with retryable recovery semantics", async (code, status) => {
    const { authority, decisions, ready } = readyRestore({ documentKey: "experiments:mutable", decision: "replace" });
    const committer: LibraryRestoreCommitter = {
      storageKind: "indexeddb",
      durable: true,
      getGeneration: async () => 12,
      commitAtomic: async () => { throw new LibraryStorageError(code, `${code} failure`); }
    };
    await expect(executeStagedLibraryRestore(ready, committer, { authority, decisions })).resolves.toMatchObject({
      ok: false, code, status, retryable: true
    });
  });

  it("surfaces blocked generation reads and reports volatile commits truthfully", async () => {
    const { authority, decisions, ready } = readyRestore({ documentKey: "experiments:mutable", decision: "keep-existing" });
    await expect(executeStagedLibraryRestore(ready, {
      storageKind: "indexeddb",
      durable: true,
      getGeneration: async () => { throw new LibraryStorageError("blocked", "Database blocked"); },
      commitAtomic: async () => undefined
    }, { authority, decisions })).resolves.toMatchObject({ ok: false, code: "blocked" });
    await expect(executeStagedLibraryRestore(ready, {
      storageKind: "memory",
      durable: false,
      getGeneration: async () => 12,
      commitAtomic: async () => undefined
    }, { authority, decisions })).resolves.toEqual({ ok: true, status: "committed", durable: false, storageKind: "memory" });
  });

  it("strictly rejects altered restore byte accounting and unknown plan keys", () => {
    const plan = stage();
    expect(validateStagedLibraryRestore({ ...plan, totalWriteBytes: plan.totalWriteBytes + 1 })).toMatchObject({ ok: false });
    expect(validateStagedLibraryRestore({ ...plan, unexpected: true })).toMatchObject({ ok: false });
  });
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
