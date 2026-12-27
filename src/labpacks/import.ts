import {
  MAX_LAB_PACK_BYTES,
  byteLength,
  canonicalJson,
  cloneJson,
  type JsonValue,
} from "./canonicalize";
import { hashCanonical } from "../simulation/replay";
import { LabPackAdapterRegistry } from "./adapters";
import { hashLabPackDocument, parseLabPackText } from "./integrity";
import type {
  LabPackContainer,
  LabPackDocumentKind,
  LabPackManifest,
  LabPackManifestEntry,
} from "./manifest";
import { LAB_PACK_INTEGRITY_DISCLAIMER, validateLabPackManifest } from "./manifest";

export const STAGED_LAB_PACK_PLAN_HASH_VERSION = "physics-sandbox.lab-pack-import-plan/1" as const;

export type LabPackCompatibilityStatus =
  | "compatible"
  | "migration-required"
  | "unsupported-version"
  | "missing-adapter"
  | "invalid-document";

export interface LabPackEntryCompatibility {
  readonly entryId: string;
  readonly kind: LabPackDocumentKind;
  readonly documentId: string;
  readonly sourceSchemaVersion: number;
  readonly targetSchemaVersion: number | null;
  readonly status: LabPackCompatibilityStatus;
  readonly notes: readonly string[];
}

export interface LabPackCompatibilityReport {
  readonly applicationCompatible: boolean;
  readonly applicationMessage: string;
  readonly entries: readonly LabPackEntryCompatibility[];
  readonly migrationCount: number;
  readonly canStage: boolean;
}

export type LabPackConflictResolution = "clone" | "replace" | "skip" | "cancel";

export function allowedLabPackConflictResolutions(
  importedMutability: "immutable" | "mutable",
  existingTargetBuiltIn: boolean,
  canCloneSafely: boolean,
): readonly LabPackConflictResolution[] {
  if (importedMutability === "immutable") return ["skip", "cancel"];
  if (existingTargetBuiltIn) {
    return canCloneSafely ? ["clone", "skip", "cancel"] : ["skip", "cancel"];
  }
  return canCloneSafely
    ? ["clone", "replace", "skip", "cancel"]
    : ["replace", "skip", "cancel"];
}

export function isSafeLabPackCloneId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/u.test(value) &&
    !["__proto__", "constructor", "prototype"].includes(value);
}

export interface LabPackTargetDocument {
  readonly kind: LabPackDocumentKind;
  readonly id: string;
  readonly contentHash: string;
  readonly mutability: "immutable" | "mutable";
  readonly builtIn: boolean;
  readonly document: JsonValue;
}

export interface LabPackImportOperation {
  readonly action: "insert" | "replace";
  readonly kind: LabPackDocumentKind;
  readonly id: string;
  readonly sourceId: string;
  readonly contentHash: string;
  /** Null for insert; exact staged target hash for replace. */
  readonly expectedContentHash: string | null;
  readonly mutability: "immutable" | "mutable";
  readonly document: JsonValue;
}

export interface LabPackImportConflict {
  readonly key: string;
  readonly kind: LabPackDocumentKind;
  readonly importedId: string;
  readonly existingHash: string;
  readonly importedHash: string;
  readonly builtIn: boolean;
  readonly allowedResolutions: readonly LabPackConflictResolution[];
}

export interface StagedLabPackImport {
  readonly packId: string;
  readonly packHash: string;
  readonly sourceManifest: LabPackManifest;
  readonly integrityNotice: string;
  readonly compatibility: LabPackCompatibilityReport;
  /** Target inventory generation observed before any conflict decision. */
  readonly targetGeneration: number | null;
  readonly conflicts: readonly LabPackImportConflict[];
  readonly operations: readonly LabPackImportOperation[];
  readonly deduplicated: readonly { readonly entryId: string; readonly existingId: string; readonly contentHash: string }[];
  readonly skipped: readonly string[];
  readonly cancelled: boolean;
  readonly readyToCommit: boolean;
  readonly planHash: string;
}

export type StagedLabPackImportValidationResult =
  | { readonly ok: true; readonly value: StagedLabPackImport }
  | { readonly ok: false; readonly error: string };

export interface LabPackTargetInventory {
  readonly generation: number;
  readonly documents: readonly LabPackTargetDocument[];
}

export interface LabPackAtomicCommitRequest {
  readonly expectedGeneration: number;
  readonly planHash: string;
  readonly operations: readonly LabPackImportOperation[];
}

export interface LabPackImportTarget {
  readInventory(): Promise<LabPackTargetInventory>;
  commitAtomic(request: LabPackAtomicCommitRequest): Promise<void>;
}

export interface LabPackImportOptions {
  readonly applicationVersion: string;
  readonly resolutions?: Readonly<Record<string, LabPackConflictResolution>>;
  readonly cloneIds?: Readonly<Record<string, string>>;
}

export interface LabPackCommitEvidence {
  readonly sourceText: string;
  readonly registry: LabPackAdapterRegistry;
  readonly applicationVersion: string;
}

