import { describe, expect, it } from "vitest";
import { applyScenarioAuthoringCommand } from "../../scenarios/authoring";
import { createBoundedEscapeCaptureScenario, createCustomOrbitalTransferScenario } from "../../scenarios/fixtures";
import {
  bindScenarioStudy,
  compareScenarioExecutions,
  compileScenarioExecution,
  createScenarioExecutionSourceEnvelope,
  createScenarioExecutionBranch,
  executeScenario,
  executeScenarioSynchronously,
  validateScenarioExecutionSourceEnvelope,
} from "./scenarioExecution";

const NOW = () => "2026-08-24T19:00:00.000Z";

describe("Scenario execution orchestration", () => {
  it("compiles both materially distinct scenarios deterministically into the accepted mission executor", () => {
    const scenarioA = createCustomOrbitalTransferScenario();
    const scenarioB = createBoundedEscapeCaptureScenario();
    const authorityA = compileScenarioExecution(scenarioA, "execution:scenario-a-general");
    const authorityARepeat = compileScenarioExecution(scenarioA, "execution:scenario-a-general");
    const authorityB = compileScenarioExecution(scenarioB, "execution:scenario-b-general");
    expect(authorityA).toEqual(authorityARepeat);
    expect(authorityA.authorityHash).not.toBe(authorityB.authorityHash);
    expect(authorityA.executionInput.commands).toHaveLength(2);
    expect(authorityB.executionInput.commands).toHaveLength(1);
    const resultA = executeScenarioSynchronously(authorityA, { now: NOW });
    const resultB = executeScenarioSynchronously(authorityB, { now: NOW });
    expect(resultA.status).toBe("completed");
    expect(resultB.status).toBe("completed");
    expect(resultA.replayHash).toMatch(/^fnv1a32:/u);
    expect(resultB.replayHash).toMatch(/^fnv1a32:/u);
  });

  it("retains resumable cancellation, branch evidence, Control/Variant truth, and exact study bindings", async () => {
    const scenario = createCustomOrbitalTransferScenario();
    const controlAuthority = compileScenarioExecution(scenario, "execution:scenario-control");
    const controller = new AbortController();
    const cancelled = await executeScenario(controlAuthority, {
      signal: controller.signal,
      now: NOW,
      onProgress: () => controller.abort(),
      yieldControl: async () => Promise.resolve(),
    });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelled.checkpoint).not.toBeNull();
    const resumed = await executeScenario(controlAuthority, { resume: cancelled.checkpoint!, now: NOW });
    expect(resumed.status).toBe("completed");
    const branch = createScenarioExecutionBranch(controlAuthority, resumed, "branch:scenario-control", NOW());
    expect(branch.sourceResultHash).toBe(resumed.resultHash);
    expect(branch.retainedSnapshot).not.toBe(resumed.snapshot);

    const firstManeuver = scenario.missionPlan.maneuvers[0];
    if (firstManeuver.kind !== "impulse") throw new Error("Scenario A fixture requires an impulse departure.");
    const variantScenario = applyScenarioAuthoringCommand(scenario, {
      schemaVersion: 1,
      type: "update-maneuver",
      maneuver: {
        ...firstManeuver,
        deltaVelocity: { x: 0, y: firstManeuver.deltaVelocity.y * 0.999 },
      },
    }, scenario.revision, scenario.generation, "2026-08-24T19:01:00.000Z");
    const variantAuthority = compileScenarioExecution(variantScenario, "execution:scenario-variant");
    const variant = executeScenarioSynchronously(variantAuthority, { now: NOW });
    const comparison = compareScenarioExecutions("comparison:control-variant", resumed, variant);
    expect(comparison.control.executionId).toBe(resumed.id);
    expect(comparison.variant.executionId).toBe(variant.id);
    const binding = bindScenarioStudy(scenario, controlAuthority, "uncertainty", "study:scenario-a", "fnv1a32:12345678");
    expect(binding.scenarioContentHash).toBe(scenario.contentHash);
    expect(() => bindScenarioStudy(variantScenario, controlAuthority, "optimization", "study:stale", "fnv1a32:12345678"))
      .toThrow(/stale/i);
  });

  it("compiles and executes a bounded finite-burn Scenario through the same general authority", () => {
    const source = createBoundedEscapeCaptureScenario();
    const sourceEngine = source.missionPlan.engines[0];
    const withFiniteEngine = applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "update-engine",
      engine: {
        ...sourceEngine,
        maximumContinuousBurnDuration: { ...sourceEngine.maximumContinuousBurnDuration, value: 20 },
      },
    }, source.revision, source.generation, "2026-08-24T19:01:30.000Z");
    const impulse = withFiniteEngine.missionPlan.maneuvers[0];
    if (impulse.kind !== "impulse") throw new Error("Scenario B fixture requires an impulse source maneuver.");
    const finite = applyScenarioAuthoringCommand(withFiniteEngine, {
      schemaVersion: 1,
      type: "update-maneuver",
      maneuver: {
        schemaVersion: impulse.schemaVersion,
        id: impulse.id,
        spacecraftId: impulse.spacecraftId,
        bodyId: impulse.bodyId,
        sequence: impulse.sequence,
        simulationTime: impulse.simulationTime,
        coreStep: impulse.coreStep,
        unitContextHash: impulse.unitContextHash,
        frame: impulse.frame,
        label: "Bounded deterministic finite injection",
        kind: "finite-burn",
        direction: { x: 0, y: 1 },
        throttle: 1,
        duration: 20,
      },
    }, withFiniteEngine.revision, withFiniteEngine.generation, "2026-08-24T19:02:00.000Z");
    const authority = compileScenarioExecution(finite, "execution:scenario-finite-burn");
    expect(authority.executionInput.commands).toEqual([
      expect.objectContaining({ command: expect.objectContaining({ type: "start-finite-burn" }) }),
    ]);
    const first = executeScenarioSynchronously(authority, { now: NOW });
    const second = executeScenarioSynchronously(authority, { now: NOW });
    expect(first).toEqual(second);
    expect(first).toMatchObject({ status: "completed", replayHash: expect.stringMatching(/^fnv1a32:/u) });
  });

  it("retains both exact source envelopes and rejects every stale or forged comparison binding", () => {
    const scenarioA = createCustomOrbitalTransferScenario();
    const scenarioB = createBoundedEscapeCaptureScenario();
    const authorityA = compileScenarioExecution(scenarioA, "execution:source-envelope-a");
    const authorityB = compileScenarioExecution(scenarioB, "execution:source-envelope-b");
    const resultA = executeScenarioSynchronously(authorityA, { now: NOW });
    const resultB = executeScenarioSynchronously(authorityB, { now: NOW });
    const sourceA = createScenarioExecutionSourceEnvelope({
      artifactId: resultA.id,
      artifactHash: "fnv1a32:12345678",
      authority: authorityA,
      result: resultA,
    });
    const sourceB = createScenarioExecutionSourceEnvelope({
      artifactId: resultB.id,
      artifactHash: "fnv1a32:87654321",
      authority: authorityB,
      result: resultB,
    });
    expect(validateScenarioExecutionSourceEnvelope(sourceA)).toEqual(sourceA);
    expect(sourceA).not.toMatchObject({
      scenarioId: sourceB.scenarioId,
      missionDefinitionHash: sourceB.missionDefinitionHash,
      unitContextHash: sourceB.unitContextHash,
    });
    const forgedValues: unknown[] = [
      { ...sourceA, scenarioRevision: sourceA.scenarioRevision + 1 },
      { ...sourceA, scenarioGeneration: sourceA.scenarioGeneration + 1 },
      { ...sourceA, scenarioContentHash: sourceB.scenarioContentHash },
      { ...sourceA, scenarioScientificDefinitionHash: sourceB.scenarioScientificDefinitionHash },
      { ...sourceA, missionPlanId: sourceB.missionPlanId },
      { ...sourceA, missionDefinitionHash: sourceB.missionDefinitionHash },
      { ...sourceA, unitContextHash: "units:forged:fnv1a32:00000000" },
      { ...sourceA, executionAuthorityHash: "fnv1a32:00000000" },
      { ...sourceA, executionResultHash: "fnv1a32:00000000" },
      { ...sourceA, replayHash: "fnv1a32:00000000" },
      { ...sourceA, envelopeHash: "fnv1a32:00000000" },
    ];
    for (const forged of forgedValues) {
      expect(() => validateScenarioExecutionSourceEnvelope(forged)).toThrow(/forged|stale|incompatible/u);
    }
  });
});
