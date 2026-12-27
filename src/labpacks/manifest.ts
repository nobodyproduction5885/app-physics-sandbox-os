import type { JsonValue } from "./canonicalize";

export const LAB_PACK_SCHEMA_VERSION = 1 as const;
export const LAB_PACK_MANIFEST_SCHEMA_VERSION = 1 as const;
export const LAB_PACK_INTEGRITY_ALGORITHM = "fnv1a32-canonical/1" as const;
export const LAB_PACK_INTEGRITY_DISCLAIMER =
  "Integrity hashes detect accidental or unreviewed content changes; they do not authenticate an author or publisher." as const;
export const MAX_LAB_PACK_DOCUMENTS = 256;
export const MAX_LAB_PACK_DOCUMENT_BYTES = 8 * 1024 * 1024;

export type LabPackDocumentKind =
  | "unit-context"
  | "scenario"
  | "scenario-template"
  | "scenario-authority"
  | "report-layout"
  | "experiment"
  | "universe-studio"
  | "timeline"
  | "mission-plan"
  | "mission-artifact"
  | "labscript"
  | "extension"
  | "study"
  | "comparison"
  | "story"
  | "lab-book"
  | "learner-progress"
  | "evidence-report"
  | "immutable-catalog";

export interface LabPackManifestEntry {
  readonly id: string;
  readonly kind: LabPackDocumentKind;
  readonly path: string;
  readonly documentId: string;
  readonly schemaVersion: number;
  readonly mutability: "immutable" | "mutable";
  readonly contentHash: string;
  readonly byteLength: number;
}

export interface LabPackManifest {
  readonly schemaVersion: typeof LAB_PACK_MANIFEST_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly packVersion: string;
  readonly createdAt: string;
  readonly applicationId: "physics-sandbox-os";
  readonly minimumApplicationVersion: string;
  readonly integrity: {
    readonly algorithm: typeof LAB_PACK_INTEGRITY_ALGORITHM;
    readonly scope: "manifest-and-canonical-documents";
    readonly disclaimer: typeof LAB_PACK_INTEGRITY_DISCLAIMER;
  };
  readonly entries: readonly LabPackManifestEntry[];
  readonly packHash: string;
}

export interface LabPackContainer {
  readonly schemaVersion: typeof LAB_PACK_SCHEMA_VERSION;
  readonly manifest: LabPackManifest;
  readonly documents: Readonly<Record<string, JsonValue>>;
}

export type LabPackValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateLabPackManifest(value: unknown): LabPackValidationResult<LabPackManifest> {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "packVersion", "createdAt", "applicationId",
    "minimumApplicationVersion", "integrity", "entries", "packHash",
  ]) || value.schemaVersion !== LAB_PACK_MANIFEST_SCHEMA_VERSION || !identifier(value.id) ||
      !text(value.title, 200) || !version(value.packVersion) || !isoDate(value.createdAt) ||
      value.applicationId !== "physics-sandbox-os" || !version(value.minimumApplicationVersion) ||
      !hash(value.packHash)) {
    return failure("Lab Pack manifest identity, version, timestamp, or keys are invalid.");
  }
  if (!isRecord(value.integrity) || !exactKeys(value.integrity, ["algorithm", "scope", "disclaimer"]) ||
      value.integrity.algorithm !== LAB_PACK_INTEGRITY_ALGORITHM ||
      value.integrity.scope !== "manifest-and-canonical-documents" ||
      value.integrity.disclaimer !== LAB_PACK_INTEGRITY_DISCLAIMER) {
    return failure("Lab Pack integrity metadata must use the exact supported algorithm, scope, and non-authentication wording.");
  }
  if (!Array.isArray(value.entries) || value.entries.length === 0 || value.entries.length > MAX_LAB_PACK_DOCUMENTS) {
    return failure(`Lab Pack inventory must contain 1-${MAX_LAB_PACK_DOCUMENTS} entries.`);
  }
  const entries: LabPackManifestEntry[] = [];
  for (const entry of value.entries) {
    const parsed = validateEntry(entry);
    if (!parsed.ok) return parsed;
    entries.push(parsed.value);
  }
  if (!unique(entries.map((entry) => entry.id)) || !unique(entries.map((entry) => entry.path)) ||
      !unique(entries.map((entry) => `${entry.kind}:${entry.documentId}`))) {
    return failure("Lab Pack entry ids, paths, and kind/document identities must be unique.");
  }
  const ordered = [...entries].sort((left, right) => left.path.localeCompare(right.path));
  if (entries.some((entry, index) => entry.path !== ordered[index].path)) {
    return failure("Lab Pack manifest entries must be stored in deterministic path order.");
  }
  return {
    ok: true,
    value: {
      schemaVersion: LAB_PACK_MANIFEST_SCHEMA_VERSION,
      id: value.id,
      title: value.title,
      packVersion: value.packVersion,
      createdAt: value.createdAt,
      applicationId: "physics-sandbox-os",
      minimumApplicationVersion: value.minimumApplicationVersion,
      integrity: {
        algorithm: LAB_PACK_INTEGRITY_ALGORITHM,
        scope: "manifest-and-canonical-documents",
        disclaimer: LAB_PACK_INTEGRITY_DISCLAIMER,
      },
      entries,
      packHash: value.packHash,
    },
  };
}

function validateEntry(value: unknown): LabPackValidationResult<LabPackManifestEntry> {
  if (!isRecord(value) || !exactKeys(value, [
    "id", "kind", "path", "documentId", "schemaVersion", "mutability", "contentHash", "byteLength",
  ]) || !identifier(value.id) || !documentKind(value.kind) || !safePath(value.path) ||
      !identifier(value.documentId) || !safeInteger(value.schemaVersion, 1, 1_000_000) ||
      !["immutable", "mutable"].includes(String(value.mutability)) || !hash(value.contentHash) ||
      !safeInteger(value.byteLength, 1, MAX_LAB_PACK_DOCUMENT_BYTES)) {
    return failure("Lab Pack manifest entry is invalid or exceeds its bounds.");
  }
  return { ok: true, value: value as unknown as LabPackManifestEntry };
}

export function deterministicLabPackPath(
  kind: LabPackDocumentKind,
  documentId: string,
  contentHash: string,
): string {
  const slug = documentId.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "document";
  return `documents/${kind}/${slug}-${contentHash.slice(-8)}.json`;
}

function documentKind(value: unknown): value is LabPackDocumentKind {
  return [
    "unit-context", "scenario", "scenario-template", "scenario-authority", "report-layout", "experiment", "universe-studio", "timeline", "mission-plan", "mission-artifact",
    "labscript", "extension", "study", "comparison", "story", "lab-book", "learner-progress",
    "evidence-report", "immutable-catalog",
  ].includes(String(value));
}

function safePath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 &&
    /^documents\/[a-z0-9-]+\/[a-z0-9._-]+\.json$/.test(value) &&
    !value.includes("..") && !value.includes("\\") && !value.startsWith("/");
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
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function version(value: unknown): value is string {
  return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/.test(value) && value.length <= 80;
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/.test(value);
}

function safeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function failure<T>(error: string): LabPackValidationResult<T> {
  return { ok: false, error };
}
