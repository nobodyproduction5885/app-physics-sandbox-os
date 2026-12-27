import {
  DIMENSIONS,
  dimensionsEqual,
  getUnitDefinition,
  validateDimensionVector,
  type DimensionVector,
} from "../units";
import { hashCanonical } from "../simulation/replay";
import { analyzeExtensionExpressionDimensions, type ExtensionExpressionInput } from "./dimensionalAnalysis";
import { evaluateExtensionExpression, type ExtensionInputValue } from "./evaluation";
import type { ExtensionExpression } from "./expressionAst";

export const EXTENSION_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const EXTENSION_API_VERSION = "mission-control.extension-api/1" as const;
export const EXTENSION_DEFINITION_HASH_VERSION = "mission-control.extension-definition/1" as const;
export const MAX_EXTENSION_DOCUMENT_BYTES = 524_288;
export const MAX_EXTENSION_DOCUMENT_DEPTH = 48;
export const MAX_EXTENSION_INPUTS = 64;
export const MAX_EXTENSION_DEPENDENCIES = 32;
export const MAX_EXTENSION_ASSUMPTIONS = 16;

export type ExtensionKind = "force-law" | "measurement" | "event-detector" | "preset" | "mission-template" | "report-field";

export interface ExtensionCompatibility {
  readonly apiVersion: typeof EXTENSION_API_VERSION;
  readonly minimumAppMajor: 3;
  readonly maximumAppMajor: 3;
}

export interface ExtensionSource {
  readonly kind: "built-in" | "imported";
  readonly publisher: string;
  readonly title: string;
  readonly sourceVersion: string;
  readonly sourceUri: string | null;
}

export interface ExtensionDependency {
  readonly id: string;
  readonly definitionHash: string;
}

export interface ExtensionValueDefinition extends ExtensionExpressionInput {
  readonly label: string;
  readonly unitId: string;
}

export interface ExtensionDocument {
  readonly schemaVersion: typeof EXTENSION_DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  readonly kind: ExtensionKind;
  readonly version: string;
  readonly compatibility: ExtensionCompatibility;
  readonly source: ExtensionSource;
  readonly dependencies: readonly ExtensionDependency[];
  readonly inputs: readonly ExtensionValueDefinition[];
  readonly output: ExtensionValueDefinition;
  readonly expression: ExtensionExpression;
  readonly availability: ExtensionExpression | null;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly definitionHash: string;
}

export type ExtensionDocumentValidationResult =
  | { readonly ok: true; readonly value: ExtensionDocument }
  | { readonly ok: false; readonly error: string };

export interface ExtensionDocumentEvaluation {
  readonly status: "available" | "unavailable" | "invalid";
  readonly value: number | null;
  readonly dimension: DimensionVector;
  readonly unitId: string | null;
  readonly explanation: string;
  readonly definitionHash: string;
}

