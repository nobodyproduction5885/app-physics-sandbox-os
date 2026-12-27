import {
  cloneMissionPlanDocument,
  validateMissionPlanDocument,
  type MissionPlanDocument,
} from "../../missions/model";
import { hashCanonical } from "../../simulation/replay";

export const SCENARIO_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const SCENARIO_MODEL_VERSION = "scenario-foundry.planar/1" as const;
export const SCENARIO_CONTENT_HASH_VERSION = "scenario-foundry.content/1" as const;
export const SCENARIO_SCIENTIFIC_HASH_VERSION = "scenario-foundry.scientific-definition/1" as const;
export const MAX_SCENARIO_DOCUMENT_BYTES = 4_000_000;
export const MAX_SCENARIO_JSON_DEPTH = 48;
export const MAX_SCENARIO_TAGS = 32;
export const MAX_SCENARIO_ASSUMPTIONS = 64;
export const MAX_SCENARIO_LIMITATIONS = 64;
export const MAX_SCENARIO_REFERENCES = 128;

export type ScenarioReferenceKind =
  | "scenario"
  | "mission"
  | "maneuver-plan"
  | "template"
  | "helper"
  | "reference-catalog"
  | "report-layout"
  | "lab-book"
  | "lab-pack";

export type ScenarioMutability = "mutable" | "immutable-content-addressed";
export type ScenarioAvailability = "active" | "recoverable" | "unavailable";

export interface ScenarioDocumentReference {
  readonly kind: ScenarioReferenceKind;
  readonly repositoryId: string;
  readonly documentId: string;
  readonly version: number;
  readonly contentHash: string;
  readonly mutability: ScenarioMutability;
  readonly availability: ScenarioAvailability;
}

export interface ScenarioSource {
  readonly kind: "user-authored" | "built-in" | "imported" | "migrated";
  readonly label: string;
  readonly uri: string | null;
  readonly contentHash: string | null;
}

export interface ScenarioCloneProvenance {
  readonly sourceScenarioId: string;
  readonly sourceRevision: number;
  readonly sourceContentHash: string;
}

export type ScenarioHelperRegime =
  | "circularization"
  | "raising-transfer"
  | "lowering-transfer"
  | "escape-capture"
  | "bounded-rendezvous-intercept"
  | "manual";

export interface ScenarioModelIdentity {
  readonly family: "planar-n-body";
  readonly version: typeof SCENARIO_MODEL_VERSION;
  readonly helperRegime: ScenarioHelperRegime;
}

export type ScenarioDownstreamFamily =
  | "execution"
  | "replay"
  | "checkpoint"
  | "branch"
  | "comparison"
  | "study"
  | "promotion"
  | "report"
  | "book"
  | "package"
  | "in-memory-authority";

export const ALL_SCENARIO_DOWNSTREAM_FAMILIES: readonly ScenarioDownstreamFamily[] = [
  "execution", "replay", "checkpoint", "branch", "comparison", "study", "promotion",
  "report", "book", "package", "in-memory-authority",
];

export interface ScenarioDownstreamAuthority {
  readonly authorityGeneration: number;
  readonly invalidatedFamilies: readonly ScenarioDownstreamFamily[];
}

export interface ScenarioDocument {
  readonly schemaVersion: typeof SCENARIO_DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly source: ScenarioSource;
  readonly cloneProvenance: ScenarioCloneProvenance | null;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly availability: ScenarioAvailability;
  readonly mutability: ScenarioMutability;
  readonly revision: number;
  readonly generation: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly model: ScenarioModelIdentity;
  readonly missionPlan: MissionPlanDocument;
  readonly templateRefs: readonly ScenarioDocumentReference[];
  readonly helperRefs: readonly ScenarioDocumentReference[];
  readonly linkedDocuments: readonly ScenarioDocumentReference[];
  readonly downstream: ScenarioDownstreamAuthority;
  readonly scientificDefinitionHash: string;
  readonly contentHash: string;
}

export type ScenarioValidationResult =
  | { readonly ok: true; readonly value: ScenarioDocument }
  | { readonly ok: false; readonly error: string };

