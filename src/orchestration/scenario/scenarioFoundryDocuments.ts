import { validateMissionExecutionCheckpoint } from "../../missions/execution";
import { validateMissionOptimizationDefinition, validateMissionOptimizationResult } from "../../missions/optimization";
import { validateMissionUncertaintyDefinition, validateMissionUncertaintyResult } from "../../missions/uncertainty";
import { validateMissionPlanDocument } from "../../missions/model";
import { validateMissionArtifactDocument } from "../../missions/persistence/missionArtifactDocument";
import { validateLabScriptEditorDocument } from "../../labscript/editorModel";
import { validateLabBookDocument } from "../../labbooks/labBook";
import { validateEvidenceReportDocument } from "../../reports/reportDocument";
import { validateScenarioReportLayout } from "../../reports/scenarioReportLayout";
import { validateScenarioTemplate } from "../../scenarios/templates";
import { hashCanonical } from "../../simulation/replay";
import { validateLabPackManifest } from "../../labpacks/manifest";
import { validateScenarioExecutionSourceEnvelope } from "./scenarioExecution";

export const SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_FOUNDRY_RETAINED_DOCUMENTS = 256;
export const MAX_SCENARIO_FOUNDRY_RETAINED_DOCUMENT_BYTES = 16 * 1024 * 1024;

export type ScenarioFoundryRetainedDocumentKind =
  | "mission-plan"
  | "mission-artifact"
  | "execution"
  | "replay"
  | "checkpoint"
  | "branch"
  | "comparison"
  | "uncertainty-definition"
  | "uncertainty-result"
  | "optimization-definition"
  | "optimization-result"
  | "promotion"
  | "labscript-editor"
  | "labscript-run"
  | "linked-request"
  | "report-layout"
  | "evidence-report"
  | "authored-book"
  | "published-book"
  | "learner-progress"
  | "lab-pack"
  | "catalog-entry"
  | "immutable-catalog"
  | "scenario-template";

export interface ScenarioFoundryDocumentAuthority {
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly scenarioScientificDefinitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitContextHash: string;
}

export interface ScenarioFoundryRetainedDocument {
  readonly schemaVersion: typeof SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION;
  readonly repositoryId: string;
  readonly kind: ScenarioFoundryRetainedDocumentKind;
  readonly id: string;
  readonly revision: number;
  readonly generation: number;
  readonly contentHash: string;
  readonly mutability: "mutable" | "immutable";
  readonly builtIn: boolean;
  readonly availability: "active" | "recoverable" | "unavailable";
  readonly authority: ScenarioFoundryDocumentAuthority;
  readonly source: {
    readonly artifactId: string;
    readonly artifactHash: string;
    readonly label: string;
  };
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly payload: unknown;
}

export function createScenarioFoundryRetainedDocument(input: Omit<ScenarioFoundryRetainedDocument, "schemaVersion" | "contentHash">): ScenarioFoundryRetainedDocument {
  const payload = structuredClone(input.payload);
  validateKindPayload(input.kind, payload);
  return validateScenarioFoundryRetainedDocument({
    schemaVersion: SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION,
    ...input,
    payload,
    contentHash: hashCanonical({
      version: `scenario-foundry.retained-document.${input.kind}/1`,
      repositoryId: input.repositoryId,
      id: input.id,
      revision: input.revision,
      generation: input.generation,
      authority: input.authority,
      source: input.source,
      payload,
    }),
  });
}

