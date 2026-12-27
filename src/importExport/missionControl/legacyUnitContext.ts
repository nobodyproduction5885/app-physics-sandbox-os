import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  validateUnitContext,
  type UnitContext
} from "../../units/unitSystem";

export const LEGACY_UNIT_CONTEXT_MIGRATION_VERSION = 1 as const;
export const MAX_LEGACY_DOCUMENT_BYTES = 6 * 1024 * 1024;
export const MAX_LEGACY_DOCUMENT_DEPTH = 48;

export type LegacyDocumentKind =
  | "experiment-file"
  | "experiment-document"
  | "universe-studio"
  | "comparison-document"
  | "mission-document"
  | "mission-pack";

export interface LegacyDocumentMigrationOptions {
  readonly kind: LegacyDocumentKind;
  readonly targetSchemaVersion: number;
}

export interface LegacyDocumentUnitMigration {
  readonly migrationVersion: typeof LEGACY_UNIT_CONTEXT_MIGRATION_VERSION;
  readonly kind: LegacyDocumentKind;
  readonly sourceSchemaVersion: number;
  readonly targetSchemaVersion: number;
  readonly unitContext: UnitContext;
  readonly document: Readonly<Record<string, unknown>>;
}

export type LegacyDocumentMigrationResult =
  | { readonly ok: true; readonly value: LegacyDocumentUnitMigration }
  | { readonly ok: false; readonly error: string };

const ACCEPTED_SOURCE_VERSIONS: Readonly<Record<LegacyDocumentKind, readonly number[]>> = Object.freeze({
  "experiment-file": Object.freeze([1]),
  "experiment-document": Object.freeze([1, 2, 3]),
  "universe-studio": Object.freeze([0, 1, 2, 3]),
  "comparison-document": Object.freeze([1]),
  "mission-document": Object.freeze([1]),
  "mission-pack": Object.freeze([1])
});

/**
 * Adds an explicit uncalibrated normalized context without interpreting or
 * rescaling any legacy scalar. The caller remains responsible for validating
 * the resulting document against its complete target schema before committing
 * it to durable state.
 */
export function migrateLegacyDocumentUnitContext(
  value: unknown,
  options: LegacyDocumentMigrationOptions
): LegacyDocumentMigrationResult {
  if (!isRecord(value) || !Number.isSafeInteger(value.schemaVersion) || (value.schemaVersion as number) < 0) {
    return { ok: false, error: "Legacy document must be an object with a nonnegative safe schemaVersion." };
  }
  const sourceSchemaVersion = value.schemaVersion as number;
  if (!ACCEPTED_SOURCE_VERSIONS[options.kind].includes(sourceSchemaVersion)) {
    return { ok: false, error: `Schema version ${sourceSchemaVersion} is not an accepted ${options.kind} legacy version.` };
  }
  if (!Number.isSafeInteger(options.targetSchemaVersion) || options.targetSchemaVersion <= sourceSchemaVersion) {
    return { ok: false, error: "Target schemaVersion must be a safe integer newer than the legacy version." };
  }
  if (Object.prototype.hasOwnProperty.call(value, "unitContext")) {
    return { ok: false, error: "Legacy unit migration refuses a document that already contains unitContext." };
  }
  const structure = validateJsonStructure(value);
  if (!structure.ok) return structure;
  const unitContext = validateUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT);
  if (!unitContext.ok) return { ok: false, error: unitContext.error };
  const cloned = cloneJsonRecord(value);
  const document: Record<string, unknown> = {
    ...cloned,
    schemaVersion: options.targetSchemaVersion,
    unitContext: unitContext.value
  };
  return {
    ok: true,
    value: {
      migrationVersion: LEGACY_UNIT_CONTEXT_MIGRATION_VERSION,
      kind: options.kind,
      sourceSchemaVersion,
      targetSchemaVersion: options.targetSchemaVersion,
      unitContext: unitContext.value,
      document
    }
  };
}

function validateJsonStructure(value: unknown): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return { ok: false, error: "Legacy document must be acyclic JSON data." };
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_LEGACY_DOCUMENT_BYTES) {
    return { ok: false, error: `Legacy document exceeds ${MAX_LEGACY_DOCUMENT_BYTES} bytes.` };
  }
  return validateJsonNode(value, 0);
}

function validateJsonNode(value: unknown, depth: number): { readonly ok: true } | { readonly ok: false; readonly error: string } {
  if (depth > MAX_LEGACY_DOCUMENT_DEPTH) {
    return { ok: false, error: `Legacy document exceeds JSON depth ${MAX_LEGACY_DOCUMENT_DEPTH}.` };
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return { ok: true };
  if (typeof value === "number") {
    return Number.isFinite(value) ? { ok: true } : { ok: false, error: "Legacy document contains a non-finite number." };
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const child = validateJsonNode(item, depth + 1);
      if (!child.ok) return child;
    }
    return { ok: true };
  }
  if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) {
        return { ok: false, error: `Legacy document contains unsafe key '${key}'.` };
      }
      if (item === undefined) return { ok: false, error: `Legacy document field '${key}' cannot be undefined.` };
      const child = validateJsonNode(item, depth + 1);
      if (!child.ok) return child;
    }
    return { ok: true };
  }
  return { ok: false, error: `Legacy document contains unsupported ${typeof value} data.` };
}

function cloneJsonRecord(value: Record<string, unknown>): Record<string, unknown> {
  const cloned = cloneJsonValue(value);
  if (!isRecord(cloned)) throw new Error("Expected cloned legacy document to remain an object.");
  return cloned;
}

function cloneJsonValue(value: unknown): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") return value;
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) output[key] = cloneJsonValue(item);
    return output;
  }
  throw new Error("Cannot clone non-JSON legacy data.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
