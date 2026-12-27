import type { AuthoritativeLibraryDescriptor } from "../library";
import { validateLibraryDescriptor } from "../library";
import { hashCanonical } from "../simulation/replay";
import type { ScenarioTemplateDocument } from "../scenarios/templates";
import { validateScenarioTemplate } from "../scenarios/templates";

export const SCENARIO_CATALOG_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_CATALOG_ENTRIES = 10_000;
export const MAX_SCENARIO_CATALOG_ISSUES = 64;

export type ScenarioCatalogKind =
  | "scenario"
  | "scenario-template"
  | "script"
  | "extension"
  | "published-book"
  | "report-layout"
  | "report"
  | "lab-pack";

export interface ScenarioCatalogEntry {
  readonly key: string;
  readonly kind: ScenarioCatalogKind;
  readonly repositoryId: string;
  readonly documentId: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly revision: number;
  readonly contentHash: string;
  readonly mutability: "mutable" | "immutable-content-addressed";
  readonly availability: "active" | "recoverable" | "unavailable";
  readonly compatibility: readonly string[];
  readonly migrationStatus: "current" | "migration-available" | "unsupported";
  readonly installState: "built-in" | "installed" | "recoverable" | "not-installed" | "incompatible";
}

export interface ScenarioCatalogDocument {
  readonly schemaVersion: typeof SCENARIO_CATALOG_SCHEMA_VERSION;
  readonly id: string;
  readonly sourceGeneration: number;
  readonly entries: readonly ScenarioCatalogEntry[];
  readonly rebuiltAt: string;
  readonly catalogHash: string;
}

export interface ScenarioCatalogIssue {
  readonly key: string;
  readonly error: string;
}

export function scenarioCatalogEntryFromLibrary(descriptorValue: AuthoritativeLibraryDescriptor): ScenarioCatalogEntry {
  const descriptor = validateLibraryDescriptor(descriptorValue);
  if (!descriptor.ok || !["scenario", "scenario-template", "script", "extension", "lab-book", "report", "lab-pack"].includes(descriptor.value.documentKind)) {
    throw new Error(descriptor.ok ? "Library descriptor kind is unsupported by Scenario Catalog." : descriptor.error);
  }
  const kind = descriptor.value.documentKind === "lab-book" ? "published-book" : descriptor.value.documentKind as ScenarioCatalogKind;
  return {
    key: descriptor.value.documentKey,
    kind,
    repositoryId: descriptor.value.repositoryId,
    documentId: descriptor.value.documentId,
    title: descriptor.value.title,
    summary: descriptor.value.summary,
    tags: [],
    revision: descriptor.value.revision,
    contentHash: descriptor.value.contentHash,
    mutability: descriptor.value.mutability,
    availability: descriptor.value.availability === "deleted" ? "unavailable" : descriptor.value.availability,
    compatibility: ["physics-sandbox-os/4"],
    migrationStatus: "current",
    installState: descriptor.value.availability === "recoverable"
      ? "recoverable"
      : descriptor.value.availability === "deleted" ? "not-installed" : "installed",
  };
}

export function scenarioCatalogEntryFromTemplate(templateValue: ScenarioTemplateDocument): ScenarioCatalogEntry {
  const template = validateScenarioTemplate(templateValue);
  if (!template.ok) throw new Error(template.error);
  return {
    key: `scenario-template-repository:builtin:${template.value.id}`,
    kind: "scenario-template",
    repositoryId: "scenario-template-repository:builtin",
    documentId: template.value.id,
    title: template.value.title,
    summary: template.value.summary,
    tags: [template.value.availability.requiredModelFamily],
    revision: template.value.version,
    contentHash: template.value.definitionHash,
    mutability: "immutable-content-addressed",
    availability: "active",
    compatibility: [...template.value.compatibility],
    migrationStatus: "current",
    installState: "built-in",
  };
}

export function rebuildScenarioCatalog(input: {
  readonly id: string;
  readonly sourceGeneration: number;
  readonly rebuiltAt: string;
  readonly candidates: readonly unknown[];
}): { readonly catalog: ScenarioCatalogDocument; readonly issues: readonly ScenarioCatalogIssue[] } {
  if (!identifier(input.id) || !safeInteger(input.sourceGeneration) || !isoDate(input.rebuiltAt) || input.candidates.length > MAX_SCENARIO_CATALOG_ENTRIES) {
    throw new Error("Scenario Catalog rebuild input is invalid or exceeds its bound.");
  }
  const entries: ScenarioCatalogEntry[] = [];
  const issues: ScenarioCatalogIssue[] = [];
  for (let index = 0; index < input.candidates.length; index += 1) {
    const parsed = validateEntry(input.candidates[index]);
    if (!parsed.ok) {
      if (issues.length < MAX_SCENARIO_CATALOG_ISSUES) issues.push({ key: `candidate:${index}`, error: parsed.error.slice(0, 512) });
      continue;
    }
    entries.push(parsed.value);
  }
  entries.sort((left, right) => left.title.localeCompare(right.title) || left.kind.localeCompare(right.kind) || left.key.localeCompare(right.key));
  const seenKeys = new Set<string>();
  const duplicate = entries.find((entry) => seenKeys.has(entry.key) || !seenKeys.add(entry.key));
  if (duplicate) throw new Error(`Scenario Catalog contains duplicate key '${duplicate.key}'.`);
  const base = {
    schemaVersion: SCENARIO_CATALOG_SCHEMA_VERSION,
    id: input.id,
    sourceGeneration: input.sourceGeneration,
    entries,
    rebuiltAt: input.rebuiltAt,
  } as const;
  return {
    catalog: { ...base, catalogHash: hashCanonical({ version: "scenario-foundry.catalog/1", catalog: base }) },
    issues,
  };
}

