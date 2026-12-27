import { describe, expect, it, vi } from "vitest";
import { applyScenarioAuthoringCommand } from "../authoring";
import { createCustomOrbitalTransferScenario } from "../fixtures";
import { createScenarioDocument } from "../model";
import {
  createScenarioRepository,
  type ScenarioPersistenceAdapter,
  type StoredScenarioRecord,
} from "./scenarioRepository";

const LATER = "2026-08-24T18:04:00.000Z";

describe("Scenario repository", () => {
  it("uses exact revision/generation CAS and derives deterministic Library descriptors", async () => {
    const repository = createScenarioRepository();
    const source = createCustomOrbitalTransferScenario();
    await repository.save(source, null, null);
    const updated = applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "update-metadata",
      title: "Repository-edited scenario",
      summary: source.summary,
      tags: source.tags,
      assumptions: source.assumptions,
      limitations: source.limitations,
    }, 0, 0, LATER);
    await expect(repository.save(updated, 1, 0)).rejects.toThrow(/stale/i);
    await repository.save(updated, 0, 0);
    const descriptors = await repository.descriptors();
    expect(descriptors).toHaveLength(1);
    expect(descriptors[0]).toMatchObject({ documentKind: "scenario", documentId: source.id, contentHash: updated.contentHash });
  });

  it("commits atomically and preserves prior authority when durable persistence rejects", async () => {
    let calls = 0;
    const persistence: ScenarioPersistenceAdapter = {
      commit: vi.fn(async () => {
        calls += 1;
        if (calls === 2) throw new Error("simulated durable failure");
      }),
    };
    const repository = createScenarioRepository({ persistence });
    const source = createCustomOrbitalTransferScenario();
    await repository.save(source, null, null);
    const updated = applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "set-helper-regime",
      helperRegime: "manual",
    }, 0, 0, LATER);
    await expect(repository.save(updated, 0, 0)).rejects.toThrow(/simulated durable failure/);
    expect((await repository.get(source.id))?.contentHash).toBe(source.contentHash);
  });

  it("isolates corrupt recovery entries and protects immutable built-ins with safe clones", async () => {
    const source = createCustomOrbitalTransferScenario();
    const corrupt: StoredScenarioRecord = {
      id: "scenario:corrupt",
      revision: 0,
      generation: 0,
      contentHash: "fnv1a32:00000000",
      serializedDocument: "{}",
    };
    const repository = createScenarioRepository({ initialRecords: [corrupt] });
    expect(await repository.list()).toEqual([]);
    expect(repository.getRecoveryIssues()).toHaveLength(1);
    const immutable = createScenarioDocument({
      id: "scenario:builtin",
      title: source.title,
      summary: source.summary,
      tags: source.tags,
      source: { kind: "built-in", label: "Built-in", uri: null, contentHash: source.contentHash },
      assumptions: source.assumptions,
      limitations: source.limitations,
      mutability: "immutable-content-addressed",
      createdAt: source.createdAt,
      model: source.model,
      missionPlan: source.missionPlan,
      templateRefs: source.templateRefs,
    });
    await repository.save(immutable, null, null);
    await expect(repository.moveToRecovery(immutable.id, 0, 0, LATER)).rejects.toThrow(/immutable/i);
    const clone = await repository.clone(immutable.id, "scenario:builtin-clone", "Built-in mutable clone", LATER);
    expect(clone.mutability).toBe("mutable");
    expect(clone.cloneProvenance?.sourceScenarioId).toBe(immutable.id);
  });
});
