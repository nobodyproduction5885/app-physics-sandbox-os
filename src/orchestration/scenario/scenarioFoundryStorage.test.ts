import { describe, expect, it } from "vitest";
import { hashCanonical } from "../../simulation/replay";
import {
  createScenarioFoundryStoredEnvelope,
  sealScenarioFoundryArtifact,
  validateScenarioFoundryStoredEnvelope,
} from "./scenarioFoundryStorage";

describe("Scenario Foundry storage migration", () => {
  it("migrates valid v1 compatibility history without reinterpreting it as retained documents", () => {
    const artifact = sealScenarioFoundryArtifact({
      kind: "replay",
      id: "replay:legacy-valid",
      scenarioId: "scenario:legacy",
      scenarioRevision: 3,
      scenarioGeneration: 2,
      scenarioContentHash: "fnv1a32:12345678",
      createdAt: "2026-08-24T20:00:00.000Z",
      payload: { replayId: "replay:legacy-valid" },
    });
    const migrated = validateScenarioFoundryStoredEnvelope(legacyEnvelope([artifact]));

    expect(migrated).toMatchObject({ schemaVersion: 3, artifacts: [artifact], portableInventory: null });
    expect(migrated.retainedDocuments).toEqual([]);
    expect(migrated.isolatedArtifacts).toEqual([]);
    expect(validateScenarioFoundryStoredEnvelope(migrated)).toEqual(migrated);
  });

  it("quarantines a malformed v1 artifact deterministically instead of publishing it", () => {
    const invalidArtifact = {
      kind: "execution",
      id: "invalid id with spaces",
      scenarioId: "scenario:legacy",
      scenarioRevision: 0,
      scenarioGeneration: 0,
      scenarioContentHash: "fnv1a32:12345678",
      artifactHash: "fnv1a32:deadbeef",
      createdAt: "2026-08-24T20:00:00.000Z",
      payload: { result: "not-authoritative" },
    };
    const migrated = validateScenarioFoundryStoredEnvelope(legacyEnvelope([invalidArtifact]));

    expect(migrated.artifacts).toEqual([]);
    expect(migrated.retainedDocuments).toEqual([]);
    expect(migrated.isolatedArtifacts).toEqual([{
      id: "legacy-artifact:0",
      legacyArtifactHash: "fnv1a32:deadbeef",
      reason: "Scenario Foundry retained artifact is malformed, forged, or stale.",
    }]);
  });

  it("retains schema-2 nested target state only as clearly identified compatibility history", () => {
    const targetArtifact = sealScenarioFoundryArtifact({
      kind: "package",
      id: "package-target:legacy-v2",
      scenarioId: "scenario:legacy-v2",
      scenarioRevision: 0,
      scenarioGeneration: 0,
      scenarioContentHash: "fnv1a32:12345678",
      createdAt: "2026-08-24T20:00:00.000Z",
      payload: { targetState: { generation: 1, documents: [], lastPlanHash: "fnv1a32:12345678" } },
    });
    const migrated = validateScenarioFoundryStoredEnvelope(schema2Envelope([targetArtifact]));
    expect(migrated).toMatchObject({ schemaVersion: 3, portableInventory: null, artifacts: [targetArtifact] });
    expect(migrated.isolatedArtifacts).toEqual([{
      id: "schema2-target-state:0",
      legacyArtifactHash: targetArtifact.artifactHash,
      reason: "Schema-2 nested target state retained as compatibility history; it is not silently promoted into schema-3 portable authority.",
    }]);
    expect(validateScenarioFoundryStoredEnvelope(migrated)).toEqual(migrated);
  });

  it("refuses unsafe nested keys before a v3 envelope can be committed", () => {
    const artifact = sealScenarioFoundryArtifact({
      kind: "replay",
      id: "replay:unsafe",
      scenarioId: "scenario:unsafe",
      scenarioRevision: 0,
      scenarioGeneration: 0,
      scenarioContentHash: "fnv1a32:12345678",
      createdAt: "2026-08-24T20:00:00.000Z",
      payload: JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
    });
    expect(() => createScenarioFoundryStoredEnvelope({
      profileId: "profile:unsafe",
      storageId: "storage:unsafe",
      repositoryId: "repository:unsafe",
      activeScenarioId: null,
      sessionGeneration: 0,
      outputGeneration: 0,
      records: [],
      artifacts: [artifact],
      retainedDocuments: [],
      portableInventory: null,
      isolatedArtifacts: [],
      updatedAt: "2026-08-24T20:00:00.000Z",
    })).toThrow("security or resource bounds");
  });
});

function legacyEnvelope(artifacts: readonly unknown[]): unknown {
  const content = {
    schemaVersion: 1 as const,
    profileId: "profile:legacy",
    storageId: "storage:legacy",
    repositoryId: "repository:legacy",
    activeScenarioId: null,
    sessionGeneration: 4,
    outputGeneration: 7,
    records: [],
    artifacts,
    updatedAt: "2026-08-24T20:00:00.000Z",
  };
  return {
    ...content,
    envelopeHash: hashCanonical({ version: "scenario-foundry.storage-envelope/1", envelope: content }),
  };
}

function schema2Envelope(artifacts: readonly unknown[]): unknown {
  const content = {
    schemaVersion: 2 as const,
    profileId: "profile:legacy-v2",
    storageId: "storage:legacy-v2",
    repositoryId: "repository:legacy-v2",
    activeScenarioId: null,
    sessionGeneration: 2,
    outputGeneration: 1,
    records: [],
    artifacts,
    retainedDocuments: [],
    isolatedArtifacts: [],
    updatedAt: "2026-08-24T20:00:00.000Z",
  };
  return {
    ...content,
    envelopeHash: hashCanonical({ version: "scenario-foundry.storage-envelope/2", envelope: content }),
  };
}
