import { hashCanonical } from "../../simulation/replay";
import type { ScenarioDocumentReference, ScenarioHelperRegime } from "../model";

export const SCENARIO_TEMPLATE_SCHEMA_VERSION = 1 as const;
export const SCENARIO_TEMPLATE_HASH_VERSION = "scenario-foundry.template-definition/1" as const;
export const MAX_SCENARIO_TEMPLATE_PARAMETERS = 32;
export const MAX_SCENARIO_TEMPLATE_RULES = 64;
export const MAX_SCENARIO_TEMPLATE_DEPENDENCIES = 32;

export type ScenarioTemplateCapability =
  | "impulse-maneuver"
  | "finite-burn"
  | "local-orbital-frame"
  | "two-body-helper"
  | "rendezvous-helper";

export interface ScenarioTemplateParameter {
  readonly id: string;
  readonly kind: "number" | "integer" | "boolean" | "choice";
  readonly defaultValue: number | boolean | string;
  readonly minimum: number | null;
  readonly maximum: number | null;
  readonly choices: readonly string[];
  readonly unitDimension: string | null;
}

export interface ScenarioTemplateRule {
  readonly id: string;
  readonly kind: "set-helper-regime" | "require-capability" | "maneuver-blueprint" | "unsupported-regime";
  readonly helperRegime: ScenarioHelperRegime | null;
  readonly parameterIds: readonly string[];
  readonly capability: ScenarioTemplateCapability | null;
  readonly message: string;
}

export interface ScenarioTemplateAvailabilityPredicate {
  readonly requiredModelFamily: "planar-n-body";
  readonly minimumBodies: number;
  readonly maximumBodies: number;
  readonly requiredCapabilities: readonly ScenarioTemplateCapability[];
}

export interface ScenarioTemplateDocument {
  readonly schemaVersion: typeof SCENARIO_TEMPLATE_SCHEMA_VERSION;
  readonly id: string;
  readonly version: number;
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
  readonly mutability: "immutable-content-addressed";
  readonly definitionHash: string;
}

export interface ScenarioTemplateInstantiation {
  readonly templateId: string;
  readonly templateVersion: number;
  readonly templateDefinitionHash: string;
  readonly parameters: Readonly<Record<string, number | boolean | string>>;
  readonly rules: readonly ScenarioTemplateRule[];
  readonly instantiationHash: string;
}

export type ScenarioTemplateValidationResult =
  | { readonly ok: true; readonly value: ScenarioTemplateDocument }
  | { readonly ok: false; readonly error: string };

export function createScenarioTemplate(
  input: Omit<ScenarioTemplateDocument, "schemaVersion" | "mutability" | "definitionHash">,
): ScenarioTemplateDocument {
  const candidate = {
    schemaVersion: SCENARIO_TEMPLATE_SCHEMA_VERSION,
    ...input,
    mutability: "immutable-content-addressed" as const,
    definitionHash: "",
  };
  const sealed = { ...candidate, definitionHash: definitionHash(candidate) };
  const validated = validateScenarioTemplate(sealed);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

export function validateScenarioTemplate(value: unknown): ScenarioTemplateValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "version", "title", "summary", "source", "compatibility", "parameters",
    "requiredCapabilities", "dependencies", "rules", "assumptions", "limitations", "availability",
    "mutability", "definitionHash",
  ]) || value.schemaVersion !== SCENARIO_TEMPLATE_SCHEMA_VERSION || !identifier(value.id) ||
      !safeInteger(value.version) || !text(value.title, 240) || !text(value.summary, 2_048) ||
      !text(value.source, 1_024) || value.mutability !== "immutable-content-addressed" || !hash(value.definitionHash)) {
    return failure("Scenario template identity or top-level fields are invalid.");
  }
  if (!stringArray(value.compatibility, 32, 120) || !stringArray(value.assumptions, 64, 1_024) ||
      !stringArray(value.limitations, 64, 1_024) || !capabilityArray(value.requiredCapabilities)) {
    return failure("Scenario template compatibility, capability, assumption, or limitation bounds are invalid.");
  }
  const parameters = parseParameters(value.parameters);
  if (!parameters.ok) return parameters;
  const dependencies = parseDependencies(value.dependencies);
  if (!dependencies.ok) return dependencies;
  const rules = parseRules(value.rules, new Set(parameters.value.map((entry) => entry.id)));
  if (!rules.ok) return rules;
  const availability = parseAvailability(value.availability);
  if (!availability.ok) return availability;
  const document = value as unknown as ScenarioTemplateDocument;
  if (document.definitionHash !== definitionHash(document)) return failure("Scenario template definitionHash is forged or stale.");
  return { ok: true, value: deepClone(document) };
}

