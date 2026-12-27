import { describe, expect, it } from "vitest";
import { hashLabPackDocument } from "../../labpacks/integrity";
import { createQualifiedBuiltInLabScript } from "../../labscript/builtInLabScripts";
import { createCustomOrbitalTransferScenario } from "../../scenarios/fixtures/authoredScenarios";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../../scenarios/templates";
import { hashCanonical } from "../../simulation/replay";
import { ScenarioFoundryLabPackTarget, type ScenarioFoundryLabPackTargetState } from "./scenarioFoundryLabPackTarget";
import {
  MAX_SCENARIO_FOUNDRY_PORTABLE_DOCUMENTS,
  MAX_SCENARIO_FOUNDRY_PORTABLE_BYTES,
  createScenarioFoundryPortableInventory,
  validateScenarioFoundryPortableInventory,
} from "./scenarioFoundryPortableAuthority";

const TIMESTAMP = "2026-08-26T21:00:00.000Z";

describe("Scenario Foundry target-owned portable authority", () => {
  it("fails closed on wrong kind, schema, hash, duplicate identity, unsafe key, count, and depth", () => {
    const inventory = initialInventory();

    const wrongKind = structuredClone(inventory) as unknown as MutableInventory;
    wrongKind.documents.find((document) => document.kind === "scenario")!.kind = "labscript";
    reseal(wrongKind);
    expect(() => validateScenarioFoundryPortableInventory(wrongKind)).toThrow(/identity|unsupported kind|adapter|invalid/u);

    const wrongSchema = structuredClone(inventory) as unknown as MutableInventory;
    wrongSchema.documents[0].documentSchemaVersion += 1;
    reseal(wrongSchema);
    expect(() => validateScenarioFoundryPortableInventory(wrongSchema)).toThrow(/schema/u);

    const wrongHash = structuredClone(inventory) as unknown as MutableInventory;
    wrongHash.documents[0].contentHash = "fnv1a32:deadbeef";
    reseal(wrongHash);
    expect(() => validateScenarioFoundryPortableInventory(wrongHash)).toThrow(/hash/u);

    const duplicate = structuredClone(inventory) as unknown as MutableInventory;
    duplicate.documents.push(structuredClone(duplicate.documents[0]));
    reseal(duplicate, false);
    expect(() => validateScenarioFoundryPortableInventory(duplicate)).toThrow(/duplicate/u);

    const unsafe = structuredClone(inventory) as unknown as MutableInventory;
    unsafe.documents[0].document = JSON.parse('{"id":"unsafe","schemaVersion":1,"__proto__":{"polluted":true}}') as Record<string, unknown>;
    reseal(unsafe);
    expect(() => validateScenarioFoundryPortableInventory(unsafe)).toThrow(/security|depth|byte/u);

    const excessive = structuredClone(inventory) as unknown as MutableInventory;
    excessive.documents = Array.from({ length: MAX_SCENARIO_FOUNDRY_PORTABLE_DOCUMENTS + 1 }, () =>
      structuredClone(excessive.documents[0]));
    reseal(excessive, false);
    expect(() => validateScenarioFoundryPortableInventory(excessive)).toThrow(/count bound/u);

    const excessiveBytes = structuredClone(inventory) as unknown as MutableInventory;
    excessiveBytes.documents[0].document.padding = "x".repeat(MAX_SCENARIO_FOUNDRY_PORTABLE_BYTES + 1);
    expect(() => validateScenarioFoundryPortableInventory(excessiveBytes)).toThrow(/byte bound/u);

    const deep = structuredClone(inventory) as unknown as MutableInventory;
    let cursor = deep.documents[0].document as Record<string, unknown>;
    for (let depth = 0; depth < 70; depth += 1) {
      cursor.extra = {};
      cursor = cursor.extra as Record<string, unknown>;
    }
    reseal(deep);
    expect(() => validateScenarioFoundryPortableInventory(deep)).toThrow(/depth/u);
  });

  it("rejects stale generation and preserves all target state when durable commit fails", async () => {
    const inventory = initialInventory();
    const state: ScenarioFoundryLabPackTargetState = {
      generation: inventory.generation,
      documents: inventory.documents.map((document) => ({
        kind: document.kind,
        id: document.id,
        contentHash: document.contentHash,
        mutability: document.mutability,
        builtIn: document.builtIn,
        document: structuredClone(document.document),
      })),
      lastPlanHash: null,
    };
    const before = structuredClone(state);
    const target = new ScenarioFoundryLabPackTarget(
      () => structuredClone(state),
      async () => { throw new Error("controlled target durable failure"); },
    );
    await expect(target.commitAtomic({
      expectedGeneration: 1,
      planHash: "fnv1a32:12345678",
      operations: [],
    })).rejects.toThrow("generation changed");
    await expect(target.commitAtomic({
      expectedGeneration: 0,
      planHash: "fnv1a32:12345678",
      operations: [],
    })).rejects.toThrow("controlled target durable failure");
    expect(state).toEqual(before);
  });
});

function initialInventory() {
  const scenario = createCustomOrbitalTransferScenario();
  const script = createQualifiedBuiltInLabScript();
  const template = BUILT_IN_SCENARIO_TEMPLATES[0];
  return createScenarioFoundryPortableInventory({
    profileId: "profile:portable-test",
    repositoryId: "scenario-repository:profile:portable-test",
    storageId: "scenario-storage:profile:portable-test",
    workspaceId: "scenario-workspace:profile:portable-test",
    sessionGeneration: 0,
    updatedAt: TIMESTAMP,
    documents: [
      { kind: "scenario", id: scenario.id, contentHash: hashLabPackDocument(scenario), mutability: "mutable", builtIn: true, document: JSON.parse(JSON.stringify(scenario)) },
      { kind: "labscript", id: script.id, contentHash: hashLabPackDocument(script), mutability: "mutable", builtIn: true, document: JSON.parse(JSON.stringify(script)) },
      { kind: "scenario-template", id: template.id, contentHash: hashLabPackDocument(template), mutability: "immutable", builtIn: true, document: JSON.parse(JSON.stringify(template)) },
    ],
  });
}

type MutableInventory = {
  documents: Array<{
    kind: string;
    documentSchemaVersion: number;
    contentHash: string;
    document: Record<string, unknown>;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
};

function reseal(inventory: MutableInventory, resealDocuments = true): void {
  if (resealDocuments) {
    for (const document of inventory.documents) {
      const authority = { ...document };
      delete authority.authorityHash;
      document.authorityHash = hashCanonical({ version: "scenario-foundry.portable-document/1", document: authority });
    }
  }
  const body = { ...inventory };
  delete body.inventoryHash;
  inventory.inventoryHash = hashCanonical({ version: "scenario-foundry.portable-inventory/1", inventory: body });
}
