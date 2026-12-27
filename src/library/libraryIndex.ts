import {
  MAX_LIBRARY_COLLECTIONS,
  MAX_LIBRARY_ITEMS,
  validateLibraryDescriptor,
  validateLibraryOrganization,
  type AuthoritativeLibraryDescriptor,
  type LibraryAvailability,
  type LibraryCollection,
  type LibraryDocumentKind,
  type LibraryMutability,
  type LibraryOrganizationDocument,
  type LibrarySearchFacets
} from "./libraryItem";

export const LIBRARY_INDEX_SCHEMA_VERSION = 1 as const;
export const MAX_LIBRARY_INDEX_BYTES = 16 * 1024 * 1024;
export const MAX_LIBRARY_REBUILD_ERRORS = 1_000;

export interface LibraryIndexEntry {
  readonly documentKey: string;
  readonly repositoryId: string;
  readonly documentKind: LibraryDocumentKind;
  readonly documentId: string;
  readonly title: string;
  readonly summary: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly revision: number;
  readonly contentHash: string;
  readonly byteLength: number;
  readonly mutability: LibraryMutability;
  readonly availability: LibraryAvailability;
  readonly facets: LibrarySearchFacets;
  readonly tags: readonly string[];
  readonly collectionIds: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly recentRank: number | null;
}

export interface LibraryIndexDocument {
  readonly schemaVersion: typeof LIBRARY_INDEX_SCHEMA_VERSION;
  readonly id: string;
  readonly generation: number;
  readonly sourceOrganizationRevision: number;
  readonly builtAt: string;
  readonly entries: readonly LibraryIndexEntry[];
  readonly collections: readonly LibraryCollection[];
}

export interface LibraryRebuildError {
  readonly sourceIndex: number;
  readonly documentKey: string | null;
  readonly error: string;
}

export interface LibraryRebuildResult {
  readonly index: LibraryIndexDocument;
  readonly errors: readonly LibraryRebuildError[];
  readonly missingOrganizationKeys: readonly string[];
}

export type LibraryMutationAction = "archive" | "unarchive" | "duplicate" | "delete" | "restore";

export interface LibraryMutationPlan {
  readonly action: LibraryMutationAction;
  readonly documentKey: string;
  readonly repositoryId: string;
  readonly documentKind: LibraryDocumentKind;
  readonly documentId: string;
  readonly expectedRevision: number;
  readonly expectedHash: string;
  readonly confirmation: "none" | "always";
  readonly duplication: "not-applicable" | "deep-clone-required" | "immutable-hash-deduplication-allowed";
}