interface CompatibleDocument {
  readonly entry: LabPackManifestEntry;
  readonly document: JsonValue;
  readonly stagedHash: string;
}

export function inspectLabPackCompatibility(
  container: LabPackContainer,
  registry: LabPackAdapterRegistry,
  applicationVersion: string,
): { readonly report: LabPackCompatibilityReport; readonly documents: readonly CompatibleDocument[] } {
  const applicationCompatible = compareVersions(applicationVersion, container.manifest.minimumApplicationVersion) >= 0;
  const entries: LabPackEntryCompatibility[] = [];
  const documents: CompatibleDocument[] = [];
  for (const entry of container.manifest.entries) {
    const adapter = registry.get(entry.kind);
    if (!adapter) {
      entries.push(compatibility(entry, null, "missing-adapter", [`No adapter is registered for '${entry.kind}'.`]));
      continue;
    }
    if (adapter.mutability !== entry.mutability) {
      entries.push(compatibility(entry, adapter.currentSchemaVersion, "invalid-document", [
        `Manifest mutability '${entry.mutability}' contradicts adapter mutability '${adapter.mutability}'.`,
      ]));
      continue;
    }
    const source = container.documents[entry.path];
    if (entry.schemaVersion > adapter.currentSchemaVersion) {
      entries.push(compatibility(entry, adapter.currentSchemaVersion, "unsupported-version", [
        `Schema ${entry.schemaVersion} is newer than supported schema ${adapter.currentSchemaVersion}.`,
      ]));
      continue;
    }
    if (entry.schemaVersion < adapter.currentSchemaVersion) {
      if (!adapter.migrate) {
        entries.push(compatibility(entry, adapter.currentSchemaVersion, "unsupported-version", [
          `No migration exists from schema ${entry.schemaVersion} to ${adapter.currentSchemaVersion}.`,
        ]));
        continue;
      }
      const migration = adapter.migrate(source, entry.schemaVersion);
      if (!migration.ok) {
        entries.push(compatibility(entry, adapter.currentSchemaVersion, "invalid-document", [migration.error]));
        continue;
      }
      const validated = adapter.validate(migration.value.value);
      if (!validated.ok || migration.value.toSchemaVersion !== adapter.currentSchemaVersion ||
          migration.value.fromSchemaVersion !== entry.schemaVersion) {
        entries.push(compatibility(entry, adapter.currentSchemaVersion, "invalid-document", [
          validated.ok ? "Migration reported inconsistent schema versions." : validated.error,
        ]));
        continue;
      }
      const document = cloneJson(validated.value as unknown as JsonValue);
      documents.push({ entry, document, stagedHash: hashLabPackDocument(document) });
      entries.push(compatibility(entry, adapter.currentSchemaVersion, "migration-required", migration.value.notes));
      continue;
    }
    const validated = adapter.validate(source);
    if (!validated.ok) {
      entries.push(compatibility(entry, adapter.currentSchemaVersion, "invalid-document", [validated.error]));
      continue;
    }
    const document = cloneJson(validated.value as unknown as JsonValue);
    documents.push({ entry, document, stagedHash: hashLabPackDocument(document) });
    entries.push(compatibility(entry, adapter.currentSchemaVersion, "compatible", []));
  }
  const report: LabPackCompatibilityReport = {
    applicationCompatible,
    applicationMessage: applicationCompatible
      ? `Pack requires ${container.manifest.minimumApplicationVersion}; runtime ${applicationVersion} is compatible.`
      : `Pack requires application ${container.manifest.minimumApplicationVersion} or newer; runtime is ${applicationVersion}.`,
    entries,
    migrationCount: entries.filter((entry) => entry.status === "migration-required").length,
    canStage: applicationCompatible && entries.every((entry) =>
      entry.status === "compatible" || entry.status === "migration-required"),
  };
  return { report, documents };
}

