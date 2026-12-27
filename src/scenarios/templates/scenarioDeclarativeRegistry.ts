import { byteLength, canonicalJson, cloneJson, type JsonValue } from "../../labpacks/canonicalize";
import { hashCanonical } from "../../simulation/replay";

export const SCENARIO_DECLARATIVE_DEFINITION_SCHEMA_VERSION = 1 as const;
export const SCENARIO_DECLARATIVE_REGISTRY_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_DECLARATIVE_DEFINITIONS = 512;
export const MAX_SCENARIO_DECLARATIVE_DEFINITION_BYTES = 524_288;
export const MAX_SCENARIO_DECLARATIVE_DEPENDENCIES = 32;

export type ScenarioDeclarativeCategory =
  | "scenario-template"
  | "objective-definition"
  | "constraint-definition"
  | "maneuver-helper"
  | "report-field-layout"
  | "measurable-book-check";

export interface ScenarioDeclarativeDependency {
  readonly id: string;
  readonly definitionHash: string;
}

export interface ScenarioDeclarativeDefinition {
  readonly schemaVersion: typeof SCENARIO_DECLARATIVE_DEFINITION_SCHEMA_VERSION;
  readonly id: string;
  readonly category: ScenarioDeclarativeCategory;
  readonly version: string;
  readonly source: string;
  readonly compatibility: readonly string[];
  readonly dependencies: readonly ScenarioDeclarativeDependency[];
  readonly requiredCapabilities: readonly string[];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly availability: "available" | "unavailable";
  readonly definition: JsonValue;
  readonly mutability: "immutable-content-addressed";
  readonly definitionHash: string;
}

export interface ScenarioDeclarativeRegistry {
  readonly schemaVersion: typeof SCENARIO_DECLARATIVE_REGISTRY_SCHEMA_VERSION;
  readonly id: string;
  readonly definitions: readonly ScenarioDeclarativeDefinition[];
  readonly registryHash: string;
}

export function createScenarioDeclarativeDefinition(
  input: Omit<ScenarioDeclarativeDefinition, "schemaVersion" | "mutability" | "definitionHash">,
): ScenarioDeclarativeDefinition {
  const base = {
    schemaVersion: SCENARIO_DECLARATIVE_DEFINITION_SCHEMA_VERSION,
    id: input.id,
    category: input.category,
    version: input.version,
    source: input.source,
    compatibility: [...input.compatibility],
    dependencies: input.dependencies.map((dependency) => ({ ...dependency })),
    requiredCapabilities: [...input.requiredCapabilities],
    assumptions: [...input.assumptions],
    limitations: [...input.limitations],
    availability: input.availability,
    definition: cloneJson(input.definition),
    mutability: "immutable-content-addressed" as const,
  };
  const candidate = { ...base, definitionHash: hashCanonical({ version: "scenario-foundry.declarative-definition/1", definition: base }) };
  validateScenarioDeclarativeDefinition(candidate);
  return candidate;
}

export function validateScenarioDeclarativeDefinition(value: ScenarioDeclarativeDefinition): void {
  const definition = { ...value } as { definitionHash?: string } & Record<string, unknown>;
  delete definition.definitionHash;
  if (value.schemaVersion !== SCENARIO_DECLARATIVE_DEFINITION_SCHEMA_VERSION || !identifier(value.id) || !category(value.category) ||
      !version(value.version) || !text(value.source, 1_024) || !stringArray(value.compatibility, 32, 160) ||
      !Array.isArray(value.dependencies) || value.dependencies.length > MAX_SCENARIO_DECLARATIVE_DEPENDENCIES ||
      value.dependencies.some((dependency) => !identifier(dependency.id) || !hash(dependency.definitionHash)) ||
      new Set(value.dependencies.map((dependency) => dependency.id)).size !== value.dependencies.length ||
      !stringArray(value.requiredCapabilities, 64, 160) || !stringArray(value.assumptions, 64, 1_024) ||
      !stringArray(value.limitations, 64, 1_024) || !["available", "unavailable"].includes(value.availability) ||
      value.mutability !== "immutable-content-addressed" ||
      value.definitionHash !== hashCanonical({ version: "scenario-foundry.declarative-definition/1", definition })) {
    throw new Error("Scenario declarative definition is malformed, unbounded, or has a stale hash.");
  }
  const serialized = canonicalJson(value.definition);
  if (byteLength(serialized) > MAX_SCENARIO_DECLARATIVE_DEFINITION_BYTES) throw new Error("Scenario declarative definition payload exceeds its byte bound.");
}

