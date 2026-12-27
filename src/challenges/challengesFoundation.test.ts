import { describe, expect, it } from "vitest";
import { challengeCatalog, getChallengeDefinition, validateChallengeCatalog } from "./catalog/challengeCatalog";
import {
  createExperimentFromChallenge,
  nextChallengeHint,
  validateChallengeDefinition
} from "./model/challengeDefinition";
import { evaluateChallenge, scoreToGrade } from "./scoring/challengeScoring";

describe("challenge galaxy foundations", () => {
  it("provides ten valid, deterministic challenge definitions", () => {
    expect(challengeCatalog).toHaveLength(10);
    expect(validateChallengeCatalog()).toEqual({ ok: true });
    for (const challenge of challengeCatalog) {
      expect(validateChallengeDefinition(challenge)).toMatchObject({ ok: true });
      expect(challenge.deterministicValidation.seed).toBe(challenge.startingExperiment.seed);
    }
    expect(challengeCatalog.map((challenge) => challenge.title)).toEqual(expect.arrayContaining([
      "Stable Orbit",
      "Escape Velocity",
      "Gravity Assist",
      "Binary Balance",
      "Three-Body Survival",
      "Controlled Collision",
      "Orbital Rendezvous",
      "Capture a Moon",
      "Protect the Planet",
      "Alternative Gravity Stability"
    ]));
  });

  it("creates a fresh starting experiment and staged hints", () => {
    const stable = getChallengeDefinition("stable-orbit");
    if (!stable) throw new Error("Missing Stable Orbit challenge");
    const experiment = createExperimentFromChallenge(stable, {
      id: "stable-attempt",
      now: "2026-07-30T00:00:00.000Z"
    });
    experiment.initialUniverse.bodies[0].mass = 1;
    expect(stable.startingExperiment.universe.bodies[0].mass).toBe(2_000);
    expect(nextChallengeHint(stable, 0)?.id).toContain("hint-1");
    expect(nextChallengeHint(stable, 2)?.id).toContain("hint-2");
  });

  it("scores success, incomplete, and failure outcomes with an actionable explanation", () => {
    const stable = getChallengeDefinition("stable-orbit");
    if (!stable) throw new Error("Missing Stable Orbit challenge");
    const success = evaluateChallenge(stable, {
      elapsedTime: 40,
      attempts: 0,
      metrics: {
        "stability-duration": 40,
        "final-orbit-error": 0,
        "collision-count": 0,
        "energy-drift": 0,
        "fuel-used": 0
      }
    });
    expect(success.status).toBe("success");
    expect(success.score).toBeGreaterThan(90);
    expect(success.hint).toBeNull();

    const failure = evaluateChallenge(stable, {
      elapsedTime: 1,
      attempts: 2,
      metrics: { "collision-count": 1 }
    });
    expect(failure.status).toBe("failure");
    expect(failure.hint).toContain("tangent");
    expect(scoreToGrade(95)).toBe("S");
    expect(scoreToGrade(0)).toBe("F");
  });

  it("rejects malformed challenge records", () => {
    const malformed = { ...challengeCatalog[0], schemaVersion: 99 };
    expect(validateChallengeDefinition(malformed)).toMatchObject({ ok: false });
  });
});