export function validateScenarioFoundryRetainedDocument(value: unknown): ScenarioFoundryRetainedDocument {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "repositoryId", "kind", "id", "revision", "generation", "contentHash",
    "mutability", "builtIn", "availability", "authority", "source", "createdAt", "updatedAt", "payload",
  ])) throw new Error("Scenario Foundry retained document envelope has missing or unknown fields.");
  const invalidField = [
    ["schemaVersion", value.schemaVersion === SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION],
    ["repositoryId", identifier(value.repositoryId)],
    ["kind", KINDS.includes(value.kind as ScenarioFoundryRetainedDocumentKind)],
    ["id", identifier(value.id)],
    ["revision", safeInteger(value.revision)],
    ["generation", safeInteger(value.generation)],
    ["contentHash", hash(value.contentHash)],
    ["mutability", ["mutable", "immutable"].includes(String(value.mutability))],
    ["builtIn", typeof value.builtIn === "boolean"],
    ["availability", ["active", "recoverable", "unavailable"].includes(String(value.availability))],
    ["authority", validAuthority(value.authority)],
    ["source", validSource(value.source)],
    ["createdAt", isoDate(value.createdAt)],
    ["updatedAt", isoDate(value.updatedAt) && Date.parse(value.updatedAt as string) >= Date.parse(value.createdAt as string)],
  ].find((entry) => entry[1] !== true)?.[0];
  if (invalidField) throw new Error(`Scenario Foundry retained document envelope has invalid ${String(invalidField)}.`);
  if (containsUnsafeKey(value) || jsonDepth(value) > 64 || byteLength(JSON.stringify(value)) > MAX_SCENARIO_FOUNDRY_RETAINED_DOCUMENT_BYTES) {
    throw new Error("Scenario Foundry retained document exceeds its security or resource bounds.");
  }
  validateKindPayload(value.kind as ScenarioFoundryRetainedDocumentKind, value.payload);
  const document = value as unknown as ScenarioFoundryRetainedDocument;
  const expected = hashCanonical({
    version: `scenario-foundry.retained-document.${document.kind}/1`,
    repositoryId: document.repositoryId,
    id: document.id,
    revision: document.revision,
    generation: document.generation,
    authority: document.authority,
    source: document.source,
    payload: document.payload,
  });
  if (document.contentHash !== expected) throw new Error("Scenario Foundry retained document content hash is forged or stale.");
  return structuredClone(document);
}

function validateKindPayload(kind: ScenarioFoundryRetainedDocumentKind, value: unknown): void {
  switch (kind) {
    case "mission-plan": requireResult(validateMissionPlanDocument(value), kind); return;
    case "mission-artifact": requireResult(validateMissionArtifactDocument(value), kind); return;
    case "execution": validateScenarioExecutionSourceEnvelope(value as never); return;
    case "checkpoint": requireResult(validateMissionExecutionCheckpoint(value), kind); return;
    case "uncertainty-definition": requireResult(validateMissionUncertaintyDefinition(value), kind); return;
    case "uncertainty-result": requireResult(validateMissionUncertaintyResult(value), kind); return;
    case "optimization-definition": requireResult(validateMissionOptimizationDefinition(value), kind); return;
    case "optimization-result": requireResult(validateMissionOptimizationResult(value), kind); return;
    case "labscript-editor": requireResult(validateLabScriptEditorDocument(value), kind); return;
    case "report-layout": validateScenarioReportLayout(value as never); return;
    case "evidence-report": requireResult(validateEvidenceReportDocument(value), kind); return;
    case "scenario-template": requireResult(validateScenarioTemplate(value), kind); return;
    case "authored-book":
      requireResult(validateLabBookDocument(value), kind);
      if ((value as { origin?: unknown }).origin !== "authored") throw new Error("Retained authored book has the wrong origin.");
      return;
    case "published-book":
      if (!record(value) || !record(value.book)) throw new Error("Retained published book payload is invalid.");
      requireResult(validateLabBookDocument(value.book), kind);
      return;
    case "immutable-catalog":
      requireResult(validateLabBookDocument(value), kind);
      if ((value as { origin?: unknown }).origin !== "built-in") throw new Error("Retained immutable Catalog book has the wrong origin.");
      return;
    case "lab-pack": {
      if (!record(value) || !record(value.container)) throw new Error("Retained Lab Pack payload is invalid.");
      const manifest = validateLabPackManifest((value.container as Record<string, unknown>).manifest);
      if (!manifest.ok) throw new Error(manifest.error);
      return;
    }
    case "comparison":
      if (!record(value) || !record(value.comparison) || !record(value.controlSource) || !record(value.variantSource) ||
          !["same-scenario", "promotion-lineage"].includes(String(value.relationship))) {
        throw new Error("Retained comparison payload is invalid.");
      }
      validateScenarioExecutionSourceEnvelope(value.controlSource as never);
      validateScenarioExecutionSourceEnvelope(value.variantSource as never);
      return;
    case "replay": requireRecordFields(value, ["executionId", "resultHash", "replayHash", "definition", "snapshot"], kind); return;
    case "branch": requireRecordFields(value, ["branch", "authority"], kind); return;
    case "promotion": requireRecordFields(value, ["candidate", "promotedScenario", "promotionHash"], kind); return;
    case "labscript-run": requireRecordFields(value, ["evidence", "compiledHash", "linkedRequests"], kind); return;
    case "linked-request":
      requireRecordFields(value, ["kind", "id", "operation", "definition", "requestHash", "status"], kind);
      if (!record(value) || value.status !== "preparation-only" ||
          !["study", "report", "report-layout", "book", "package", "checkpoint", "comparison", "sweep"].includes(String(value.kind))) {
        throw new Error("Retained linked request payload is invalid or claims fabricated completion.");
      }
      return;
    case "learner-progress": requireRecordFields(value, ["id", "bookId", "bookHash", "revision", "stepStates"], kind); return;
    case "catalog-entry": requireRecordFields(value, ["id", "kind", "documentId", "contentHash"], kind); return;
  }
}

