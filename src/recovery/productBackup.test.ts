import { describe, expect, it } from "vitest";
import {
  commitProductRestore,
  createProductBackup,
  serializeProductBackup,
  stageProductRestore,
  validateProductBackup,
  type ProductRestoreAdapter,
} from "./productBackup";

const NOW = "2026-08-27T18:00:00.000Z";

describe("complete profile backup and atomic staged restore", () => {
  it("seals all supplied authoritative repositories in deterministic order", () => {
    const backup = fixture();
    expect(backup.repositories.map((entry) => entry.family)).toEqual(["mission-control-shell", "scenario-foundry"]);
    expect(validateProductBackup(backup)).toEqual({ ok: true, value: backup });
    expect(createProductBackup({
      id: backup.id,
      profileId: backup.profileId,
      createdAt: backup.createdAt,
      repositories: [...sources()].reverse(),
    })).toEqual(backup);
    expect(serializeProductBackup(backup)).toBe(serializeProductBackup(backup));
  });

  it("validates every source and explicit conflict before mutation, then commits exact target generations", async () => {
    const backup = fixture();
    const adapters = [adapter("repository:mission", 2, "{\"old\":1}"), adapter("repository:scenario", 3, null)];
    await expect(stageProductRestore({
      sourceText: serializeProductBackup(backup), targetProfileId: "profile:target", targetApplicationVersion: "4.0.0",
      targets: [{ repositoryId: "repository:mission", generation: 2, contentHash: "fnv1a32:old" }, { repositoryId: "repository:scenario", generation: 3, contentHash: null }], adapters,
    })).rejects.toThrow(/explicit replace/u);

    const staged = await stageProductRestore({
      sourceText: serializeProductBackup(backup), targetProfileId: "profile:target", targetApplicationVersion: "4.0.0",
      targets: [{ repositoryId: "repository:mission", generation: 2, contentHash: "fnv1a32:old" }, { repositoryId: "repository:scenario", generation: 3, contentHash: null }],
      resolutions: { "repository:mission": "replace" }, adapters,
    });
    expect(staged.operations.map((entry) => entry.action)).toEqual(["replace", "create"]);
    await expect(commitProductRestore(staged, adapters)).resolves.toMatchObject({ ok: true, committedRepositoryIds: ["repository:mission", "repository:scenario"] });
    expect(await adapters[0].snapshot("profile:target")).toMatchObject({ generation: 3, serializedDocument: "{\"shell\":true}" });
  });

  it("rolls back earlier repository commits after a later durable failure", async () => {
    const backup = fixture();
    const first = adapter("repository:mission", 2, "{\"old\":1}");
    const second = adapter("repository:scenario", 3, "{\"old\":2}", true);
    const adapters = [first, second];
    const staged = await stageProductRestore({
      sourceText: serializeProductBackup(backup), targetProfileId: "profile:target", targets: [
        { repositoryId: "repository:mission", generation: 2, contentHash: "fnv1a32:old1" },
        { repositoryId: "repository:scenario", generation: 3, contentHash: "fnv1a32:old2" },
      ], resolutions: { "repository:mission": "replace", "repository:scenario": "replace" }, adapters,
    });
    const result = await commitProductRestore(staged, adapters);
    expect(result).toMatchObject({ ok: false, rolledBackRepositoryIds: ["repository:mission"] });
    expect(await first.snapshot("profile:target")).toEqual({ generation: 2, serializedDocument: "{\"old\":1}" });
  });

  it("refuses incompatible, malformed, unsafe, forged, oversized, and stale-generation inputs", async () => {
    const backup = fixture();
    const adapters = [adapter("repository:mission", 2, null), adapter("repository:scenario", 3, null)];
    await expect(stageProductRestore({ sourceText: serializeProductBackup(backup), targetProfileId: "profile:target", targetApplicationVersion: "3.0.0", targets: [], adapters })).rejects.toThrow(/cannot open/u);
    expect(validateProductBackup({ ...backup, backupHash: "fnv1a32:00000000" })).toMatchObject({ ok: false });
    expect(validateProductBackup({ ...backup, repositories: [...backup.repositories, backup.repositories[0]] })).toMatchObject({ ok: false });
    expect(() => createProductBackup({
      id: "backup:unsafe",
      profileId: "profile:a",
      createdAt: NOW,
      repositories: [{ ...sources()[0], serializedDocument: "{\"__proto__\":{}}" }],
    })).toThrow(/unsafe/u);

    const staged = await stageProductRestore({ sourceText: serializeProductBackup(backup), targetProfileId: "profile:target", targets: [
      { repositoryId: "repository:mission", generation: 2, contentHash: null },
      { repositoryId: "repository:scenario", generation: 3, contentHash: null },
    ], adapters });
    await adapters[0].commit("profile:target", "{}", 2);
    await expect(commitProductRestore(staged, adapters)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/changed after staging/u) });
  });
});

function sources() {
  return [
    { repositoryId: "repository:scenario", family: "scenario-foundry", schemaVersion: 3, generation: 9, recordCount: 3, serializedDocument: "{\"scenarios\":[1,2,3]}" },
    { repositoryId: "repository:mission", family: "mission-control-shell", schemaVersion: 2, generation: 4, recordCount: 8, serializedDocument: "{\"shell\":true}" },
  ] as const;
}

function fixture() {
  return createProductBackup({ id: "backup:profile-a", profileId: "profile:a", createdAt: NOW, repositories: sources() });
}

function adapter(repositoryId: string, generation: number, initial: string | null, failCommit = false): ProductRestoreAdapter {
  let current = { generation, serializedDocument: initial };
  return {
    repositoryId,
    validate: (text) => { JSON.parse(text); },
    snapshot: async () => ({ ...current }),
    commit: async (_profileId, serializedDocument, expectedGeneration) => {
      if (current.generation !== expectedGeneration) throw new Error("stale target generation");
      if (failCommit) throw new Error("durable write blocked");
      current = { generation: current.generation + 1, serializedDocument };
    },
    rollback: async (_profileId, snapshot) => { current = { ...snapshot }; },
  };
}
