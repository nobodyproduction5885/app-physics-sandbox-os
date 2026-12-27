import {
  cloneExperimentDocument,
  type ExperimentDocument,
  type JsonValue
} from "../../experiments/model/experimentDocument";
import { migrateExperimentDocument } from "../../experiments/migrations/experimentMigrations";
import { validateExperimentDocument } from "../../experiments/serialization/experimentSerialization";
import { createLiveSimulationDefinition } from "../../simulation/liveAdapter";
import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  cloneUnitContext,
  unitSystemsEquivalent,
  validateUnitContext,
  type UnitContext
} from "../../units";

export const COMPARISON_DOCUMENT_SCHEMA_VERSION = 2 as const;
export const MAX_COMPARISON_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_COMPARISON_DECLARATIONS = 512;

export interface ComparisonArm {
  role: "control" | "variant";
  sourceExperimentId: string;
  experiment: ExperimentDocument;
}

export interface ComparisonVariableChange {
  path: string;
  label: string;
  controlValue: JsonValue;
  variantValue: JsonValue;
}

export interface ComparisonSynchronizationSettings {
  synchronizedPlayback: boolean;
  synchronizedCamera: boolean;
  playbackSpeed: number;
}

export interface ComparisonDocument {
  schemaVersion: typeof COMPARISON_DOCUMENT_SCHEMA_VERSION;
  unitContext: UnitContext;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  control: ComparisonArm;
  variant: ComparisonArm;
  /** Only differences the user or a mounted action explicitly declared. */
  changedVariables: ComparisonVariableChange[];
  synchronization: ComparisonSynchronizationSettings;
}

export type ComparisonDifference = ComparisonVariableChange;

export interface CreateComparisonOptions {
  id?: string;
  title?: string;
  now?: string;
}

let comparisonSequence = 0;

/** Creates independent control and variant copies; no body or notebook object is shared. */
export function createComparisonDocument(
  source: ExperimentDocument,
  options: CreateComparisonOptions = {}
): ComparisonDocument {
  const now = options.now ?? new Date().toISOString();
  const sourceExperimentId = source.id;
  const comparisonId = options.id ?? createComparisonId(now);
  const controlExperiment = cloneExperimentDocument(source);
  const variantExperiment = cloneExperimentDocument(source);
  controlExperiment.id = `${comparisonId}:control`;
  variantExperiment.id = `${comparisonId}:variant`;
  return {
    schemaVersion: COMPARISON_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(source.unitContext),
    id: comparisonId,
    title: options.title ?? `${source.title} comparison`,
    createdAt: now,
    updatedAt: now,
    control: {
      role: "control",
      sourceExperimentId,
      experiment: controlExperiment
    },
    variant: {
      role: "variant",
      sourceExperimentId,
      experiment: variantExperiment
    },
    changedVariables: [],
    synchronization: {
      synchronizedPlayback: true,
      synchronizedCamera: false,
      playbackSpeed: 1
    }
  };
}

export function cloneComparisonDocument(document: ComparisonDocument): ComparisonDocument {
  return {
    ...document,
    unitContext: cloneUnitContext(document.unitContext),
    control: {
      ...document.control,
      experiment: cloneExperimentDocument(document.control.experiment)
    },
    variant: {
      ...document.variant,
      experiment: cloneExperimentDocument(document.variant.experiment)
    },
    changedVariables: document.changedVariables.map((change) => ({
      ...change,
      controlValue: cloneJsonValue(change.controlValue),
      variantValue: cloneJsonValue(change.variantValue)
    })),
    synchronization: { ...document.synchronization }
  };
}

export type ComparisonDocumentValidationResult =
  | { ok: true; value: ComparisonDocument }
  | { ok: false; error: string };

