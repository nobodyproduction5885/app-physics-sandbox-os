export const REFERENCE_PROVENANCE_SCHEMA_VERSION = 1 as const;
export const MAX_REFERENCE_PROVENANCE_TEXT = 2_048;
export const MAX_REFERENCE_LIMITATIONS = 16;

export interface ReferenceProvenance {
  readonly schemaVersion: typeof REFERENCE_PROVENANCE_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: "standards-body" | "ephemeris-provider" | "user-import" | "derived";
  readonly publisher: string;
  readonly title: string;
  readonly sourceVersion: string;
  readonly sourceUri: string | null;
  readonly publishedAt: string | null;
  readonly retrievedAt: string | null;
  readonly license: string | null;
  readonly dataStatus: "static-reference" | "source-state-vector";
  readonly limitations: readonly string[];
}

export type ReferenceProvenanceValidationResult =
  | { readonly ok: true; readonly value: ReferenceProvenance }
  | { readonly ok: false; readonly error: string };

export function validateReferenceProvenance(value: unknown): ReferenceProvenanceValidationResult {
  const keys = [
    "schemaVersion", "id", "kind", "publisher", "title", "sourceVersion", "sourceUri", "publishedAt", "retrievedAt",
    "license", "dataStatus", "limitations"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== REFERENCE_PROVENANCE_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !["standards-body", "ephemeris-provider", "user-import", "derived"].includes(String(value.kind)) ||
    !isText(value.publisher, 200) || !isText(value.title, 300) || !isText(value.sourceVersion, 160) ||
    !isNullableText(value.sourceUri, MAX_REFERENCE_PROVENANCE_TEXT) || !isNullableDate(value.publishedAt) ||
    !isNullableDate(value.retrievedAt) || (value.publishedAt === null && value.retrievedAt === null) ||
    !isNullableText(value.license, 300) || !["static-reference", "source-state-vector"].includes(String(value.dataStatus)) ||
    !Array.isArray(value.limitations) || value.limitations.length > MAX_REFERENCE_LIMITATIONS ||
    value.limitations.some((item) => !isText(item, MAX_REFERENCE_PROVENANCE_TEXT))) {
    return { ok: false, error: "Reference provenance is malformed, incomplete, or exceeds its bounds." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: REFERENCE_PROVENANCE_SCHEMA_VERSION,
      id: value.id,
      kind: value.kind as ReferenceProvenance["kind"],
      publisher: value.publisher,
      title: value.title,
      sourceVersion: value.sourceVersion,
      sourceUri: value.sourceUri as string | null,
      publishedAt: value.publishedAt as string | null,
      retrievedAt: value.retrievedAt as string | null,
      license: value.license as string | null,
      dataStatus: value.dataStatus as ReferenceProvenance["dataStatus"],
      limitations: [...value.limitations] as string[]
    }
  };
}

function isNullableDate(value: unknown): value is string | null {
  if (value === null) return true;
  return typeof value === "string" && value.length <= 40 && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/u.test(value) &&
    Number.isFinite(Date.parse(value.length === 10 ? `${value}T00:00:00Z` : value));
}

function isNullableText(value: unknown, maximum: number): value is string | null {
  return value === null || isText(value, maximum);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-z0-9][a-z0-9._:-]*$/u.test(value);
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
