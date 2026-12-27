import { describe, expect, it } from "vitest";
import type { LabPackDocumentAdapter } from "./adapters";
import { hashLabPackDocument } from "./integrity";
import {
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  stageLabPackImport,
} from "./import";
import { exportLabPack } from "./export";
import { createCompleteScenarioALabPack, createCompleteScenarioLabPack, createRetainedScenarioLabPack } from "./scenarioCompleteLabPack";
import {
  createBoundedEscapeCaptureScenario,
  createCustomOrbitalTransferScenario,
} from "../scenarios/fixtures/authoredScenarios";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import { cloneJson, type JsonValue } from "./canonicalize";

const TIMESTAMP = "2026-08-24T21:00:00.000Z";

describe("complete Scenario Foundry Lab Pack", () => {
  it("exports every required authority deterministically with exact provenance", () => {
    const first = createCompleteScenarioALabPack(TIMESTAMP);
    const second = createCompleteScenarioALabPack(TIMESTAMP);
    expect(first.pack).toEqual(second.pack);
    expect(first.pack.container.manifest.entries.map((entry) => entry.kind).sort()).toEqual([
      "evidence-report",
      "immutable-catalog",
      "labscript",
      "learner-progress",
      "mission-artifact",
      "report-layout",
      "scenario",
      "scenario-template",
      "study",
    ]);
    expect(first).toMatchObject({
      scenarioContentHash: "fnv1a32:3aa0a841",
      executionResultHash: expect.stringMatching(/^fnv1a32:/u),
      reportHash: expect.stringMatching(/^fnv1a32:/u),
      publicationHash: expect.stringMatching(/^fnv1a32:/u),
      learnerProgressId: "learner-progress:scenario-a-package",
    });
  });

  it("safe-clones a built-in conflict, reloads, reopens, re-exports, and preserves source independence", async () => {
    const complete = createCompleteScenarioALabPack(TIMESTAMP);
    const source = createCustomOrbitalTransferScenario();
    const sourceJson = cloneJson(source as unknown as JsonValue);
    const target = new MemoryLabPackImportTarget([{
      kind: "scenario",
      id: source.id,
      contentHash: hashLabPackDocument(sourceJson),
      mutability: "mutable",
      builtIn: true,
      document: sourceJson,
    }]);
    const key = `scenario:${source.id}`;
    const cloneId = "scenario:scenario-a-package-imported";
    const staged = await stageLabPackImport(complete.pack.text, complete.registry, target, {
      applicationVersion: "4.0.0",
      resolutions: { [key]: "clone" },
      cloneIds: { [key]: cloneId },
    });
    expect(staged).toMatchObject({ readyToCommit: true, conflicts: [{ key, builtIn: true }] });
    expect(staged.operations).toHaveLength(9);
    await commitStagedLabPackImport(staged, target, {
      sourceText: complete.pack.text,
      registry: complete.registry,
      applicationVersion: "4.0.0",
    });

    const inventory = await target.readInventory();
    expect(inventory).toMatchObject({ generation: 1, documents: { length: 10 } });
    expect(inventory.documents.find((entry) => entry.id === source.id)?.document).toEqual(sourceJson);
    expect(inventory.documents.find((entry) => entry.id === cloneId)?.document).toMatchObject({
      id: cloneId,
      cloneProvenance: { sourceScenarioId: source.id, sourceContentHash: source.contentHash },
    });
    const reloaded = new MemoryLabPackImportTarget(inventory.documents);
    expect(await reloaded.readInventory()).toEqual({ generation: 0, documents: inventory.documents });

    const importedDocuments = inventory.documents.filter((entry) => !entry.builtIn).map((entry) => ({
      kind: entry.kind,
      document: entry.document,
      adapter: complete.registry.get(entry.kind) as LabPackDocumentAdapter<unknown>,
    }));
    expect(importedDocuments.every((entry) => entry.adapter !== null)).toBe(true);
    const reexported = exportLabPack({
      id: "pack:complete-scenario-a-reexport",
      title: "Re-exported complete Scenario A laboratory",
      packVersion: "1.0.1",
      createdAt: TIMESTAMP,
      minimumApplicationVersion: "4.0.0",
      documents: importedDocuments,
    });
    expect(reexported.container.manifest.entries).toHaveLength(9);
    expect(reexported.container.manifest.entries.map((entry) => entry.kind).sort())
      .toEqual(complete.pack.container.manifest.entries.map((entry) => entry.kind).sort());

    (inventory.documents.find((entry) => entry.id === cloneId)!.document as { title: string }).title = "target-only mutation";
    expect(source.title).toBe("Custom orbital raising transfer");
    expect((await target.readInventory()).documents.find((entry) => entry.id === cloneId)?.document)
      .toMatchObject({ title: "Custom orbital raising transfer copy" });
  });

  it("round-trips materially distinct Scenario B through the same complete package contracts", async () => {
    const scenario = createBoundedEscapeCaptureScenario();
    const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === "template:escape-capture")!;
    const complete = createCompleteScenarioLabPack(scenario, template, TIMESTAMP, "scenario-b-package");
    expect(complete).toMatchObject({
      scenarioContentHash: "fnv1a32:8d08f5df",
      executionResultHash: expect.stringMatching(/^fnv1a32:/u),
    });
    expect(complete.scenarioContentHash).not.toBe(createCompleteScenarioALabPack(TIMESTAMP).scenarioContentHash);
    const target = new MemoryLabPackImportTarget();
    const staged = await stageLabPackImport(complete.pack.text, complete.registry, target, { applicationVersion: "4.0.0" });
    expect(staged).toMatchObject({ readyToCommit: true, conflicts: [] });
    await commitStagedLabPackImport(staged, target, {
      sourceText: complete.pack.text,
      registry: complete.registry,
      applicationVersion: "4.0.0",
    });
    const inventory = await target.readInventory();
    expect(inventory.documents).toHaveLength(9);
    expect(inventory.documents.find((entry) => entry.kind === "scenario")?.document).toMatchObject({
      id: scenario.id,
      model: { helperRegime: "escape-capture" },
      contentHash: scenario.contentHash,
    });
  });

  it("packages the retained bundle without regeneration and rejects a forged source binding", () => {
    const generated = createCompleteScenarioALabPack(TIMESTAMP);
    const retained = createRetainedScenarioLabPack(generated.retainedBundle);
    expect(retained.pack).toEqual(generated.pack);
    expect(retained.executionResultHash).toBe(generated.executionResultHash);
    expect(() => createRetainedScenarioLabPack({
      ...generated.retainedBundle,
      study: { ...generated.retainedBundle.study!, experimentId: "scenario:wrong" },
    })).toThrow(/stale, regenerated, forged, or incompatible/u);
  });
});