export function validateComparisonDocument(value: unknown): ComparisonDocumentValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, [
    "schemaVersion", "unitContext", "id", "title", "createdAt", "updatedAt",
    "control", "variant", "changedVariables", "synchronization"
  ])) return failure("Comparison document contains missing or unknown keys.");
  if (value.schemaVersion !== COMPARISON_DOCUMENT_SCHEMA_VERSION ||
    !boundedText(value.id, 240) || !boundedText(value.title, 240) ||
    !isoDate(value.createdAt) || !isoDate(value.updatedAt) || value.updatedAt < value.createdAt) {
    return failure("Comparison identity, schema version, or timestamps are invalid.");
  }
  const unitContext = validateUnitContext(value.unitContext);
  if (!unitContext.ok) return failure(`Comparison unit context is invalid: ${unitContext.error}`);
  const control = validateArm(value.control, "control");
  if (!control.ok) return control;
  const variant = validateArm(value.variant, "variant");
  if (!variant.ok) return variant;
  if (control.value.experiment.id === variant.value.experiment.id) {
    return failure("Control and Variant experiment IDs must be independent.");
  }
  for (const arm of [control.value, variant.value]) {
    if (!unitSystemsEquivalent(unitContext.value.system, arm.experiment.unitContext.system)) {
      return failure(`Comparison ${arm.role} unit system disagrees with the comparison context.`);
    }
  }
  if (!Array.isArray(value.changedVariables) || value.changedVariables.length > MAX_COMPARISON_DECLARATIONS) {
    return failure("Comparison declarations exceed their bounded collection.");
  }
  const changedVariables: ComparisonVariableChange[] = [];
  const paths = new Set<string>();
  for (const candidate of value.changedVariables) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["path", "label", "controlValue", "variantValue"]) ||
      !boundedText(candidate.path, 512) || !boundedText(candidate.label, 240) ||
      !isBoundedJson(candidate.controlValue) || !isBoundedJson(candidate.variantValue) || paths.has(candidate.path)) {
      return failure("Comparison declarations contain malformed or duplicate paths.");
    }
    paths.add(candidate.path);
    changedVariables.push({
      path: candidate.path,
      label: candidate.label,
      controlValue: cloneJsonValue(candidate.controlValue),
      variantValue: cloneJsonValue(candidate.variantValue)
    });
  }
  if (!isRecord(value.synchronization) || !hasExactKeys(value.synchronization, [
    "synchronizedPlayback", "synchronizedCamera", "playbackSpeed"
  ]) || typeof value.synchronization.synchronizedPlayback !== "boolean" ||
    typeof value.synchronization.synchronizedCamera !== "boolean" ||
    !Number.isFinite(value.synchronization.playbackSpeed) ||
    Number(value.synchronization.playbackSpeed) <= 0 || Number(value.synchronization.playbackSpeed) > 64) {
    return failure("Comparison synchronization settings are invalid.");
  }
  const normalized: ComparisonDocument = {
    schemaVersion: COMPARISON_DOCUMENT_SCHEMA_VERSION,
    unitContext: unitContext.value,
    id: value.id,
    title: value.title,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    control: control.value,
    variant: variant.value,
    changedVariables,
    synchronization: {
      synchronizedPlayback: value.synchronization.synchronizedPlayback,
      synchronizedCamera: value.synchronization.synchronizedCamera,
      playbackSpeed: Number(value.synchronization.playbackSpeed)
    }
  };
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_COMPARISON_DOCUMENT_BYTES) {
    return failure("Comparison document exceeds its serialized size bound.");
  }
  return { ok: true, value: normalized };
}

export function migrateComparisonDocument(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== 1) return value;
  const control = migrateArm(value.control);
  const variant = migrateArm(value.variant);
  return {
    ...value,
    schemaVersion: COMPARISON_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT),
    control,
    variant
  };
}

export function parseComparisonDocumentText(text: string): ComparisonDocumentValidationResult {
  if (new TextEncoder().encode(text).byteLength > MAX_COMPARISON_DOCUMENT_BYTES) {
    return failure("Comparison import exceeds its serialized size bound.");
  }
  try {
    return validateComparisonDocument(migrateComparisonDocument(JSON.parse(text)));
  } catch {
    return failure("Comparison import is not valid JSON.");
  }
}

