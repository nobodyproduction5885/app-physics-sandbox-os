import { hashCanonical } from "../simulation/replay";
import {
  validateUnitQualifiedScalar,
  validateUnitContext,
  unitContextHash,
  type DimensionId,
  type UnitContext,
  type UnitQualifiedScalar,
} from "../units";
import { byteLength, canonicalJson, parseBoundedJson } from "../labpacks/canonicalize";

export const LAB_BOOK_SCHEMA_VERSION = 1 as const;
export const LAB_BOOK_HASH_VERSION = "physics-sandbox.lab-book/1" as const;
export const MAX_LAB_BOOK_BYTES = 2 * 1024 * 1024;
export const MAX_LAB_BOOK_STEPS = 128;
export const MAX_LAB_BOOK_REFERENCES = 256;
export const MAX_LAB_BOOK_ASSUMPTIONS = 64;

export type LabBookReferenceKind =
  | "unit-context"
  | "scenario"
  | "scenario-execution"
  | "scenario-template"
  | "scenario-package"
  | "experiment"
  | "universe-studio"
  | "timeline"
  | "mission-plan"
  | "mission-artifact"
  | "labscript"
  | "study"
  | "comparison"
  | "evidence-report"
  | "deterministic-fixture";

export interface LabBookReference {
  readonly id: string;
  readonly kind: LabBookReferenceKind;
  readonly documentId: string;
  readonly hash: string;
  readonly version: string;
}

export type LabBookCompletionCondition =
  | {
      readonly kind: "artifact-exists";
      readonly referenceId: string;
      readonly expectedHash: string;
    }
  | {
      readonly kind: "metric-threshold";
      readonly referenceId: string;
      readonly metric: string;
      readonly dimension: DimensionId;
      readonly unitId: string;
      readonly operator: "less-than-or-equal" | "greater-than-or-equal";
      readonly threshold: UnitQualifiedScalar;
    }
  | {
      readonly kind: "event-count";
      readonly referenceId: string;
      readonly eventType: string;
      readonly minimum: number;
    };

export interface LabBookStep {
  readonly id: string;
  readonly order: number;
  readonly kind: "explanation" | "activity" | "prediction" | "execution" | "analysis" | "reflection";
  readonly title: string;
  readonly instructions: string;
  readonly referenceIds: readonly string[];
  readonly expectedEvidence: readonly string[];
  readonly completion: LabBookCompletionCondition | null;
}

export interface LabBookDocument {
  readonly schemaVersion: typeof LAB_BOOK_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly origin: "built-in" | "authored";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly unitContext: UnitContext;
  readonly unitContextHash: string;
  readonly summary: string;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly references: readonly LabBookReference[];
  readonly steps: readonly LabBookStep[];
}

