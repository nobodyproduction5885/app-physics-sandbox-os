export const LIBRARY_DESCRIPTOR_SCHEMA_VERSION = 1 as const;
export const LIBRARY_ORGANIZATION_SCHEMA_VERSION = 1 as const;
export const MAX_LIBRARY_ITEMS = 10_000;
export const MAX_LIBRARY_COLLECTIONS = 256;
export const MAX_LIBRARY_TAGS_PER_ITEM = 32;
export const MAX_LIBRARY_COLLECTIONS_PER_ITEM = 16;
export const MAX_LIBRARY_RECENTS = 256;
export const MAX_LIBRARY_FACET_VALUES = 32;

export type LibraryDocumentKind =
  | "experiment"
  | "scenario"
  | "scenario-template"
  | "studio"
  | "comparison"
  | "study"
  | "challenge"
  | "mission"
  | "mission-execution"
  | "uncertainty-run"
  | "optimization-run"
  | "script"
  | "extension"
  | "lab-pack"
  | "lab-book"
  | "story"
  | "report"
  | "reference-catalog"
  | "library-organization"
  | "workspace-layout";

export type LibraryMutability = "mutable" | "immutable-content-addressed";
export type LibraryAvailability = "active" | "recoverable" | "deleted";

export interface LibrarySearchFacets {
  readonly bodies: readonly string[];
  readonly spacecraft: readonly string[];
  readonly objectives: readonly string[];
  readonly scripts: readonly string[];
  readonly times: readonly string[];
}

export interface AuthoritativeLibraryDescriptor {
  readonly schemaVersion: typeof LIBRARY_DESCRIPTOR_SCHEMA_VERSION;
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
}

export interface LibraryCollection {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface LibraryOrganizationItem {
  readonly documentKey: string;
  readonly tags: readonly string[];
  readonly collectionIds: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
}

export interface LibraryRecentItem {
  readonly documentKey: string;
  readonly accessedAt: string;
}

export interface LibraryOrganizationDocument {
  readonly schemaVersion: typeof LIBRARY_ORGANIZATION_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly collections: readonly LibraryCollection[];
  readonly items: readonly LibraryOrganizationItem[];
  readonly recents: readonly LibraryRecentItem[];
  readonly updatedAt: string;
}

export function createLibraryOrganization(id: string, now: string): LibraryOrganizationDocument {
  if (!isIdentifier(id) || !isIsoTimestamp(now)) throw new Error("Library organization id or timestamp is invalid.");
  return {
    schemaVersion: LIBRARY_ORGANIZATION_SCHEMA_VERSION,
    id,
    revision: 0,
    collections: [],
    items: [],
    recents: [],
    updatedAt: now
  };
}

export function validateLibraryDescriptor(value: unknown):
  | { readonly ok: true; readonly value: AuthoritativeLibraryDescriptor }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "documentKey", "repositoryId", "documentKind", "documentId", "title", "summary", "createdAt", "updatedAt",
    "revision", "contentHash", "byteLength", "mutability", "availability", "facets"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== LIBRARY_DESCRIPTOR_SCHEMA_VERSION ||
    !isIdentifier(value.documentKey) || !isIdentifier(value.repositoryId) || !DOCUMENT_KINDS.includes(value.documentKind as LibraryDocumentKind) ||
    !isIdentifier(value.documentId) || !isText(value.title, 240) || !isBoundedText(value.summary, 2_048) ||
    !isIsoTimestamp(value.createdAt) || !isIsoTimestamp(value.updatedAt) || !isNonnegativeSafeInteger(value.revision) ||
    !isText(value.contentHash, 256) || !isNonnegativeSafeInteger(value.byteLength) ||
    !["mutable", "immutable-content-addressed"].includes(String(value.mutability)) ||
    !["active", "recoverable", "deleted"].includes(String(value.availability))) {
    return { ok: false, error: "Library descriptor is malformed or contains unsupported metadata." };
  }
  const facets = validateFacets(value.facets);
  if (!facets.ok) return facets;
  return {
    ok: true,
    value: {
      schemaVersion: LIBRARY_DESCRIPTOR_SCHEMA_VERSION,
      documentKey: value.documentKey,
      repositoryId: value.repositoryId,
      documentKind: value.documentKind as LibraryDocumentKind,
      documentId: value.documentId,
      title: value.title,
      summary: value.summary,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      revision: value.revision as number,
      contentHash: value.contentHash,
      byteLength: value.byteLength as number,
      mutability: value.mutability as LibraryMutability,
      availability: value.availability as LibraryAvailability,
      facets: facets.value
    }
  };
}

