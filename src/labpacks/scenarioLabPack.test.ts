import { describe, expect, it } from "vitest";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  createCustomOrbitalTransferScenario,
} from "../scenarios";
import { LabPackAdapterRegistry } from "./adapters";
import { cloneJson, type JsonValue } from "./canonicalize";
import {
  scenarioLabPackAdapter,
  scenarioTemplateLabPackAdapter,
} from "./coreAdapters";
import { exportLabPack } from "./export";
import { hashLabPackDocument } from "./integrity";
import {
  MemoryLabPackImportTarget,
  commitStagedLabPackImport,
  stageLabPackImport,
} from "./import";

const CREATED_AT = "2026-08-24T18:00:00.000Z";
const APPLICATION_VERSION = "4.0.0";

describe("Scenario Foundry Lab Packs", () => {
  it("round-trips independent mutable scenario and immutable template authority offline", async () => {
    const scenario = createCustomOrbitalTransferScenario();
    const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === "template:raising-transfer")!;
    const exported = exportLabPack({
      id: "pack:scenario-a",
      title: "Scenario A offline package",
      packVersion: "1.0.0",
      createdAt: CREATED_AT,
      minimumApplicationVersion: APPLICATION_VERSION,
      documents: [
        { kind: "scenario", adapter: scenarioLabPackAdapter, document: scenario },
        { kind: "scenario-template", adapter: scenarioTemplateLabPackAdapter, document: template },
      ],
    });
    const registry = new LabPackAdapterRegistry([scenarioLabPackAdapter, scenarioTemplateLabPackAdapter]);
    const target = new MemoryLabPackImportTarget();
    const staged = await stageLabPackImport(exported.text, registry, target, {
      applicationVersion: APPLICATION_VERSION,
    });

    expect(staged).toMatchObject({ readyToCommit: true, operations: { length: 2 } });
    expect(staged.sourceManifest.entries.map((entry) => entry.kind)).toEqual(["scenario-template", "scenario"]);
    await commitStagedLabPackImport(staged, target, {
      sourceText: exported.text,
      registry,
      applicationVersion: APPLICATION_VERSION,
    });

    const inventory = await target.readInventory();
    expect(inventory.generation).toBe(1);
    expect(inventory.documents.map((entry) => `${entry.kind}:${entry.id}`).sort()).toEqual([
      "scenario-template:template:raising-transfer",
      "scenario:scenario:custom-orbital-transfer",
    ]);
    expect(inventory.documents.find((entry) => entry.kind === "scenario")?.document).toEqual(scenario);
    expect(inventory.documents.find((entry) => entry.kind === "scenario-template")?.document).toEqual(template);
  });

  it("clones a mutable scenario conflict without replacing built-in or staged source authority", async () => {
    const source = createCustomOrbitalTransferScenario();
    const builtIn = source;
    const builtInJson = cloneJson(builtIn as unknown as JsonValue);
    const exported = exportLabPack({
      id: "pack:scenario-a-conflict",
      title: "Scenario A conflict package",
      packVersion: "1.0.0",
      createdAt: CREATED_AT,
      minimumApplicationVersion: APPLICATION_VERSION,
      documents: [{ kind: "scenario", adapter: scenarioLabPackAdapter, document: source }],
    });
    const target = new MemoryLabPackImportTarget([{
      kind: "scenario",
      id: builtIn.id,
      contentHash: hashLabPackDocument(builtInJson),
      mutability: "mutable",
      builtIn: true,
      document: builtInJson,
    }]);
    const registry = new LabPackAdapterRegistry([scenarioLabPackAdapter]);
    const conflictKey = `scenario:${source.id}`;
    const cloneId = "scenario:custom-orbital-transfer-imported";
    const staged = await stageLabPackImport(exported.text, registry, target, {
      applicationVersion: APPLICATION_VERSION,
      resolutions: { [conflictKey]: "clone" },
      cloneIds: { [conflictKey]: cloneId },
    });

    expect(staged.conflicts[0]).toMatchObject({
      key: conflictKey,
      builtIn: true,
      allowedResolutions: ["clone", "skip", "cancel"],
    });
    expect(staged.operations[0]).toMatchObject({ action: "insert", id: cloneId, sourceId: source.id });
    expect(staged.readyToCommit).toBe(true);
    await commitStagedLabPackImport(staged, target, {
      sourceText: exported.text,
      registry,
      applicationVersion: APPLICATION_VERSION,
    });

    const inventory = await target.readInventory();
    const retainedBuiltIn = inventory.documents.find((entry) => entry.id === source.id);
    const importedClone = inventory.documents.find((entry) => entry.id === cloneId);
    expect(retainedBuiltIn?.document).toEqual(builtIn);
    expect(importedClone?.document).toMatchObject({ id: cloneId, title: `${source.title} copy`, mutability: "mutable" });
    (staged.operations[0].document as { title: string }).title = "mutated staged operation";
    expect((await target.readInventory()).documents.find((entry) => entry.id === cloneId)?.document)
      .toMatchObject({ title: `${source.title} copy` });
  });
});
