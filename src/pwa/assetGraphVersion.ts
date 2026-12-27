export const MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER = "3.0.0-graph-0000000000000000";
export const MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION = 1 as const;
export const MISSION_CONTROL_BUILD_DESCRIPTOR_PATH = "/mission-control-build.json";

const MAX_GRAPH_ENTRIES = 1_024;
const MAX_GRAPH_BYTES = 64 * 1024 * 1024;
const FNV_64_OFFSET = 0xcbf29ce484222325n;
const FNV_64_PRIME = 0x100000001b3n;
const FNV_64_MASK = 0xffffffffffffffffn;
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const TEXT_ASSET_PATH = /\.(?:css|html?|js|json|map|mjs|svg|txt|webmanifest)$/iu;

export interface MissionControlAssetGraphEntry {
  readonly path: string;
  readonly source: string | Uint8Array;
}

export interface MissionControlBuildDescriptor {
  readonly schemaVersion: typeof MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION;
  readonly assetVersion: string;
}

export function canonicalizeMissionControlAssetGraphSource(
  path: string,
  source: string | Uint8Array,
): string | Uint8Array {
  if (!safeGraphPath(path)) throw new Error(`Mission Control emitted graph path '${path}' is unsafe.`);
  if (!TEXT_ASSET_PATH.test(path)) {
    return typeof source === "string" ? source : Uint8Array.from(source);
  }
  let text: string;
  try {
    text = typeof source === "string" ? source : UTF8_DECODER.decode(source);
  } catch {
    throw new Error(`Mission Control emitted text asset '${path}' is not valid UTF-8.`);
  }
  return text.replace(/\r\n?/gu, "\n");
}

export function createMissionControlAssetGraphVersion(
  entries: readonly MissionControlAssetGraphEntry[],
): string {
  const normalized = normalizeGraphEntries(entries);
  assertCompleteExecutableGraph(normalized);
  let hash = FNV_64_OFFSET;
  for (const entry of normalized) {
    hash = updateHash(hash, UTF8_ENCODER.encode(`${entry.path}\0${entry.source.byteLength}\0`));
    hash = updateHash(hash, entry.source);
    hash = updateHash(hash, new Uint8Array([0]));
  }
  return `3.0.0-graph-${hash.toString(16).padStart(16, "0")}`;
}

export function createMissionControlBuildDescriptor(assetVersion: string): MissionControlBuildDescriptor {
  if (!assetVersionToken(assetVersion)) throw new Error("Mission Control asset graph version is invalid.");
  return {
    schemaVersion: MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION,
    assetVersion,
  };
}

export function serializeMissionControlBuildDescriptor(assetVersion: string): string {
  return `${JSON.stringify(createMissionControlBuildDescriptor(assetVersion))}\n`;
}

export function injectMissionControlAssetVersionMeta(html: string, assetVersion: string): string {
  if (!assetVersionToken(assetVersion)) throw new Error("Mission Control asset graph version is invalid.");
  const meta = `<meta name="mission-control-asset-version" content="${assetVersion}">`;
  const existing = /<meta\s+name=["']mission-control-asset-version["']\s+content=["'][^"']+["']\s*\/?>/iu;
  if (existing.test(html)) return html.replace(existing, meta);
  const head = /<head(?:\s[^>]*)?>/iu;
  if (!head.test(html)) throw new Error("Mission Control index does not contain a head element.");
  return html.replace(head, (match) => `${match}\n    ${meta}`);
}

export function injectMissionControlServiceWorkerAssetVersion(source: string, assetVersion: string): string {
  if (!assetVersionToken(assetVersion)) throw new Error("Mission Control asset graph version is invalid.");
  const occurrences = source.split(MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER).length - 1;
  if (occurrences !== 1) {
    throw new Error("Mission Control service Worker must contain exactly one asset-version placeholder.");
  }
  return source.replace(MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER, assetVersion);
}

function normalizeGraphEntries(entries: readonly MissionControlAssetGraphEntry[]): readonly {
  readonly path: string;
  readonly source: Uint8Array;
}[] {
  if (!Array.isArray(entries) || entries.length === 0 || entries.length > MAX_GRAPH_ENTRIES) {
    throw new Error(`Mission Control emitted graph must contain between 1 and ${MAX_GRAPH_ENTRIES} entries.`);
  }
  const normalized = entries.map((entry) => {
    if (!safeGraphPath(entry.path)) throw new Error(`Mission Control emitted graph path '${entry.path}' is unsafe.`);
    if (typeof entry.source !== "string" && !ArrayBuffer.isView(entry.source)) {
      throw new Error(`Mission Control emitted graph entry '${entry.path}' has invalid bytes.`);
    }
    const canonical = canonicalizeMissionControlAssetGraphSource(entry.path, entry.source);
    const source = typeof canonical === "string" ? UTF8_ENCODER.encode(canonical) : Uint8Array.from(canonical);
    return { path: entry.path, source };
  }).sort((left, right) => left.path.localeCompare(right.path));
  if (new Set(normalized.map((entry) => entry.path)).size !== normalized.length) {
    throw new Error("Mission Control emitted graph paths must be unique.");
  }
  const totalBytes = normalized.reduce((total, entry) => total + entry.source.byteLength, 0);
  if (totalBytes > MAX_GRAPH_BYTES) throw new Error(`Mission Control emitted graph exceeds ${MAX_GRAPH_BYTES} bytes.`);
  return normalized;
}

function assertCompleteExecutableGraph(entries: readonly { readonly path: string }[]): void {
  const paths = entries.map((entry) => entry.path);
  const required = ["/index.html", "/manifest.webmanifest", "/mission-control-icon.svg", "/mission-control-sw.js"];
  if (required.some((path) => !paths.includes(path)) ||
      !paths.some((path) => /^\/assets\/.+\.css$/u.test(path)) ||
      !paths.some((path) => /^\/assets\/.+\.js$/u.test(path)) ||
      !paths.some((path) => /^\/assets\/.+worker.+\.js$/iu.test(path)) ||
      paths.filter((path) => /^\/assets\/.+\.js$/u.test(path)).length < 2) {
    throw new Error("Mission Control emitted graph is missing its root, style, lazy, Worker, manifest, icon, or service-Worker assets.");
  }
}

function updateHash(initial: bigint, bytes: Uint8Array): bigint {
  let hash = initial;
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * FNV_64_PRIME) & FNV_64_MASK;
  }
  return hash;
}

function safeGraphPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 1 && value.length <= 512 && value.startsWith("/") &&
    !value.startsWith("//") && !value.includes("\\") && !value.includes("?") && !value.includes("#") &&
    !value.split("/").some((part) => part === "." || part === "..");
}

function assetVersionToken(value: unknown): value is string {
  return typeof value === "string" && /^3\.0\.0-graph-[0-9a-f]{16}$/u.test(value);
}