export function validateExtensionDocument(value: unknown): ExtensionDocumentValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "kind", "version", "compatibility", "source", "dependencies", "inputs",
    "output", "expression", "availability", "assumptions", "limitations", "definitionHash",
  ]) || value.schemaVersion !== EXTENSION_DOCUMENT_SCHEMA_VERSION || !identifier(value.id) || !extensionKind(value.kind) ||
    !semanticVersion(value.version) || !hash(value.definitionHash)) return failure("Extension document identity, schema, kind, version, or hash is invalid.");
  const compatibility = parseCompatibility(value.compatibility);
  if (!compatibility.ok) return compatibility;
  const source = parseSource(value.source);
  if (!source.ok) return source;
  const dependencies = parseDependencies(value.dependencies);
  if (!dependencies.ok) return dependencies;
  const inputs = parseInputs(value.inputs);
  if (!inputs.ok) return inputs;
  const output = parseValueDefinition(value.output);
  if (!output.ok) return output;
  const expression = analyzeExtensionExpressionDimensions(value.expression, inputs.value);
  if (!expression.ok || expression.type.valueKind !== "scalar" || !dimensionsEqual(expression.type.dimension, output.value.dimension)) {
    return failure(expression.ok ? "Extension output dimension does not match its expression." : expression.error);
  }
  let availability: ExtensionExpression | null = null;
  if (value.availability !== null) {
    const analyzed = analyzeExtensionExpressionDimensions(value.availability, inputs.value);
    if (!analyzed.ok || analyzed.type.valueKind !== "boolean") return failure(analyzed.ok ? "Extension availability expression must be boolean." : analyzed.error);
    availability = analyzed.value;
  }
  if (!boundedTextArray(value.assumptions, MAX_EXTENSION_ASSUMPTIONS, 1_024) || !boundedTextArray(value.limitations, MAX_EXTENSION_ASSUMPTIONS, 1_024)) {
    return failure("Extension assumptions or limitations exceed their bounds.");
  }
  const document: ExtensionDocument = {
    schemaVersion: EXTENSION_DOCUMENT_SCHEMA_VERSION,
    id: value.id,
    kind: value.kind,
    version: value.version,
    compatibility: compatibility.value,
    source: source.value,
    dependencies: dependencies.value,
    inputs: inputs.value,
    output: output.value,
    expression: expression.value,
    availability,
    assumptions: [...value.assumptions],
    limitations: [...value.limitations],
    definitionHash: value.definitionHash,
  };
  if (document.definitionHash !== extensionDefinitionHashFromValidated(document)) return failure("Extension definitionHash does not match its canonical contents.");
  return { ok: true, value: document };
}

export function extensionDefinitionHash(
  value: Omit<ExtensionDocument, "definitionHash"> & { readonly definitionHash?: string },
): string {
  const candidate = { ...value, definitionHash: value.definitionHash ?? "fnv1a32:00000000" };
  const structural = validateExtensionDocumentStructure(candidate);
  if (!structural.ok) throw new Error(structural.error);
  return extensionDefinitionHashFromValidated(structural.value);
}

export function serializeExtensionDocument(document: ExtensionDocument): string {
  const result = validateExtensionDocument(document);
  if (!result.ok) throw new Error(result.error);
  const text = JSON.stringify(result.value);
  if (byteLength(text) > MAX_EXTENSION_DOCUMENT_BYTES) throw new Error("Extension document exceeds its byte bound.");
  return text;
}

export function parseExtensionDocumentText(text: string): ExtensionDocumentValidationResult {
  if (byteLength(text) > MAX_EXTENSION_DOCUMENT_BYTES) return failure("Extension import exceeds its byte bound.");
  let value: unknown;
  try { value = JSON.parse(text) as unknown; } catch { return failure("Extension import is not valid JSON."); }
  if (containsUnsafeKey(value)) return failure("Extension import contains an unsafe object key.");
  if (jsonDepth(value) > MAX_EXTENSION_DOCUMENT_DEPTH) return failure("Extension import exceeds its nesting-depth bound.");
  return validateExtensionDocument(value);
}

