import { hashCanonical } from "../simulation/replay";

export const PRODUCT_CONTEXT_SCHEMA_VERSION = 1 as const;
export const MAX_PRODUCT_CONTEXT_LINEAGE = 16;

export type ProductAuthorityRole =
  | "active-profile"
  | "source-profile"
  | "target-profile"
  | "second-target-profile"
  | "built-in";

export interface ProductContextDescriptor {
  readonly schemaVersion: typeof PRODUCT_CONTEXT_SCHEMA_VERSION;
  readonly profileId: string;
  readonly storageId: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly workspaceKind: string;
  readonly documentKind: string | null;
  readonly documentId: string | null;
  readonly documentRevision: number | null;
  readonly documentGeneration: number | null;
  readonly contentHash: string | null;
  readonly scientificHash: string | null;
  readonly artifactHash: string | null;
  readonly mode: "editable" | "read-only" | "recovery" | "unavailable";
  readonly availability: "active" | "recoverable" | "unavailable" | "incompatible";
  readonly mutability: "mutable" | "immutable-content-addressed" | "none";
  readonly builtIn: boolean;
  readonly authorityRole: ProductAuthorityRole;
  readonly title: string;
  readonly summary: string;
  readonly sourceLabel: string;
  readonly lineage: readonly string[];
  readonly contextHash: string;
}

export type ProductContextInput = Omit<ProductContextDescriptor, "schemaVersion" | "contextHash">;

export function createProductContextDescriptor(input: ProductContextInput): ProductContextDescriptor {
  const base = { schemaVersion: PRODUCT_CONTEXT_SCHEMA_VERSION, ...structuredClone(input) };
  const descriptor = {
    ...base,
    contextHash: hashCanonical({ version: "physics-sandbox-os.product-context/1", context: base }),
  };
  const validated = validateProductContextDescriptor(descriptor);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

export function validateProductContextDescriptor(value: unknown):
  | { readonly ok: true; readonly value: ProductContextDescriptor }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || containsUnsafeKey(value) || !exactKeys(value, [
    "schemaVersion", "profileId", "storageId", "repositoryId", "workspaceId", "sessionGeneration",
    "workspaceKind", "documentKind", "documentId", "documentRevision", "documentGeneration",
    "contentHash", "scientificHash", "artifactHash", "mode", "availability", "mutability", "builtIn",
    "authorityRole", "title", "summary", "sourceLabel", "lineage", "contextHash",
  ]) || value.schemaVersion !== PRODUCT_CONTEXT_SCHEMA_VERSION || !identifier(value.profileId) ||
      !identifier(value.storageId) || !identifier(value.repositoryId) || !identifier(value.workspaceId) ||
      !nonnegativeInteger(value.sessionGeneration) || !boundedText(value.workspaceKind, 120, false) ||
      !nullableBoundedText(value.documentKind, 120) || !nullableBoundedText(value.documentId, 240) ||
      !nullableInteger(value.documentRevision) || !nullableInteger(value.documentGeneration) ||
      !nullableBoundedText(value.contentHash, 240) || !nullableBoundedText(value.scientificHash, 240) ||
      !nullableBoundedText(value.artifactHash, 240) ||
      !["editable", "read-only", "recovery", "unavailable"].includes(String(value.mode)) ||
      !["active", "recoverable", "unavailable", "incompatible"].includes(String(value.availability)) ||
      !["mutable", "immutable-content-addressed", "none"].includes(String(value.mutability)) ||
      typeof value.builtIn !== "boolean" || !AUTHORITY_ROLES.includes(value.authorityRole as ProductAuthorityRole) ||
      !boundedText(value.title, 240, true) || !boundedText(value.summary, 2_048, true) ||
      !boundedText(value.sourceLabel, 1_024, true) || !stringArray(value.lineage) ||
      !hashToken(value.contextHash)) {
    return { ok: false, error: "Product context identity, keys, bounds, or authority fields are invalid." };
  }
  const descriptor = value as unknown as ProductContextDescriptor;
  if (descriptor.contextHash !== contextHash(withoutHash(descriptor))) {
    return { ok: false, error: "Product context hash is forged or stale." };
  }
  if ((descriptor.documentId === null) !== (descriptor.documentKind === null) ||
      (descriptor.mode === "editable" && descriptor.mutability !== "mutable") ||
      (descriptor.builtIn && descriptor.authorityRole !== "built-in")) {
    return { ok: false, error: "Product context document, mode, mutability, or built-in authority is contradictory." };
  }
  return { ok: true, value: structuredClone(descriptor) };
}

export function productContextBreadcrumbs(context: ProductContextDescriptor): readonly string[] {
  const validated = validateProductContextDescriptor(context);
  if (!validated.ok) throw new Error(validated.error);
  return [
    `Profile ${validated.value.profileId}`,
    humanize(validated.value.workspaceKind),
    validated.value.title || (validated.value.documentKind ? `Untitled ${humanize(validated.value.documentKind)}` : "Start"),
  ];
}

export function resolveExactContextTarget(
  expected: Pick<ProductContextDescriptor, "profileId" | "storageId" | "repositoryId" | "documentKind" | "documentId" | "documentRevision" | "documentGeneration" | "contentHash">,
  candidates: readonly ProductContextDescriptor[],
): ProductContextDescriptor | null {
  const result = candidates.find((candidate) => candidate.profileId === expected.profileId &&
    candidate.storageId === expected.storageId && candidate.repositoryId === expected.repositoryId &&
    candidate.documentKind === expected.documentKind && candidate.documentId === expected.documentId &&
    candidate.documentRevision === expected.documentRevision && candidate.documentGeneration === expected.documentGeneration &&
    candidate.contentHash === expected.contentHash && candidate.availability === "active");
  return result ? structuredClone(result) : null;
}

function contextHash(value: Omit<ProductContextDescriptor, "contextHash">): string {
  return hashCanonical({ version: "physics-sandbox-os.product-context/1", context: value });
}

function withoutHash(value: ProductContextDescriptor): Omit<ProductContextDescriptor, "contextHash"> {
  const { contextHash, ...descriptor } = structuredClone(value);
  void contextHash;
  return descriptor;
}

function humanize(value: string): string {
  return value.replaceAll("-", " ").replace(/(^|\s)\S/gu, (letter) => letter.toLocaleUpperCase("en-US"));
}

function containsUnsafeKey(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (Array.isArray(value)) return value.some((entry) => containsUnsafeKey(entry, depth + 1));
  if (!record(value)) return false;
  return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key) || containsUnsafeKey(value[key], depth + 1));
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value) &&
    !["__proto__", "prototype", "constructor"].includes(value);
}

function boundedText(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function nullableBoundedText(value: unknown, maximum: number): value is string | null {
  return value === null || boundedText(value, maximum, false);
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function nullableInteger(value: unknown): value is number | null {
  return value === null || nonnegativeInteger(value);
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_PRODUCT_CONTEXT_LINEAGE &&
    value.every((entry) => boundedText(entry, 1_024, false)) && new Set(value).size === value.length;
}

function hashToken(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

const AUTHORITY_ROLES: readonly ProductAuthorityRole[] = [
  "active-profile", "source-profile", "target-profile", "second-target-profile", "built-in",
];
