import { cloneJson } from "../../labpacks/canonicalize";
import { hashCanonical } from "../../simulation/replay";
import {
  createScenarioTemplate,
  validateScenarioTemplate,
  type ScenarioTemplateAvailabilityPredicate,
  type ScenarioTemplateCapability,
  type ScenarioTemplateDocument,
  type ScenarioTemplateParameter,
  type ScenarioTemplateRule,
} from "./scenarioTemplates";
import type { ScenarioDocumentReference } from "../model";

export const SCENARIO_TEMPLATE_DRAFT_SCHEMA_VERSION = 1 as const;

export interface ScenarioTemplateDraft {
  readonly schemaVersion: typeof SCENARIO_TEMPLATE_DRAFT_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly sourceTemplateId: string;
  readonly sourceTemplateHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly title: string;
  readonly summary: string;
  readonly source: string;
  readonly compatibility: readonly string[];
  readonly parameters: readonly ScenarioTemplateParameter[];
  readonly requiredCapabilities: readonly ScenarioTemplateCapability[];
  readonly dependencies: readonly ScenarioDocumentReference[];
  readonly rules: readonly ScenarioTemplateRule[];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly availability: ScenarioTemplateAvailabilityPredicate;
  readonly mutability: "mutable";
  readonly draftHash: string;
}

export type ScenarioTemplateDraftUpdate = Pick<
  ScenarioTemplateDraft,
  "title" | "summary" | "source" | "compatibility" | "parameters" | "requiredCapabilities" |
  "dependencies" | "rules" | "assumptions" | "limitations" | "availability"
>;

export function cloneScenarioTemplateAsDraft(
  sourceValue: ScenarioTemplateDocument,
  input: { readonly id: string; readonly title: string; readonly timestamp: string },
): ScenarioTemplateDraft {
  const source = validateScenarioTemplate(sourceValue);
  if (!source.ok) throw new Error(source.error);
  if (input.id === source.value.id) throw new Error("A built-in Scenario template draft requires a distinct safe id.");
  return seal({
    schemaVersion: SCENARIO_TEMPLATE_DRAFT_SCHEMA_VERSION,
    id: input.id,
    revision: 0,
    sourceTemplateId: source.value.id,
    sourceTemplateHash: source.value.definitionHash,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
    title: input.title,
    summary: source.value.summary,
    source: `Mutable author draft cloned from ${source.value.id}@${source.value.definitionHash}`,
    compatibility: [...source.value.compatibility],
    parameters: cloneJson(source.value.parameters),
    requiredCapabilities: [...source.value.requiredCapabilities],
    dependencies: cloneJson(source.value.dependencies),
    rules: cloneJson(source.value.rules),
    assumptions: [...source.value.assumptions],
    limitations: [...source.value.limitations],
    availability: cloneJson(source.value.availability),
    mutability: "mutable",
  });
}

export function updateScenarioTemplateDraft(
  draftValue: ScenarioTemplateDraft,
  update: ScenarioTemplateDraftUpdate,
  expectedRevision: number,
  updatedAt: string,
): ScenarioTemplateDraft {
  validateScenarioTemplateDraft(draftValue);
  if (draftValue.revision !== expectedRevision) throw new Error(`Scenario template draft revision conflict: expected ${expectedRevision}, current ${draftValue.revision}.`);
  return seal({
    ...withoutHash(draftValue),
    ...cloneJson(update),
    revision: draftValue.revision + 1,
    updatedAt,
  });
}

export function publishScenarioTemplateDraft(
  draftValue: ScenarioTemplateDraft,
  input: { readonly id: string; readonly version: number },
): ScenarioTemplateDocument {
  validateScenarioTemplateDraft(draftValue);
  return createScenarioTemplate({
    id: input.id,
    version: input.version,
    title: draftValue.title,
    summary: draftValue.summary,
    source: draftValue.source,
    compatibility: [...draftValue.compatibility],
    parameters: cloneJson(draftValue.parameters),
    requiredCapabilities: [...draftValue.requiredCapabilities],
    dependencies: cloneJson(draftValue.dependencies),
    rules: cloneJson(draftValue.rules),
    assumptions: [...draftValue.assumptions],
    limitations: [...draftValue.limitations],
    availability: cloneJson(draftValue.availability),
  });
}

export function validateScenarioTemplateDraft(value: ScenarioTemplateDraft): void {
  const base = withoutHash(value);
  if (value.schemaVersion !== SCENARIO_TEMPLATE_DRAFT_SCHEMA_VERSION || value.mutability !== "mutable" ||
      !identifier(value.id) || !safeInteger(value.revision) || !identifier(value.sourceTemplateId) ||
      !hash(value.sourceTemplateHash) || !isoDate(value.createdAt) || !isoDate(value.updatedAt) ||
      Date.parse(value.updatedAt) < Date.parse(value.createdAt) ||
      value.draftHash !== hashCanonical({ version: "scenario-foundry.template-draft/1", draft: base })) {
    throw new Error("Scenario template draft identity, provenance, timestamps, or hash are invalid.");
  }
  createScenarioTemplate({
    id: value.id,
    version: Math.max(1, value.revision + 1),
    title: value.title,
    summary: value.summary,
    source: value.source,
    compatibility: [...value.compatibility],
    parameters: cloneJson(value.parameters),
    requiredCapabilities: [...value.requiredCapabilities],
    dependencies: cloneJson(value.dependencies),
    rules: cloneJson(value.rules),
    assumptions: [...value.assumptions],
    limitations: [...value.limitations],
    availability: cloneJson(value.availability),
  });
}

function seal(base: Omit<ScenarioTemplateDraft, "draftHash">): ScenarioTemplateDraft {
  const candidate = cloneJson(base);
  const draft = { ...candidate, draftHash: hashCanonical({ version: "scenario-foundry.template-draft/1", draft: candidate }) };
  validateScenarioTemplateDraft(draft);
  return draft;
}

function withoutHash(value: ScenarioTemplateDraft): Omit<ScenarioTemplateDraft, "draftHash"> {
  const base = { ...value } as { draftHash?: string } & Omit<ScenarioTemplateDraft, "draftHash">;
  delete base.draftHash;
  return base;
}

function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function safeInteger(value: unknown): value is number { return Number.isSafeInteger(value) && (value as number) >= 0; }
function isoDate(value: unknown): value is string { return typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value; }