function requireResult(result: { readonly ok: boolean; readonly error?: string }, kind: string): void {
  if (!result.ok) throw new Error(`Retained ${kind} payload is invalid: ${result.error ?? "validation failed"}`);
}

function requireRecordFields(value: unknown, fields: readonly string[], kind: string): void {
  if (!record(value) || fields.some((field) => !Object.hasOwn(value, field))) {
    throw new Error(`Retained ${kind} payload is missing kind-specific authority.`);
  }
}

function validAuthority(value: unknown): value is ScenarioFoundryDocumentAuthority {
  return record(value) && exactKeys(value, [
    "scenarioId", "scenarioRevision", "scenarioGeneration", "scenarioContentHash",
    "scenarioScientificDefinitionHash", "missionPlanId", "missionDefinitionHash", "unitContextHash",
  ]) && identifier(value.scenarioId) && safeInteger(value.scenarioRevision) && safeInteger(value.scenarioGeneration) &&
    authorityHash(value.scenarioContentHash) && authorityHash(value.scenarioScientificDefinitionHash) && identifier(value.missionPlanId) &&
    authorityHash(value.missionDefinitionHash) && authorityHash(value.unitContextHash);
}

function validSource(value: unknown): boolean {
  return record(value) && exactKeys(value, ["artifactId", "artifactHash", "label"]) &&
    identifier(value.artifactId) && hash(value.artifactHash) && typeof value.label === "string" && value.label.length <= 240;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+/-]{0,239}$/u.test(value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function authorityHash(value: unknown): value is string {
  return typeof value === "string" && /(?:^|:)fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
}

function containsUnsafeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!record(value)) return false;
  return Object.entries(value).some(([key, child]) => ["__proto__", "constructor", "prototype"].includes(key) || containsUnsafeKey(child));
}

function jsonDepth(value: unknown, depth = 0): number {
  if (Array.isArray(value)) return value.reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth);
  if (!record(value)) return depth;
  return Object.values(value).reduce<number>((maximum, child) => Math.max(maximum, jsonDepth(child, depth + 1)), depth);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

const KINDS: readonly ScenarioFoundryRetainedDocumentKind[] = [
  "mission-plan", "mission-artifact", "execution", "replay", "checkpoint", "branch", "comparison",
  "uncertainty-definition", "uncertainty-result", "optimization-definition", "optimization-result",
  "promotion", "labscript-editor", "labscript-run", "report-layout", "evidence-report",
  "linked-request",
  "authored-book", "published-book", "learner-progress", "lab-pack", "catalog-entry", "immutable-catalog", "scenario-template",
];
