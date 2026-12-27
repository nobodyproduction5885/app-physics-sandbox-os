import { hashCanonical } from "../simulation/replay";
import { LAB_PACK_MANIFEST_SCHEMA_VERSION } from "../labpacks/manifest";
import { LIBRARY_BACKUP_SCHEMA_VERSION } from "../library/backupRestore";
import { ONBOARDING_DOCUMENT_SCHEMA_VERSION } from "../launchpad/onboardingDocument";
import { SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION } from "../orchestration/scenario/scenarioFoundryStorage";
import { SCENARIO_DOCUMENT_SCHEMA_VERSION } from "../scenarios/model/scenarioDocument";
import { MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION } from "../state/missionControlOsStore";
import { SUPPORT_BUNDLE_SCHEMA_VERSION } from "../diagnostics/supportBundle";
import { WORKSPACE_LAYOUT_SCHEMA_VERSION } from "../workspaces/workspaceDocument";

export const PRODUCT_VERSION_AUTHORITY_SCHEMA_VERSION = 1 as const;
export const PRODUCT_ERA = "4.1" as const;
export const PACKAGE_VERSION = "0.1.0" as const;
export const APPLICATION_COMPATIBILITY_VERSION = "4.0.0" as const;

export interface ProductVersionAuthority {
  readonly schemaVersion: typeof PRODUCT_VERSION_AUTHORITY_SCHEMA_VERSION;
  readonly productId: "physics-sandbox-os";
  readonly productEra: typeof PRODUCT_ERA;
  readonly packageVersion: typeof PACKAGE_VERSION;
  readonly applicationCompatibilityVersion: typeof APPLICATION_COMPATIBILITY_VERSION;
  readonly schemaVersions: Readonly<Record<string, number>>;
  readonly assetGraphVersion: string;
  readonly releaseVersion: string | null;
  readonly releaseState: "not-authorized";
  readonly authorityHash: string;
}

export interface CompatibilityAssessment {
  readonly compatible: boolean;
  readonly runtimeVersion: string;
  readonly minimumVersion: string;
  readonly reason: string;
}

export const PRODUCT_SCHEMA_VERSIONS: Readonly<Record<string, number>> = Object.freeze({
  "lab-pack": LAB_PACK_MANIFEST_SCHEMA_VERSION,
  "library-backup": LIBRARY_BACKUP_SCHEMA_VERSION,
  "mission-control-shell": MISSION_CONTROL_OS_PERSISTENCE_SCHEMA_VERSION,
  onboarding: ONBOARDING_DOCUMENT_SCHEMA_VERSION,
  scenario: SCENARIO_DOCUMENT_SCHEMA_VERSION,
  "scenario-foundry-storage": SCENARIO_FOUNDRY_STORAGE_SCHEMA_VERSION,
  "support-bundle": SUPPORT_BUNDLE_SCHEMA_VERSION,
  workspace: WORKSPACE_LAYOUT_SCHEMA_VERSION,
});

export function createProductVersionAuthority(assetGraphVersion: string): ProductVersionAuthority {
  if (!assetGraphToken(assetGraphVersion)) {
    throw new Error("Product version authority requires an exact development or production asset graph identity.");
  }
  const base = {
    schemaVersion: PRODUCT_VERSION_AUTHORITY_SCHEMA_VERSION,
    productId: "physics-sandbox-os" as const,
    productEra: PRODUCT_ERA,
    packageVersion: PACKAGE_VERSION,
    applicationCompatibilityVersion: APPLICATION_COMPATIBILITY_VERSION,
    schemaVersions: { ...PRODUCT_SCHEMA_VERSIONS },
    assetGraphVersion,
    releaseVersion: null,
    releaseState: "not-authorized" as const,
  };
  return {
    ...base,
    authorityHash: hashCanonical({ version: "physics-sandbox-os.version-authority/1", authority: base }),
  };
}

export function validateProductVersionAuthority(value: unknown):
  | { readonly ok: true; readonly value: ProductVersionAuthority }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "productId", "productEra", "packageVersion", "applicationCompatibilityVersion",
    "schemaVersions", "assetGraphVersion", "releaseVersion", "releaseState", "authorityHash",
  ]) || value.schemaVersion !== PRODUCT_VERSION_AUTHORITY_SCHEMA_VERSION ||
      value.productId !== "physics-sandbox-os" || value.productEra !== PRODUCT_ERA ||
      value.packageVersion !== PACKAGE_VERSION ||
      value.applicationCompatibilityVersion !== APPLICATION_COMPATIBILITY_VERSION ||
      value.releaseVersion !== null || value.releaseState !== "not-authorized" ||
      !assetGraphToken(value.assetGraphVersion) || !hashToken(value.authorityHash) ||
      !record(value.schemaVersions) || hasUnsafeKeys(value.schemaVersions)) {
    return { ok: false, error: "Product version authority identity, keys, or release boundary is invalid." };
  }
  const schemaVersions = value.schemaVersions;
  if (!exactKeys(schemaVersions, Object.keys(PRODUCT_SCHEMA_VERSIONS)) ||
      Object.entries(PRODUCT_SCHEMA_VERSIONS).some(([family, version]) => schemaVersions[family] !== version)) {
    return { ok: false, error: "Product version authority schema-family versions are inconsistent." };
  }
  const expected = createProductVersionAuthority(value.assetGraphVersion);
  if (expected.authorityHash !== value.authorityHash) {
    return { ok: false, error: "Product version authority hash is forged or stale." };
  }
  return { ok: true, value: structuredClone(expected) };
}

export function assessApplicationCompatibility(
  runtimeVersion: string,
  minimumVersion: string,
): CompatibilityAssessment {
  const runtime = parseVersion(runtimeVersion);
  const minimum = parseVersion(minimumVersion);
  if (!runtime || !minimum) throw new Error("Application compatibility versions must be strict semantic versions.");
  const compatible = compareVersionParts(runtime, minimum) >= 0;
  return {
    compatible,
    runtimeVersion,
    minimumVersion,
    reason: compatible
      ? `Application ${runtimeVersion} satisfies minimum compatibility ${minimumVersion}.`
      : `Application ${runtimeVersion} cannot open content requiring ${minimumVersion} or newer.`,
  };
}

function compareVersionParts(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

function parseVersion(value: string): readonly [number, number, number] | null {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value);
  if (!match) return null;
  const result = match.slice(1).map(Number) as [number, number, number];
  return result.every(Number.isSafeInteger) ? result : null;
}

function assetGraphToken(value: unknown): value is string {
  return typeof value === "string" && (
    /^3\.0\.0-graph-[0-9a-f]{16}$/u.test(value) || value === "3.0.0-development"
  );
}

function hashToken(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function hasUnsafeKeys(value: Record<string, unknown>): boolean {
  return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key));
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}