export async function stageLabPackImport(
  text: string,
  registry: LabPackAdapterRegistry,
  target: LabPackImportTarget,
  options: LabPackImportOptions,
): Promise<StagedLabPackImport> {
  const parsed = parseLabPackText(text);
  if (!parsed.ok) throw new Error(parsed.error);
  const inspection = inspectLabPackCompatibility(parsed.value, registry, options.applicationVersion);
  const empty = {
    packId: parsed.value.manifest.id,
    packHash: parsed.value.manifest.packHash,
    sourceManifest: parsed.value.manifest,
    integrityNotice: parsed.value.manifest.integrity.disclaimer,
    compatibility: inspection.report,
  };
  if (!inspection.report.canStage) {
    return finalizeStagedPlan({
      ...empty,
      targetGeneration: null,
      conflicts: [],
      operations: [],
      deduplicated: [],
      skipped: [],
      cancelled: false,
      readyToCommit: false,
    });
  }
  const inventory = await target.readInventory();
  assertValidTargetInventory(inventory.documents);
  if (!safeGeneration(inventory.generation)) throw new Error("Lab Pack target inventory generation is invalid.");
  const existing = inventory.documents;
  const operations: LabPackImportOperation[] = [];
  const conflicts: LabPackImportConflict[] = [];
  const deduplicated: Array<{ entryId: string; existingId: string; contentHash: string }> = [];
  const skipped: string[] = [];
  let cancelled = false;

  for (const staged of inspection.documents) {
    const adapter = registry.get(staged.entry.kind)!;
    const sameHash = existing.find((candidate) => candidate.kind === staged.entry.kind &&
      candidate.mutability === "immutable" && candidate.contentHash === staged.stagedHash);
    if (staged.entry.mutability === "immutable" && sameHash) {
      deduplicated.push({ entryId: staged.entry.id, existingId: sameHash.id, contentHash: staged.stagedHash });
      continue;
    }
    const sameIdentity = existing.find((candidate) =>
      candidate.kind === staged.entry.kind && candidate.id === staged.entry.documentId);
    if (!sameIdentity) {
      operations.push(operation("insert", staged.entry, staged.entry.documentId, staged.document, staged.stagedHash, null));
      continue;
    }
    const key = `${staged.entry.kind}:${staged.entry.documentId}`;
    const allowed = allowedLabPackConflictResolutions(
      staged.entry.mutability,
      sameIdentity.builtIn,
      typeof adapter.cloneWithId === "function",
    );
    const conflict: LabPackImportConflict = {
      key,
      kind: staged.entry.kind,
      importedId: staged.entry.documentId,
      existingHash: sameIdentity.contentHash,
      importedHash: staged.stagedHash,
      builtIn: sameIdentity.builtIn,
      allowedResolutions: allowed,
    };
    conflicts.push(conflict);
    const resolution = options.resolutions?.[key];
    if (!resolution || !allowed.includes(resolution)) continue;
    if (resolution === "cancel") {
      cancelled = true;
      break;
    }
    if (resolution === "skip") {
      skipped.push(key);
      continue;
    }
    if (resolution === "replace") {
      operations.push(operation(
        "replace",
        staged.entry,
        staged.entry.documentId,
        staged.document,
        staged.stagedHash,
        sameIdentity.contentHash,
      ));
      continue;
    }
    const cloneId = options.cloneIds?.[key];
    if (!safeCloneIdentifier(cloneId) || cloneId === staged.entry.documentId ||
        existing.some((candidate) => candidate.kind === staged.entry.kind && candidate.id === cloneId) ||
        operations.some((candidate) => candidate.kind === staged.entry.kind && candidate.id === cloneId) ||
        !adapter.cloneWithId) continue;
    const cloned = adapter.cloneWithId(adapter.clone(staged.document), cloneId);
    const validation = adapter.validate(cloned);
    if (!validation.ok || adapter.documentId(validation.value) !== cloneId) continue;
    const independent = cloneJson(validation.value as unknown as JsonValue);
    operations.push(operation("insert", staged.entry, cloneId, independent, hashLabPackDocument(independent), null));
  }
  const unresolved = conflicts.some((conflict) => {
    const resolution = options.resolutions?.[conflict.key];
    return !resolution || !conflict.allowedResolutions.includes(resolution) ||
      (resolution === "clone" && !operations.some((operation) =>
        operation.kind === conflict.kind && operation.sourceId === conflict.importedId && operation.id !== conflict.importedId));
  });
  return finalizeStagedPlan({
    ...empty,
    targetGeneration: inventory.generation,
    conflicts,
    operations: cancelled ? [] : operations.map(cloneJson),
    deduplicated,
    skipped,
    cancelled,
    readyToCommit: !cancelled && !unresolved,
  });
}

export async function commitStagedLabPackImport(
  staged: StagedLabPackImport,
  target: LabPackImportTarget,
  evidence: LabPackCommitEvidence,
): Promise<void> {
  const validation = validateStagedLabPackImport(staged);
  if (!validation.ok) throw new Error(`Lab Pack staged plan is invalid: ${validation.error}`);
  if (!validation.value.readyToCommit || validation.value.cancelled || validation.value.targetGeneration === null) {
    throw new Error("Lab Pack import is not fully staged and cannot mutate authoritative storage.");
  }
  const source = parseLabPackText(evidence.sourceText);
  if (!source.ok || source.value.manifest.id !== validation.value.packId ||
      source.value.manifest.packHash !== validation.value.packHash ||
      canonicalJson(source.value.manifest) !== canonicalJson(validation.value.sourceManifest)) {
    throw new Error("Lab Pack commit source does not match the exact staged canonical manifest and aggregate hash.");
  }
  const inspection = inspectLabPackCompatibility(source.value, evidence.registry, evidence.applicationVersion);
  if (canonicalJson(inspection.report) !== canonicalJson(validation.value.compatibility)) {
    throw new Error("Lab Pack commit adapters or runtime compatibility no longer match the staged evidence.");
  }
  const inventory = await target.readInventory();
  if (inventory.generation !== validation.value.targetGeneration) {
    throw new Error(`Lab Pack target generation changed from ${validation.value.targetGeneration} to ${inventory.generation}.`);
  }
  assertValidTargetInventory(inventory.documents);
  verifyStagedAuthority(validation.value, inspection.documents, evidence.registry, inventory.documents);
  await target.commitAtomic({
    expectedGeneration: validation.value.targetGeneration,
    planHash: validation.value.planHash,
    operations: validation.value.operations.map(cloneJson),
  });
}

