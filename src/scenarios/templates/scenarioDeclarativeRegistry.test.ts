import { describe, expect, it } from "vitest";
import {
  cloneScenarioDeclarativeDefinition,
  createScenarioDeclarativeDefinition,
  createScenarioDeclarativeRegistry,
  type ScenarioDeclarativeCategory,
} from "./scenarioDeclarativeRegistry";

const CATEGORIES: readonly ScenarioDeclarativeCategory[] = [
  "scenario-template",
  "objective-definition",
  "constraint-definition",
  "maneuver-helper",
  "report-field-layout",
  "measurable-book-check",
];

function definition(category: ScenarioDeclarativeCategory, id = `definition:${category}`) {
  return createScenarioDeclarativeDefinition({
    id,
    category,
    version: "1.0.0",
    source: "Physics Sandbox OS 4.0 bounded built-in registry",
    compatibility: ["scenario-foundry/4"],
    dependencies: [],
    requiredCapabilities: ["planar-n-body"],
    assumptions: ["Inputs are validated by the owning focused document authority."],
    limitations: ["This data-only declaration cannot execute callbacks or access host capabilities."],
    availability: "available",
    definition: { operation: category, maximumItems: 64 },
  });
}

describe("Scenario declarative registry", () => {
  it("orders and hashes every required immutable data-only category deterministically", () => {
    const definitions = CATEGORIES.map((category) => definition(category));
    const first = createScenarioDeclarativeRegistry("scenario-registry:builtin", definitions);
    const second = createScenarioDeclarativeRegistry("scenario-registry:builtin", [...definitions].reverse());
    expect(first).toEqual(second);
    expect(new Set(first.definitions.map((entry) => entry.category))).toEqual(new Set(CATEGORIES));
    expect(first.registryHash).toMatch(/^fnv1a32:[0-9a-f]{8}$/u);
    const clone = cloneScenarioDeclarativeDefinition(definitions[0], {
      id: "definition:scenario-template-clone",
      version: "1.0.1",
      source: "Independent author clone",
    });
    expect(clone.id).not.toBe(definitions[0].id);
    expect(clone.definition).not.toBe(definitions[0].definition);
    expect(() => cloneScenarioDeclarativeDefinition(definitions[0], { id: definitions[0].id, version: "1.0.1", source: "invalid" })).toThrow(/distinct id/u);
  });

  it("rejects missing, stale, and cyclic dependencies plus non-JSON host capabilities", () => {
    const base = definition("objective-definition", "definition:base");
    const dependent = createScenarioDeclarativeDefinition({
      ...definition("constraint-definition", "definition:dependent"),
      dependencies: [{ id: base.id, definitionHash: base.definitionHash }],
    });
    expect(createScenarioDeclarativeRegistry("scenario-registry:dependencies", [dependent, base]).definitions).toHaveLength(2);
    const stale = { ...dependent, dependencies: [{ id: base.id, definitionHash: "fnv1a32:00000000" }] };
    expect(() => createScenarioDeclarativeRegistry("scenario-registry:stale", [base, stale])).toThrow(/stale hash|stale/u);
    const leftBase = definition("maneuver-helper", "definition:left");
    const rightBase = definition("report-field-layout", "definition:right");
    const left = createScenarioDeclarativeDefinition({ ...leftBase, dependencies: [{ id: rightBase.id, definitionHash: rightBase.definitionHash }] });
    const right = createScenarioDeclarativeDefinition({ ...rightBase, dependencies: [{ id: left.id, definitionHash: left.definitionHash }] });
    expect(() => createScenarioDeclarativeRegistry("scenario-registry:cycle", [left, right])).toThrow(/cycle/u);
    expect(() => createScenarioDeclarativeDefinition({
      ...base,
      id: "definition:host-capability",
      definition: { execute: (() => 1) as unknown as never },
    })).toThrow(/JSON-compatible/u);
  });
});
