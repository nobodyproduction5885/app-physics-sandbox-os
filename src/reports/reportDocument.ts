import { hashCanonical } from "../simulation/replay";
import {
  unitContextHash,
  validateUnitContext,
  validateUnitQualifiedScalar,
  type UnitContext,
  type UnitQualifiedScalar,
} from "../units";
import { byteLength, canonicalJson, parseBoundedJson } from "../labpacks/canonicalize";

export const EVIDENCE_REPORT_SCHEMA_VERSION = 1 as const;
export const EVIDENCE_REPORT_HASH_VERSION = "physics-sandbox.evidence-report/1" as const;
export const EVIDENCE_REPORT_SCOPE =
  "Educational scientific evidence only; this report is not operational, safety, navigation, engineering, or certification evidence." as const;
export const MAX_EVIDENCE_REPORT_BYTES = 4 * 1024 * 1024;
export const MAX_EVIDENCE_REPORT_REFERENCES = 512;
export const MAX_EVIDENCE_REPORT_ITEMS = 2_000;
export const MAX_EVIDENCE_REPORT_NOTES = 128;

export type EvidenceReportReferenceKind =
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
  | "lab-book"
  | "learner-progress"
  | "study"
  | "comparison"
  | "checkpoint"
  | "branch"
  | "uncertainty"
  | "optimization"
  | "promotion"
  | "labscript"
  | "report-layout"
  | "evidence-report"
  | "lab-pack"
  | "catalog-entry"
  | "simulation-definition"
  | "simulation-snapshot"
  | "replay"
  | "deterministic-fixture";

export interface EvidenceReportReference {
  readonly id: string;
  readonly kind: EvidenceReportReferenceKind;
  readonly documentId: string;
  readonly hash: string;
  readonly version: string;
}

export type EvidenceReliability =
  | "exact-discrete-state"
  | "numerical-estimate"
  | "analytical-estimate"
  | "outside-reliable-conditions"
  | "unavailable";

export type EvidenceReportCategory =
  | "state"
  | "maneuver"
  | "prediction"
  | "execution"
  | "constraint"
  | "event"
  | "chart";

export type EvidenceReportValue =
  | { readonly kind: "quantity"; readonly quantity: UnitQualifiedScalar }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "boolean"; readonly value: boolean }
  | { readonly kind: "none" };

export interface EvidenceSourceLocator {
  readonly simulationTime: UnitQualifiedScalar<"time"> | null;
  readonly coreStep: number | null;
  readonly executionId: string | null;
  readonly eventId: string | null;
  readonly maneuverId: string | null;
  readonly bodyIds: readonly string[];
}

export interface EvidenceReportItem {
  readonly id: string;
  readonly category: EvidenceReportCategory;
  readonly label: string;
  readonly value: EvidenceReportValue;
  readonly reliability: EvidenceReliability;
  readonly sourceReferenceIds: readonly string[];
  readonly locator: EvidenceSourceLocator;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
}

export interface EvidenceReportDocument {
  readonly schemaVersion: typeof EVIDENCE_REPORT_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly unitContext: UnitContext;
  readonly unitContextHash: string;
  readonly scope: typeof EVIDENCE_REPORT_SCOPE;
  readonly methods: readonly string[];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly references: readonly EvidenceReportReference[];
  readonly evidence: readonly EvidenceReportItem[];
}