/** Testable reference target: copy-on-write ensures commit is all-or-nothing. */
export class MemoryLabPackImportTarget implements LabPackImportTarget {
  private documents: LabPackTargetDocument[];
  private generation = 0;

  public constructor(initial: readonly LabPackTargetDocument[] = []) {
    assertValidTargetInventory(initial);
    this.documents = initial.map(cloneJson);
  }

  public async readInventory(): Promise<LabPackTargetInventory> {
    return { generation: this.generation, documents: this.documents.map(cloneJson) };
  }

  public async commitAtomic(request: LabPackAtomicCommitRequest): Promise<void> {
    if (!safeGeneration(request.expectedGeneration) || request.expectedGeneration !== this.generation) {
      throw new Error(`Atomic import target generation changed from ${request.expectedGeneration} to ${this.generation}.`);
    }
    if (!hash(request.planHash) || !Array.isArray(request.operations)) {
      throw new Error("Atomic import request has an invalid staged-plan hash or operations list.");
    }
    const next = this.documents.map(cloneJson);
    for (const operation of request.operations) {
      validateImportOperationOrThrow(operation);
      const index = next.findIndex((document) => document.kind === operation.kind && document.id === operation.id);
      if (operation.action === "insert" && (index >= 0 || operation.expectedContentHash !== null)) {
        throw new Error(`Atomic import insert conflicts with '${operation.kind}:${operation.id}'.`);
      }
      if (operation.action === "replace" && (index < 0 || next[index].builtIn || next[index].mutability !== "mutable")) {
        throw new Error(`Atomic import cannot replace '${operation.kind}:${operation.id}'.`);
      }
      if (operation.action === "replace" && next[index].contentHash !== operation.expectedContentHash) {
        throw new Error(`Atomic import stale-write check failed for '${operation.kind}:${operation.id}'.`);
      }
      const replacement: LabPackTargetDocument = {
        kind: operation.kind,
        id: operation.id,
        contentHash: operation.contentHash,
        mutability: operation.mutability,
        builtIn: false,
        document: cloneJson(operation.document),
      };
      if (index < 0) next.push(replacement);
      else next[index] = replacement;
    }
    assertValidTargetInventory(next);
    if (request.operations.length === 0) return;
    if (this.generation === Number.MAX_SAFE_INTEGER) throw new Error("Atomic import target generation is exhausted.");
    this.documents = next;
    this.generation += 1;
  }
}

export function hashStagedLabPackImportPlan(
  staged: Omit<StagedLabPackImport, "planHash"> | StagedLabPackImport,
): string {
  const { planHash, ...payload } = staged as StagedLabPackImport;
  void planHash;
  return hashCanonical({ version: STAGED_LAB_PACK_PLAN_HASH_VERSION, payload });
}

