import { describe, expect, it } from "vitest";
import { createCustomOrbitalTransferScenario } from "../../scenarios";
import { compileScenarioExecution } from "./scenarioExecution";
import { runScenarioOptimizationStudy, runScenarioUncertaintyStudy } from "./scenarioFoundryStudies";

const NOW = "2026-08-24T23:00:00.000Z";
const RESUMED_AT = "2026-08-24T23:01:00.000Z";

describe("Scenario Foundry retained studies", () => {
  it("retains genuine partial cancellation, compatible resume, deterministic order, and pool invariance", async () => {
    const scenario = createCustomOrbitalTransferScenario();
    const authority = compileScenarioExecution(scenario, "execution:study-source");
    const cancellation = new AbortController();
    const partial = await runScenarioUncertaintyStudy({
      scenario,
      authority,
      timestamp: NOW,
      sampleCount: 6,
      workerCount: 1,
      seed: "seed:scenario-foundry",
      signal: cancellation.signal,
      onPartial: (result) => {
        if (result.samples.length >= 2) cancellation.abort();
      },
    });
    expect(partial.result.cancelled).toBe(true);
    expect(partial.result.samples.length).toBeGreaterThanOrEqual(2);
    expect(partial.result.samples.length).toBeLessThan(6);
    expect(partial.result.samples.map((sample) => sample.sampleIndex)).toEqual(
      [...partial.result.samples.map((sample) => sample.sampleIndex)].sort((left, right) => left - right),
    );

    const resumed = await runScenarioUncertaintyStudy({
      scenario,
      authority,
      timestamp: RESUMED_AT,
      definitionCreatedAt: partial.definition.createdAt,
      sampleCount: 6,
      workerCount: 2,
      seed: "seed:scenario-foundry",
      resume: partial.result,
    });
    expect(resumed.result).toMatchObject({ cancelled: false, startedAt: NOW, completedAt: RESUMED_AT });
    expect(resumed.result.samples.map((sample) => sample.sampleIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(new Set(resumed.result.samples.map((sample) => sample.sampleIndex))).toHaveLength(6);
    expect(resumed.binding).toMatchObject({
      scenarioId: scenario.id,
      scenarioContentHash: scenario.contentHash,
      scenarioGeneration: scenario.generation,
      executionAuthorityHash: authority.authorityHash,
    });

    const singlePool = await runScenarioUncertaintyStudy({
      scenario,
      authority,
      timestamp: RESUMED_AT,
      definitionCreatedAt: partial.definition.createdAt,
      sampleCount: 6,
      workerCount: 1,
      seed: "seed:scenario-foundry",
    });
    expect(singlePool.definitionHash).toBe(resumed.definitionHash);
    expect(singlePool.result.samples.map(({ sampleIndex, sampleId, seedToken, semanticStudyInputHash, appliedValuesHash }) =>
      ({ sampleIndex, sampleId, seedToken, semanticStudyInputHash, appliedValuesHash }))).toEqual(
      resumed.result.samples.map(({ sampleIndex, sampleId, seedToken, semanticStudyInputHash, appliedValuesHash }) =>
        ({ sampleIndex, sampleId, seedToken, semanticStudyInputHash, appliedValuesHash })),
    );
    await expect(runScenarioUncertaintyStudy({
      scenario,
      authority,
      timestamp: "2026-08-24T23:02:00.000Z",
      definitionCreatedAt: partial.definition.createdAt,
      sampleCount: 5,
      workerCount: 1,
      seed: "seed:scenario-foundry",
      resume: partial.result,
    })).rejects.toThrow(/definition hash|incompatible|exact current definition|provenance/u);
  }, 30_000);

  it("runs a bounded accepted optimization with exact candidates and a nondominated set", async () => {
    const scenario = createCustomOrbitalTransferScenario();
    const authority = compileScenarioExecution(scenario, "execution:optimization-source");
    const optimized = await runScenarioOptimizationStudy({
      scenario,
      authority,
      timestamp: NOW,
      steps: 3,
      workerCount: 2,
    });
    expect(optimized.result.candidates.map((candidate) => candidate.candidateIndex)).toEqual([0, 1, 2]);
    expect(optimized.result.candidates.every((candidate) => candidate.status === "completed")).toBe(true);
    expect(optimized.result.paretoCandidateIds.length).toBeGreaterThan(0);
    expect(optimized.result.globalOptimalityClaim).toBe(false);
    expect(optimized.binding.definitionHash).toBe(optimized.definitionHash);
  }, 30_000);
});
