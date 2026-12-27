import { describe, expect, it } from "vitest";
import { getChallengeDefinition } from "../catalog/challengeCatalog";
import {
  canUndoChallengeEdits,
  challengeControlRestriction,
  createActiveChallengeSession,
  isChallengeToolAllowed,
  isLaboratoryInteractionAllowed
} from "./challengeSession";

describe("challenge laboratory sessions", () => {
  it("maps catalog constraints to the mounted laboratory without changing normal-lab behavior", () => {
    const stableOrbit = getChallengeDefinition("stable-orbit");
    if (!stableOrbit) throw new Error("Stable Orbit challenge is required for this test.");
    const session = createActiveChallengeSession(stableOrbit);

    expect(isLaboratoryInteractionAllowed(session, "select")).toBe(true);
    expect(isLaboratoryInteractionAllowed(session, "create")).toBe(false);
    expect(isLaboratoryInteractionAllowed(session, "velocity")).toBe(true);
    expect(isLaboratoryInteractionAllowed(session, "measure")).toBe(true);
    expect(isChallengeToolAllowed(session, "change-gravity")).toBe(false);
    expect(challengeControlRestriction(session, "gravityExponent", "change-gravity")).toMatch(
      /locks this control/i
    );
    expect(challengeControlRestriction(session, "timestep", "change-timestep")).toBeNull();
    expect(canUndoChallengeEdits(session)).toBe(true);

    expect(isLaboratoryInteractionAllowed(null, "create")).toBe(true);
    expect(challengeControlRestriction(null, "gravityExponent", "change-gravity")).toBeNull();
  });
});
