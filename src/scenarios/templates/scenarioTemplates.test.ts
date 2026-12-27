import { describe, expect, it } from "vitest";
import { cloneScenarioAsMutable, validateScenarioDocument } from "../model";
import { createCustomOrbitalTransferScenario } from "../fixtures";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  instantiateScenarioTemplate,
  validateScenarioTemplate,
} from "./scenarioTemplates";

describe("Declarative scenario templates", () => {
  it("ships five immutable, deterministic, strictly validated built-ins without executable rules", () => {
    expect(BUILT_IN_SCENARIO_TEMPLATES.map((entry) => entry.id)).toEqual([
      "template:circularization",
      "template:raising-transfer",
      "template:lowering-transfer",
      "template:escape-capture",
      "template:bounded-rendezvous-intercept",
    ]);
    for (const template of BUILT_IN_SCENARIO_TEMPLATES) {
      expect(validateScenarioTemplate(template)).toEqual({ ok: true, value: template });
      expect(template.mutability).toBe("immutable-content-addressed");
      expect(JSON.stringify(template)).not.toMatch(/function|callback|javascript|eval/u);
    }
  });

  it("resolves bounded parameters deterministically and reports truthful unavailable states", () => {
    const template = BUILT_IN_SCENARIO_TEMPLATES[1];
    const capabilities = ["two-body-helper", "local-orbital-frame"] as const;
    const first = instantiateScenarioTemplate(template, { "maximum-duration": 10_000 }, capabilities, 2);
    const second = instantiateScenarioTemplate(template, { "maximum-duration": 10_000 }, capabilities, 2);
    expect(first).toEqual(second);
    expect(() => instantiateScenarioTemplate(template, {}, ["local-orbital-frame"], 2)).toThrow(/unavailable.*capability/i);
    expect(() => instantiateScenarioTemplate(template, { "maximum-duration": Number.NaN }, capabilities, 2)).toThrow(/parameter/i);
    expect(() => instantiateScenarioTemplate(template, { unexpected: 1 }, capabilities, 2)).toThrow(/unknown parameter/i);
  });

  it("requires deep-independent mutable scenario clones before built-in-derived editing", () => {
    const source = { ...createCustomOrbitalTransferScenario(), mutability: "immutable-content-addressed" as const };
    const sealed = validateScenarioDocument(source);
    expect(sealed.ok).toBe(false);
    const accepted = createCustomOrbitalTransferScenario();
    const mutable = cloneScenarioAsMutable(accepted, "scenario:template-clone", "Template clone", "2026-08-24T18:03:00.000Z");
    expect(mutable.mutability).toBe("mutable");
    expect(mutable.cloneProvenance).toMatchObject({ sourceScenarioId: accepted.id, sourceContentHash: accepted.contentHash });
  });
});