export type LabBookValidationResult<T = LabBookDocument> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateLabBookDocument(value: unknown): LabBookValidationResult {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "revision", "origin", "createdAt", "updatedAt", "unitContext", "unitContextHash",
    "summary", "assumptions", "limitations", "references", "steps",
  ]) || value.schemaVersion !== LAB_BOOK_SCHEMA_VERSION || !identifier(value.id) || !text(value.title, 200, false) ||
      !safeInteger(value.revision, 0, Number.MAX_SAFE_INTEGER) || !["built-in", "authored"].includes(String(value.origin)) ||
      !isoDate(value.createdAt) || !isoDate(value.updatedAt) || Date.parse(value.updatedAt) < Date.parse(value.createdAt) ||
      !hash(value.unitContextHash) || !text(value.summary, 4_000, true) ||
      !textArray(value.assumptions, MAX_LAB_BOOK_ASSUMPTIONS, 1_000) ||
      !textArray(value.limitations, MAX_LAB_BOOK_ASSUMPTIONS, 1_000)) {
    return failure("Lab-book document identity, metadata, or exact keys are invalid.");
  }
  const units = validateUnitContext(value.unitContext);
  if (!units.ok) return failure(units.error);
  if (unitContextHash(units.value) !== value.unitContextHash) {
    return failure("Lab-book unitContextHash does not match its unit context.");
  }
  if (!Array.isArray(value.references) || value.references.length > MAX_LAB_BOOK_REFERENCES) {
    return failure(`Lab book cannot contain more than ${MAX_LAB_BOOK_REFERENCES} references.`);
  }
  const references: LabBookReference[] = [];
  for (const reference of value.references) {
    const parsed = validateReference(reference);
    if (!parsed.ok) return parsed;
    references.push(parsed.value);
  }
  if (!unique(references.map((reference) => reference.id))) return failure("Lab-book reference ids must be unique.");
  if (!Array.isArray(value.steps) || value.steps.length === 0 || value.steps.length > MAX_LAB_BOOK_STEPS) {
    return failure(`Lab book requires 1-${MAX_LAB_BOOK_STEPS} steps.`);
  }
  const steps: LabBookStep[] = [];
  for (const step of value.steps) {
    const parsed = validateStep(step, references, units.value);
    if (!parsed.ok) return parsed;
    steps.push(parsed.value);
  }
  if (!unique(steps.map((step) => step.id)) || steps.some((step, index) => step.order !== index)) {
    return failure("Lab-book steps must have unique ids and contiguous stored order starting at zero.");
  }
  const document: LabBookDocument = {
    schemaVersion: LAB_BOOK_SCHEMA_VERSION,
    id: value.id,
    title: value.title,
    revision: value.revision,
    origin: value.origin as LabBookDocument["origin"],
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    unitContext: units.value,
    unitContextHash: value.unitContextHash,
    summary: value.summary,
    assumptions: [...value.assumptions] as string[],
    limitations: [...value.limitations] as string[],
    references,
    steps,
  };
  if (byteLength(canonicalJson(document)) > MAX_LAB_BOOK_BYTES) return failure("Lab-book document exceeds its size bound.");
  return { ok: true, value: document };
}

export function hashLabBookDocument(document: LabBookDocument): string {
  const validation = validateLabBookDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return hashCanonical({
    version: LAB_BOOK_HASH_VERSION,
    id: validation.value.id,
    title: validation.value.title,
    origin: validation.value.origin,
    unitContext: validation.value.unitContext,
    unitContextHash: validation.value.unitContextHash,
    summary: validation.value.summary,
    assumptions: validation.value.assumptions,
    limitations: validation.value.limitations,
    references: validation.value.references,
    steps: validation.value.steps,
  });
}

export function cloneLabBookDocument(document: LabBookDocument): LabBookDocument {
  const validation = validateLabBookDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return JSON.parse(JSON.stringify(validation.value)) as LabBookDocument;
}

export function serializeLabBookDocument(document: LabBookDocument): string {
  const validation = validateLabBookDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return canonicalJson(validation.value);
}

export function parseLabBookDocumentText(textValue: string): LabBookValidationResult {
  if (byteLength(textValue) > MAX_LAB_BOOK_BYTES) return failure("Lab-book import exceeds its pre-parse byte limit.");
  const parsed = parseBoundedJson(textValue);
  return parsed.ok ? validateLabBookDocument(parsed.value) : parsed;
}