export function evaluateExtensionDocument(
  documentValue: unknown,
  inputs: Readonly<Record<string, ExtensionInputValue>>,
): ExtensionDocumentEvaluation {
  const document = validateExtensionDocument(documentValue);
  if (!document.ok) return { status: "invalid", value: null, dimension: DIMENSIONS.dimensionless, unitId: null, explanation: document.error, definitionHash: "invalid" };
  if (document.value.availability) {
    const available = evaluateExtensionExpression(document.value.availability, document.value.inputs, inputs);
    if (!available.ok) return { status: "unavailable", value: null, dimension: document.value.output.dimension, unitId: document.value.output.unitId, explanation: available.error, definitionHash: document.value.definitionHash };
    if (available.valueKind !== "boolean" || !available.value) return { status: "unavailable", value: null, dimension: document.value.output.dimension, unitId: document.value.output.unitId, explanation: "The extension's declared availability predicate is false.", definitionHash: document.value.definitionHash };
  }
  const evaluated = evaluateExtensionExpression(document.value.expression, document.value.inputs, inputs);
  if (!evaluated.ok || evaluated.valueKind !== "scalar") return { status: "invalid", value: null, dimension: document.value.output.dimension, unitId: document.value.output.unitId, explanation: evaluated.ok ? "Extension output was not scalar." : evaluated.error, definitionHash: document.value.definitionHash };
  const outputUnit = getUnitDefinition(document.value.output.unitId);
  if (!outputUnit || outputUnit.conversion.kind !== "fixed-si-scale") {
    return { status: "invalid", value: null, dimension: document.value.output.dimension, unitId: document.value.output.unitId, explanation: "Extension output unit is unavailable for fixed SI conversion.", definitionHash: document.value.definitionHash };
  }
  const outputValue = evaluated.value / outputUnit.conversion.scaleToSi;
  if (!Number.isFinite(outputValue)) {
    return { status: "invalid", value: null, dimension: document.value.output.dimension, unitId: document.value.output.unitId, explanation: "Extension output overflowed during unit conversion.", definitionHash: document.value.definitionHash };
  }
  return {
    status: "available",
    value: outputValue,
    dimension: evaluated.dimension,
    unitId: document.value.output.unitId,
    explanation: document.value.availability
      ? "The declared availability predicate passed and the constrained expression evaluated deterministically; textual assumptions remain disclosed, not independently proven."
      : "The constrained expression evaluated deterministically; textual assumptions were disclosed but not programmatically verified.",
    definitionHash: document.value.definitionHash,
  };
}

function validateExtensionDocumentStructure(value: unknown): ExtensionDocumentValidationResult {
  if (!record(value)) return failure("Extension document must be an object.");
  const saved = value.definitionHash;
  const canonicalCandidate = { ...value, definitionHash: typeof saved === "string" ? saved : "fnv1a32:00000000" };
  // Build the same validated structure while temporarily supplying the computed hash.
  const provisional = extensionHashWithoutValidation(canonicalCandidate);
  return validateExtensionDocument({ ...canonicalCandidate, definitionHash: provisional });
}

function extensionHashWithoutValidation(value: Record<string, unknown>): string {
  const definition = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "definitionHash"));
  return hashCanonical({ hashVersion: EXTENSION_DEFINITION_HASH_VERSION, definition });
}

function extensionDefinitionHashFromValidated(document: ExtensionDocument): string {
  const definition = Object.fromEntries(Object.entries(document).filter(([key]) => key !== "definitionHash"));
  return hashCanonical({ hashVersion: EXTENSION_DEFINITION_HASH_VERSION, definition });
}

function parseCompatibility(value: unknown) {
  if (!record(value) || !exactKeys(value, ["apiVersion", "minimumAppMajor", "maximumAppMajor"]) ||
    value.apiVersion !== EXTENSION_API_VERSION || value.minimumAppMajor !== 3 || value.maximumAppMajor !== 3) {
    return failure("Extension compatibility must target exactly Mission Control extension API 1 and app major 3.");
  }
  return { ok: true as const, value: { apiVersion: EXTENSION_API_VERSION, minimumAppMajor: 3 as const, maximumAppMajor: 3 as const } };
}

function parseSource(value: unknown) {
  if (!record(value) || !exactKeys(value, ["kind", "publisher", "title", "sourceVersion", "sourceUri"]) ||
    !oneOf(value.kind, ["built-in", "imported"]) || !text(value.publisher, 200) || !text(value.title, 300) ||
    !text(value.sourceVersion, 160) || (value.sourceUri !== null && !text(value.sourceUri, 2_048))) return failure("Extension source metadata is invalid.");
  return { ok: true as const, value: { kind: value.kind, publisher: value.publisher, title: value.title, sourceVersion: value.sourceVersion, sourceUri: value.sourceUri } as ExtensionSource };
}