export function validateStagedLabPackImport(value: unknown): StagedLabPackImportValidationResult {
  let serialized: string;
  try {
    serialized = canonicalJson(value);
  } catch (error) {
    return invalid(error instanceof Error ? error.message : "Staged Lab Pack plan is not canonical JSON.");
  }
  if (byteLength(serialized) > MAX_LAB_PACK_BYTES) return invalid("Staged Lab Pack plan exceeds its byte bound.");
  if (!isRecord(value) || !exactKeys(value, [
    "packId", "packHash", "sourceManifest", "integrityNotice", "compatibility", "targetGeneration", "conflicts", "operations",
    "deduplicated", "skipped", "cancelled", "readyToCommit", "planHash",
  ]) || !identifier(value.packId) || !hash(value.packHash) ||
      value.integrityNotice !== LAB_PACK_INTEGRITY_DISCLAIMER ||
      (value.targetGeneration !== null && !safeGeneration(value.targetGeneration)) ||
      typeof value.cancelled !== "boolean" || typeof value.readyToCommit !== "boolean" || !hash(value.planHash)) {
    return invalid("Staged Lab Pack plan identity, integrity notice, generation, flags, or exact keys are invalid.");
  }
  const sourceManifest = validateLabPackManifest(value.sourceManifest);
  if (!sourceManifest.ok || sourceManifest.value.id !== value.packId || sourceManifest.value.packHash !== value.packHash) {
    return invalid(sourceManifest.ok
      ? "Staged Lab Pack canonical manifest identity or hash contradicts the plan."
      : sourceManifest.error);
  }
  const compatibilityResult = validateCompatibilityReport(value.compatibility);
  if (!compatibilityResult.ok) return compatibilityResult;
  const conflictsResult = validateConflicts(value.conflicts);
  if (!conflictsResult.ok) return conflictsResult;
  const operationsResult = validateOperations(value.operations);
  if (!operationsResult.ok) return operationsResult;
  const deduplicatedResult = validateDeduplicated(value.deduplicated);
  if (!deduplicatedResult.ok) return deduplicatedResult;
  if (!identifierArray(value.skipped, 256, true)) return invalid("Staged Lab Pack skipped conflict keys are invalid.");
  if (compatibilityResult.value.canStage !== (compatibilityResult.value.applicationCompatible &&
      compatibilityResult.value.entries.every((entry) =>
        entry.status === "compatible" || entry.status === "migration-required"))) {
    return invalid("Staged Lab Pack compatibility canStage contradicts its entry results.");
  }
  if (compatibilityResult.value.canStage !== (value.targetGeneration !== null)) {
    return invalid("Staged Lab Pack target generation must be bound exactly when compatibility permits staging.");
  }
  if (value.cancelled && (value.readyToCommit || operationsResult.value.length > 0)) {
    return invalid("A cancelled staged Lab Pack plan cannot be ready or retain operations.");
  }
  if (value.readyToCommit && (!compatibilityResult.value.canStage || value.cancelled)) {
    return invalid("A staged Lab Pack plan cannot be ready when compatibility or cancellation blocks it.");
  }
  if (value.readyToCommit) {
    for (const conflict of conflictsResult.value) {
      const skipped = value.skipped.includes(conflict.key);
      const replace = operationsResult.value.some((operation) => operation.action === "replace" &&
        operation.kind === conflict.kind && operation.id === conflict.importedId &&
        operation.expectedContentHash === conflict.existingHash && operation.contentHash === conflict.importedHash);
      const cloned = operationsResult.value.some((operation) => operation.action === "insert" &&
        operation.kind === conflict.kind && operation.sourceId === conflict.importedId && operation.id !== conflict.importedId);
      if (!skipped && !replace && !cloned) return invalid(`Staged Lab Pack conflict '${conflict.key}' is unresolved.`);
    }
  }
  const staged: StagedLabPackImport = {
    packId: value.packId,
    packHash: value.packHash,
    sourceManifest: sourceManifest.value,
    integrityNotice: LAB_PACK_INTEGRITY_DISCLAIMER,
    compatibility: compatibilityResult.value,
    targetGeneration: value.targetGeneration,
    conflicts: conflictsResult.value,
    operations: operationsResult.value,
    deduplicated: deduplicatedResult.value,
    skipped: [...value.skipped] as string[],
    cancelled: value.cancelled,
    readyToCommit: value.readyToCommit,
    planHash: value.planHash,
  };
  if (hashStagedLabPackImportPlan(staged) !== staged.planHash) {
    return invalid("Staged Lab Pack plan hash does not match its compatibility, conflicts, operations, and target generation.");
  }
  return { ok: true, value: cloneJson(staged) };
}

function finalizeStagedPlan(
  value: Omit<StagedLabPackImport, "planHash">,
): StagedLabPackImport {
  const staged: StagedLabPackImport = { ...value, planHash: hashStagedLabPackImportPlan(value) };
  const validation = validateStagedLabPackImport(staged);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function validateCompatibilityReport(value: unknown):
  | { readonly ok: true; readonly value: LabPackCompatibilityReport }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !exactKeys(value, [
    "applicationCompatible", "applicationMessage", "entries", "migrationCount", "canStage",
  ]) || typeof value.applicationCompatible !== "boolean" || !boundedText(value.applicationMessage, 1_000, false) ||
      !Array.isArray(value.entries) || value.entries.length === 0 || value.entries.length > 256 ||
      !safeInteger(value.migrationCount, 0, 256) || typeof value.canStage !== "boolean") {
    return invalid("Staged Lab Pack compatibility report is invalid.");
  }
  const entries: LabPackEntryCompatibility[] = [];
  for (const candidate of value.entries) {
    if (!isRecord(candidate) || !exactKeys(candidate, [
      "entryId", "kind", "documentId", "sourceSchemaVersion", "targetSchemaVersion", "status", "notes",
    ]) || !identifier(candidate.entryId) || !documentKind(candidate.kind) || !identifier(candidate.documentId) ||
        !safeInteger(candidate.sourceSchemaVersion, 1, 1_000_000) ||
        (candidate.targetSchemaVersion !== null && !safeInteger(candidate.targetSchemaVersion, 1, 1_000_000)) ||
        !compatibilityStatus(candidate.status) || !textArray(candidate.notes, 64, 2_000)) {
      return invalid("Staged Lab Pack compatibility entry is invalid.");
    }
    entries.push(candidate as unknown as LabPackEntryCompatibility);
  }
  if (!unique(entries.map((entry) => entry.entryId)) ||
      value.migrationCount !== entries.filter((entry) => entry.status === "migration-required").length) {
    return invalid("Staged Lab Pack compatibility entries or migration count are inconsistent.");
  }
  return {
    ok: true,
    value: {
      applicationCompatible: value.applicationCompatible,
      applicationMessage: value.applicationMessage,
      entries: cloneJson(entries),
      migrationCount: value.migrationCount,
      canStage: value.canStage,
    },
  };
}

