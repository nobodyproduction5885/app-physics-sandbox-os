import { hashCanonical } from "../simulation/replay";
import {
  MemoryLabPackImportTarget,
  type LabPackTargetDocument,
} from "../labpacks/import";
import {
  validateLibraryOrganization,
  type LibraryOrganizationDocument,
} from "./libraryItem";

export const PORTABLE_LIBRARY_SCHEMA_VERSION = 1 as const;
export const STAGED_PORTABLE_LIBRARY_SCHEMA_VERSION = 1 as const;
export const MAX_PORTABLE_LIBRARY_BYTES = 32 * 1024 * 1024;
export const MAX_PORTABLE_LIBRARY_DOCUMENTS = 512;

export interface PortableLibraryBackup {
  readonly schemaVersion: typeof PORTABLE_LIBRARY_SCHEMA_VERSION;
  readonly id: string;
  readonly profileId: string;
  readonly applicationVersion: "3.0.0";
  readonly createdAt: string;
  readonly sourceGeneration: number;
  readonly organization: LibraryOrganizationDocument;
  readonly activeDocuments: readonly LabPackTargetDocument[];
  readonly recoverableDocuments: readonly LabPackTargetDocument[];
  readonly backupHash: string;
}

export interface StagedPortableLibraryRestore {
  readonly schemaVersion: typeof STAGED_PORTABLE_LIBRARY_SCHEMA_VERSION;
  readonly id: string;
  readonly profileId: string;
  readonly expectedGeneration: number;
  readonly backup: PortableLibraryBackup;
  readonly planHash: string;
}

export type PortableDocumentValidator = (document: LabPackTargetDocument) =>
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export function createPortableLibraryBackup(input: {
  readonly id: string;
  readonly profileId: string;
  readonly createdAt: string;
  readonly sourceGeneration: number;
  readonly organization: LibraryOrganizationDocument;
  readonly activeDocuments: readonly LabPackTargetDocument[];
  readonly recoverableDocuments: readonly LabPackTargetDocument[];
  readonly validateDocument: PortableDocumentValidator;
}): PortableLibraryBackup {
  assertIdentifier(input.id, "backup id");
  assertIdentifier(input.profileId, "profile id");
  if (!isIsoTimestamp(input.createdAt) || !isGeneration(input.sourceGeneration)) {
    throw new Error("Portable library timestamp or generation is invalid.");
  }
  const organization = validateLibraryOrganization(input.organization);
  if (!organization.ok) throw new Error(organization.error);
  const activeDocuments = validateInventory(input.activeDocuments, input.validateDocument);
  const recoverableDocuments = validateInventory(input.recoverableDocuments, input.validateDocument);
  assertIsolatedInventories(activeDocuments, recoverableDocuments);
  const unsigned = {
    schemaVersion: PORTABLE_LIBRARY_SCHEMA_VERSION,
    id: input.id,
    profileId: input.profileId,
    applicationVersion: "3.0.0" as const,
    createdAt: input.createdAt,
    sourceGeneration: input.sourceGeneration,
    organization: organization.value,
    activeDocuments,
    recoverableDocuments,
  };
  const backup = { ...unsigned, backupHash: portableLibraryHash(unsigned) };
  assertWithinByteBound(backup);
  return clone(backup);
}