export function instantiateScenarioTemplate(
  template: ScenarioTemplateDocument,
  supplied: Readonly<Record<string, number | boolean | string>>,
  capabilities: readonly ScenarioTemplateCapability[],
  bodyCount: number,
): ScenarioTemplateInstantiation {
  const validation = validateScenarioTemplate(template);
  if (!validation.ok) throw new Error(validation.error);
  const available = validation.value.availability;
  if (!Number.isSafeInteger(bodyCount) || bodyCount < available.minimumBodies || bodyCount > available.maximumBodies) {
    throw new Error("Scenario template is unavailable for the current bounded body count.");
  }
  const capabilitySet = new Set(capabilities);
  const missing = available.requiredCapabilities.find((capability) => !capabilitySet.has(capability));
  if (missing) throw new Error(`Scenario template is unavailable because capability '${missing}' is absent.`);
  const unknown = Object.keys(supplied).find((id) => !validation.value.parameters.some((parameter) => parameter.id === id));
  if (unknown) throw new Error(`Scenario template received unknown parameter '${unknown}'.`);
  const parameters: Record<string, number | boolean | string> = {};
  for (const parameter of validation.value.parameters) {
    const candidate = Object.prototype.hasOwnProperty.call(supplied, parameter.id) ? supplied[parameter.id] : parameter.defaultValue;
    if (!validParameterValue(parameter, candidate)) throw new Error(`Scenario template parameter '${parameter.id}' is invalid.`);
    parameters[parameter.id] = candidate;
  }
  const result = {
    templateId: validation.value.id,
    templateVersion: validation.value.version,
    templateDefinitionHash: validation.value.definitionHash,
    parameters,
    rules: validation.value.rules.map((rule) => ({ ...rule, parameterIds: [...rule.parameterIds] })),
  };
  return { ...result, instantiationHash: hashCanonical({ version: "scenario-foundry.template-instantiation/1", ...result }) };
}

const CAPABILITIES: readonly ScenarioTemplateCapability[] = [
  "impulse-maneuver", "finite-burn", "local-orbital-frame", "two-body-helper", "rendezvous-helper",
];

const BUILTIN_SOURCE = "Physics Sandbox OS 4.0 bounded analytical templates";

function builtIn(
  id: string,
  title: string,
  helperRegime: ScenarioHelperRegime,
  capability: ScenarioTemplateCapability,
  assumptions: readonly string[],
  limitations: readonly string[],
): ScenarioTemplateDocument {
  return createScenarioTemplate({
    id,
    version: 1,
    title,
    summary: `${title} construction rules for validated planar scenario authority.`,
    source: BUILTIN_SOURCE,
    compatibility: [SCENARIO_TEMPLATE_HASH_VERSION, "scenario-foundry.planar/1"],
    parameters: [
      { id: "primary-body-id", kind: "choice", defaultValue: "primary", minimum: null, maximum: null, choices: ["primary"], unitDimension: null },
      { id: "spacecraft-body-id", kind: "choice", defaultValue: "spacecraft", minimum: null, maximum: null, choices: ["spacecraft"], unitDimension: null },
      { id: "maximum-duration", kind: "number", defaultValue: 86_400, minimum: 0.001, maximum: 31_536_000, choices: [], unitDimension: "time" },
    ],
    requiredCapabilities: [capability, "local-orbital-frame"],
    dependencies: [],
    rules: [
      { id: "rule:set-helper", kind: "set-helper-regime", helperRegime, parameterIds: [], capability: null, message: "Select the declared bounded helper regime." },
      { id: "rule:capability", kind: "require-capability", helperRegime: null, parameterIds: [], capability, message: "Required maneuver capability must be available." },
      { id: "rule:maneuver", kind: "maneuver-blueprint", helperRegime, parameterIds: ["primary-body-id", "spacecraft-body-id", "maximum-duration"], capability, message: "Construct through normal scenario commands and complete graph validation." },
      { id: "rule:unsupported", kind: "unsupported-regime", helperRegime: null, parameterIds: [], capability: null, message: "Withhold output outside the declared planar bounded regime." },
    ],
    assumptions,
    limitations,
    availability: { requiredModelFamily: "planar-n-body", minimumBodies: 2, maximumBodies: 256, requiredCapabilities: [capability, "local-orbital-frame"] },
  });
}