function validateConflicts(value: unknown):
  | { readonly ok: true; readonly value: readonly LabPackImportConflict[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > 256) return invalid("Staged Lab Pack conflicts exceed their bound.");
  const conflicts: LabPackImportConflict[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || !exactKeys(candidate, [
      "key", "kind", "importedId", "existingHash", "importedHash", "builtIn", "allowedResolutions",
    ]) || !documentKind(candidate.kind) || !identifier(candidate.importedId) ||
        candidate.key !== `${String(candidate.kind)}:${candidate.importedId}` || !hash(candidate.existingHash) ||
        !hash(candidate.importedHash) || typeof candidate.builtIn !== "boolean" ||
        !resolutionArray(candidate.allowedResolutions)) {
      return invalid("Staged Lab Pack conflict is invalid.");
    }
    conflicts.push(candidate as unknown as LabPackImportConflict);
  }
  if (!unique(conflicts.map((conflict) => conflict.key))) return invalid("Staged Lab Pack conflict keys must be unique.");
  return { ok: true, value: cloneJson(conflicts) };
}

function validateOperations(value: unknown):
  | { readonly ok: true; readonly value: readonly LabPackImportOperation[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > 256) return invalid("Staged Lab Pack operations exceed their bound.");
  const operations: LabPackImportOperation[] = [];
  for (const candidate of value) {
    try {
      validateImportOperationOrThrow(candidate);
    } catch (error) {
      return invalid(error instanceof Error ? error.message : "Staged Lab Pack operation is invalid.");
    }
    operations.push(cloneJson(candidate as unknown as LabPackImportOperation));
  }
  if (!unique(operations.map((operation) => `${operation.kind}:${operation.id}`))) {
    return invalid("Staged Lab Pack operation targets must be unique.");
  }
  return { ok: true, value: operations };
}

function validateImportOperationOrThrow(value: unknown): asserts value is LabPackImportOperation {
  if (!isRecord(value) || !exactKeys(value, [
    "action", "kind", "id", "sourceId", "contentHash", "expectedContentHash", "mutability", "document",
  ]) || !["insert", "replace"].includes(String(value.action)) || !documentKind(value.kind) ||
      !identifier(value.id) || !identifier(value.sourceId) || !hash(value.contentHash) ||
      (value.expectedContentHash !== null && !hash(value.expectedContentHash)) ||
      !["immutable", "mutable"].includes(String(value.mutability)) || !isRecord(value.document) ||
      value.document.id !== value.id || !safeInteger(value.document.schemaVersion, 1, 1_000_000) ||
      hashLabPackDocument(value.document) !== value.contentHash) {
    throw new Error("Staged Lab Pack operation metadata or document hash is invalid.");
  }
  if (value.action === "insert" && value.expectedContentHash !== null) {
    throw new Error("Staged Lab Pack insert cannot carry a replacement expected hash.");
  }
  if (value.action === "replace" && (!hash(value.expectedContentHash) || value.mutability !== "mutable")) {
    throw new Error("Staged Lab Pack replace requires mutable content and an exact expected target hash.");
  }
}

function validateDeduplicated(value: unknown):
  | { readonly ok: true; readonly value: readonly { readonly entryId: string; readonly existingId: string; readonly contentHash: string }[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > 256) return invalid("Staged Lab Pack deduplication entries exceed their bound.");
  const entries: Array<{ readonly entryId: string; readonly existingId: string; readonly contentHash: string }> = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || !exactKeys(candidate, ["entryId", "existingId", "contentHash"]) ||
        !identifier(candidate.entryId) || !identifier(candidate.existingId) || !hash(candidate.contentHash)) {
      return invalid("Staged Lab Pack deduplication entry is invalid.");
    }
    entries.push(candidate as unknown as { readonly entryId: string; readonly existingId: string; readonly contentHash: string });
  }
  if (!unique(entries.map((entry) => entry.entryId))) return invalid("Staged Lab Pack deduplication entry ids must be unique.");
  return { ok: true, value: cloneJson(entries) };
}