export interface CreateScenarioDocumentInput {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tags?: readonly string[];
  readonly source: ScenarioSource;
  readonly cloneProvenance?: ScenarioCloneProvenance | null;
  readonly assumptions?: readonly string[];
  readonly limitations?: readonly string[];
  readonly availability?: ScenarioAvailability;
  readonly mutability?: ScenarioMutability;
  readonly createdAt: string;
  readonly model: ScenarioModelIdentity;
  readonly missionPlan: MissionPlanDocument;
  readonly templateRefs?: readonly ScenarioDocumentReference[];
  readonly helperRefs?: readonly ScenarioDocumentReference[];
  readonly linkedDocuments?: readonly ScenarioDocumentReference[];
}

export function createScenarioDocument(input: CreateScenarioDocumentInput): ScenarioDocument {
  const base = {
    schemaVersion: SCENARIO_DOCUMENT_SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    summary: input.summary,
    tags: [...(input.tags ?? [])],
    source: { ...input.source },
    cloneProvenance: input.cloneProvenance ? { ...input.cloneProvenance } : null,
    assumptions: [...(input.assumptions ?? [])],
    limitations: [...(input.limitations ?? [])],
    availability: input.availability ?? "active",
    mutability: input.mutability ?? "mutable",
    revision: 0,
    generation: 0,
    createdAt: input.createdAt,
    updatedAt: input.createdAt,
    model: { ...input.model },
    missionPlan: cloneMissionPlanDocument(input.missionPlan),
    templateRefs: (input.templateRefs ?? []).map(cloneReference),
    helperRefs: (input.helperRefs ?? []).map(cloneReference),
    linkedDocuments: (input.linkedDocuments ?? []).map(cloneReference),
    downstream: { authorityGeneration: 0, invalidatedFamilies: [] },
    scientificDefinitionHash: "",
    contentHash: "",
  } satisfies ScenarioDocument;
  return sealScenarioDocument(base);
}

export function validateScenarioDocument(value: unknown): ScenarioValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "summary", "tags", "source", "cloneProvenance",
    "assumptions", "limitations", "availability", "mutability", "revision", "generation",
    "createdAt", "updatedAt", "model", "missionPlan", "templateRefs", "helperRefs",
    "linkedDocuments", "downstream", "scientificDefinitionHash", "contentHash",
  ])) return failure("Scenario contains missing or unknown top-level fields.");
  if (value.schemaVersion !== SCENARIO_DOCUMENT_SCHEMA_VERSION || !identifier(value.id) ||
      !text(value.title, 240) || !boundedText(value.summary, 4_096) ||
      !safeInteger(value.revision) || !safeInteger(value.generation) ||
      !isoDate(value.createdAt) || !isoDate(value.updatedAt) || value.updatedAt < value.createdAt ||
      !["active", "recoverable", "unavailable"].includes(String(value.availability)) ||
      !["mutable", "immutable-content-addressed"].includes(String(value.mutability))) {
    return failure("Scenario identity, lifecycle, revision, or timestamps are invalid.");
  }
  const tags = stringArray(value.tags, MAX_SCENARIO_TAGS, 80, true, "tags");
  if (!tags.ok) return tags;
  const assumptions = stringArray(value.assumptions, MAX_SCENARIO_ASSUMPTIONS, 2_048, false, "assumptions");
  if (!assumptions.ok) return assumptions;
  const limitations = stringArray(value.limitations, MAX_SCENARIO_LIMITATIONS, 2_048, false, "limitations");
  if (!limitations.ok) return limitations;
  const source = parseSource(value.source);
  if (!source.ok) return source;
  const provenance = parseCloneProvenance(value.cloneProvenance);
  if (!provenance.ok) return provenance;
  const model = parseModel(value.model);
  if (!model.ok) return model;
  const mission = validateMissionPlanDocument(value.missionPlan);
  if (!mission.ok) return failure(`Scenario mission authority is invalid: ${mission.error}`);
  if (mission.value.artifactRefs.execution.length > 0 || mission.value.artifactRefs.uncertainty.length > 0 ||
      mission.value.artifactRefs.optimization.length > 0) {
    return failure("Scenario mission authority cannot embed downstream execution or study artifacts.");
  }
  const templates = parseReferences(value.templateRefs, "templateRefs", new Set(["template"]));
  if (!templates.ok) return templates;
  const helpers = parseReferences(value.helperRefs, "helperRefs", new Set(["helper"]));
  if (!helpers.ok) return helpers;
  const linked = parseReferences(value.linkedDocuments, "linkedDocuments");
  if (!linked.ok) return linked;
  const allReferenceKeys = [...templates.value, ...helpers.value, ...linked.value]
    .map((entry) => `${entry.kind}\u0000${entry.repositoryId}\u0000${entry.documentId}`);
  if (new Set(allReferenceKeys).size !== allReferenceKeys.length) {
    return failure("Scenario exact document references must be unique across reference families.");
  }
  const downstream = parseDownstream(value.downstream, value.generation as number);
  if (!downstream.ok) return downstream;
  if (!hash(value.scientificDefinitionHash) || !hash(value.contentHash)) {
    return failure("Scenario scientific or content hash is malformed.");
  }
  const document: ScenarioDocument = {
    schemaVersion: SCENARIO_DOCUMENT_SCHEMA_VERSION,
    id: value.id,
    title: value.title,
    summary: value.summary,
    tags: tags.value,
    source: source.value,
    cloneProvenance: provenance.value,
    assumptions: assumptions.value,
    limitations: limitations.value,
    availability: value.availability as ScenarioAvailability,
    mutability: value.mutability as ScenarioMutability,
    revision: value.revision as number,
    generation: value.generation as number,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    model: model.value,
    missionPlan: mission.value,
    templateRefs: templates.value,
    helperRefs: helpers.value,
    linkedDocuments: linked.value,
    downstream: downstream.value,
    scientificDefinitionHash: value.scientificDefinitionHash,
    contentHash: value.contentHash,
  };
  if (document.scientificDefinitionHash !== scientificHashFromValidated(document)) {
    return failure("Scenario scientificDefinitionHash does not match its physical authority.");
  }
  if (document.contentHash !== contentHashFromValidated(document)) {
    return failure("Scenario contentHash does not match its canonical document content.");
  }
  return { ok: true, value: deepClone(document) };
}