function parseDependencies(value: unknown) {
  if (!Array.isArray(value) || value.length > MAX_EXTENSION_DEPENDENCIES) return failure(`Extension dependencies exceed ${MAX_EXTENSION_DEPENDENCIES}.`);
  const parsed: ExtensionDependency[] = [];
  for (const item of value) {
    if (!record(item) || !exactKeys(item, ["id", "definitionHash"]) || !identifier(item.id) || !hash(item.definitionHash)) return failure("Extension dependency is invalid.");
    parsed.push({ id: item.id, definitionHash: item.definitionHash });
  }
  if (new Set(parsed.map((item) => item.id)).size !== parsed.length) return failure("Extension dependency ids must be unique.");
  return { ok: true as const, value: parsed };
}

function parseInputs(value: unknown) {
  if (!Array.isArray(value) || value.length > MAX_EXTENSION_INPUTS) return failure(`Extension inputs exceed ${MAX_EXTENSION_INPUTS}.`);
  const parsed: ExtensionValueDefinition[] = [];
  for (const item of value) {
    const result = parseValueDefinition(item);
    if (!result.ok) return result;
    parsed.push(result.value);
  }
  if (new Set(parsed.map((item) => item.id)).size !== parsed.length) return failure("Extension input ids must be unique.");
  return { ok: true as const, value: parsed };
}

function parseValueDefinition(value: unknown) {
  if (!record(value) || !exactKeys(value, ["id", "label", "dimension", "unitId"]) || !identifier(value.id) || !text(value.label, 160) ||
    !identifier(value.unitId)) return failure("Extension value definition is invalid.");
  const dimension = validateDimensionVector(value.dimension);
  if (!dimension.ok) return failure(dimension.error);
  const unit = getUnitDefinition(value.unitId);
  if (!unit || unit.conversion.kind !== "fixed-si-scale" || !dimensionsEqual(DIMENSIONS[unit.dimension], dimension.value)) {
    return failure(`Extension unit '${value.unitId}' is unavailable, non-fixed, or dimensionally incompatible.`);
  }
  return { ok: true as const, value: { id: value.id, label: value.label, dimension: dimension.value, unitId: value.unitId } as ExtensionValueDefinition };
}

function extensionKind(value: unknown): value is ExtensionKind { return oneOf(value, ["force-law", "measurement", "event-detector", "preset", "mission-template", "report-field"]); }
function semanticVersion(value: unknown): value is string { return typeof value === "string" && /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:-[A-Za-z0-9.-]+)?$/.test(value); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[a-z0-9][a-z0-9._:-]{0,127}$/.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function hash(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 240 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value); }
function text(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function boundedTextArray(value: unknown, maximum: number, textMaximum: number): value is string[] { return Array.isArray(value) && value.length <= maximum && value.every((item) => text(item, textMaximum)); }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T { return typeof value === "string" && allowed.includes(value as T); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean { const actual = Object.keys(value).sort(); const expected = [...keys].sort(); return actual.length === expected.length && actual.every((key, index) => key === expected[index]); }
function byteLength(value: string): number { return new TextEncoder().encode(value).byteLength; }
function failure(error: string): { ok: false; error: string } { return { ok: false, error }; }
function containsUnsafeKey(value: unknown): boolean {
  const stack: unknown[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current !== "object" || current === null || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) { stack.push(...current); continue; }
    for (const [key, child] of Object.entries(current)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) return true;
      stack.push(child);
    }
  }
  return false;
}

function jsonDepth(value: unknown): number {
  const stack: { readonly value: unknown; readonly depth: number }[] = [{ value, depth: 0 }];
  const visited = new WeakSet<object>();
  let maximum = 0;
  while (stack.length > 0) {
    const item = stack.pop()!;
    maximum = Math.max(maximum, item.depth);
    if (typeof item.value !== "object" || item.value === null || visited.has(item.value)) continue;
    visited.add(item.value);
    const children = Array.isArray(item.value) ? item.value : Object.values(item.value);
    for (const child of children) stack.push({ value: child, depth: item.depth + 1 });
  }
  return maximum;
}