export const BUILT_IN_SCENARIO_TEMPLATES: readonly ScenarioTemplateDocument[] = [
  builtIn("template:circularization", "Circularization", "circularization", "impulse-maneuver",
    ["A qualified local orbital frame and nonzero relative radius are available."],
    ["No out-of-plane or live-ephemeris correction is attempted."]),
  builtIn("template:raising-transfer", "Raising transfer", "raising-transfer", "two-body-helper",
    ["Initial and target conditions are qualified coplanar circular orbits."],
    ["The helper is not a general trajectory optimizer."]),
  builtIn("template:lowering-transfer", "Lowering transfer", "lowering-transfer", "two-body-helper",
    ["Initial and target conditions are qualified coplanar circular orbits."],
    ["Atmospheric, 3D, and live-ephemeris effects are unavailable."]),
  builtIn("template:escape-capture", "Escape and capture", "escape-capture", "finite-burn",
    ["The bounded planar reference and propulsion authority are complete."],
    ["No global-optimum or interplanetary ephemeris claim is made."]),
  builtIn("template:bounded-rendezvous-intercept", "Bounded rendezvous and intercept", "bounded-rendezvous-intercept", "rendezvous-helper",
    ["Both participants share an exact planar reference authority."],
    ["The helper withholds output for unsupported geometry or time bounds."]),
];

export function builtInScenarioTemplateReference(template: ScenarioTemplateDocument): ScenarioDocumentReference {
  const validated = validateScenarioTemplate(template);
  if (!validated.ok) throw new Error(validated.error);
  return {
    kind: "template",
    repositoryId: "scenario-template-repository:builtin",
    documentId: validated.value.id,
    version: validated.value.version,
    contentHash: validated.value.definitionHash,
    mutability: "immutable-content-addressed",
    availability: "active",
  };
}

function definitionHash(value: Omit<ScenarioTemplateDocument, "definitionHash"> | ScenarioTemplateDocument): string {
  const definition = { ...value } as unknown as Record<string, unknown>;
  delete definition.definitionHash;
  return hashCanonical({ version: SCENARIO_TEMPLATE_HASH_VERSION, definition });
}

function parseParameters(value: unknown): { ok: true; value: ScenarioTemplateParameter[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_SCENARIO_TEMPLATE_PARAMETERS) return failure("Scenario template parameter bound exceeded.");
  const parameters: ScenarioTemplateParameter[] = [];
  for (const candidate of value) {
    if (!record(candidate) || !exactKeys(candidate, ["id", "kind", "defaultValue", "minimum", "maximum", "choices", "unitDimension"]) ||
        !identifier(candidate.id) || !["number", "integer", "boolean", "choice"].includes(String(candidate.kind)) ||
        !nullableFinite(candidate.minimum) || !nullableFinite(candidate.maximum) ||
        !stringArray(candidate.choices, 32, 120) || !nullableText(candidate.unitDimension, 120)) {
      return failure("Scenario template parameter is malformed.");
    }
    const parameter = candidate as unknown as ScenarioTemplateParameter;
    if (!validParameterValue(parameter, parameter.defaultValue)) return failure(`Scenario template parameter '${parameter.id}' has an invalid default.`);
    parameters.push(deepClone(parameter));
  }
  if (new Set(parameters.map((entry) => entry.id)).size !== parameters.length) return failure("Scenario template parameter ids must be unique.");
  return { ok: true, value: parameters };
}