export function validateLibraryOrganization(value: unknown):
  | { readonly ok: true; readonly value: LibraryOrganizationDocument }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "revision", "collections", "items", "recents", "updatedAt"]) ||
    value.schemaVersion !== LIBRARY_ORGANIZATION_SCHEMA_VERSION || !isIdentifier(value.id) || !isNonnegativeSafeInteger(value.revision) ||
    !Array.isArray(value.collections) || value.collections.length > MAX_LIBRARY_COLLECTIONS || !Array.isArray(value.items) ||
    value.items.length > MAX_LIBRARY_ITEMS || !Array.isArray(value.recents) || value.recents.length > MAX_LIBRARY_RECENTS || !isIsoTimestamp(value.updatedAt)) {
    return { ok: false, error: "Library organization is malformed or exceeds its collection/item bounds." };
  }
  const collections: LibraryCollection[] = [];
  for (const candidate of value.collections) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["id", "label", "description", "createdAt", "updatedAt"]) ||
      !isIdentifier(candidate.id) || !isText(candidate.label, 160) || !isBoundedText(candidate.description, 1_024) ||
      !isIsoTimestamp(candidate.createdAt) || !isIsoTimestamp(candidate.updatedAt)) {
      return { ok: false, error: "Library collection is malformed." };
    }
    collections.push({ id: candidate.id, label: candidate.label, description: candidate.description, createdAt: candidate.createdAt, updatedAt: candidate.updatedAt });
  }
  if (new Set(collections.map((collection) => collection.id)).size !== collections.length) {
    return { ok: false, error: "Library collection ids must be unique." };
  }
  const collectionIds = new Set(collections.map((collection) => collection.id));
  const items: LibraryOrganizationItem[] = [];
  for (const candidate of value.items) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["documentKey", "tags", "collectionIds", "pinned", "archived"]) ||
      !isIdentifier(candidate.documentKey) || !isUniqueTextArray(candidate.tags, MAX_LIBRARY_TAGS_PER_ITEM, 80) ||
      !isUniqueIdentifierArray(candidate.collectionIds, MAX_LIBRARY_COLLECTIONS_PER_ITEM) ||
      (candidate.collectionIds as string[]).some((id) => !collectionIds.has(id)) || typeof candidate.pinned !== "boolean" || typeof candidate.archived !== "boolean") {
      return { ok: false, error: "Library organization item is malformed or references an unknown collection." };
    }
    items.push({
      documentKey: candidate.documentKey,
      tags: [...candidate.tags] as string[],
      collectionIds: [...candidate.collectionIds] as string[],
      pinned: candidate.pinned,
      archived: candidate.archived
    });
  }
  if (new Set(items.map((item) => item.documentKey)).size !== items.length) {
    return { ok: false, error: "Library organization document keys must be unique." };
  }
  const recents: LibraryRecentItem[] = [];
  for (const candidate of value.recents) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["documentKey", "accessedAt"]) ||
      !isIdentifier(candidate.documentKey) || !isIsoTimestamp(candidate.accessedAt)) {
      return { ok: false, error: "Library recent entry is malformed." };
    }
    recents.push({ documentKey: candidate.documentKey, accessedAt: candidate.accessedAt });
  }
  if (new Set(recents.map((item) => item.documentKey)).size !== recents.length) {
    return { ok: false, error: "Library recent document keys must be unique." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: LIBRARY_ORGANIZATION_SCHEMA_VERSION,
      id: value.id,
      revision: value.revision as number,
      collections,
      items,
      recents,
      updatedAt: value.updatedAt
    }
  };
}

