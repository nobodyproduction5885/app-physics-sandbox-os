import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { ChallengeGalaxyPage } from "./ChallengeGalaxyPage";

beforeEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  useLaboratoryUiStore.getState().setActiveWorkspace("challenges");
  useUniverseStore.getState().loadPreset("near-newtonian");
});

afterEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  useLaboratoryUiStore.getState().setActiveWorkspace("laboratory");
  useUniverseStore.getState().loadPreset("near-newtonian");
});

describe("ChallengeGalaxyPage challenge session", () => {
  it("persists the selected mission constraints before opening the shared laboratory", () => {
    render(<ChallengeGalaxyPage />);

    fireEvent.click(screen.getAllByRole("button", { name: /start stable orbit/i })[0]);

    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("laboratory");
    expect(useLaboratoryUiStore.getState().activeChallenge).toMatchObject({
      id: "stable-orbit",
      title: "Stable Orbit",
      lockedControls: ["gravityExponent", "collisionPolicy"]
    });
  });
});
