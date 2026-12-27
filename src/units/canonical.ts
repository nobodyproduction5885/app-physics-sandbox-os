import {
  MAX_UNIT_CONTEXT_BYTES,
  validateUnitContext,
  validateUnitSystemDefinition,
  type UnitContext,
  type UnitSystemDefinition
} from "./unitSystem";

export const UNIT_SYSTEM_HASH_VERSION = "mission-control.unit-system/1" as const;
export const UNIT_CONTEXT_HASH_VERSION = "mission-control.unit-context/1" as const;
export const MAX_CANONICAL_JSON_DEPTH = 16;

type CanonicalValue = null | boolean | number | string | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };

export type UnitContextParseResult =
  | { readonly ok: true; readonly value: UnitContext }
  | { readonly ok: false; readonly error: string };

export function canonicalStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value, 0));
}

export function unitSystemDefinitionHash(system: UnitSystemDefinition): string {
  const validated = validateUnitSystemDefinition(system);
  if (!validated.ok) throw new Error(validated.error);
  return `${UNIT_SYSTEM_HASH_VERSION}:fnv1a32:${fnv1a32(canonicalStringify(validated.value))}`;
}

export const hashUnitSystemDefinition = unitSystemDefinitionHash;

export function unitContextHash(context: UnitContext): string {
  const validated = validateUnitContext(context);
  if (!validated.ok) throw new Error(validated.error);
  return `${UNIT_CONTEXT_HASH_VERSION}:fnv1a32:${fnv1a32(canonicalStringify(validated.value))}`;
}

export function unitSystemsEquivalent(left: UnitSystemDefinition, right: UnitSystemDefinition): boolean {
  return canonicalStringify(validateOrThrowSystem(left)) === canonicalStringify(validateOrThrowSystem(right));
}

export function unitContextsEquivalent(left: UnitContext, right: UnitContext): boolean {
  return canonicalStringify(validateOrThrowContext(left)) === canonicalStringify(validateOrThrowContext(right));
}

export function serializeUnitContext(context: UnitContext): string {
  return canonicalStringify(validateOrThrowContext(context));
}

export function parseUnitContextText(text: string): UnitContextParseResult {
  if (new TextEncoder().encode(text).byteLength > MAX_UNIT_CONTEXT_BYTES) {
    return { ok: false, error: `Unit context exceeds ${MAX_UNIT_CONTEXT_BYTES} bytes.` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: "Unit context is not valid JSON." };
  }
  try {
    canonicalize(parsed, 0);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Unit context is not canonicalizable." };
  }
  return validateUnitContext(parsed);
}

function validateOrThrowSystem(system: UnitSystemDefinition): UnitSystemDefinition {
  const result = validateUnitSystemDefinition(system);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function validateOrThrowContext(context: UnitContext): UnitContext {
  const result = validateUnitContext(context);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function canonicalize(value: unknown, depth: number): CanonicalValue {
  if (depth > MAX_CANONICAL_JSON_DEPTH) throw new Error(`Canonical value exceeds depth ${MAX_CANONICAL_JSON_DEPTH}.`);
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Canonical values cannot contain non-finite numbers.");
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map((item) => canonicalize(item, depth + 1));
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const output: Record<string, CanonicalValue> = {};
    for (const key of Object.keys(record).sort()) {
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        throw new Error(`Canonical key '${key}' is unsafe.`);
      }
      if (record[key] === undefined) throw new Error(`Canonical field '${key}' cannot be undefined.`);
      output[key] = canonicalize(record[key], depth + 1);
    }
    return output;
  }
  throw new Error(`Canonical values cannot contain ${typeof value}.`);
}

function fnv1a32(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