export function rebuildLibraryIndex(
  descriptors: readonly unknown[],
  organization: LibraryOrganizationDocument,
  input: { readonly id: string; readonly generation: number; readonly builtAt: string }
): LibraryRebuildResult {
  const parsedOrganization = validateLibraryOrganization(organization);
  if (!parsedOrganization.ok) throw new Error(parsedOrganization.error);
  if (descriptors.length > MAX_LIBRARY_ITEMS) throw new Error(`Library rebuild cannot exceed ${MAX_LIBRARY_ITEMS} descriptors.`);
  const valid: { descriptor: AuthoritativeLibraryDescriptor; sourceIndex: number }[] = [];
  const errors: LibraryRebuildError[] = [];
  descriptors.forEach((candidate, sourceIndex) => {
    const parsed = validateLibraryDescriptor(candidate);
    if (!parsed.ok) {
      if (errors.length < MAX_LIBRARY_REBUILD_ERRORS) errors.push({ sourceIndex, documentKey: readDocumentKey(candidate), error: parsed.error });
    } else valid.push({ descriptor: parsed.value, sourceIndex });
  });
  const counts = new Map<string, number>();
  for (const { descriptor } of valid) counts.set(descriptor.documentKey, (counts.get(descriptor.documentKey) ?? 0) + 1);
  const unique = valid.filter(({ descriptor, sourceIndex }) => {
    if (counts.get(descriptor.documentKey) === 1) return true;
    if (errors.length < MAX_LIBRARY_REBUILD_ERRORS) errors.push({ sourceIndex, documentKey: descriptor.documentKey, error: "Duplicate authoritative document key was isolated." });
    return false;
  });
  const organizationByKey = new Map(parsedOrganization.value.items.map((item) => [item.documentKey, item]));
  const recentByKey = new Map(parsedOrganization.value.recents.map((item, index) => [item.documentKey, index]));
  const entries: LibraryIndexEntry[] = unique.map(({ descriptor }) => {
    const metadata = organizationByKey.get(descriptor.documentKey);
    return {
      documentKey: descriptor.documentKey,
      repositoryId: descriptor.repositoryId,
      documentKind: descriptor.documentKind,
      documentId: descriptor.documentId,
      title: descriptor.title,
      summary: descriptor.summary,
      createdAt: descriptor.createdAt,
      updatedAt: descriptor.updatedAt,
      revision: descriptor.revision,
      contentHash: descriptor.contentHash,
      byteLength: descriptor.byteLength,
      mutability: descriptor.mutability,
      availability: descriptor.availability,
      facets: descriptor.facets,
      tags: metadata ? [...metadata.tags] : [],
      collectionIds: metadata ? [...metadata.collectionIds] : [],
      pinned: metadata?.pinned ?? false,
      archived: metadata?.archived ?? false,
      recentRank: recentByKey.get(descriptor.documentKey) ?? null
    };
  }).sort((left, right) => left.documentKey.localeCompare(right.documentKey));
  const descriptorKeys = new Set(entries.map((entry) => entry.documentKey));
  const missingOrganizationKeys = parsedOrganization.value.items.map((item) => item.documentKey)
    .filter((key) => !descriptorKeys.has(key)).sort();
  const index: LibraryIndexDocument = {
    schemaVersion: LIBRARY_INDEX_SCHEMA_VERSION,
    id: input.id,
    generation: input.generation,
    sourceOrganizationRevision: parsedOrganization.value.revision,
    builtAt: input.builtAt,
    entries,
    collections: parsedOrganization.value.collections.map((collection) => ({ ...collection }))
  };
  const validated = validateLibraryIndex(index);
  if (!validated.ok) throw new Error(validated.error);
  return { index: validated.value, errors, missingOrganizationKeys };
}

