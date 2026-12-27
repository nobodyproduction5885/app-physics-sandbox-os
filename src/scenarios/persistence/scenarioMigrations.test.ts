import { describe, expect, it, vi } from "vitest";
import { createCustomOrbitalTransferScenario } from "../fixtures";
import { commitMissionPlanV1Migration, migrateMissionPlanV1ToScenarioV1 } from "./scenarioMigrations";
import { createScenarioRepository, type ScenarioPersistenceAdapter } from "./scenarioRepository";

describe("Scenario migrations", () => {
  it("migrates an exact mission-plan/1 fixture deterministically without reinterpretation", () => {
    const source = createCustomOrbitalTransferScenario();
    const input = {
      id: "scenario:migrated-mission",
      title: "Migrated mission",
      summary: "Explicit 3.0 mission-plan to 4.0 scenario migration.",
      tags: ["migrated"],
      source: { kind: "migrated" as const, label: "Physics Sandbox OS 3.0", uri: null, contentHash: source.missionPlan.source.sourceHash },
      assumptions: source.assumptions,
      limitations: source.limitations,
      helperRegime: "raising-transfer" as const,
      migratedAt: "2026-08-24T18:05:00.000Z",
    };
    const first = migrateMissionPlanV1ToScenarioV1(source.missionPlan, input);
    const second = migrateMissionPlanV1ToScenarioV1(source.missionPlan, input);
    expect(first).toEqual(second);
    expect(first.evidence).toMatchObject({
      sourceSchema: "mission-plan/1",
      targetSchema: "scenario-document/1",
      reinterpretations: [],
      targetContentHash: first.document.contentHash,
    });
    expect(first.document.missionPlan.unitContextHash).toBe(source.missionPlan.unitContextHash);
    expect(first.document.missionPlan.baseline.definitionHash).toBe(source.missionPlan.baseline.definitionHash);
  });

  it("commits atomically, treats exact repetition as idempotent, and refuses conflicting targets", async () => {
    const source = createCustomOrbitalTransferScenario();
    const input = {
      id: "scenario:migration-atomic",
      title: "Atomic migrated mission",
      summary: "Explicit atomic 3.0 mission-plan to 4.0 Scenario migration.",
      tags: ["migration"],
      source: { kind: "migrated" as const, label: "Physics Sandbox OS 3.0", uri: null, contentHash: source.missionPlan.source.sourceHash },
      assumptions: source.assumptions,
      limitations: source.limitations,
      helperRegime: "raising-transfer" as const,
      migratedAt: "2026-08-24T18:06:00.000Z",
    };
    const repository = createScenarioRepository();
    expect(await commitMissionPlanV1Migration(repository, source.missionPlan, input)).toMatchObject({ status: "migrated" });
    expect(await commitMissionPlanV1Migration(repository, source.missionPlan, input)).toMatchObject({ status: "already-current" });
    await expect(commitMissionPlanV1Migration(repository, source.missionPlan, { ...input, title: "Conflicting migration" })).rejects.toThrow(/different authority/u);

    const persistence: ScenarioPersistenceAdapter = { commit: vi.fn(async () => { throw new Error("simulated migration storage failure"); }) };
    const failing = createScenarioRepository({ repositoryId: "scenario-repository:migration-failure", persistence });
    await expect(commitMissionPlanV1Migration(failing, source.missionPlan, { ...input, id: "scenario:migration-failure" })).rejects.toThrow(/storage failure/u);
    expect(await failing.list({ includeRecoverable: true })).toEqual([]);
    expect(() => migrateMissionPlanV1ToScenarioV1(
      { ...source.missionPlan, schemaVersion: 999 } as unknown as typeof source.missionPlan,
      input,
    )).toThrow(/schemaVersion|invalid|unsupported/u);
  });
});
