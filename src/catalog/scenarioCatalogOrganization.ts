import { hashCanonical } from "../simulation/replay";
import {
  searchScenarioCatalog,
  validateCatalog,
  type ScenarioCatalogDocument,
  type ScenarioCatalogEntry,
  type ScenarioCatalogKind,
} from "./scenarioCatalog";

export const SCENARIO_CATALOG_ORGANIZATION_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_CATALOG_COLLECTIONS = 128;
export const MAX_SCENARIO_CATALOG_COLLECTION_ENTRIES = 1_000;
export const MAX_SCENARIO_CATALOG_RECENTS = 128;

export interface ScenarioCatalogCollection {
  readonly id: string;
  readonly title: string;
  readonly entryKeys: readonly string[];
}

export interface ScenarioCatalogOrganization {
  readonly schemaVersion: typeof SCENARIO_CATALOG_ORGANIZATION_SCHEMA_VERSION;
  readonly id: string;
  readonly catalogId: string;
  readonly catalogHash: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly pinnedKeys: readonly string[];
  readonly recentKeys: readonly string[];
  readonly archivedKeys: readonly string[];
  readonly collections: readonly ScenarioCatalogCollection[];
  readonly organizationHash: string;
}

export type ScenarioCatalogOrganizationCommand =
  | { readonly type: "pin" | "unpin" | "touch-recent" | "archive" | "restore"; readonly key: string }
  | { readonly type: "create-collection"; readonly id: string; readonly title: string }
  | { readonly type: "rename-collection"; readonly id: string; readonly title: string }
  | { readonly type: "delete-collection"; readonly id: string }
  | { readonly type: "add-to-collection" | "remove-from-collection"; readonly id: string; readonly key: string };

export interface ScenarioCatalogAuthorityAction {
  readonly action: "duplicate" | "recoverable-delete";
  readonly sourceKey: string;
  readonly sourceHash: string;
  readonly sourceRevision: number;
  readonly targetDocumentId: string | null;
}

export function createScenarioCatalogOrganization(
  catalog: ScenarioCatalogDocument,
  input: { readonly id: string; readonly updatedAt: string },
): ScenarioCatalogOrganization {
  validateCatalog(catalog);
  return seal({
    schemaVersion: SCENARIO_CATALOG_ORGANIZATION_SCHEMA_VERSION,
    id: input.id,
    catalogId: catalog.id,
    catalogHash: catalog.catalogHash,
    revision: 0,
    updatedAt: input.updatedAt,
    pinnedKeys: [],
    recentKeys: [],
    archivedKeys: [],
    collections: [],
  });
}

export function reconcileScenarioCatalogOrganization(
  catalog: ScenarioCatalogDocument,
  organization: ScenarioCatalogOrganization,
  updatedAt: string,
): ScenarioCatalogOrganization {
  validateCatalog(catalog);
  validateScenarioCatalogOrganization(organization);
  const keys = new Set(catalog.entries.map((entry) => entry.key));
  return seal({
    ...withoutHash(organization),
    catalogId: catalog.id,
    catalogHash: catalog.catalogHash,
    revision: organization.revision + 1,
    updatedAt,
    pinnedKeys: organization.pinnedKeys.filter((key) => keys.has(key)),
    recentKeys: organization.recentKeys.filter((key) => keys.has(key)),
    archivedKeys: organization.archivedKeys.filter((key) => keys.has(key)),
    collections: organization.collections.map((collection) => ({
      ...collection,
      entryKeys: collection.entryKeys.filter((key) => keys.has(key)),
    })),
  });
}

