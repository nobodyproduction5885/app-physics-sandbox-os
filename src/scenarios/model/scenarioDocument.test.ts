import { describe, expect, it } from "vitest";
import { applyScenarioAuthoringCommand } from "../authoring";
import { createBoundedEscapeCaptureScenario, createCustomOrbitalTransferScenario } from "../fixtures";
import {
  ALL_SCENARIO_DOWNSTREAM_FAMILIES,
  cloneScenarioDocument,
  parseScenarioDocumentText,
  serializeScenarioDocument,
  validateScenarioDocument,
} from "./scenarioDocument";

const LATER = "2026-08-24T18:01:00.000Z";

describe("Scenario document authority", () => {
  it("validates materially distinct authored scenarios with separate content and scientific identities", () => {
    const scenarioA = createCustomOrbitalTransferScenario();
    const scenarioB = createBoundedEscapeCaptureScenario();
    expect(validateScenarioDocument(scenarioA)).toEqual({ ok: true, value: scenarioA });
    expect(validateScenarioDocument(scenarioB)).toEqual({ ok: true, value: scenarioB });
    expect(scenarioA.id).not.toBe(scenarioB.id);
    expect(scenarioA.model.helperRegime).toBe("raising-transfer");
    expect(scenarioB.model.helperRegime).toBe("escape-capture");
    expect(scenarioA.scientificDefinitionHash).not.toBe(scenarioB.scientificDefinitionHash);
    expect(scenarioA.missionPlan.objectives[0].metric).not.toBe(scenarioB.missionPlan.objectives[0].metric);
    expect(scenarioA.missionPlan.maneuvers).toHaveLength(2);
    expect(scenarioB.missionPlan.maneuvers).toHaveLength(1);
  });

  it("excludes presentation metadata from scientific identity and includes physical changes", () => {
    const original = createCustomOrbitalTransferScenario();
    const metadata = applyScenarioAuthoringCommand(original, {
      schemaVersion: 1,
      type: "update-metadata",
      title: "Renamed for Library presentation",
      summary: original.summary,
      tags: original.tags,
      assumptions: original.assumptions,
      limitations: original.limitations,
    }, original.revision, original.generation, LATER);
    expect(metadata.scientificDefinitionHash).toBe(original.scientificDefinitionHash);
    expect(metadata.contentHash).not.toBe(original.contentHash);
    expect(metadata.generation).toBe(original.generation);

    const earth = original.missionPlan.baseline.definition.bodies.find((body) => body.id === "earth")!;
    const physical = applyScenarioAuthoringCommand(original, {
      schemaVersion: 1,
      type: "update-body",
      body: { ...earth, radius: earth.radius + 0.001 },
    }, original.revision, original.generation, LATER);
    expect(physical.scientificDefinitionHash).not.toBe(original.scientificDefinitionHash);
    expect(physical.generation).toBe(original.generation + 1);
    expect(physical.downstream.invalidatedFamilies).toEqual(ALL_SCENARIO_DOWNSTREAM_FAMILIES);
  });

  it("round-trips canonically, clones deeply, and refuses forged, unsafe, wrong-kind, or unknown data", () => {
    const source = createCustomOrbitalTransferScenario();
    expect(parseScenarioDocumentText(serializeScenarioDocument(source))).toEqual({ ok: true, value: source });
    const clone = cloneScenarioDocument(source) as unknown as {
      title: string;
      missionPlan: { baseline: { definition: { bodies: { label?: string }[] } } };
    };
    clone.title = "Independent clone mutation";
    clone.missionPlan.baseline.definition.bodies[0].label = "Independent body mutation";
    expect(source.title).not.toBe(clone.title);
    expect(source.missionPlan.baseline.definition.bodies[0].label).not.toBe("Independent body mutation");

    expect(validateScenarioDocument({ ...source, surprise: true })).toMatchObject({ ok: false });
    expect(validateScenarioDocument({ ...source, contentHash: "fnv1a32:00000000" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/contentHash/),
    });
    expect(validateScenarioDocument({
      ...source,
      templateRefs: [{ ...source.templateRefs[0], kind: "helper" }],
    })).toMatchObject({ ok: false, error: expect.stringMatching(/wrong-kind/) });
    expect(parseScenarioDocumentText('{"__proto__":{"polluted":true}}')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unsafe/),
    });
  });
});
