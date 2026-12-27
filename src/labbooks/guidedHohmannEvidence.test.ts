import { describe, expect, it } from "vitest";
import {
  hashMissionExecutionResult,
  type MissionExecutionResult,
} from "../missions/execution";
import {
  createMissionArtifactDocument,
  createMissionArtifactRepository,
  type MissionArtifactRepository,
} from "../missions/persistence";
import {
  createEarthManeuverTimeline,
  executeEarthTransferMission,
  planEarthTransferMission,
  qualifyEarthManeuverTimeline,
  type PlannedEarthTransferMission,
} from "../missions/ui";
import { SI_UNIT_CONTEXT } from "../units";
import {
  createCanonicalGuidedHohmannPlan,
  createGuidedHohmannEvidenceReference,
  createGuidedHohmannEvidenceResolver,
  GUIDED_HOHMANN_INPUT,
  GUIDED_HOHMANN_MISSION_DEFINITION_HASH,
} from "./guidedHohmannEvidence";
import { createGuidedLabBook } from "./guidedLabs";
import { evaluateLabBookStep } from "./learnerProgress";

const timestamp = "2026-08-16T00:00:00.000Z";

describe("canonical guided Hohmann evidence", () => {
  it("completes from a real saved mounted execution with two impulses and numerical apoapsis evidence", async () => {
    const plan = createCanonicalGuidedHohmannPlan(
      "mission-execution:guided-real",
      "mission-plan:guided-real",
    );
    expect(plan.executionInput.missionDefinitionHash).toBe(GUIDED_HOHMANN_MISSION_DEFINITION_HASH);
    const result = await executeEarthTransferMission(plan, { now: () => timestamp });
    expect(result.execution.events.map((event) => event.type)).toEqual(["impulse", "impulse"]);
    expect(result.execution.evidence).toContainEqual(expect.objectContaining({
      metric: "apoapsis-radius",
      unitId: "si.kilometer",
      status: "available",
      executedValue: expect.any(Number),
    }));

    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    await saveExecution(repository, result.execution);
    const evaluation = evaluateLabBookStep(
      createBook(),
      "produce-evidence",
      createGuidedHohmannEvidenceResolver(await repository.list()),
    );
    expect(evaluation).toMatchObject({
      status: "satisfied",
      explanation: "Observed 2 matching events; required at least 2.",
      evidence: [{ referenceId: "learner-evidence", observedHash: expect.stringMatching(/^fnv1a32:/u) }],
    });
  });

  it("rejects a real completed execution from a different scientific definition", async () => {
    const plan = createMountedPlan({ ...GUIDED_HOHMANN_INPUT, targetRadiusKilometres: 40_000 },
      "mission-execution:wrong-definition", "mission-plan:wrong-definition");
    expect(plan.executionInput.missionDefinitionHash).not.toBe(GUIDED_HOHMANN_MISSION_DEFINITION_HASH);
    const result = await executeEarthTransferMission(plan, { now: () => timestamp });
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    await saveExecution(repository, result.execution);

    expect(evaluateLabBookStep(
      createBook(),
      "produce-evidence",
      createGuidedHohmannEvidenceResolver(await repository.list()),
    )).toMatchObject({ status: "unavailable", explanation: "Required event evidence is unavailable." });
  });

  it("rejects incomplete execution and an empty evidence repository", async () => {
    const plan = createCanonicalGuidedHohmannPlan(
      "mission-execution:guided-cancelled",
      "mission-plan:guided-cancelled",
    );
    const controller = new AbortController();
    controller.abort();
    const result = await executeEarthTransferMission(plan, { signal: controller.signal, now: () => timestamp });
    expect(result.execution.status).toBe("cancelled");
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    await saveExecution(repository, result.execution);

    for (const artifacts of [await repository.list(), []]) {
      expect(evaluateLabBookStep(
        createBook(),
        "produce-evidence",
        createGuidedHohmannEvidenceResolver(artifacts),
      )).toMatchObject({ status: "unavailable", explanation: "Required event evidence is unavailable." });
    }
  });

  it("rejects a hash-consistent result when numerical apoapsis evidence is unavailable", async () => {
    const plan = createCanonicalGuidedHohmannPlan(
      "mission-execution:guided-no-apoapsis",
      "mission-plan:guided-no-apoapsis",
    );
    const executed = await executeEarthTransferMission(plan, { now: () => timestamp });
    const withoutApoapsis = executed.execution.evidence.map((entry) => entry.metric === "apoapsis-radius"
      ? {
          ...entry,
          executedValue: null,
          signedError: null,
          absoluteError: null,
          relativeError: null,
          status: "unavailable" as const,
          explanation: "Apoapsis evidence was deliberately removed for this validation fixture.",
        }
      : entry);
    const candidate = { ...executed.execution, evidence: withoutApoapsis };
    const result: MissionExecutionResult = {
      ...candidate,
      resultHash: hashMissionExecutionResult(candidate),
    };
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    await saveExecution(repository, result);

    expect(evaluateLabBookStep(
      createBook(),
      "produce-evidence",
      createGuidedHohmannEvidenceResolver(await repository.list()),
    )).toMatchObject({ status: "unavailable", explanation: "Required event evidence is unavailable." });
  });
});

function createBook() {
  return createGuidedLabBook({
    guidedLabId: "guided:hohmann-transfer-v1",
    bookId: "book:guided-hohmann-test",
    unitContext: SI_UNIT_CONTEXT,
    evidenceReference: createGuidedHohmannEvidenceReference(),
    timestamp,
  });
}

function createMountedPlan(
  input: typeof GUIDED_HOHMANN_INPUT,
  executionId: string,
  missionPlanId: string,
): PlannedEarthTransferMission {
  const source = planEarthTransferMission(input);
  const qualified = qualifyEarthManeuverTimeline(
    source,
    createEarthManeuverTimeline(source),
    executionId,
    missionPlanId,
  );
  if (!qualified.ok) throw new Error(qualified.error);
  return qualified.value;
}

async function saveExecution(
  repository: MissionArtifactRepository,
  execution: MissionExecutionResult,
): Promise<void> {
  const artifact = createMissionArtifactDocument({
    id: `artifact:guided:${execution.id}`,
    kind: "execution-result",
    missionPlanId: execution.missionPlanId,
    createdAt: execution.startedAt,
    updatedAt: execution.completedAt ?? execution.startedAt,
    payload: execution,
  });
  await repository.save(artifact, null);
}