export function updateScenarioCatalogOrganization(
  catalog: ScenarioCatalogDocument,
  organization: ScenarioCatalogOrganization,
  command: ScenarioCatalogOrganizationCommand,
  expectedRevision: number,
  updatedAt: string,
): ScenarioCatalogOrganization {
  validateCatalog(catalog);
  validateScenarioCatalogOrganization(organization, catalog);
  if (organization.revision !== expectedRevision) {
    throw new Error(`Scenario Catalog organization revision conflict: expected ${expectedRevision}, current ${organization.revision}.`);
  }
  const keys = new Set(catalog.entries.map((entry) => entry.key));
  const current = withoutHash(organization);
  let next = current;
  switch (command.type) {
    case "pin":
      requireCatalogKey(keys, command.key);
      next = { ...current, pinnedKeys: appendUnique(current.pinnedKeys, command.key) };
      break;
    case "unpin":
      next = { ...current, pinnedKeys: current.pinnedKeys.filter((key) => key !== command.key) };
      break;
    case "touch-recent":
      requireCatalogKey(keys, command.key);
      next = { ...current, recentKeys: [command.key, ...current.recentKeys.filter((key) => key !== command.key)].slice(0, MAX_SCENARIO_CATALOG_RECENTS) };
      break;
    case "archive":
      requireCatalogKey(keys, command.key);
      next = { ...current, archivedKeys: appendUnique(current.archivedKeys, command.key), pinnedKeys: current.pinnedKeys.filter((key) => key !== command.key) };
      break;
    case "restore":
      next = { ...current, archivedKeys: current.archivedKeys.filter((key) => key !== command.key) };
      break;
    case "create-collection":
      if (current.collections.some((collection) => collection.id === command.id)) throw new Error(`Scenario Catalog collection '${command.id}' already exists.`);
      next = { ...current, collections: [...current.collections, { id: command.id, title: command.title, entryKeys: [] }] };
      break;
    case "rename-collection":
      requireCollection(current.collections, command.id);
      next = { ...current, collections: current.collections.map((collection) => collection.id === command.id ? { ...collection, title: command.title } : collection) };
      break;
    case "delete-collection":
      requireCollection(current.collections, command.id);
      next = { ...current, collections: current.collections.filter((collection) => collection.id !== command.id) };
      break;
    case "add-to-collection":
      requireCatalogKey(keys, command.key);
      requireCollection(current.collections, command.id);
      next = { ...current, collections: current.collections.map((collection) => collection.id === command.id ? { ...collection, entryKeys: appendUnique(collection.entryKeys, command.key) } : collection) };
      break;
    case "remove-from-collection":
      requireCollection(current.collections, command.id);
      next = { ...current, collections: current.collections.map((collection) => collection.id === command.id ? { ...collection, entryKeys: collection.entryKeys.filter((key) => key !== command.key) } : collection) };
      break;
  }
  return seal({ ...next, revision: current.revision + 1, updatedAt });
}

export function organizedScenarioCatalogEntries(
  catalog: ScenarioCatalogDocument,
  organization: ScenarioCatalogOrganization,
  input: {
    readonly query?: string;
    readonly kinds?: readonly ScenarioCatalogKind[];
    readonly collectionId?: string;
    readonly pinnedOnly?: boolean;
    readonly includeArchived?: boolean;
    readonly sort?: "title" | "kind" | "recent";
  },
): readonly ScenarioCatalogEntry[] {
  validateScenarioCatalogOrganization(organization, catalog);
  const collection = input.collectionId ? requireCollection(organization.collections, input.collectionId) : null;
  const collectionKeys = collection ? new Set(collection.entryKeys) : null;
  const pinned = new Set(organization.pinnedKeys);
  const archived = new Set(organization.archivedKeys);
  const recentRank = new Map(organization.recentKeys.map((key, index) => [key, index]));
  return [...searchScenarioCatalog(catalog, { query: input.query, kinds: input.kinds })]
    .filter((entry) => (!collectionKeys || collectionKeys.has(entry.key)) && (!input.pinnedOnly || pinned.has(entry.key)) && (input.includeArchived || !archived.has(entry.key)))
    .sort((left, right) => {
      if (input.sort === "recent") return (recentRank.get(left.key) ?? Number.MAX_SAFE_INTEGER) - (recentRank.get(right.key) ?? Number.MAX_SAFE_INTEGER) || left.title.localeCompare(right.title);
      if (input.sort === "kind") return left.kind.localeCompare(right.kind) || left.title.localeCompare(right.title) || left.key.localeCompare(right.key);
      return left.title.localeCompare(right.title) || left.key.localeCompare(right.key);
    });
}