export function serializeComparisonDocument(document: ComparisonDocument): string {
  const validation = validateComparisonDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return JSON.stringify(validation.value);
}

/**
 * Replaces the Variant while preserving only declarations that still describe
 * a real current difference. It never promotes every detected difference into
 * a declaration; undeclared differences remain visible through
 * `getUncontrolledDifferences`.
 */
export function replaceComparisonVariant(
  document: ComparisonDocument,
  experiment: ExperimentDocument,
  updatedAt = new Date().toISOString()
): ComparisonDocument {
  if (!unitSystemsEquivalent(document.unitContext.system, experiment.unitContext.system)) {
    throw new Error("Comparison Variant uses an incompatible unit system.");
  }
  const next = cloneComparisonDocument(document);
  next.variant.experiment = cloneExperimentDocument(experiment);
  next.updatedAt = updatedAt;

  const actualByPath = new Map(
    findExperimentDifferences(next.control.experiment, next.variant.experiment)
      .map((difference) => [difference.path, difference] as const)
  );
  next.changedVariables = next.changedVariables.flatMap((declared) => {
    const actual = actualByPath.get(declared.path);
    return actual
      ? [{ ...actual, label: declared.label }]
      : [];
  });
  return next;
}

export function findExperimentDifferences(
  control: ExperimentDocument,
  variant: ExperimentDocument
): ComparisonDifference[] {
  const differences: ComparisonDifference[] = [];
  compareJsonValue(
    toComparableSimulation(control),
    toComparableSimulation(variant),
    "simulation",
    differences
  );
  compareJsonValue(
    toComparableInitialState(control),
    toComparableInitialState(variant),
    "initialUniverse",
    differences
  );
  return differences;
}

function toComparableSimulation(document: ExperimentDocument): JsonValue {
  const universe = document.initialUniverse;
  const definition = createLiveSimulationDefinition(
    universe.bodies,
    universe.params,
    "comparison-declaration-semantics"
  );
  return {
    integrator: definition.integrator.id,
    timestep: definition.runtime.timestep,
    accuracyMode: definition.runtime.accuracyMode,
    substeps: definition.runtime.substeps,
    collisionPolicy: cloneJsonValue(definition.collisionPolicy as JsonValue)
  };
}

export function getUncontrolledDifferences(
  document: ComparisonDocument
): ComparisonDifference[] {
  const declaredPaths = new Set(document.changedVariables.map((change) => change.path));
  return findExperimentDifferences(
    document.control.experiment,
    document.variant.experiment
  ).filter((difference) => !declaredPaths.has(difference.path));
}

export function setDeclaredComparisonChanges(
  document: ComparisonDocument,
  changes: readonly ComparisonVariableChange[],
  updatedAt = new Date().toISOString()
): ComparisonDocument {
  const actualByPath = new Map(
    findExperimentDifferences(document.control.experiment, document.variant.experiment)
      .map((difference) => [difference.path, difference] as const)
  );
  const next = cloneComparisonDocument(document);
  next.changedVariables = changes.flatMap((change) => {
    const actual = actualByPath.get(change.path);
    return actual
      ? [{ ...actual, label: change.label }]
      : [];
  });
  next.updatedAt = updatedAt;
  return next;
}

/** Stable semantic path for an initial body field, independent of body order. */
export function comparisonBodyPath(bodyId: string, fieldPath: string): string {
  const bodyPath = appendObjectPath("initialUniverse.bodies", bodyId);
  return fieldPath.length > 0 ? `${bodyPath}.${fieldPath}` : bodyPath;
}

