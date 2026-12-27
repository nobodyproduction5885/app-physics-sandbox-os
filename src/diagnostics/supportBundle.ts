import { canonicalJson } from "../labpacks/canonicalize";
import { hashCanonical } from "../simulation/replay";
import type { ProductVersionAuthority } from "../versioning";

export const SUPPORT_BUNDLE_SCHEMA_VERSION = 1 as const;
export const MAX_SUPPORT_BUNDLE_BYTES = 131_072;
export const MAX_SUPPORT_ERROR_EVENTS = 32;

export interface ProductResourceMeasurement {
  readonly value: number | null;
  readonly status: "measured" | "unavailable";
  readonly source: string;
}

export type ProductResourceMeasurements = Readonly<Record<ProductResourceCategory, ProductResourceMeasurement>>;
export type ProductResourceCategory = "workers" | "tasks" | "queues" | "requests" | "timers" |
  "objectUrls" | "buffers" | "subscriptions" | "controllers" | "burns";

export interface DiagnosticErrorEvent {
  readonly category: string;
  readonly code: string;
  readonly occurredAt: string;
}

export interface SupportBundleDocument {
  readonly schemaVersion: typeof SUPPORT_BUNDLE_SCHEMA_VERSION;
  readonly kind: "physics-sandbox-os-support-metadata";
  readonly generatedAt: string;
  readonly versions: {
    readonly productEra: string;
    readonly packageVersion: string;
    readonly applicationCompatibilityVersion: string;
    readonly releaseVersion: string | null;
  };
  readonly graphs: {
    readonly build: string;
    readonly active: string | null;
    readonly waiting: string | null;
  };
  readonly environment: {
    readonly browserFamily: string;
    readonly browserVersion: string;
    readonly operatingSystemFamily: string;
    readonly operatingSystemVersion: string;
  };
  readonly storage: {
    readonly mode: "durable" | "volatile" | "unavailable";
    readonly repositoryCount: number;
    readonly recordCount: number;
    readonly byteCount: number;
    readonly recoveryRecordCount: number;
  };
  readonly resources: ProductResourceMeasurements;
  readonly compatibilityCategories: readonly string[];
  readonly errors: readonly DiagnosticErrorEvent[];
  readonly fieldInventory: readonly string[];
  readonly uploadPolicy: "local-explicit-only";
  readonly bundleHash: string;
}

export interface CreateSupportBundleInput {
  readonly generatedAt: string;
  readonly versionAuthority: ProductVersionAuthority;
  readonly activeGraph: string | null;
  readonly waitingGraph: string | null;
  readonly userAgent: string;
  readonly storage: SupportBundleDocument["storage"];
  readonly resources: ProductResourceMeasurements;
  readonly compatibilityCategories: readonly string[];
  readonly errors: readonly DiagnosticErrorEvent[];
}

const FIELD_INVENTORY = [
  "versions.productEra", "versions.packageVersion", "versions.applicationCompatibilityVersion", "versions.releaseVersion",
  "graphs.build", "graphs.active", "graphs.waiting", "environment.browserFamily", "environment.browserVersion",
  "environment.operatingSystemFamily", "environment.operatingSystemVersion", "storage.mode", "storage.repositoryCount",
  "storage.recordCount", "storage.byteCount", "storage.recoveryRecordCount",
  ...(["workers", "tasks", "queues", "requests", "timers", "objectUrls", "buffers", "subscriptions", "controllers", "burns"] as const)
    .flatMap((category) => [`resources.${category}.value`, `resources.${category}.status`, `resources.${category}.source`]),
  "compatibilityCategories", "errors.category",
  "errors.code", "errors.occurredAt",
] as const;

