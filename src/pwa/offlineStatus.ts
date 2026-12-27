import { validatePwaCachePolicy, type PwaCachePolicy } from "./cachePolicy";

export const OFFLINE_CAPABILITY_SCHEMA_VERSION = 3 as const;
export const MAX_OFFLINE_ASSET_OBSERVATIONS = 512;

export interface OfflineCapabilityObservation {
  readonly schemaVersion: typeof OFFLINE_CAPABILITY_SCHEMA_VERSION;
  readonly serviceWorkerControlled: boolean;
  readonly activeCacheName: string | null;
  readonly cachedAssetPaths: readonly string[];
  readonly requiredRuntimeAssetPaths: readonly string[];
  readonly runtimeAssetsComplete: boolean;
  readonly indexedDbStorageAvailable: boolean;
  readonly indexedDbStorageProbe: "passed" | "failed" | "not-run";
  readonly localProfileStorageAvailable: boolean;
  readonly localProfileStorageProbe: "passed" | "failed" | "not-run";
  readonly volatileSessionAvailable: boolean;
  readonly observedAt: string;
}

export interface OfflineCapabilityStatus {
  readonly state: "ready" | "degraded" | "unavailable";
  readonly shellAvailable: boolean;
  readonly durableDocumentsAvailable: boolean;
  readonly missingAssetPaths: readonly string[];
  readonly reasons: readonly string[];
}

export function validateOfflineCapabilityObservation(value: unknown):
  | { readonly ok: true; readonly value: OfflineCapabilityObservation }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "serviceWorkerControlled", "activeCacheName", "cachedAssetPaths", "requiredRuntimeAssetPaths",
    "runtimeAssetsComplete", "indexedDbStorageAvailable", "indexedDbStorageProbe", "localProfileStorageAvailable",
    "localProfileStorageProbe", "volatileSessionAvailable", "observedAt"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== OFFLINE_CAPABILITY_SCHEMA_VERSION ||
    typeof value.serviceWorkerControlled !== "boolean" || (value.activeCacheName !== null && !isText(value.activeCacheName, 160)) ||
    !isUniquePathArray(value.cachedAssetPaths) || !isRuntimeAssetPathArray(value.requiredRuntimeAssetPaths) ||
    typeof value.runtimeAssetsComplete !== "boolean" || typeof value.indexedDbStorageAvailable !== "boolean" ||
    !["passed", "failed", "not-run"].includes(String(value.indexedDbStorageProbe)) ||
    (value.indexedDbStorageAvailable !== (value.indexedDbStorageProbe === "passed")) ||
    typeof value.localProfileStorageAvailable !== "boolean" ||
    !["passed", "failed", "not-run"].includes(String(value.localProfileStorageProbe)) ||
    (value.localProfileStorageAvailable !== (value.localProfileStorageProbe === "passed")) ||
    typeof value.volatileSessionAvailable !== "boolean" || !isIsoTimestamp(value.observedAt) ||
    (value.runtimeAssetsComplete && (!hasExecutableRuntime(value.requiredRuntimeAssetPaths) ||
      !value.requiredRuntimeAssetPaths.every((path) => (value.cachedAssetPaths as string[]).includes(path))))) {
    return { ok: false, error: "Offline capability observation is malformed or exceeds its bounds." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: OFFLINE_CAPABILITY_SCHEMA_VERSION,
      serviceWorkerControlled: value.serviceWorkerControlled,
      activeCacheName: value.activeCacheName as string | null,
      cachedAssetPaths: [...value.cachedAssetPaths] as string[],
      requiredRuntimeAssetPaths: [...value.requiredRuntimeAssetPaths] as string[],
      runtimeAssetsComplete: value.runtimeAssetsComplete,
      indexedDbStorageAvailable: value.indexedDbStorageAvailable,
      indexedDbStorageProbe: value.indexedDbStorageProbe as OfflineCapabilityObservation["indexedDbStorageProbe"],
      localProfileStorageAvailable: value.localProfileStorageAvailable,
      localProfileStorageProbe: value.localProfileStorageProbe as OfflineCapabilityObservation["localProfileStorageProbe"],
      volatileSessionAvailable: value.volatileSessionAvailable,
      observedAt: value.observedAt
    }
  };
}