export function hashScenarioScientificDefinition(document: ScenarioDocument): string {
  const validation = validateScenarioDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value.scientificDefinitionHash;
}

export function hashScenarioContent(document: ScenarioDocument): string {
  const validation = validateScenarioDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value.contentHash;
}

export function cloneScenarioDocument(document: ScenarioDocument): ScenarioDocument {
  const validation = validateScenarioDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return deepClone(validation.value);
}

export function serializeScenarioDocument(document: ScenarioDocument): string {
  const validated = cloneScenarioDocument(document);
  const serialized = JSON.stringify(validated);
  if (byteLength(serialized) > MAX_SCENARIO_DOCUMENT_BYTES) {
    throw new Error("Scenario exceeds its serialized byte bound.");
  }
  return serialized;
}

export function parseScenarioDocumentText(serialized: string): ScenarioValidationResult {
  if (byteLength(serialized) > MAX_SCENARIO_DOCUMENT_BYTES) return failure("Scenario import exceeds its byte bound.");
  let value: unknown;
  try {
    value = JSON.parse(serialized) as unknown;
  } catch {
    return failure("Scenario import is not valid JSON.");
  }
  if (containsUnsafeKey(value)) return failure("Scenario import contains an unsafe object key.");
  if (jsonDepth(value) > MAX_SCENARIO_JSON_DEPTH) return failure("Scenario import exceeds its nesting-depth bound.");
  return validateScenarioDocument(value);
}