function verifyStagedAuthority(
  staged: StagedLabPackImport,
  documents: readonly CompatibleDocument[],
  registry: LabPackAdapterRegistry,
  existing: readonly LabPackTargetDocument[],
): void {
  const usedOperations = new Set<LabPackImportOperation>();
  const usedConflicts = new Set<string>();
  const usedDeduplicated = new Set<string>();
  const usedSkipped = new Set<string>();
  for (const source of documents) {
    const operations = staged.operations.filter((operation) =>
      operation.kind === source.entry.kind && operation.sourceId === source.entry.documentId);
    const sameHash = existing.find((candidate) => candidate.kind === source.entry.kind &&
      candidate.mutability === "immutable" && candidate.contentHash === source.stagedHash);
    if (source.entry.mutability === "immutable" && sameHash) {
      const deduplicated = staged.deduplicated.find((entry) => entry.entryId === source.entry.id &&
        entry.existingId === sameHash.id && entry.contentHash === source.stagedHash);
      if (!deduplicated || operations.length !== 0) {
        throw new Error(`Lab Pack immutable entry '${source.entry.id}' is not bound to its exact target deduplication evidence.`);
      }
      usedDeduplicated.add(deduplicated.entryId);
      continue;
    }
    const sameIdentity = existing.find((candidate) =>
      candidate.kind === source.entry.kind && candidate.id === source.entry.documentId);
    if (!sameIdentity) {
      const insert = operations.find((operation) => operation.action === "insert" &&
        operation.id === source.entry.documentId && operation.expectedContentHash === null);
      if (!insert || operations.length !== 1) {
        throw new Error(`Lab Pack new entry '${source.entry.id}' does not have its exact source-bound insert.`);
      }
      verifyOperationDocument(insert, source, registry);
      usedOperations.add(insert);
      continue;
    }
    const key = `${source.entry.kind}:${source.entry.documentId}`;
    const adapter = registry.get(source.entry.kind);
    const expectedAllowed = allowedLabPackConflictResolutions(
      source.entry.mutability,
      sameIdentity.builtIn,
      typeof adapter?.cloneWithId === "function",
    );
    const conflict = staged.conflicts.find((candidate) => candidate.key === key);
    if (!conflict || conflict.existingHash !== sameIdentity.contentHash || conflict.importedHash !== source.stagedHash ||
        conflict.builtIn !== sameIdentity.builtIn || canonicalJson(conflict.allowedResolutions) !== canonicalJson(expectedAllowed)) {
      throw new Error(`Lab Pack conflict '${key}' is not bound to the exact source and target inventory.`);
    }
    usedConflicts.add(key);
    if (staged.skipped.includes(key)) {
      if (operations.length !== 0) throw new Error(`Skipped Lab Pack conflict '${key}' also contains an operation.`);
      usedSkipped.add(key);
      continue;
    }
    if (operations.length !== 1) throw new Error(`Lab Pack conflict '${key}' must resolve to exactly one operation or skip.`);
    const operation = operations[0];
    if (operation.action === "replace") {
      if (!expectedAllowed.includes("replace") || operation.id !== source.entry.documentId ||
          operation.expectedContentHash !== sameIdentity.contentHash) {
        throw new Error(`Lab Pack replacement '${key}' is not authorized by its exact staged target hash.`);
      }
    } else if (!expectedAllowed.includes("clone") || !safeCloneIdentifier(operation.id) ||
        operation.id === source.entry.documentId ||
        existing.some((candidate) => candidate.kind === operation.kind && candidate.id === operation.id)) {
      throw new Error(`Lab Pack clone '${key}' is not authorized as a new deep-independent identity.`);
    }
    verifyOperationDocument(operation, source, registry);
    usedOperations.add(operation);
  }
  if (usedOperations.size !== staged.operations.length || usedConflicts.size !== staged.conflicts.length ||
      usedDeduplicated.size !== staged.deduplicated.length || usedSkipped.size !== staged.skipped.length) {
    throw new Error("Lab Pack staged plan contains an operation, conflict, skip, or deduplication not derived from its source manifest.");
  }
}

function verifyOperationDocument(
  operation: LabPackImportOperation,
  source: CompatibleDocument,
  registry: LabPackAdapterRegistry,
): void {
  let expected = source.document;
  if (operation.id !== source.entry.documentId) {
    const adapter = registry.get(source.entry.kind);
    if (!adapter?.cloneWithId) throw new Error(`Lab Pack adapter '${source.entry.kind}' cannot reproduce a staged clone.`);
    const cloned = adapter.cloneWithId(adapter.clone(source.document), operation.id);
    const validation = adapter.validate(cloned);
    if (!validation.ok || adapter.documentId(validation.value) !== operation.id) {
      throw new Error(`Lab Pack adapter '${source.entry.kind}' cannot revalidate staged clone '${operation.id}'.`);
    }
    expected = cloneJson(validation.value as unknown as JsonValue);
  }
  if (canonicalJson(expected) !== canonicalJson(operation.document) ||
      hashLabPackDocument(expected) !== operation.contentHash) {
    throw new Error(`Lab Pack operation '${operation.kind}:${operation.id}' differs from its revalidated source document.`);
  }
}

function compatibility(
  entry: LabPackManifestEntry,
  targetSchemaVersion: number | null,
  status: LabPackCompatibilityStatus,
  notes: readonly string[],
): LabPackEntryCompatibility {
  return {
    entryId: entry.id,
    kind: entry.kind,
    documentId: entry.documentId,
    sourceSchemaVersion: entry.schemaVersion,
    targetSchemaVersion,
    status,
    notes: [...notes],
  };
}

