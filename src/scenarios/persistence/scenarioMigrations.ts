import type { MissionPlanDocument } from "../../missions/model";
import {
  createScenarioDocument,
  type ScenarioDocument,
  type ScenarioHelperRegime,
  type ScenarioSource,
} from "../model";
import type { ScenarioRepository } from "./scenarioRepository";

export const MISSION_PLAN_V1_TO_SCENARIO_V1_MIGRATION = "scenario-foundry.mission-plan-v1-to-scenario-v1/1" as const;

export interface MissionPlanToScenarioMigrationInput {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly source: ScenarioSource;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly helperRegime: ScenarioHelperRegime;
  readonly migratedAt: string;
}

export interface ScenarioMigrationEvidence {
  readonly migrationId: typeof MISSION_PLAN_V1_TO_SCENARIO_V1_MIGRATION;
  readonly sourceSchema: "mission-plan/1";
  readonly targetSchema: "scenario-document/1";
  readonly sourceDocumentId: string;
  readonly targetDocumentId: string;
  readonly targetContentHash: string;
  readonly targetScientificDefinitionHash: string;
  readonly reinterpretations: readonly [];
}

export interface ScenarioMigrationCommitResult {
  readonly status: "migrated" | "already-current";
  readonly document: ScenarioDocument;
  readonly evidence: ScenarioMigrationEvidence;
}

export function migrateMissionPlanV1ToScenarioV1(
  missionPlan: MissionPlanDocument,
  input: MissionPlanToScenarioMigrationInput,
): { readonly document: ScenarioDocument; readonly evidence: ScenarioMigrationEvidence } {
  const document = createScenarioDocument({
    id: input.id,
    title: input.title,
    summary: input.summary,
    tags: input.tags,
    source: input.source,
    assumptions: input.assumptions,
    limitations: input.limitations,
    createdAt: input.migratedAt,
    model: { family: "planar-n-body", version: "scenario-foundry.planar/1", helperRegime: input.helperRegime },
    missionPlan,
  });
  return {
    document,
    evidence: {
      migrationId: MISSION_PLAN_V1_TO_SCENARIO_V1_MIGRATION,
      sourceSchema: "mission-plan/1",
      targetSchema: "scenario-document/1",
      sourceDocumentId: missionPlan.id,
      targetDocumentId: document.id,
      targetContentHash: document.contentHash,
      targetScientificDefinitionHash: document.scientificDefinitionHash,
      reinterpretations: [],
    },
  };
}

export async function commitMissionPlanV1Migration(
  repository: ScenarioRepository,
  missionPlan: MissionPlanDocument,
  input: MissionPlanToScenarioMigrationInput,
): Promise<ScenarioMigrationCommitResult> {
  const migrated = migrateMissionPlanV1ToScenarioV1(missionPlan, input);
  const existing = await repository.get(migrated.document.id);
  if (existing) {
    if (existing.contentHash !== migrated.document.contentHash ||
        existing.scientificDefinitionHash !== migrated.document.scientificDefinitionHash) {
      throw new Error(`Scenario migration target '${migrated.document.id}' already contains different authority.`);
    }
    return { status: "already-current", document: existing, evidence: migrated.evidence };
  }
  const committed = await repository.save(migrated.document, null, null);
  return { status: "migrated", document: committed, evidence: migrated.evidence };
}