export function reviseScenarioDocument(
  current: ScenarioDocument,
  candidate: Omit<ScenarioDocument, "revision" | "generation" | "updatedAt" | "downstream" | "scientificDefinitionHash" | "contentHash">,
  expectedRevision: number,
  expectedGeneration: number,
  updatedAt: string,
  physicalChange: boolean,
): ScenarioDocument {
  const validated = cloneScenarioDocument(current);
  if (validated.mutability !== "mutable") throw new Error("Immutable scenarios must be cloned before editing.");
  if (validated.revision !== expectedRevision || validated.generation !== expectedGeneration) {
    throw new Error(
      `Scenario authority conflict: expected revision/generation ${expectedRevision}/${expectedGeneration}, ` +
      `found ${validated.revision}/${validated.generation}.`,
    );
  }
  const generation = validated.generation + (physicalChange ? 1 : 0);
  return sealScenarioDocument({
    ...candidate,
    revision: validated.revision + 1,
    generation,
    updatedAt,
    downstream: physicalChange
      ? { authorityGeneration: generation, invalidatedFamilies: [...ALL_SCENARIO_DOWNSTREAM_FAMILIES] }
      : deepClone(validated.downstream),
    scientificDefinitionHash: "",
    contentHash: "",
  });
}

export function cloneScenarioAsMutable(
  source: ScenarioDocument,
  id: string,
  title: string,
  createdAt: string,
): ScenarioDocument {
  const validated = cloneScenarioDocument(source);
  return createScenarioDocument({
    id,
    title,
    summary: validated.summary,
    tags: validated.tags,
    source: { kind: "user-authored", label: `Clone of ${validated.title}`, uri: null, contentHash: validated.contentHash },
    cloneProvenance: {
      sourceScenarioId: validated.id,
      sourceRevision: validated.revision,
      sourceContentHash: validated.contentHash,
    },
    assumptions: validated.assumptions,
    limitations: validated.limitations,
    availability: "active",
    mutability: "mutable",
    createdAt,
    model: validated.model,
    missionPlan: validated.missionPlan,
    templateRefs: validated.templateRefs,
    helperRefs: validated.helperRefs,
    linkedDocuments: validated.linkedDocuments,
  });
}

function sealScenarioDocument(candidate: ScenarioDocument): ScenarioDocument {
  const scientificDefinitionHash = scientificHashFromValidated(candidate);
  const withScience = { ...candidate, scientificDefinitionHash };
  const sealed = { ...withScience, contentHash: contentHashFromValidated(withScience) };
  const validation = validateScenarioDocument(sealed);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function scientificHashFromValidated(document: ScenarioDocument): string {
  const plan = document.missionPlan;
  return hashCanonical({
    version: SCENARIO_SCIENTIFIC_HASH_VERSION,
    model: document.model,
    unitContext: plan.unitContext,
    unitContextHash: plan.unitContextHash,
    reference: plan.reference,
    baseline: plan.baseline,
    engines: plan.engines,
    spacecraft: plan.spacecraft,
    maneuvers: plan.maneuvers,
    objectives: plan.objectives,
    constraints: plan.constraints,
    templateRefs: document.templateRefs,
    helperRefs: document.helperRefs,
  });
}

function contentHashFromValidated(document: ScenarioDocument): string {
  const content = { ...document } as unknown as Record<string, unknown>;
  delete content.contentHash;
  return hashCanonical({ version: SCENARIO_CONTENT_HASH_VERSION, document: content });
}

function parseSource(value: unknown): { ok: true; value: ScenarioSource } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["kind", "label", "uri", "contentHash"]) ||
      !["user-authored", "built-in", "imported", "migrated"].includes(String(value.kind)) ||
      !text(value.label, 512) || !nullableText(value.uri, 2_048) || !nullableHash(value.contentHash)) {
    return failure("Scenario source metadata is invalid.");
  }
  return { ok: true, value: value as unknown as ScenarioSource };
}

function parseCloneProvenance(value: unknown):
  | { ok: true; value: ScenarioCloneProvenance | null }
  | { ok: false; error: string } {
  if (value === null) return { ok: true, value: null };
  if (!record(value) || !exactKeys(value, ["sourceScenarioId", "sourceRevision", "sourceContentHash"]) ||
      !identifier(value.sourceScenarioId) || !safeInteger(value.sourceRevision) || !hash(value.sourceContentHash)) {
    return failure("Scenario clone provenance is invalid.");
  }
  return { ok: true, value: value as unknown as ScenarioCloneProvenance };
}