export function updateAuthoredLabBook(
  document: LabBookDocument,
  update: Pick<LabBookDocument, "title" | "summary" | "assumptions" | "limitations" | "references" | "steps">,
  expectedRevision: number,
  updatedAt: string,
): LabBookDocument {
  const current = cloneLabBookDocument(document);
  if (current.origin !== "authored") throw new Error("Built-in lab books are immutable; duplicate one before editing.");
  if (current.revision !== expectedRevision) {
    throw new Error(`Lab-book revision conflict: expected ${expectedRevision}, current ${current.revision}.`);
  }
  const validation = validateLabBookDocument({
    ...current,
    ...update,
    revision: current.revision + 1,
    updatedAt,
  });
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function duplicateLabBook(
  document: LabBookDocument,
  newId: string,
  title: string,
  timestamp: string,
): LabBookDocument {
  const source = cloneLabBookDocument(document);
  const validation = validateLabBookDocument({
    ...source,
    id: newId,
    title,
    origin: "authored",
    revision: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function validateReference(value: unknown): LabBookValidationResult<LabBookReference> {
  if (!isRecord(value) || !exactKeys(value, ["id", "kind", "documentId", "hash", "version"]) ||
      !identifier(value.id) || !referenceKind(value.kind) || !identifier(value.documentId) ||
      !hash(value.hash) || !boundedVersion(value.version)) {
    return failure("Lab-book evidence reference is invalid.");
  }
  return { ok: true, value: value as unknown as LabBookReference };
}

function validateStep(
  value: unknown,
  references: readonly LabBookReference[],
  unitContext: UnitContext,
): LabBookValidationResult<LabBookStep> {
  if (!isRecord(value) || !exactKeys(value, [
    "id", "order", "kind", "title", "instructions", "referenceIds", "expectedEvidence", "completion",
  ]) || !identifier(value.id) || !safeInteger(value.order, 0, MAX_LAB_BOOK_STEPS - 1) ||
      !["explanation", "activity", "prediction", "execution", "analysis", "reflection"].includes(String(value.kind)) ||
      !text(value.title, 200, false) || !text(value.instructions, 20_000, false) ||
      !identifierArray(value.referenceIds, 32) || !textArray(value.expectedEvidence, 32, 1_000)) {
    return failure("Lab-book step is invalid or exceeds its bounds.");
  }
  const knownReferences = new Set(references.map((reference) => reference.id));
  if (value.referenceIds.some((id) => !knownReferences.has(id))) return failure(`Lab-book step '${value.id}' references unknown evidence.`);
  const completion = validateCompletion(value.completion, references, unitContext);
  if (!completion.ok) return completion;
  return {
    ok: true,
    value: {
      id: value.id,
      order: value.order,
      kind: value.kind as LabBookStep["kind"],
      title: value.title,
      instructions: value.instructions,
      referenceIds: [...value.referenceIds] as string[],
      expectedEvidence: [...value.expectedEvidence] as string[],
      completion: completion.value,
    },
  };
}

function validateCompletion(
  value: unknown,
  references: readonly LabBookReference[],
  unitContext: UnitContext,
): LabBookValidationResult<LabBookCompletionCondition | null> {
  if (value === null) return { ok: true, value: null };
  if (!isRecord(value) || typeof value.kind !== "string" || !identifier(value.referenceId) ||
      !references.some((reference) => reference.id === value.referenceId)) {
    return failure("Lab-book completion condition has an invalid evidence reference.");
  }
  if (value.kind === "artifact-exists" && exactKeys(value, ["kind", "referenceId", "expectedHash"]) && hash(value.expectedHash)) {
    return { ok: true, value: value as unknown as LabBookCompletionCondition };
  }
  if (value.kind === "event-count" && exactKeys(value, ["kind", "referenceId", "eventType", "minimum"]) &&
      identifier(value.eventType) && safeInteger(value.minimum, 1, 1_000_000)) {
    return { ok: true, value: value as unknown as LabBookCompletionCondition };
  }
  if (value.kind === "metric-threshold" && exactKeys(value, [
    "kind", "referenceId", "metric", "dimension", "unitId", "operator", "threshold",
  ]) && identifier(value.metric) && dimension(value.dimension) && identifier(value.unitId) &&
      ["less-than-or-equal", "greater-than-or-equal"].includes(String(value.operator))) {
    const threshold = validateUnitQualifiedScalar(value.threshold, unitContext.customUnits);
    if (!threshold.ok || threshold.value.dimension !== value.dimension || threshold.value.unitId !== value.unitId) {
      return failure("Lab-book metric completion threshold has incompatible unit identity.");
    }
    return {
      ok: true,
      value: { ...value, threshold: threshold.value } as unknown as LabBookCompletionCondition,
    };
  }
  return failure("Lab-book completion condition is unsupported or contains unknown fields.");
}

function referenceKind(value: unknown): value is LabBookReferenceKind {
  return [
    "unit-context", "scenario", "scenario-execution", "scenario-template", "scenario-package",
    "experiment", "universe-studio", "timeline", "mission-plan", "mission-artifact",
    "labscript", "study", "comparison", "evidence-report", "deterministic-fixture",
  ].includes(String(value));
}

function dimension(value: unknown): value is DimensionId {
  return typeof value === "string" && [
    "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy",
    "momentum", "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density",
    "specific-impulse",
  ].includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function boundedVersion(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160;
}

function text(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function textArray(value: unknown, maximum: number, itemMaximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every((entry) => text(entry, itemMaximum, false));
}

function identifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(identifier) && unique(value);
}

function safeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function unique(values: readonly string[]): boolean {
  return new Set(values).size === values.length;
}

function failure<T>(error: string): LabBookValidationResult<T> {
  return { ok: false, error };
}