export function searchScenarioCatalog(
  catalog: ScenarioCatalogDocument,
  input: { readonly query?: string; readonly kinds?: readonly ScenarioCatalogKind[]; readonly availability?: ScenarioCatalogEntry["availability"] },
): readonly ScenarioCatalogEntry[] {
  validateCatalog(catalog);
  const query = input.query?.trim().toLocaleLowerCase() ?? "";
  const kinds = input.kinds ? new Set(input.kinds) : null;
  return catalog.entries.filter((entry) =>
    (!query || `${entry.title}\n${entry.summary}\n${entry.tags.join("\n")}`.toLocaleLowerCase().includes(query)) &&
    (!kinds || kinds.has(entry.kind)) && (!input.availability || entry.availability === input.availability));
}

export function validateCatalog(catalog: ScenarioCatalogDocument): void {
  const base = { ...catalog };
  delete (base as { catalogHash?: string }).catalogHash;
  if (catalog.schemaVersion !== SCENARIO_CATALOG_SCHEMA_VERSION || catalog.entries.length > MAX_SCENARIO_CATALOG_ENTRIES ||
      catalog.catalogHash !== hashCanonical({ version: "scenario-foundry.catalog/1", catalog: base })) {
    throw new Error("Scenario Catalog hash or bound is invalid.");
  }
  for (const entry of catalog.entries) {
    const parsed = validateEntry(entry);
    if (!parsed.ok) throw new Error(parsed.error);
  }
}

function validateEntry(value: unknown): { ok: true; value: ScenarioCatalogEntry } | { ok: false; error: string } {
  const keys = ["key", "kind", "repositoryId", "documentId", "title", "summary", "tags", "revision", "contentHash", "mutability", "availability", "compatibility", "migrationStatus", "installState"];
  if (!record(value) || !exactKeys(value, keys) || !identifier(value.key) ||
      !["scenario", "scenario-template", "script", "extension", "published-book", "report-layout", "report", "lab-pack"].includes(String(value.kind)) ||
      !identifier(value.repositoryId) || !identifier(value.documentId) || !text(value.title, 240) || !boundedText(value.summary, 4_096) ||
      !stringArray(value.tags, 32, 120) || !safeInteger(value.revision) || !hash(value.contentHash) ||
      !["mutable", "immutable-content-addressed"].includes(String(value.mutability)) ||
      !["active", "recoverable", "unavailable"].includes(String(value.availability)) || !stringArray(value.compatibility, 32, 160) ||
      !["current", "migration-available", "unsupported"].includes(String(value.migrationStatus))) {
    return { ok: false, error: "Scenario Catalog entry is malformed or contains unknown fields." };
  }
  if (!["built-in", "installed", "recoverable", "not-installed", "incompatible"].includes(String(value.installState)) ||
      (value.migrationStatus === "unsupported" && value.installState !== "incompatible") ||
      (value.availability === "recoverable" && value.installState !== "recoverable") ||
      (value.installState === "built-in" && value.mutability !== "immutable-content-addressed")) {
    return { ok: false, error: "Scenario Catalog entry is malformed or contains unknown fields." };
  }
  return { ok: true, value: JSON.parse(JSON.stringify(value)) as ScenarioCatalogEntry };
}

function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean { const a = Object.keys(value).sort(); const b = [...keys].sort(); return a.length === b.length && a.every((key, index) => key === b[index]); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function safeInteger(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function text(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function boundedText(value: unknown, maximum: number): value is string { return typeof value === "string" && value.length <= maximum; }
function stringArray(value: unknown, maximum: number, textMaximum: number): value is string[] { return Array.isArray(value) && value.length <= maximum && value.every((entry) => text(entry, textMaximum)) && new Set(value).size === value.length; }
function isoDate(value: unknown): value is string { return typeof value === "string" && Number.isFinite(Date.parse(value)) && value.endsWith("Z"); }