export type EvidenceReportValidationResult<T = EvidenceReportDocument> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export function validateEvidenceReportDocument(value: unknown): EvidenceReportValidationResult {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "createdAt", "unitContext", "unitContextHash", "scope", "methods",
    "assumptions", "limitations", "references", "evidence",
  ]) || value.schemaVersion !== EVIDENCE_REPORT_SCHEMA_VERSION || !identifier(value.id) ||
      !text(value.title, 240, false) || !isoDate(value.createdAt) || !hash(value.unitContextHash) ||
      value.scope !== EVIDENCE_REPORT_SCOPE || !textArray(value.methods, MAX_EVIDENCE_REPORT_NOTES, 4_000) ||
      !textArray(value.assumptions, MAX_EVIDENCE_REPORT_NOTES, 4_000) ||
      !textArray(value.limitations, MAX_EVIDENCE_REPORT_NOTES, 4_000)) {
    return failure("Evidence report identity, scope, methods, assumptions, limitations, or exact keys are invalid.");
  }
  const units = validateUnitContext(value.unitContext);
  if (!units.ok) return failure(units.error);
  if (unitContextHash(units.value) !== value.unitContextHash) {
    return failure("Evidence report unitContextHash does not match its persisted unit context.");
  }
  if (!Array.isArray(value.references) || value.references.length === 0 ||
      value.references.length > MAX_EVIDENCE_REPORT_REFERENCES) {
    return failure(`Evidence report requires 1-${MAX_EVIDENCE_REPORT_REFERENCES} source references.`);
  }
  const references: EvidenceReportReference[] = [];
  for (const candidate of value.references) {
    const parsed = validateReference(candidate);
    if (!parsed.ok) return parsed;
    references.push(parsed.value);
  }
  if (!unique(references.map((reference) => reference.id))) {
    return failure("Evidence report source reference ids must be unique.");
  }
  if (!Array.isArray(value.evidence) || value.evidence.length === 0 || value.evidence.length > MAX_EVIDENCE_REPORT_ITEMS) {
    return failure(`Evidence report requires 1-${MAX_EVIDENCE_REPORT_ITEMS} evidence items.`);
  }
  const evidence: EvidenceReportItem[] = [];
  for (const candidate of value.evidence) {
    const parsed = validateEvidence(candidate, references, units.value);
    if (!parsed.ok) return parsed;
    evidence.push(parsed.value);
  }
  if (!unique(evidence.map((item) => item.id))) return failure("Evidence report item ids must be unique.");
  const document: EvidenceReportDocument = {
    schemaVersion: EVIDENCE_REPORT_SCHEMA_VERSION,
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    unitContext: units.value,
    unitContextHash: value.unitContextHash,
    scope: EVIDENCE_REPORT_SCOPE,
    methods: [...value.methods] as string[],
    assumptions: [...value.assumptions] as string[],
    limitations: [...value.limitations] as string[],
    references,
    evidence,
  };
  if (byteLength(canonicalJson(document)) > MAX_EVIDENCE_REPORT_BYTES) {
    return failure(`Evidence report exceeds ${MAX_EVIDENCE_REPORT_BYTES} bytes.`);
  }
  return { ok: true, value: document };
}

export function hashEvidenceReportDocument(document: EvidenceReportDocument): string {
  const validation = validateEvidenceReportDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return hashCanonical({ version: EVIDENCE_REPORT_HASH_VERSION, report: validation.value });
}

export function cloneEvidenceReportDocument(document: EvidenceReportDocument): EvidenceReportDocument {
  const validation = validateEvidenceReportDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return JSON.parse(JSON.stringify(validation.value)) as EvidenceReportDocument;
}

export function serializeEvidenceReportDocument(document: EvidenceReportDocument): string {
  const validation = validateEvidenceReportDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return canonicalJson(validation.value);
}

export function parseEvidenceReportDocumentText(textValue: string): EvidenceReportValidationResult {
  if (byteLength(textValue) > MAX_EVIDENCE_REPORT_BYTES) {
    return failure(`Evidence report import exceeds ${MAX_EVIDENCE_REPORT_BYTES} bytes.`);
  }
  const parsed = parseBoundedJson(textValue);
  return parsed.ok ? validateEvidenceReportDocument(parsed.value) : parsed;
}

function validateReference(value: unknown): EvidenceReportValidationResult<EvidenceReportReference> {
  if (!isRecord(value) || !exactKeys(value, ["id", "kind", "documentId", "hash", "version"]) ||
      !identifier(value.id) || !referenceKind(value.kind) || !identifier(value.documentId) ||
      !hash(value.hash) || !boundedVersion(value.version)) {
    return failure("Evidence report source reference is invalid or contains unknown fields.");
  }
  return { ok: true, value: value as unknown as EvidenceReportReference };
}

function validateEvidence(
  value: unknown,
  references: readonly EvidenceReportReference[],
  unitContext: UnitContext,
): EvidenceReportValidationResult<EvidenceReportItem> {
  if (!isRecord(value) || !exactKeys(value, [
    "id", "category", "label", "value", "reliability", "sourceReferenceIds", "locator", "assumptions", "limitations",
  ]) || !identifier(value.id) || !category(value.category) || !text(value.label, 400, false) ||
      !reliability(value.reliability) || !identifierArray(value.sourceReferenceIds, 32, false) ||
      !textArray(value.assumptions, 32, 2_000) || !textArray(value.limitations, 32, 2_000)) {
    return failure("Evidence report item is invalid or exceeds its bounds.");
  }
  const knownReferences = new Set(references.map((reference) => reference.id));
  if (value.sourceReferenceIds.some((referenceId) => !knownReferences.has(referenceId))) {
    return failure(`Evidence report item '${value.id}' references an unknown source.`);
  }
  const parsedValue = validateEvidenceValue(value.value, unitContext);
  if (!parsedValue.ok) return parsedValue;
  if ((value.reliability === "unavailable" || value.reliability === "outside-reliable-conditions") &&
      parsedValue.value.kind === "quantity") {
    return failure(`Evidence report item '${value.id}' cannot attach a numeric result outside reliable conditions.`);
  }
  const locator = validateLocator(value.locator, unitContext);
  if (!locator.ok) return locator;
  return {
    ok: true,
    value: {
      id: value.id,
      category: value.category,
      label: value.label,
      value: parsedValue.value,
      reliability: value.reliability,
      sourceReferenceIds: [...value.sourceReferenceIds] as string[],
      locator: locator.value,
      assumptions: [...value.assumptions] as string[],
      limitations: [...value.limitations] as string[],
    },
  };
}