export function updateLibraryOrganizationItem(
  organization: LibraryOrganizationDocument,
  documentKey: string,
  patch: Partial<Pick<LibraryOrganizationItem, "tags" | "collectionIds" | "pinned" | "archived">>,
  now: string
): LibraryOrganizationDocument {
  const validated = validateLibraryOrganization(organization);
  if (!validated.ok) throw new Error(validated.error);
  const existing = validated.value.items.find((item) => item.documentKey === documentKey) ?? {
    documentKey, tags: [], collectionIds: [], pinned: false, archived: false
  };
  const next: LibraryOrganizationItem = { ...existing, ...patch };
  const candidate: LibraryOrganizationDocument = {
    ...validated.value,
    revision: validated.value.revision + 1,
    items: [...validated.value.items.filter((item) => item.documentKey !== documentKey), next]
      .sort((left, right) => left.documentKey.localeCompare(right.documentKey)),
    updatedAt: now
  };
  const result = validateLibraryOrganization(candidate);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function upsertLibraryCollection(
  organization: LibraryOrganizationDocument,
  collection: LibraryCollection
): LibraryOrganizationDocument {
  const validated = validateLibraryOrganization(organization);
  if (!validated.ok) throw new Error(validated.error);
  const existing = validated.value.collections.find((item) => item.id === collection.id);
  if (validated.value.collections.length >= MAX_LIBRARY_COLLECTIONS && !existing) {
    throw new Error(`Library organization cannot exceed ${MAX_LIBRARY_COLLECTIONS} collections.`);
  }
  const candidate: LibraryOrganizationDocument = {
    ...validated.value,
    revision: validated.value.revision + 1,
    collections: [...validated.value.collections.filter((item) => item.id !== collection.id), { ...collection }]
      .sort((left, right) => left.id.localeCompare(right.id)),
    updatedAt: collection.updatedAt
  };
  const result = validateLibraryOrganization(candidate);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function removeLibraryCollection(
  organization: LibraryOrganizationDocument,
  collectionId: string,
  now: string
): LibraryOrganizationDocument {
  const validated = validateLibraryOrganization(organization);
  if (!validated.ok) throw new Error(validated.error);
  if (!validated.value.collections.some((item) => item.id === collectionId)) return validated.value;
  const candidate: LibraryOrganizationDocument = {
    ...validated.value,
    revision: validated.value.revision + 1,
    collections: validated.value.collections.filter((item) => item.id !== collectionId),
    items: validated.value.items.map((item) => ({
      ...item,
      collectionIds: item.collectionIds.filter((id) => id !== collectionId)
    })),
    updatedAt: now
  };
  const result = validateLibraryOrganization(candidate);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function recordLibraryRecent(
  organization: LibraryOrganizationDocument,
  documentKey: string,
  accessedAt: string
): LibraryOrganizationDocument {
  const validated = validateLibraryOrganization(organization);
  if (!validated.ok || !isIdentifier(documentKey) || !isIsoTimestamp(accessedAt)) throw new Error(validated.ok ? "Recent library entry is invalid." : validated.error);
  return {
    ...validated.value,
    revision: validated.value.revision + 1,
    recents: [{ documentKey, accessedAt }, ...validated.value.recents.filter((item) => item.documentKey !== documentKey)]
      .slice(0, MAX_LIBRARY_RECENTS),
    updatedAt: accessedAt
  };
}

const DOCUMENT_KINDS: readonly LibraryDocumentKind[] = [
  "experiment", "scenario", "scenario-template", "studio", "comparison", "study", "challenge", "mission", "mission-execution", "uncertainty-run", "optimization-run",
  "script", "extension", "lab-pack", "lab-book", "story", "report", "reference-catalog", "library-organization", "workspace-layout"
];

function validateFacets(value: unknown):
  | { readonly ok: true; readonly value: LibrarySearchFacets }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["bodies", "spacecraft", "objectives", "scripts", "times"])) {
    return { ok: false, error: "Library search facets contain missing or unknown fields." };
  }
  for (const key of ["bodies", "spacecraft", "objectives", "scripts", "times"] as const) {
    if (!isUniqueTextArray(value[key], MAX_LIBRARY_FACET_VALUES, 160)) {
      return { ok: false, error: `Library search facet '${key}' exceeds its bounds.` };
    }
  }
  return {
    ok: true,
    value: {
      bodies: [...(value.bodies as string[])],
      spacecraft: [...(value.spacecraft as string[])],
      objectives: [...(value.objectives as string[])],
      scripts: [...(value.scripts as string[])],
      times: [...(value.times as string[])]
    }
  };
}

function isUniqueIdentifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(isIdentifier) && new Set(value).size === value.length;
}

function isUniqueTextArray(value: unknown, maximumItems: number, maximumText: number): value is string[] {
  return Array.isArray(value) && value.length <= maximumItems && value.every((item) => isText(item, maximumText)) && new Set(value).size === value.length;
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

function isBoundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}

function isText(value: unknown, maximum: number): value is string {
  return isBoundedText(value, maximum) && value.trim().length > 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