function operation(
  action: LabPackImportOperation["action"],
  entry: LabPackManifestEntry,
  id: string,
  document: JsonValue,
  contentHash: string,
  expectedContentHash: string | null,
): LabPackImportOperation {
  return {
    action,
    kind: entry.kind,
    id,
    sourceId: entry.documentId,
    contentHash,
    expectedContentHash,
    mutability: entry.mutability,
    document: cloneJson(document),
  };
}

function assertValidTargetInventory(documents: readonly LabPackTargetDocument[]): void {
  const keys = new Set<string>();
  for (const document of documents) {
    const key = `${document.kind}:${document.id}`;
    if (keys.has(key) || !documentKind(document.kind) || !identifier(document.id) || !hash(document.contentHash) ||
        !["immutable", "mutable"].includes(document.mutability) || typeof document.builtIn !== "boolean" ||
        !isRecord(document.document) || document.document.id !== document.id ||
        hashLabPackDocument(document.document) !== document.contentHash) {
      throw new Error(`Lab Pack target inventory contains duplicate or corrupt entry '${key}'.`);
    }
    keys.add(key);
  }
}

function compareVersions(left: string, right: string): number {
  const leftVersion = parseBoundedSemVer(left);
  const rightVersion = parseBoundedSemVer(right);
  if (!leftVersion || !rightVersion) return -1;
  for (let index = 0; index < 3; index += 1) {
    if (leftVersion.core[index] !== rightVersion.core[index]) {
      return leftVersion.core[index] - rightVersion.core[index];
    }
  }
  if (leftVersion.prerelease.length === 0 || rightVersion.prerelease.length === 0) {
    if (leftVersion.prerelease.length === rightVersion.prerelease.length) return 0;
    return leftVersion.prerelease.length === 0 ? 1 : -1;
  }
  const length = Math.max(leftVersion.prerelease.length, rightVersion.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const leftIdentifier = leftVersion.prerelease[index];
    const rightIdentifier = rightVersion.prerelease[index];
    if (leftIdentifier === undefined || rightIdentifier === undefined) {
      return leftIdentifier === undefined ? -1 : 1;
    }
    if (leftIdentifier === rightIdentifier) continue;
    const leftNumeric = /^[0-9]+$/.test(leftIdentifier);
    const rightNumeric = /^[0-9]+$/.test(rightIdentifier);
    if (leftNumeric && rightNumeric) {
      if (leftIdentifier.length !== rightIdentifier.length) return leftIdentifier.length - rightIdentifier.length;
      return leftIdentifier.localeCompare(rightIdentifier);
    }
    if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1;
    return leftIdentifier.localeCompare(rightIdentifier);
  }
  return 0;
}

interface BoundedSemVer {
  readonly core: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

function parseBoundedSemVer(value: string): BoundedSemVer | null {
  if (value.length === 0 || value.length > 80) return null;
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/.exec(value);
  if (!match) return null;
  const core = [Number(match[1]), Number(match[2]), Number(match[3])] as const;
  if (core.some((part) => !Number.isSafeInteger(part))) return null;
  const prerelease = match[4]?.split(".") ?? [];
  if (prerelease.some((identifier) =>
    identifier.length > 32 || (/^[0-9]+$/.test(identifier) && identifier.length > 1 && identifier.startsWith("0")))) {
    return null;
  }
  return { core, prerelease };
}

export function canonicalLabPackImportPlan(staged: StagedLabPackImport): string {
  const validation = validateStagedLabPackImport(staged);
  if (!validation.ok) throw new Error(validation.error);
  return canonicalJson(validation.value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/u.test(value);
}

const safeCloneIdentifier = isSafeLabPackCloneId;

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function documentKind(value: unknown): value is LabPackDocumentKind {
  return [
    "unit-context", "scenario", "scenario-template", "scenario-authority", "report-layout", "experiment", "universe-studio", "timeline", "mission-plan", "mission-artifact",
    "labscript", "extension", "study", "comparison", "story", "lab-book", "learner-progress",
    "evidence-report", "immutable-catalog",
  ].includes(String(value));
}

function compatibilityStatus(value: unknown): value is LabPackCompatibilityStatus {
  return [
    "compatible", "migration-required", "unsupported-version", "missing-adapter", "invalid-document",
  ].includes(String(value));
}

function resolutionArray(value: unknown): value is LabPackConflictResolution[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 4 &&
    value.every((entry) => ["clone", "replace", "skip", "cancel"].includes(String(entry))) && unique(value);
}

function identifierArray(value: unknown, maximum: number, allowEmpty: boolean): value is string[] {
  return Array.isArray(value) && value.length <= maximum && (allowEmpty || value.length > 0) &&
    value.every(identifier) && unique(value);
}

function textArray(value: unknown, maximum: number, itemMaximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every((entry) => boundedText(entry, itemMaximum, false));
}

function boundedText(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function safeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function safeGeneration(value: unknown): value is number {
  return safeInteger(value, 0, Number.MAX_SAFE_INTEGER);
}

function unique<T>(values: readonly T[]): boolean {
  return new Set(values).size === values.length;
}

function invalid(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}
