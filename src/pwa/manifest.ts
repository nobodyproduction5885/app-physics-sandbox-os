export const WEB_APP_MANIFEST_SCHEMA_VERSION = 1 as const;
export const MAX_MANIFEST_ICONS = 16;
export const MAX_MANIFEST_CATEGORIES = 16;

export type ManifestDisplayMode = "standalone" | "minimal-ui" | "browser";
export type ManifestIconPurpose = "any" | "maskable" | "monochrome";

export interface WebAppManifestIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: "image/png" | "image/svg+xml";
  readonly purpose: readonly ManifestIconPurpose[];
}

export interface WebAppManifestDefinition {
  readonly schemaVersion: typeof WEB_APP_MANIFEST_SCHEMA_VERSION;
  readonly id: string;
  readonly name: string;
  readonly shortName: string;
  readonly description: string;
  readonly startUrl: string;
  readonly scope: string;
  readonly display: ManifestDisplayMode;
  readonly themeColor: string;
  readonly backgroundColor: string;
  readonly categories: readonly string[];
  readonly icons: readonly WebAppManifestIcon[];
}

export function createMissionControlManifest(): WebAppManifestDefinition {
  return {
    schemaVersion: WEB_APP_MANIFEST_SCHEMA_VERSION,
    id: "/",
    name: "Physics Sandbox OS Mission Control",
    shortName: "Physics Sandbox",
    description: "Offline-capable orbital laboratory and mission-planning workspace.",
    startUrl: "/",
    scope: "/",
    display: "standalone",
    themeColor: "#0b1020",
    backgroundColor: "#0b1020",
    categories: ["education", "productivity", "utilities"],
    icons: [{
      src: "/mission-control-icon.svg",
      sizes: "any",
      type: "image/svg+xml",
      purpose: ["any", "maskable"]
    }]
  };
}

export function validateWebAppManifest(value: unknown):
  | { readonly ok: true; readonly value: WebAppManifestDefinition }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "name", "shortName", "description", "startUrl", "scope", "display", "themeColor", "backgroundColor",
    "categories", "icons"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== WEB_APP_MANIFEST_SCHEMA_VERSION ||
    !isSafeAppPath(value.id) || !isText(value.name, 160) || !isText(value.shortName, 48) || !isText(value.description, 512) ||
    !isSafeAppPath(value.startUrl) || !isSafeAppPath(value.scope) || !["standalone", "minimal-ui", "browser"].includes(String(value.display)) ||
    !isColor(value.themeColor) || !isColor(value.backgroundColor) || !isUniqueTextArray(value.categories, MAX_MANIFEST_CATEGORIES, 64) ||
    !Array.isArray(value.icons) || value.icons.length > MAX_MANIFEST_ICONS) {
    return { ok: false, error: "Web app manifest is malformed, unsafe, or exceeds its bounds." };
  }
  const icons: WebAppManifestIcon[] = [];
  for (const candidate of value.icons) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["src", "sizes", "type", "purpose"]) || !isSafeAppPath(candidate.src) ||
      !isIconSizes(candidate.sizes) || !["image/png", "image/svg+xml"].includes(String(candidate.type)) ||
      !isUniquePurposeArray(candidate.purpose)) {
      return { ok: false, error: "Web app manifest icon is malformed or unsafe." };
    }
    icons.push({
      src: candidate.src,
      sizes: candidate.sizes,
      type: candidate.type as WebAppManifestIcon["type"],
      purpose: [...candidate.purpose] as ManifestIconPurpose[]
    });
  }
  return {
    ok: true,
    value: {
      schemaVersion: WEB_APP_MANIFEST_SCHEMA_VERSION,
      id: value.id,
      name: value.name,
      shortName: value.shortName,
      description: value.description,
      startUrl: value.startUrl,
      scope: value.scope,
      display: value.display as ManifestDisplayMode,
      themeColor: value.themeColor,
      backgroundColor: value.backgroundColor,
      categories: [...value.categories] as string[],
      icons
    }
  };
}

export function isSafeAppPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 || !value.startsWith("/") || value.startsWith("//") ||
    value.includes("\\") || value.includes("?") || value.includes("#") || /%(?:2f|5c)/iu.test(value)) return false;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    return false;
  }
  // Cache and manifest paths are canonical identifiers. Reject alternate
  // percent-encoded spellings so policy classification cannot disagree with a
  // server or CacheStorage implementation that decodes the pathname.
  return decoded === value && !decoded.split("/").some((segment) => segment === ".." || segment === ".") && !decoded.includes("\0");
}

function isUniquePurposeArray(value: unknown): value is ManifestIconPurpose[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 3 &&
    value.every((item) => ["any", "maskable", "monochrome"].includes(String(item))) && new Set(value).size === value.length;
}

function isIconSizes(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 80 &&
    (value === "any" || value.split(/\s+/u).every((size) => /^\d{1,4}x\d{1,4}$/u.test(size)));
}

function isColor(value: unknown): value is string {
  return typeof value === "string" && /^(?:#[0-9a-f]{6}|#[0-9a-f]{8})$/iu.test(value);
}

function isUniqueTextArray(value: unknown, maximumItems: number, maximumLength: number): value is string[] {
  return Array.isArray(value) && value.length <= maximumItems && value.every((item) => isText(item, maximumLength)) &&
    new Set(value).size === value.length;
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
