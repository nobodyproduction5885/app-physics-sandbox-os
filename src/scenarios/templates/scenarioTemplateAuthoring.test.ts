import { describe, expect, it } from "vitest";
import { BUILT_IN_SCENARIO_TEMPLATES } from "./scenarioTemplates";
import {
  cloneScenarioTemplateAsDraft,
  publishScenarioTemplateDraft,
  updateScenarioTemplateDraft,
} from "./scenarioTemplateAuthoring";

describe("Scenario template authoring", () => {
  it("deep-clones immutable built-ins into revisioned mutable drafts and republishes validated immutable content", () => {
    const builtIn = BUILT_IN_SCENARIO_TEMPLATES[1];
    const sourceSnapshot = JSON.stringify(builtIn);
    const draft = cloneScenarioTemplateAsDraft(builtIn, {
      id: "template-draft:raising-transfer-custom",
      title: "Custom raising transfer",
      timestamp: "2026-08-24T22:20:00.000Z",
    });
    expect(draft).toMatchObject({ mutability: "mutable", revision: 0, sourceTemplateId: builtIn.id, sourceTemplateHash: builtIn.definitionHash });
    expect(draft.parameters).not.toBe(builtIn.parameters);
    const revised = updateScenarioTemplateDraft(draft, {
      title: draft.title,
      summary: `${draft.summary} Author-qualified variant.`,
      source: draft.source,
      compatibility: draft.compatibility,
      parameters: draft.parameters,
      requiredCapabilities: draft.requiredCapabilities,
      dependencies: draft.dependencies,
      rules: draft.rules,
      assumptions: draft.assumptions,
      limitations: [...draft.limitations, "No claim outside the authored bounds."],
      availability: draft.availability,
    }, 0, "2026-08-24T22:21:00.000Z");
    expect(revised.revision).toBe(1);
    expect(() => updateScenarioTemplateDraft(revised, revised, 0, "2026-08-24T22:22:00.000Z")).toThrow(/revision conflict/u);
    const published = publishScenarioTemplateDraft(revised, { id: "template:raising-transfer-custom", version: 1 });
    expect(published).toMatchObject({ id: "template:raising-transfer-custom", mutability: "immutable-content-addressed" });
    expect(JSON.stringify(builtIn)).toBe(sourceSnapshot);
  });
});