function toComparableInitialState(document: ExperimentDocument): JsonValue {
  const universe = document.initialUniverse;
  return {
    params: {
      G: universe.params.G,
      gravityExponent: universe.params.gravityExponent,
      softening: universe.params.softening,
      airDensity: universe.params.airDensity ?? null
    },
    bodies: Object.fromEntries(
      [...universe.bodies]
        .sort((left, right) => left.id.localeCompare(right.id))
        .map((body) => [
          body.id,
          {
            position: { x: body.position.x, y: body.position.y },
            velocity: { x: body.velocity.x, y: body.velocity.y },
            mass: body.mass,
            radius: body.radius,
            dragCoefficient: body.dragCoefficient ?? null,
            fixed: body.fixed ?? false,
            absorber: body.absorber ?? false,
            density: body.density ?? null,
            restitution: body.restitution ?? null,
            thrust: body.thrust
              ? { x: body.thrust.x, y: body.thrust.y }
              : null
          }
        ])
    )
  };
}

function compareJsonValue(
  control: JsonValue,
  variant: JsonValue,
  path: string,
  differences: ComparisonDifference[]
): void {
  if (Array.isArray(control) && Array.isArray(variant)) {
    const length = Math.max(control.length, variant.length);
    for (let index = 0; index < length; index += 1) {
      compareJsonValue(
        control[index] ?? null,
        variant[index] ?? null,
        `${path}[${index}]`,
        differences
      );
    }
    return;
  }
  if (isJsonObject(control) && isJsonObject(variant)) {
    const keys = [...new Set([...Object.keys(control), ...Object.keys(variant)])].sort();
    for (const key of keys) {
      compareJsonValue(
        control[key] ?? null,
        variant[key] ?? null,
        appendObjectPath(path, key),
        differences
      );
    }
    return;
  }
  if (control !== variant) {
    differences.push({
      path,
      label: readablePath(path),
      controlValue: cloneJsonValue(control),
      variantValue: cloneJsonValue(variant)
    });
  }
}

function appendObjectPath(path: string, key: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key)
    ? `${path}.${key}`
    : `${path}[${JSON.stringify(key)}]`;
}

function isJsonObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function cloneJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (isJsonObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cloneJsonValue(entry)]));
  }
  return value;
}

function readablePath(path: string): string {
  return path
    .replace(/\["([^"\\]*(?:\\.[^"\\]*)*)"\]/g, " $1 ")
    .replace(/([A-Z])/g, " $1")
    .replace(/[.[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function validateArm(value: unknown, role: ComparisonArm["role"]): ComparisonDocumentValidationResult & { value?: ComparisonArm } {
  if (!isRecord(value) || !hasExactKeys(value, ["role", "sourceExperimentId", "experiment"]) ||
    value.role !== role || !boundedText(value.sourceExperimentId, 240)) {
    return failure(`Comparison ${role} arm is malformed.`);
  }
  const experiment = validateExperimentDocument(value.experiment);
  if (!experiment.ok) return failure(`Comparison ${role} experiment is invalid: ${experiment.error}`);
  return {
    ok: true,
    value: {
      role,
      sourceExperimentId: value.sourceExperimentId,
      experiment: experiment.value
    }
  } as ComparisonDocumentValidationResult & { value: ComparisonArm };
}

function migrateArm(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const migration = migrateExperimentDocument(value.experiment);
  return migration.ok ? { ...value, experiment: migration.value } : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= maximum;
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function isBoundedJson(value: unknown, depth = 0, budget = { remaining: 4_096 }): value is JsonValue {
  if (budget.remaining <= 0 || depth > 32) return false;
  budget.remaining -= 1;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 1_024 && value.every((entry) => isBoundedJson(entry, depth + 1, budget));
  if (!isRecord(value) || Object.keys(value).some((key) => key === "__proto__" || key === "prototype" || key === "constructor")) return false;
  return Object.entries(value).every(([key, entry]) => key.length <= 240 && isBoundedJson(entry, depth + 1, budget));
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}

function createComparisonId(now: string): string {
  comparisonSequence += 1;
  const timestamp = Number.isFinite(Date.parse(now)) ? Date.parse(now).toString(36) : "undated";
  return `comparison-${timestamp}-${comparisonSequence}`;
}