export function createSupportBundle(input: CreateSupportBundleInput): SupportBundleDocument {
  if (!timestamp(input.generatedAt)) throw new Error("Support bundle generatedAt must be a UTC ISO timestamp.");
  const environment = parseEnvironment(input.userAgent);
  const compatibilityCategories = [...new Set(input.compatibilityCategories.filter(safeCode))].sort().slice(0, 64);
  const errors = input.errors.filter(validError).slice(-MAX_SUPPORT_ERROR_EVENTS).map((entry) => ({ ...entry }));
  validateCounts(input.storage);
  validateResources(input.resources);
  const base = {
    schemaVersion: SUPPORT_BUNDLE_SCHEMA_VERSION,
    kind: "physics-sandbox-os-support-metadata" as const,
    generatedAt: input.generatedAt,
    versions: {
      productEra: input.versionAuthority.productEra,
      packageVersion: input.versionAuthority.packageVersion,
      applicationCompatibilityVersion: input.versionAuthority.applicationCompatibilityVersion,
      releaseVersion: input.versionAuthority.releaseVersion,
    },
    graphs: {
      build: input.versionAuthority.assetGraphVersion,
      active: safeGraph(input.activeGraph),
      waiting: safeGraph(input.waitingGraph),
    },
    environment,
    storage: { ...input.storage },
    resources: cloneResources(input.resources),
    compatibilityCategories,
    errors,
    fieldInventory: [...FIELD_INVENTORY],
    uploadPolicy: "local-explicit-only" as const,
  };
  const bundle = { ...base, bundleHash: hashCanonical({ version: "physics-sandbox-os.support-bundle/1", bundle: base }) };
  if (new TextEncoder().encode(canonicalJson(bundle)).byteLength > MAX_SUPPORT_BUNDLE_BYTES) {
    throw new Error("Support bundle exceeds its byte bound.");
  }
  return bundle;
}

export function validateSupportBundle(value: unknown):
  | { readonly ok: true; readonly value: SupportBundleDocument }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || containsUnsafeKey(value) || !exactKeys(value, [
    "schemaVersion", "kind", "generatedAt", "versions", "graphs", "environment", "storage", "resources",
    "compatibilityCategories", "errors", "fieldInventory", "uploadPolicy", "bundleHash",
  ]) || value.schemaVersion !== SUPPORT_BUNDLE_SCHEMA_VERSION || value.kind !== "physics-sandbox-os-support-metadata" ||
      value.uploadPolicy !== "local-explicit-only" || !timestamp(value.generatedAt) || !hash(value.bundleHash) ||
      !record(value.versions) || !exactKeys(value.versions, ["productEra", "packageVersion", "applicationCompatibilityVersion", "releaseVersion"]) ||
      !/^\d+\.\d+$/u.test(String(value.versions.productEra)) || !semanticVersion(value.versions.packageVersion) ||
      !semanticVersion(value.versions.applicationCompatibilityVersion) ||
      (value.versions.releaseVersion !== null && !semanticVersion(value.versions.releaseVersion)) ||
      !record(value.graphs) || !exactKeys(value.graphs, ["build", "active", "waiting"]) ||
      safeGraph(value.graphs.build as string) !== value.graphs.build || safeGraphOrNull(value.graphs.active) !== value.graphs.active ||
      safeGraphOrNull(value.graphs.waiting) !== value.graphs.waiting ||
      !record(value.environment) || !exactKeys(value.environment, ["browserFamily", "browserVersion", "operatingSystemFamily", "operatingSystemVersion"]) ||
      !["Microsoft Edge", "Firefox", "Chromium", "Safari", "Unknown"].includes(String(value.environment.browserFamily)) ||
      !["Windows", "macOS", "Linux", "Unknown"].includes(String(value.environment.operatingSystemFamily)) ||
      !safeEnvironmentVersion(value.environment.browserVersion) || !safeEnvironmentVersion(value.environment.operatingSystemVersion) ||
      !record(value.storage) || !exactKeys(value.storage, ["mode", "repositoryCount", "recordCount", "byteCount", "recoveryRecordCount"]) ||
      !record(value.resources) || !exactKeys(value.resources, RESOURCE_CATEGORIES) ||
      !Array.isArray(value.compatibilityCategories) || !value.compatibilityCategories.every(safeCode) ||
      !Array.isArray(value.errors) || value.errors.length > MAX_SUPPORT_ERROR_EVENTS || !value.errors.every(validError) ||
      !Array.isArray(value.fieldInventory) || value.fieldInventory.join("\0") !== FIELD_INVENTORY.join("\0")) {
    return { ok: false, error: "Support bundle keys, schema, bounds, or safe-field inventory is invalid." };
  }
  try {
    validateCounts(value.storage as unknown as SupportBundleDocument["storage"]);
    validateResources(value.resources as unknown as ProductResourceMeasurements);
  } catch (error) {
    return { ok: false, error: message(error) };
  }
  const bundle = value as unknown as SupportBundleDocument;
  if (new TextEncoder().encode(canonicalJson(bundle)).byteLength > MAX_SUPPORT_BUNDLE_BYTES) return { ok: false, error: "Support bundle exceeds its byte bound." };
  const expected = hashCanonical({ version: "physics-sandbox-os.support-bundle/1", bundle: withoutHash(bundle) });
  if (expected !== bundle.bundleHash) return { ok: false, error: "Support bundle hash is forged or stale." };
  return { ok: true, value: structuredClone(bundle) };
}

