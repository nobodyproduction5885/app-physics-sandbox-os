import { isSafeAppPath } from "./manifest";

export const PWA_CACHE_POLICY_SCHEMA_VERSION = 1 as const;
export const MAX_PWA_CACHE_ASSETS = 512;
export const PWA_CACHE_NAME_PREFIX = "physics-sandbox-os-assets";

export type PwaCacheAssetKind = "shell" | "script" | "style" | "icon" | "manifest" | "immutable-catalog";

export interface PwaCacheAsset {
  readonly path: string;
  readonly kind: PwaCacheAssetKind;
  readonly revision: string;
}

export interface PwaCachePolicy {
  readonly schemaVersion: typeof PWA_CACHE_POLICY_SCHEMA_VERSION;
  readonly assetVersion: string;
  readonly cacheName: string;
  readonly assets: readonly PwaCacheAsset[];
}

export type PwaCacheRequestDecision =
  | { readonly action: "cache-versioned-asset"; readonly asset: PwaCacheAsset }
  | { readonly action: "network-no-store"; readonly reason: string }
  | { readonly action: "reject-unsafe"; readonly reason: string };

export function cacheNameForVersion(assetVersion: string): string {
  if (!isVersionToken(assetVersion)) throw new Error("PWA asset version is invalid.");
  return `${PWA_CACHE_NAME_PREFIX}-${assetVersion}`;
}

export function createPwaCachePolicy(assetVersion: string, assets: readonly PwaCacheAsset[]): PwaCachePolicy {
  const candidate: PwaCachePolicy = {
    schemaVersion: PWA_CACHE_POLICY_SCHEMA_VERSION,
    assetVersion,
    cacheName: cacheNameForVersion(assetVersion),
    assets: assets.map((asset) => ({ ...asset })).sort((left, right) => left.path.localeCompare(right.path))
  };
  const result = validatePwaCachePolicy(candidate);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function validatePwaCachePolicy(value: unknown):
  | { readonly ok: true; readonly value: PwaCachePolicy }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "assetVersion", "cacheName", "assets"]) ||
    value.schemaVersion !== PWA_CACHE_POLICY_SCHEMA_VERSION || !isVersionToken(value.assetVersion) ||
    value.cacheName !== cacheNameForVersion(value.assetVersion) || !Array.isArray(value.assets) ||
    value.assets.length > MAX_PWA_CACHE_ASSETS) {
    return { ok: false, error: "PWA cache policy is malformed or exceeds its asset bound." };
  }
  const assets: PwaCacheAsset[] = [];
  for (const candidate of value.assets) {
    const parsed = validateCacheAsset(candidate);
    if (!parsed.ok) return parsed;
    assets.push(parsed.value);
  }
  if (new Set(assets.map((asset) => asset.path)).size !== assets.length) {
    return { ok: false, error: "PWA cache asset paths must be unique." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: PWA_CACHE_POLICY_SCHEMA_VERSION,
      assetVersion: value.assetVersion,
      cacheName: value.cacheName,
      assets: assets.sort((left, right) => left.path.localeCompare(right.path))
    }
  };
}

export function classifyPwaCacheRequest(input: {
  readonly requestUrl: string;
  readonly requestMethod: string;
  readonly applicationOrigin: string;
  readonly policy: PwaCachePolicy;
}): PwaCacheRequestDecision {
  const validated = validatePwaCachePolicy(input.policy);
  if (!validated.ok) return { action: "reject-unsafe", reason: validated.error };
  if (input.requestMethod.toUpperCase() !== "GET") return { action: "network-no-store", reason: "Only GET asset requests are cache eligible." };
  let request: URL;
  let origin: URL;
  try {
    request = new URL(input.requestUrl, input.applicationOrigin);
    origin = new URL(input.applicationOrigin);
  } catch {
    return { action: "reject-unsafe", reason: "Cache request URL or application origin is invalid." };
  }
  if (request.origin !== origin.origin || request.search !== "" || request.hash !== "" || !isSafeAppPath(request.pathname)) {
    return { action: "network-no-store", reason: "Cross-origin, parameterized, or unsafe requests are never asset cached." };
  }
  if (isForbiddenMutableUserPath(request.pathname)) {
    return { action: "network-no-store", reason: "Mutable user documents, recovery data, exports, and persistence endpoints are never asset cached." };
  }
  const asset = validated.value.assets.find((candidate) => candidate.path === request.pathname);
  return asset ? { action: "cache-versioned-asset", asset } :
    { action: "network-no-store", reason: "Request is not present in the explicit versioned asset allowlist." };
}

export function isForbiddenMutableUserPath(path: string): boolean {
  const normalized = path.toLocaleLowerCase("en-US");
  if (!isSafeAppPath(path)) return true;
  if (["/api/", "/exports/", "/recovery/", "/user/", "/documents/", "/indexeddb/", "/script-history/", "/library-backups/"]
    .some((prefix) => normalized.startsWith(prefix))) return true;
  return /\.(?:pslab|csv|tsv|json|jsonl|zip)$/u.test(normalized) && !normalized.startsWith("/assets/catalog/");
}

export function stalePwaCacheNames(currentPolicy: PwaCachePolicy, existingCacheNames: readonly string[]): readonly string[] {
  const validated = validatePwaCachePolicy(currentPolicy);
  if (!validated.ok) throw new Error(validated.error);
  return [...new Set(existingCacheNames)]
    .filter((name) => name.startsWith(`${PWA_CACHE_NAME_PREFIX}-`) && name !== validated.value.cacheName)
    .sort();
}

function validateCacheAsset(value: unknown):
  | { readonly ok: true; readonly value: PwaCacheAsset }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["path", "kind", "revision"]) || !isSafeAppPath(value.path) ||
    isForbiddenMutableUserPath(value.path) || !CACHE_ASSET_KINDS.includes(value.kind as PwaCacheAssetKind) || !isRevision(value.revision) ||
    !assetKindMatchesPath(value.kind as PwaCacheAssetKind, value.path)) {
    return { ok: false, error: "PWA cache asset is malformed, mutable, or inconsistent with its declared kind." };
  }
  return { ok: true, value: { path: value.path, kind: value.kind as PwaCacheAssetKind, revision: value.revision } };
}

function assetKindMatchesPath(kind: PwaCacheAssetKind, path: string): boolean {
  const lower = path.toLocaleLowerCase("en-US");
  switch (kind) {
    case "shell": return lower.endsWith(".html") || lower === "/";
    case "script": return lower.endsWith(".js") || lower.endsWith(".mjs");
    case "style": return lower.endsWith(".css");
    case "icon": return /\.(?:png|svg|ico|webp)$/u.test(lower);
    case "manifest": return lower.endsWith(".webmanifest");
    case "immutable-catalog": return lower.startsWith("/assets/catalog/") && lower.endsWith(".json");
  }
}

function isVersionToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 80 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value);
}

function isRevision(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/u.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

const CACHE_ASSET_KINDS: readonly PwaCacheAssetKind[] = ["shell", "script", "style", "icon", "manifest", "immutable-catalog"];