function validateEvidenceValue(value: unknown, unitContext: UnitContext): EvidenceReportValidationResult<EvidenceReportValue> {
  if (!isRecord(value) || typeof value.kind !== "string") return failure("Evidence report value is malformed.");
  if (value.kind === "none" && exactKeys(value, ["kind"])) return { ok: true, value: { kind: "none" } };
  if (value.kind === "boolean" && exactKeys(value, ["kind", "value"]) && typeof value.value === "boolean") {
    return { ok: true, value: { kind: "boolean", value: value.value } };
  }
  if (value.kind === "text" && exactKeys(value, ["kind", "text"]) && text(value.text, 16_000, false)) {
    return { ok: true, value: { kind: "text", text: value.text } };
  }
  if (value.kind === "quantity" && exactKeys(value, ["kind", "quantity"])) {
    const quantity = validateUnitQualifiedScalar(value.quantity, unitContext.customUnits);
    if (quantity.ok) return { ok: true, value: { kind: "quantity", quantity: quantity.value } };
    return failure(quantity.error);
  }
  return failure("Evidence report value is unsupported or contains unknown fields.");
}

function validateLocator(
  value: unknown,
  unitContext: UnitContext,
): EvidenceReportValidationResult<EvidenceSourceLocator> {
  if (!isRecord(value) || !exactKeys(value, [
    "simulationTime", "coreStep", "executionId", "eventId", "maneuverId", "bodyIds",
  ]) || (value.coreStep !== null && !safeInteger(value.coreStep, 0, Number.MAX_SAFE_INTEGER)) ||
      !nullableIdentifier(value.executionId) || !nullableIdentifier(value.eventId) ||
      !nullableIdentifier(value.maneuverId) || !identifierArray(value.bodyIds, 64, true)) {
    return failure("Evidence source locator is invalid or contains unknown fields.");
  }
  let simulationTime: UnitQualifiedScalar<"time"> | null = null;
  if (value.simulationTime !== null) {
    const parsed = validateUnitQualifiedScalar(value.simulationTime, unitContext.customUnits);
    if (!parsed.ok || parsed.value.dimension !== "time" || parsed.value.value < 0) {
      return failure("Evidence source simulation time must be a finite nonnegative time quantity.");
    }
    simulationTime = parsed.value as UnitQualifiedScalar<"time">;
  }
  return {
    ok: true,
    value: {
      simulationTime,
      coreStep: value.coreStep as number | null,
      executionId: value.executionId,
      eventId: value.eventId,
      maneuverId: value.maneuverId,
      bodyIds: [...value.bodyIds] as string[],
    },
  };
}

function referenceKind(value: unknown): value is EvidenceReportReferenceKind {
  return [
    "unit-context", "scenario", "scenario-execution", "scenario-template", "scenario-package",
    "experiment", "universe-studio", "timeline", "mission-plan", "mission-artifact", "lab-book",
    "learner-progress", "study", "comparison", "checkpoint", "branch", "uncertainty", "optimization",
    "promotion", "labscript", "report-layout", "evidence-report", "lab-pack", "catalog-entry",
    "simulation-definition", "simulation-snapshot", "replay", "deterministic-fixture",
  ].includes(String(value));
}

function category(value: unknown): value is EvidenceReportCategory {
  return ["state", "maneuver", "prediction", "execution", "constraint", "event", "chart"].includes(String(value));
}

function reliability(value: unknown): value is EvidenceReliability {
  return [
    "exact-discrete-state", "numerical-estimate", "analytical-estimate", "outside-reliable-conditions", "unavailable",
  ].includes(String(value));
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

function nullableIdentifier(value: unknown): value is string | null {
  return value === null || identifier(value);
}

function identifierArray(value: unknown, maximum: number, allowEmpty: boolean): value is string[] {
  return Array.isArray(value) && value.length <= maximum && (allowEmpty || value.length > 0) &&
    value.every(identifier) && unique(value);
}

function hash(value: unknown): value is string {
  return identifier(value);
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

function failure<T>(error: string): EvidenceReportValidationResult<T> {
  return { ok: false, error };
}