export function createScenarioDeclarativeRegistry(
  id: string,
  definitions: readonly ScenarioDeclarativeDefinition[],
): ScenarioDeclarativeRegistry {
  if (!identifier(id) || definitions.length > MAX_SCENARIO_DECLARATIVE_DEFINITIONS) throw new Error("Scenario declarative registry identity or count is invalid.");
  const ordered = definitions.map((definition) => {
    validateScenarioDeclarativeDefinition(definition);
    return cloneJson(definition);
  }).sort((left, right) => left.category.localeCompare(right.category) || left.id.localeCompare(right.id));
  if (new Set(ordered.map((definition) => definition.id)).size !== ordered.length) throw new Error("Scenario declarative definition ids must be unique.");
  const byId = new Map(ordered.map((definition) => [definition.id, definition]));
  for (const definition of ordered) {
    for (const dependency of definition.dependencies) {
      const target = byId.get(dependency.id);
      if (!target) throw new Error(`Scenario declarative dependency '${dependency.id}' is unavailable.`);
    }
  }
  rejectCycles(ordered, byId);
  for (const definition of ordered) {
    for (const dependency of definition.dependencies) {
      if (byId.get(dependency.id)!.definitionHash !== dependency.definitionHash) throw new Error(`Scenario declarative dependency '${dependency.id}' is stale.`);
    }
  }
  const base = { schemaVersion: SCENARIO_DECLARATIVE_REGISTRY_SCHEMA_VERSION, id, definitions: ordered } as const;
  return { ...base, registryHash: hashCanonical({ version: "scenario-foundry.declarative-registry/1", registry: base }) };
}

export function cloneScenarioDeclarativeDefinition(
  source: ScenarioDeclarativeDefinition,
  input: { readonly id: string; readonly version: string; readonly source: string },
): ScenarioDeclarativeDefinition {
  validateScenarioDeclarativeDefinition(source);
  if (input.id === source.id) throw new Error("A built-in declarative definition must be cloned under a distinct id before editing.");
  return createScenarioDeclarativeDefinition({
    ...cloneJson(source),
    id: input.id,
    version: input.version,
    source: input.source,
  });
}

function rejectCycles(
  definitions: readonly ScenarioDeclarativeDefinition[],
  byId: ReadonlyMap<string, ScenarioDeclarativeDefinition>,
): void {
  const visited = new Set<string>();
  const active = new Set<string>();
  const visit = (id: string): void => {
    if (active.has(id)) throw new Error(`Scenario declarative dependency cycle includes '${id}'.`);
    if (visited.has(id)) return;
    active.add(id);
    for (const dependency of byId.get(id)!.dependencies) visit(dependency.id);
    active.delete(id);
    visited.add(id);
  };
  for (const definition of definitions) visit(definition.id);
}

function category(value: unknown): value is ScenarioDeclarativeCategory { return ["scenario-template", "objective-definition", "constraint-definition", "maneuver-helper", "report-field-layout", "measurable-book-check"].includes(String(value)); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function version(value: unknown): value is string { return typeof value === "string" && /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(value) && value.length <= 80; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function text(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function stringArray(value: unknown, maximum: number, itemMaximum: number): value is string[] { return Array.isArray(value) && value.length <= maximum && value.every((entry) => text(entry, itemMaximum)) && new Set(value).size === value.length; }