export function serializeSupportBundle(bundle: SupportBundleDocument): string {
  const validated = validateSupportBundle(bundle);
  if (!validated.ok) throw new Error(validated.error);
  return canonicalJson(validated.value);
}

export function renderSupportBundleMarkdown(bundle: SupportBundleDocument): string {
  const value = requireBundle(bundle);
  const rows = flatten(value).map(([field, fieldValue]) => `| ${escapeMarkdown(field)} | ${escapeMarkdown(fieldValue)} |`);
  return [`# Physics Sandbox OS support metadata`, "", `Bundle hash: \`${value.bundleHash}\``, "", "| Field | Value |", "| --- | --- |", ...rows, ""].join("\n");
}

export function renderSupportBundleHtml(bundle: SupportBundleDocument): string {
  const value = requireBundle(bundle);
  const rows = flatten(value).map(([field, fieldValue]) => `<tr><th scope="row">${escapeHtml(field)}</th><td>${escapeHtml(fieldValue)}</td></tr>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Physics Sandbox OS support metadata</title></head><body><h1>Physics Sandbox OS support metadata</h1><p>Bundle hash: <code>${escapeHtml(value.bundleHash)}</code></p><table><tbody>${rows}</tbody></table></body></html>`;
}

export function renderSupportBundleCsv(bundle: SupportBundleDocument): string {
  const value = requireBundle(bundle);
  return ["field,value", ...flatten(value).map(([field, fieldValue]) => `${csv(field)},${csv(fieldValue)}`)].join("\r\n") + "\r\n";
}

export function supportBundleFilename(bundle: SupportBundleDocument, extension: "json" | "md" | "html" | "csv" = "json"): string {
  const value = requireBundle(bundle);
  return `physics-sandbox-os-support-${value.generatedAt.slice(0, 10)}-${value.bundleHash.slice(-8)}.${extension}`;
}

export class DiagnosticErrorHistory {
  private values: DiagnosticErrorEvent[] = [];

  public record(input: DiagnosticErrorEvent & { readonly message?: string; readonly stack?: string }): void {
    if (!safeCode(input.category) || !safeCode(input.code) || !timestamp(input.occurredAt)) return;
    this.values = [...this.values, { category: input.category, code: input.code, occurredAt: input.occurredAt }].slice(-MAX_SUPPORT_ERROR_EVENTS);
  }

  public snapshot(): readonly DiagnosticErrorEvent[] { return this.values.map((entry) => ({ ...entry })); }
  public clear(): void { this.values = []; }
}

export const productDiagnosticErrorHistory = new DiagnosticErrorHistory();

export const RESOURCE_CATEGORIES: readonly ProductResourceCategory[] = Object.freeze([
  "workers", "tasks", "queues", "requests", "timers", "objectUrls", "buffers", "subscriptions", "controllers", "burns",
]);

export const EMPTY_RESOURCE_MEASUREMENTS: ProductResourceMeasurements = Object.freeze({
  workers: measured(0, "resourceDiagnostics.liveWorkers"),
  tasks: measured(0, "resourceDiagnostics.activeStudyTasks"),
  queues: measured(0, "resourceDiagnostics.queuedStudyTasks"),
  requests: measured(0, "resourceDiagnostics.activeReplayRequests+missionControl.scriptRequests"),
  timers: unavailable("not-instrumented.timers"),
  objectUrls: measured(0, "resourceDiagnostics.activeObjectUrls"),
  buffers: measured(0, "resourceDiagnostics.activeExportBuffers"),
  subscriptions: unavailable("not-instrumented.subscriptions"),
  controllers: unavailable("not-instrumented.controllers"),
  burns: unavailable("not-instrumented.finiteBurns"),
});

function requireBundle(bundle: SupportBundleDocument): SupportBundleDocument {
  const validated = validateSupportBundle(bundle);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function parseEnvironment(userAgent: string): SupportBundleDocument["environment"] {
  const browser = /Edg\/([0-9.]+)/u.exec(userAgent) ?? /Firefox\/([0-9.]+)/u.exec(userAgent) ??
    /Chrome\/([0-9.]+)/u.exec(userAgent) ?? /Version\/([0-9.]+).*Safari/u.exec(userAgent);
  const browserFamily = userAgent.includes("Edg/") ? "Microsoft Edge" : userAgent.includes("Firefox/") ? "Firefox" :
    userAgent.includes("Chrome/") ? "Chromium" : userAgent.includes("Safari") ? "Safari" : "Unknown";
  const windows = /Windows NT ([0-9.]+)/u.exec(userAgent);
  const mac = /Mac OS X ([0-9_]+)/u.exec(userAgent);
  const operatingSystemFamily = windows ? "Windows" : mac ? "macOS" : /Linux/u.test(userAgent) ? "Linux" : "Unknown";
  return {
    browserFamily,
    browserVersion: browser?.[1]?.slice(0, 40) ?? "Unknown",
    operatingSystemFamily,
    operatingSystemVersion: (windows?.[1] ?? mac?.[1]?.replaceAll("_", ".") ?? "Unknown").slice(0, 40),
  };
}

function flatten(bundle: SupportBundleDocument): readonly [string, string][] {
  return [
    ["versions.productEra", bundle.versions.productEra], ["versions.packageVersion", bundle.versions.packageVersion],
    ["versions.applicationCompatibilityVersion", bundle.versions.applicationCompatibilityVersion],
    ["versions.releaseVersion", bundle.versions.releaseVersion ?? "none"], ["graphs.build", bundle.graphs.build],
    ["graphs.active", bundle.graphs.active ?? "none"], ["graphs.waiting", bundle.graphs.waiting ?? "none"],
    ["environment.browserFamily", bundle.environment.browserFamily], ["environment.browserVersion", bundle.environment.browserVersion],
    ["environment.operatingSystemFamily", bundle.environment.operatingSystemFamily], ["environment.operatingSystemVersion", bundle.environment.operatingSystemVersion],
    ["storage.mode", bundle.storage.mode], ["storage.repositoryCount", String(bundle.storage.repositoryCount)],
    ["storage.recordCount", String(bundle.storage.recordCount)], ["storage.byteCount", String(bundle.storage.byteCount)],
    ["storage.recoveryRecordCount", String(bundle.storage.recoveryRecordCount)],
    ...RESOURCE_CATEGORIES.flatMap((key): readonly [string, string][] => {
      const measurement = bundle.resources[key];
      return [
        [`resources.${key}.value`, measurement.value === null ? "unavailable" : String(measurement.value)],
        [`resources.${key}.status`, measurement.status],
        [`resources.${key}.source`, measurement.source],
      ];
    }),
    ["compatibilityCategories", bundle.compatibilityCategories.join("; ") || "none"],
    ["errors", bundle.errors.map((error) => `${error.occurredAt} ${error.category}:${error.code}`).join("; ") || "none"],
  ];
}

function validateCounts(value: SupportBundleDocument["storage"]): void {
  if (!["durable", "volatile", "unavailable"].includes(value.mode) ||
      ![value.repositoryCount, value.recordCount, value.byteCount, value.recoveryRecordCount].every(nonnegativeInteger)) {
    throw new Error("Support bundle storage counts are invalid.");
  }
}

function validateResources(value: ProductResourceMeasurements): void {
  for (const category of RESOURCE_CATEGORIES) {
    const measurement = value[category];
    if (!record(measurement) || !exactKeys(measurement, ["value", "status", "source"]) || !safeSource(measurement.source) ||
        (measurement.status === "measured" && !nonnegativeInteger(measurement.value)) ||
        (measurement.status === "unavailable" && measurement.value !== null) ||
        !["measured", "unavailable"].includes(String(measurement.status))) {
      throw new Error(`Support bundle resource measurement '${category}' is invalid.`);
    }
  }
}

function cloneResources(value: ProductResourceMeasurements): ProductResourceMeasurements {
  return Object.fromEntries(RESOURCE_CATEGORIES.map((category) => [category, { ...value[category] }])) as unknown as ProductResourceMeasurements;
}

function measured(value: number, source: string): ProductResourceMeasurement { return Object.freeze({ value, status: "measured", source }); }
function unavailable(source: string): ProductResourceMeasurement { return Object.freeze({ value: null, status: "unavailable", source }); }
function safeSource(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,159}$/u.test(value); }

function validError(value: unknown): value is DiagnosticErrorEvent {
  return record(value) && exactKeys(value, ["category", "code", "occurredAt"]) &&
    safeCode(value.category) && safeCode(value.code) && timestamp(value.occurredAt);
}
function safeCode(value: unknown): value is string { return typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{0,79}$/u.test(value); }
function safeGraph(value: string | null): string | null { return value !== null && /^3\.0\.0-(?:development|graph-[0-9a-f]{16})$/u.test(value) ? value : null; }
function safeGraphOrNull(value: unknown): string | null { return value === null ? null : typeof value === "string" ? safeGraph(value) : null; }
function semanticVersion(value: unknown): value is string { return typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.test(value); }
function safeEnvironmentVersion(value: unknown): value is string { return value === "Unknown" || (typeof value === "string" && /^[0-9][0-9.]{0,39}$/u.test(value)); }
function withoutHash(value: SupportBundleDocument): Omit<SupportBundleDocument, "bundleHash"> { const { bundleHash, ...bundle } = structuredClone(value); void bundleHash; return bundle; }
function escapeMarkdown(value: string): string { return value.replaceAll("\\", "\\\\").replace(/([|`*_{}[\]<>#+.!-])/gu, "\\$1").replaceAll("\r", " ").replaceAll("\n", " "); }
function escapeHtml(value: string): string { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;"); }
function csv(value: string): string { const safe = /^[=+\-@]/u.test(value) ? `'${value}` : value; return `"${safe.replaceAll('"', '""')}"`; }
function containsUnsafeKey(value: unknown, depth = 0): boolean { if (depth > 16) return true; if (Array.isArray(value)) return value.some((entry) => containsUnsafeKey(entry, depth + 1)); if (!record(value)) return false; return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key) || containsUnsafeKey(value[key], depth + 1)); }
function timestamp(value: unknown): value is string { return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value)); }
function nonnegativeInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean { const actual = Object.keys(value).sort(); const sorted = [...expected].sort(); return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]); }
function message(error: unknown): string { return error instanceof Error ? error.message : "Support bundle is invalid."; }