export function assessOfflineCapability(
  policy: PwaCachePolicy,
  observation: OfflineCapabilityObservation
): OfflineCapabilityStatus {
  const validatedPolicy = validatePwaCachePolicy(policy);
  if (!validatedPolicy.ok) throw new Error(validatedPolicy.error);
  const validatedObservation = validateOfflineCapabilityObservation(observation);
  if (!validatedObservation.ok) throw new Error(validatedObservation.error);
  const required = [
    ...validatedPolicy.value.assets.map((asset) => asset.path).filter((path) => !internalPwaMetadataPath(path)),
    ...validatedObservation.value.requiredRuntimeAssetPaths,
  ];
  const cached = new Set(validatedObservation.value.cachedAssetPaths);
  const missingAssetPaths = required.filter((path) => !cached.has(path));
  const shellAvailable = validatedObservation.value.serviceWorkerControlled &&
    validatedObservation.value.activeCacheName === validatedPolicy.value.cacheName &&
    validatedObservation.value.runtimeAssetsComplete && missingAssetPaths.length === 0;
  const reasons: string[] = [];
  if (!validatedObservation.value.serviceWorkerControlled) reasons.push("No controlling service Worker is active.");
  if (validatedObservation.value.activeCacheName !== validatedPolicy.value.cacheName) reasons.push("The active asset cache does not match the current shell version.");
  if (missingAssetPaths.length > 0) reasons.push(`${missingAssetPaths.length} required versioned asset(s) are missing.`);
  if (!validatedObservation.value.runtimeAssetsComplete) reasons.push("The hashed runtime assets referenced by the cached production shell are incomplete.");
  if (!validatedObservation.value.indexedDbStorageAvailable) {
    reasons.push(`IndexedDB durable-record probe ${validatedObservation.value.indexedDbStorageProbe}.`);
  }
  if (!validatedObservation.value.localProfileStorageAvailable) {
    reasons.push(`Local profile persistence probe ${validatedObservation.value.localProfileStorageProbe}; shell, library, Lab Pack, and whole-restore state cannot be retained.`);
  }
  const durableDocumentsAvailable = validatedObservation.value.indexedDbStorageAvailable &&
    validatedObservation.value.localProfileStorageAvailable;
  if (!durableDocumentsAvailable && !validatedObservation.value.volatileSessionAvailable) {
    reasons.push("Neither complete durable user storage nor a volatile session is available.");
  }
  return {
    state: shellAvailable && durableDocumentsAvailable ? "ready" :
      (shellAvailable && validatedObservation.value.volatileSessionAvailable ? "degraded" : "unavailable"),
    shellAvailable,
    durableDocumentsAvailable,
    missingAssetPaths,
    reasons
  };
}

function isUniquePathArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_OFFLINE_ASSET_OBSERVATIONS &&
    value.every((path) => typeof path === "string" && path.startsWith("/") && path.length <= 512) && new Set(value).size === value.length;
}

function internalPwaMetadataPath(path: string): boolean {
  return path === "/__physics-sandbox-os__/install-state" ||
    /^\/assets\/catalog\/mission-control-precache-[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.json$/u.test(path);
}

function isRuntimeAssetPathArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_OFFLINE_ASSET_OBSERVATIONS &&
    value.every((path) => typeof path === "string" && path.length <= 512 &&
      /^\/assets\/[A-Za-z0-9._/-]+$/u.test(path) &&
      /\.(?:js|mjs|css|png|svg|ico|webp|woff2?)$/u.test(path) &&
      !path.split("/").some((part) => part === "." || part === "..")) &&
    new Set(value).size === value.length;
}

function hasExecutableRuntime(paths: readonly string[]): boolean {
  return paths.length > 0 && paths.some((path) => /\.(?:js|mjs)$/u.test(path));
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value) && Number.isFinite(Date.parse(value));
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