function parseModel(value: unknown): { ok: true; value: ScenarioModelIdentity } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["family", "version", "helperRegime"]) ||
      value.family !== "planar-n-body" || value.version !== SCENARIO_MODEL_VERSION ||
      !["circularization", "raising-transfer", "lowering-transfer", "escape-capture",
        "bounded-rendezvous-intercept", "manual"].includes(String(value.helperRegime))) {
    return failure("Scenario model identity or helper regime is unsupported.");
  }
  return { ok: true, value: value as unknown as ScenarioModelIdentity };
}

function parseReferences(value: unknown, label: string, kinds?: ReadonlySet<ScenarioReferenceKind>):
  | { ok: true; value: ScenarioDocumentReference[] }
  | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_SCENARIO_REFERENCES) return failure(`Scenario ${label} exceeds its bound.`);
  const parsed: ScenarioDocumentReference[] = [];
  for (const candidate of value) {
    if (!record(candidate) || !exactKeys(candidate, [
      "kind", "repositoryId", "documentId", "version", "contentHash", "mutability", "availability",
    ]) || !["scenario", "mission", "maneuver-plan", "template", "helper", "reference-catalog",
      "report-layout", "lab-book", "lab-pack"].includes(String(candidate.kind)) ||
      !identifier(candidate.repositoryId) || !identifier(candidate.documentId) || !safeInteger(candidate.version) ||
      !hash(candidate.contentHash) || !["mutable", "immutable-content-addressed"].includes(String(candidate.mutability)) ||
      !["active", "recoverable", "unavailable"].includes(String(candidate.availability)) ||
      (kinds && !kinds.has(candidate.kind as ScenarioReferenceKind))) {
      return failure(`Scenario ${label} contains an invalid or wrong-kind exact document reference.`);
    }
    parsed.push({ ...(candidate as unknown as ScenarioDocumentReference) });
  }
  return { ok: true, value: parsed };
}

function parseDownstream(value: unknown, generation: number):
  | { ok: true; value: ScenarioDownstreamAuthority }
  | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["authorityGeneration", "invalidatedFamilies"]) ||
      !safeInteger(value.authorityGeneration) || value.authorityGeneration !== generation ||
      !Array.isArray(value.invalidatedFamilies) ||
      !value.invalidatedFamilies.every((entry) => ALL_SCENARIO_DOWNSTREAM_FAMILIES.includes(entry as ScenarioDownstreamFamily)) ||
      new Set(value.invalidatedFamilies).size !== value.invalidatedFamilies.length) {
    return failure("Scenario downstream invalidation authority is invalid.");
  }
  return {
    ok: true,
    value: {
      authorityGeneration: value.authorityGeneration,
      invalidatedFamilies: [...value.invalidatedFamilies] as ScenarioDownstreamFamily[],
    },
  };
}

function stringArray(value: unknown, maximum: number, maxText: number, identifiersOnly: boolean, label: string):
  | { ok: true; value: string[] }
  | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > maximum ||
      !value.every((entry) => identifiersOnly ? identifier(entry) : text(entry, maxText)) ||
      new Set(value).size !== value.length) return failure(`Scenario ${label} is malformed or exceeds its bound.`);
  return { ok: true, value: [...value] as string[] };
}

function cloneReference(value: ScenarioDocumentReference): ScenarioDocumentReference {
  return { ...value };
}

function containsUnsafeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!record(value)) return false;
  return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key) || containsUnsafeKey(value[key]));
}

function jsonDepth(value: unknown, depth = 0): number {
  if (Array.isArray(value)) return Math.max(depth, ...value.map((entry) => jsonDepth(entry, depth + 1)));
  if (record(value)) return Math.max(depth, ...Object.values(value).map((entry) => jsonDepth(entry, depth + 1)));
  return depth;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((entry, index) => entry === sorted[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/u.test(value);
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}

function text(value: unknown, maximum: number): value is string {
  return boundedText(value, maximum) && value.trim().length > 0;
}

function nullableText(value: unknown, maximum: number): value is string | null {
  return value === null || boundedText(value, maximum);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function nullableHash(value: unknown): value is string | null {
  return value === null || hash(value);
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value) && Number.isFinite(Date.parse(value));
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