export function planScenarioCatalogAuthorityAction(
  catalog: ScenarioCatalogDocument,
  key: string,
  action: "duplicate" | "recoverable-delete",
  targetDocumentId: string | null,
): ScenarioCatalogAuthorityAction {
  validateCatalog(catalog);
  const entry = catalog.entries.find((candidate) => candidate.key === key);
  if (!entry) throw new Error(`Unknown Scenario Catalog entry '${key}'.`);
  if (entry.availability !== "active") throw new Error("Only active Scenario Catalog authority can be changed.");
  if (action === "recoverable-delete" && entry.mutability !== "mutable") throw new Error("Immutable Scenario Catalog authority cannot be deleted.");
  if (action === "duplicate" && (!targetDocumentId || !identifier(targetDocumentId) || targetDocumentId === entry.documentId)) {
    throw new Error("Scenario Catalog duplication requires a distinct safe target document id.");
  }
  if (action === "recoverable-delete" && targetDocumentId !== null) throw new Error("Recoverable delete does not accept a target document id.");
  return { action, sourceKey: entry.key, sourceHash: entry.contentHash, sourceRevision: entry.revision, targetDocumentId };
}

export function validateScenarioCatalogOrganization(
  value: ScenarioCatalogOrganization,
  catalog?: ScenarioCatalogDocument,
): void {
  const base = withoutHash(value);
  if (value.schemaVersion !== SCENARIO_CATALOG_ORGANIZATION_SCHEMA_VERSION || !identifier(value.id) || !identifier(value.catalogId) ||
      !hash(value.catalogHash) || !safeInteger(value.revision) || !isoDate(value.updatedAt) ||
      !boundedUniqueKeys(value.pinnedKeys, MAX_SCENARIO_CATALOG_ENTRIES) || !boundedUniqueKeys(value.recentKeys, MAX_SCENARIO_CATALOG_RECENTS) ||
      !boundedUniqueKeys(value.archivedKeys, MAX_SCENARIO_CATALOG_ENTRIES) || !Array.isArray(value.collections) ||
      value.collections.length > MAX_SCENARIO_CATALOG_COLLECTIONS || new Set(value.collections.map((collection) => collection.id)).size !== value.collections.length ||
      value.collections.some((collection) => !identifier(collection.id) || !title(collection.title) || !boundedUniqueKeys(collection.entryKeys, MAX_SCENARIO_CATALOG_COLLECTION_ENTRIES)) ||
      value.organizationHash !== hashCanonical({ version: "scenario-foundry.catalog-organization/1", organization: base })) {
    throw new Error("Scenario Catalog organization is malformed, unbounded, or has a stale hash.");
  }
  if (catalog) {
    validateCatalog(catalog);
    if (value.catalogId !== catalog.id || value.catalogHash !== catalog.catalogHash) throw new Error("Scenario Catalog organization is stale for the mounted catalog authority.");
    const keys = new Set(catalog.entries.map((entry) => entry.key));
    const referenced = [...value.pinnedKeys, ...value.recentKeys, ...value.archivedKeys, ...value.collections.flatMap((collection) => collection.entryKeys)];
    if (referenced.some((key) => !keys.has(key))) throw new Error("Scenario Catalog organization references an unavailable catalog entry.");
  }
}

const MAX_SCENARIO_CATALOG_ENTRIES = 10_000;

function seal(base: Omit<ScenarioCatalogOrganization, "organizationHash">): ScenarioCatalogOrganization {
  const candidate = { ...base, collections: base.collections.map((collection) => ({ ...collection, entryKeys: [...collection.entryKeys] })) };
  const organization = { ...candidate, organizationHash: hashCanonical({ version: "scenario-foundry.catalog-organization/1", organization: candidate }) };
  validateScenarioCatalogOrganization(organization);
  return organization;
}

function withoutHash(value: ScenarioCatalogOrganization): Omit<ScenarioCatalogOrganization, "organizationHash"> {
  const base = { ...value } as { organizationHash?: string } & Omit<ScenarioCatalogOrganization, "organizationHash">;
  delete base.organizationHash;
  return base;
}

function appendUnique(values: readonly string[], value: string): readonly string[] { return values.includes(value) ? values : [...values, value]; }
function requireCatalogKey(keys: ReadonlySet<string>, key: string): void { if (!keys.has(key)) throw new Error(`Unknown Scenario Catalog entry '${key}'.`); }
function requireCollection(collections: readonly ScenarioCatalogCollection[], id: string): ScenarioCatalogCollection { const value = collections.find((collection) => collection.id === id); if (!value) throw new Error(`Unknown Scenario Catalog collection '${id}'.`); return value; }
function boundedUniqueKeys(value: readonly string[], maximum: number): boolean { return Array.isArray(value) && value.length <= maximum && value.every(identifier) && new Set(value).size === value.length; }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function title(value: unknown): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= 240; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function safeInteger(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function isoDate(value: unknown): value is string { return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value; }