export function validatePortableLibraryBackup(
  value: unknown,
  validateDocument: PortableDocumentValidator,
): { readonly ok: true; readonly value: PortableLibraryBackup } | { readonly ok: false; readonly error: string } {
  try {
    assertWithinByteBound(value);
    if (!isRecord(value) || !exactKeys(value, [
      "schemaVersion", "id", "profileId", "applicationVersion", "createdAt", "sourceGeneration",
      "organization", "activeDocuments", "recoverableDocuments", "backupHash",
    ]) || value.schemaVersion !== PORTABLE_LIBRARY_SCHEMA_VERSION || value.applicationVersion !== "3.0.0" ||
      typeof value.backupHash !== "string" || !/^fnv1a32:[0-9a-f]{8}$/u.test(value.backupHash)) {
      throw new Error("Portable library backup has missing, unknown, or unsupported top-level fields.");
    }
    assertIdentifier(value.id, "backup id");
    assertIdentifier(value.profileId, "profile id");
    if (!isIsoTimestamp(value.createdAt) || !isGeneration(value.sourceGeneration)) {
      throw new Error("Portable library backup timestamp or generation is invalid.");
    }
    const organization = validateLibraryOrganization(value.organization);
    if (!organization.ok) throw new Error(organization.error);
    const activeDocuments = validateInventory(value.activeDocuments, validateDocument);
    const recoverableDocuments = validateInventory(value.recoverableDocuments, validateDocument);
    assertIsolatedInventories(activeDocuments, recoverableDocuments);
    const unsigned = {
      schemaVersion: PORTABLE_LIBRARY_SCHEMA_VERSION,
      id: value.id,
      profileId: value.profileId,
      applicationVersion: "3.0.0" as const,
      createdAt: value.createdAt,
      sourceGeneration: value.sourceGeneration,
      organization: organization.value,
      activeDocuments,
      recoverableDocuments,
    };
    if (portableLibraryHash(unsigned) !== value.backupHash) {
      throw new Error("Portable library backup hash does not match its exact profile, organization, and documents.");
    }
    return { ok: true, value: clone({ ...unsigned, backupHash: value.backupHash }) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Portable library backup is invalid." };
  }
}

export function stagePortableLibraryRestore(input: {
  readonly id: string;
  readonly text: string;
  readonly profileId: string;
  readonly expectedGeneration: number;
  readonly validateDocument: PortableDocumentValidator;
}): StagedPortableLibraryRestore {
  assertIdentifier(input.id, "restore id");
  assertIdentifier(input.profileId, "profile id");
  if (!isGeneration(input.expectedGeneration)) throw new Error("Portable library restore generation is invalid.");
  if (new TextEncoder().encode(input.text).byteLength > MAX_PORTABLE_LIBRARY_BYTES) {
    throw new Error("Portable library restore text exceeds its byte bound.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.text) as unknown;
  } catch {
    throw new Error("Portable library restore text is not valid JSON.");
  }
  const backup = validatePortableLibraryBackup(parsed, input.validateDocument);
  if (!backup.ok) throw new Error(backup.error);
  if (backup.value.profileId !== input.profileId) {
    throw new Error(`Portable library backup belongs to profile '${backup.value.profileId}', not '${input.profileId}'.`);
  }
  const unsigned = {
    schemaVersion: STAGED_PORTABLE_LIBRARY_SCHEMA_VERSION,
    id: input.id,
    profileId: input.profileId,
    expectedGeneration: input.expectedGeneration,
    backup: backup.value,
  };
  return clone({ ...unsigned, planHash: portableLibraryPlanHash(unsigned) });
}

export function validateStagedPortableLibraryRestore(
  value: unknown,
  validateDocument: PortableDocumentValidator,
): { readonly ok: true; readonly value: StagedPortableLibraryRestore } | { readonly ok: false; readonly error: string } {
  try {
    if (!isRecord(value) || !exactKeys(value, [
      "schemaVersion", "id", "profileId", "expectedGeneration", "backup", "planHash",
    ]) || value.schemaVersion !== STAGED_PORTABLE_LIBRARY_SCHEMA_VERSION ||
      typeof value.planHash !== "string" || !/^fnv1a32:[0-9a-f]{8}$/u.test(value.planHash)) {
      throw new Error("Staged portable library restore has missing, unknown, or unsupported fields.");
    }
    assertIdentifier(value.id, "restore id");
    assertIdentifier(value.profileId, "profile id");
    if (!isGeneration(value.expectedGeneration)) throw new Error("Staged portable library generation is invalid.");
    const backup = validatePortableLibraryBackup(value.backup, validateDocument);
    if (!backup.ok) throw new Error(backup.error);
    if (backup.value.profileId !== value.profileId) throw new Error("Staged restore profile does not match its backup profile.");
    const unsigned = {
      schemaVersion: STAGED_PORTABLE_LIBRARY_SCHEMA_VERSION,
      id: value.id,
      profileId: value.profileId,
      expectedGeneration: value.expectedGeneration,
      backup: backup.value,
    };
    if (portableLibraryPlanHash(unsigned) !== value.planHash) throw new Error("Staged portable library plan hash is stale.");
    return { ok: true, value: clone({ ...unsigned, planHash: value.planHash }) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Staged portable library restore is invalid." };
  }
}

export function serializePortableLibraryBackup(value: PortableLibraryBackup): string {
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).byteLength > MAX_PORTABLE_LIBRARY_BYTES) {
    throw new Error("Portable library backup exceeds its serialized byte bound.");
  }
  return text;
}

function validateInventory(value: unknown, validateDocument: PortableDocumentValidator): readonly LabPackTargetDocument[] {
  if (!Array.isArray(value) || value.length > MAX_PORTABLE_LIBRARY_DOCUMENTS) {
    throw new Error(`Portable library inventory cannot exceed ${MAX_PORTABLE_LIBRARY_DOCUMENTS} documents.`);
  }
  const documents = clone(value) as LabPackTargetDocument[];
  new MemoryLabPackImportTarget(documents);
  for (const document of documents) {
    const validation = validateDocument(document);
    if (!validation.ok) throw new Error(validation.error);
  }
  return documents;
}

function assertIsolatedInventories(
  active: readonly LabPackTargetDocument[],
  recoverable: readonly LabPackTargetDocument[],
): void {
  const activeKeys = new Set(active.map(documentKey));
  const recoverableKeys = recoverable.map(documentKey);
  if (recoverableKeys.some((key) => activeKeys.has(key))) {
    throw new Error("Portable library active and recoverable inventories must be identity-isolated.");
  }
  if (recoverable.some((document) => document.builtIn)) {
    throw new Error("Built-in documents cannot be stored as recoverable deletions.");
  }
}

function documentKey(document: LabPackTargetDocument): string {
  return `${document.kind}:${document.id}`;
}

function portableLibraryHash(value: unknown): string {
  return hashCanonical({ version: "physics-sandbox.portable-library/1", value });
}

function portableLibraryPlanHash(value: unknown): string {
  return hashCanonical({ version: "physics-sandbox.portable-library-restore/1", value });
}

function assertWithinByteBound(value: unknown): void {
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).byteLength > MAX_PORTABLE_LIBRARY_BYTES) {
    throw new Error("Portable library document exceeds its byte bound.");
  }
}

function assertIdentifier(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/u.test(value)) {
    throw new Error(`Portable library ${label} is invalid.`);
  }
}

function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