export function validateLibraryIndex(value: unknown):
  | { readonly ok: true; readonly value: LibraryIndexDocument }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "generation", "sourceOrganizationRevision", "builtAt", "entries", "collections"]) ||
    value.schemaVersion !== LIBRARY_INDEX_SCHEMA_VERSION || !isIdentifier(value.id) || !isNonnegativeSafeInteger(value.generation) ||
    !isNonnegativeSafeInteger(value.sourceOrganizationRevision) || !isIsoTimestamp(value.builtAt) || !Array.isArray(value.entries) ||
    value.entries.length > MAX_LIBRARY_ITEMS || !Array.isArray(value.collections) || value.collections.length > MAX_LIBRARY_COLLECTIONS) {
    return { ok: false, error: "Library index is malformed or exceeds its bounds." };
  }
  const descriptors = (value.entries as unknown[]).map((entry) => indexEntryToDescriptor(entry));
  if (descriptors.some((descriptor) => descriptor === null)) return { ok: false, error: "Library index entry is malformed." };
  const entries: LibraryIndexEntry[] = [];
  for (let index = 0; index < value.entries.length; index += 1) {
    const candidate = value.entries[index];
    const descriptor = descriptors[index];
    if (!descriptor || !isRecord(candidate) || !hasExactKeys(candidate, INDEX_ENTRY_KEYS)) return { ok: false, error: "Library index entry contains unknown fields." };
    const parsed = validateLibraryDescriptor(descriptor);
    if (!parsed.ok || !isStringArray(candidate.tags, 32) || !isStringArray(candidate.collectionIds, 16) ||
      typeof candidate.pinned !== "boolean" || typeof candidate.archived !== "boolean" ||
      (candidate.recentRank !== null && !isNonnegativeSafeInteger(candidate.recentRank))) {
      return { ok: false, error: parsed.ok ? "Library index organization metadata is invalid." : parsed.error };
    }
    entries.push({
      documentKey: parsed.value.documentKey,
      repositoryId: parsed.value.repositoryId,
      documentKind: parsed.value.documentKind,
      documentId: parsed.value.documentId,
      title: parsed.value.title,
      summary: parsed.value.summary,
      createdAt: parsed.value.createdAt,
      updatedAt: parsed.value.updatedAt,
      revision: parsed.value.revision,
      contentHash: parsed.value.contentHash,
      byteLength: parsed.value.byteLength,
      mutability: parsed.value.mutability,
      availability: parsed.value.availability,
      facets: parsed.value.facets,
      tags: [...candidate.tags] as string[],
      collectionIds: [...candidate.collectionIds] as string[],
      pinned: candidate.pinned,
      archived: candidate.archived,
      recentRank: candidate.recentRank as number | null
    });
  }
  if (new Set(entries.map((entry) => entry.documentKey)).size !== entries.length) return { ok: false, error: "Library index document keys must be unique." };
  const collections = value.collections as LibraryCollection[];
  const organizationProbe = validateLibraryOrganization({
    schemaVersion: 1,
    id: "library-index.collection-validation",
    revision: 0,
    collections,
    items: [],
    recents: [],
    updatedAt: value.builtAt
  });
  if (!organizationProbe.ok) return { ok: false, error: organizationProbe.error };
  const collectionIds = new Set(organizationProbe.value.collections.map((collection) => collection.id));
  if (entries.some((entry) => entry.collectionIds.some((id) => !collectionIds.has(id)))) {
    return { ok: false, error: "Library index entry references an unknown collection." };
  }
  const normalized: LibraryIndexDocument = {
    schemaVersion: LIBRARY_INDEX_SCHEMA_VERSION,
    id: value.id,
    generation: value.generation as number,
    sourceOrganizationRevision: value.sourceOrganizationRevision as number,
    builtAt: value.builtAt,
    entries,
    collections: organizationProbe.value.collections
  };
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_LIBRARY_INDEX_BYTES) {
    return { ok: false, error: `Library index exceeds ${MAX_LIBRARY_INDEX_BYTES} bytes.` };
  }
  return { ok: true, value: normalized };
}

export function planLibraryMutation(entry: LibraryIndexEntry, action: LibraryMutationAction):
  | { readonly ok: true; readonly value: LibraryMutationPlan }
  | { readonly ok: false; readonly error: string } {
  if (action === "restore" && entry.availability !== "recoverable") return { ok: false, error: "Only a recoverable authoritative document can be restored." };
  if (action === "delete" && entry.availability === "deleted") return { ok: false, error: "Document is already deleted." };
  if (action === "archive" && entry.archived) return { ok: false, error: "Document is already archived." };
  if (action === "unarchive" && !entry.archived) return { ok: false, error: "Document is not archived." };
  return {
    ok: true,
    value: {
      action,
      documentKey: entry.documentKey,
      repositoryId: entry.repositoryId,
      documentKind: entry.documentKind,
      documentId: entry.documentId,
      expectedRevision: entry.revision,
      expectedHash: entry.contentHash,
      confirmation: action === "delete" ? "always" : "none",
      duplication: action !== "duplicate" ? "not-applicable" : entry.mutability === "mutable"
        ? "deep-clone-required" : "immutable-hash-deduplication-allowed"
    }
  };
}

const INDEX_ENTRY_KEYS = [
  "documentKey", "repositoryId", "documentKind", "documentId", "title", "summary", "createdAt", "updatedAt", "revision", "contentHash",
  "byteLength", "mutability", "availability", "facets", "tags", "collectionIds", "pinned", "archived", "recentRank"
];

function indexEntryToDescriptor(value: unknown): Record<string, unknown> | null {
  if (!isRecord(value)) return null;
  const descriptor: Record<string, unknown> = { schemaVersion: 1 };
  for (const key of INDEX_ENTRY_KEYS.slice(0, 14)) descriptor[key] = value[key];
  return descriptor;
}

function readDocumentKey(value: unknown): string | null {
  return isRecord(value) && typeof value.documentKey === "string" ? value.documentKey : null;
}

function isStringArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum &&
    value.every((item) => typeof item === "string" && item.trim().length > 0 && item.length <= 160) && new Set(value).size === value.length;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