function parseDependencies(value: unknown): { ok: true; value: ScenarioDocumentReference[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_SCENARIO_TEMPLATE_DEPENDENCIES) return failure("Scenario template dependency bound exceeded.");
  for (const candidate of value) {
    if (!record(candidate) || !exactKeys(candidate, ["kind", "repositoryId", "documentId", "version", "contentHash", "mutability", "availability"]) ||
        !["template", "helper", "reference-catalog"].includes(String(candidate.kind)) || !identifier(candidate.repositoryId) ||
        !identifier(candidate.documentId) || !safeInteger(candidate.version) || !hash(candidate.contentHash) ||
        !["mutable", "immutable-content-addressed"].includes(String(candidate.mutability)) ||
        !["active", "recoverable", "unavailable"].includes(String(candidate.availability))) {
      return failure("Scenario template dependency is invalid.");
    }
  }
  return { ok: true, value: deepClone(value as ScenarioDocumentReference[]) };
}

function parseRules(value: unknown, parameterIds: ReadonlySet<string>): { ok: true; value: ScenarioTemplateRule[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_SCENARIO_TEMPLATE_RULES) return failure("Scenario template rule bound exceeded.");
  const rules: ScenarioTemplateRule[] = [];
  for (const candidate of value) {
    if (!record(candidate) || !exactKeys(candidate, ["id", "kind", "helperRegime", "parameterIds", "capability", "message"]) ||
        !identifier(candidate.id) || !["set-helper-regime", "require-capability", "maneuver-blueprint", "unsupported-regime"].includes(String(candidate.kind)) ||
        !nullableText(candidate.helperRegime, 80) || !stringArray(candidate.parameterIds, MAX_SCENARIO_TEMPLATE_PARAMETERS, 120) ||
        (candidate.parameterIds as string[]).some((id) => !parameterIds.has(id)) || !nullableText(candidate.capability, 80) ||
        (candidate.capability !== null && !CAPABILITIES.includes(candidate.capability as ScenarioTemplateCapability)) || !text(candidate.message, 1_024)) {
      return failure("Scenario template construction rule is invalid.");
    }
    rules.push(deepClone(candidate as unknown as ScenarioTemplateRule));
  }
  if (new Set(rules.map((entry) => entry.id)).size !== rules.length) return failure("Scenario template rule ids must be unique.");
  return { ok: true, value: rules };
}

function parseAvailability(value: unknown): { ok: true; value: ScenarioTemplateAvailabilityPredicate } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["requiredModelFamily", "minimumBodies", "maximumBodies", "requiredCapabilities"]) ||
      value.requiredModelFamily !== "planar-n-body" || !safeInteger(value.minimumBodies) || !safeInteger(value.maximumBodies) ||
      value.minimumBodies > value.maximumBodies || value.maximumBodies > 256 || !capabilityArray(value.requiredCapabilities)) {
    return failure("Scenario template availability predicate is invalid.");
  }
  return { ok: true, value: deepClone(value as unknown as ScenarioTemplateAvailabilityPredicate) };
}

function validParameterValue(parameter: ScenarioTemplateParameter, value: unknown): value is number | boolean | string {
  if (parameter.kind === "boolean") return typeof value === "boolean";
  if (parameter.kind === "choice") return typeof value === "string" && parameter.choices.includes(value);
  if (typeof value !== "number" || !Number.isFinite(value) || (parameter.kind === "integer" && !Number.isSafeInteger(value))) return false;
  return (parameter.minimum === null || value >= parameter.minimum) && (parameter.maximum === null || value <= parameter.maximum);
}

function capabilityArray(value: unknown): value is ScenarioTemplateCapability[] {
  return Array.isArray(value) && value.length <= CAPABILITIES.length && value.every((entry) => CAPABILITIES.includes(entry as ScenarioTemplateCapability)) && new Set(value).size === value.length;
}

function stringArray(value: unknown, maxItems: number, maxText: number): value is string[] {
  return Array.isArray(value) && value.length <= maxItems && value.every((entry) => text(entry, maxText)) && new Set(value).size === value.length;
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
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value);
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function nullableText(value: unknown, maximum: number): value is string | null {
  return value === null || (typeof value === "string" && value.length <= maximum);
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function nullableFinite(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value));
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
