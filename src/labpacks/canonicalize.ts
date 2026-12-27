export const MAX_LAB_PACK_BYTES = 32 * 1024 * 1024;
export const MAX_LAB_PACK_JSON_DEPTH = 64;
export const MAX_LAB_PACK_STRUCTURAL_TOKENS = 500_000;
export const MAX_LAB_PACK_STRING_LENGTH = 2 * 1024 * 1024;
export const MAX_LAB_PACK_ARRAY_LENGTH = 200_000;
export const MAX_LAB_PACK_OBJECT_KEYS = 200_000;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export type JsonValue = null | boolean | number | string | JsonValue[] | { readonly [key: string]: JsonValue };

export type JsonValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function preflightLabPackText(text: string): JsonValidationResult<string> {
  if (typeof text !== "string") return failure("Lab Pack input must be text.");
  const bytes = byteLength(text);
  if (bytes > MAX_LAB_PACK_BYTES) return failure(`Lab Pack exceeds the ${MAX_LAB_PACK_BYTES}-byte pre-parse limit.`);
  let depth = 0;
  let tokens = 0;
  let inString = false;
  let escaped = false;
  let stringLength = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) {
        escaped = false;
        stringLength += 1;
      } else if (character === "\\") {
        escaped = true;
      } else if (character === '"') {
        inString = false;
      } else {
        stringLength += 1;
      }
      if (stringLength > MAX_LAB_PACK_STRING_LENGTH) {
        return failure(`Lab Pack contains a string longer than ${MAX_LAB_PACK_STRING_LENGTH} characters.`);
      }
      continue;
    }
    if (character === '"') {
      inString = true;
      escaped = false;
      stringLength = 0;
      continue;
    }
    if (character === "{" || character === "[") {
      depth += 1;
      tokens += 1;
      if (depth > MAX_LAB_PACK_JSON_DEPTH) {
        return failure(`Lab Pack exceeds the maximum pre-parse JSON depth of ${MAX_LAB_PACK_JSON_DEPTH}.`);
      }
    } else if (character === "}" || character === "]") {
      depth -= 1;
      if (depth < 0) return failure("Lab Pack JSON structure closes before it opens.");
    } else if (character === "," || character === ":") {
      tokens += 1;
    }
    if (tokens > MAX_LAB_PACK_STRUCTURAL_TOKENS) {
      return failure(`Lab Pack exceeds ${MAX_LAB_PACK_STRUCTURAL_TOKENS} structural tokens.`);
    }
  }
  if (inString || escaped || depth !== 0) return failure("Lab Pack JSON structure is incomplete.");
  return { ok: true, value: text };
}

export function parseBoundedJson(text: string): JsonValidationResult<JsonValue> {
  const preflight = preflightLabPackText(text);
  if (!preflight.ok) return preflight;
  let parsed: unknown;
  try {
    parsed = JSON.parse(preflight.value) as unknown;
  } catch {
    return failure("Lab Pack is not valid JSON.");
  }
  return validateBoundedJsonValue(parsed);
}

export function validateBoundedJsonValue(value: unknown): JsonValidationResult<JsonValue> {
  let entries = 0;
  const visit = (candidate: unknown, depth: number, path: string): JsonValidationResult<JsonValue> => {
    if (depth > MAX_LAB_PACK_JSON_DEPTH) return failure(`Lab Pack value at '${path}' exceeds the JSON depth bound.`);
    if (candidate === null || typeof candidate === "boolean") return { ok: true, value: candidate };
    if (typeof candidate === "number") {
      return Number.isFinite(candidate)
        ? { ok: true, value: Object.is(candidate, -0) ? 0 : candidate }
        : failure(`Lab Pack value at '${path}' is non-finite.`);
    }
    if (typeof candidate === "string") {
      return candidate.length <= MAX_LAB_PACK_STRING_LENGTH
        ? { ok: true, value: candidate }
        : failure(`Lab Pack string at '${path}' exceeds its length bound.`);
    }
    if (Array.isArray(candidate)) {
      if (candidate.length > MAX_LAB_PACK_ARRAY_LENGTH) {
        return failure(`Lab Pack array at '${path}' exceeds ${MAX_LAB_PACK_ARRAY_LENGTH} entries.`);
      }
      entries += candidate.length;
      if (entries > MAX_LAB_PACK_STRUCTURAL_TOKENS) return failure("Lab Pack aggregate entry count exceeds its bound.");
      const values: JsonValue[] = [];
      for (let index = 0; index < candidate.length; index += 1) {
        const result = visit(candidate[index], depth + 1, `${path}[${index}]`);
        if (!result.ok) return result;
        values.push(result.value);
      }
      return { ok: true, value: values };
    }
    if (typeof candidate === "object" && candidate !== null) {
      const keys = Object.keys(candidate);
      if (keys.length > MAX_LAB_PACK_OBJECT_KEYS) {
        return failure(`Lab Pack object at '${path}' exceeds ${MAX_LAB_PACK_OBJECT_KEYS} keys.`);
      }
      entries += keys.length;
      if (entries > MAX_LAB_PACK_STRUCTURAL_TOKENS) return failure("Lab Pack aggregate entry count exceeds its bound.");
      const result: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
      for (const key of keys.sort()) {
        if (UNSAFE_KEYS.has(key)) return failure(`Lab Pack contains unsafe object key '${key}' at '${path}'.`);
        if (key.length === 0 || key.length > 240) return failure(`Lab Pack object key at '${path}' is empty or too long.`);
        const parsed = visit((candidate as Record<string, unknown>)[key], depth + 1, `${path}.${key}`);
        if (!parsed.ok) return parsed;
        result[key] = parsed.value;
      }
      return { ok: true, value: result };
    }
    return failure(`Lab Pack value at '${path}' is not JSON-compatible.`);
  };
  return visit(value, 0, "$.");
}

export function canonicalJson(value: unknown): string {
  const validation = validateBoundedJsonValue(value);
  if (!validation.ok) throw new Error(validation.error);
  return JSON.stringify(validation.value);
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

export function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function failure<T>(error: string): JsonValidationResult<T> {
  return { ok: false, error };
}
