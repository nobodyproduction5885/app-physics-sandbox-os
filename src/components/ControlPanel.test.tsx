import React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { getChallengeDefinition } from "../challenges/catalog/challengeCatalog";
import { ControlPanel } from "./ControlPanel";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";

beforeEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
});

afterEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.getState().setPlaybackSpeed(1);
});

describe("ControlPanel", () => {
  it("renders supported orbital controls and deterministic simulation actions", () => {
    render(<ControlPanel />);

    expect(screen.getByRole("heading", { name: /physics laws/i })).toBeInTheDocument();
    expect(screen.getByLabelText("G")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pause/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^step$/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Playback speed")).toBeInTheDocument();
    expect(screen.getByText("Simulation Time:")).toBeInTheDocument();
  });

  it("single-steps exactly once and pauses playback", () => {
    render(<ControlPanel />);

    fireEvent.click(screen.getByRole("button", { name: /^step$/i }));

    const state = useUniverseStore.getState();
    expect(state.playing).toBe(false);
    expect(state.stepCount).toBe(1);
    expect(state.simulationTime).toBeCloseTo(state.params.dt, 10);
    expect(screen.getByRole("button", { name: /^play$/i })).toBeInTheDocument();
  });

  it("updates bounded playback speed from the control", () => {
    render(<ControlPanel />);

    fireEvent.change(screen.getByLabelText("Playback speed"), {
      target: { value: "2.5" }
    });

    expect(useUniverseStore.getState().playbackSpeed).toBe(2.5);
  });

  it("hides polished controls for an imported experimental mode", () => {
    useUniverseStore.setState({ simulationType: "quantum", playing: false });

    render(<ControlPanel />);

    expect(screen.getByRole("alert")).toHaveTextContent(/experimental prototype loaded/i);
    expect(screen.queryByLabelText(/decoherence/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Playback speed")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /return to orbital laboratory/i })).toBeInTheDocument();
  });

  it("enforces active challenge physics locks and explains how to return to normal lab work", () => {
    const stableOrbit = getChallengeDefinition("stable-orbit");
    if (!stableOrbit) throw new Error("Stable Orbit challenge is required for this test.");
    useUniverseStore.getState().loadPreset("near-newtonian");
    const selectedBody = useUniverseStore.getState().bodies?.find((body) => !body.fixed);
    useUniverseStore.setState({ playing: false, selectedBodyId: selectedBody?.id ?? null });
    useLaboratoryUiStore.getState().startChallengeSession(stableOrbit);

    render(<ControlPanel />);

    expect(screen.getByLabelText("Gravity exponent")).toBeDisabled();
    expect(screen.getByLabelText("Collision policy")).toBeDisabled();
    expect(screen.getByLabelText("G")).toBeDisabled();
    expect(screen.getByLabelText("Time step (dt)")).toBeEnabled();
    expect(screen.getByLabelText("Continuous thrust X")).toBeDisabled();
    expect(screen.getByText(/stable orbit mission rules are active/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /leave challenge/i }));

    expect(useLaboratoryUiStore.getState().activeChallenge).toBeNull();
    expect(screen.getByLabelText("Gravity exponent")).toBeEnabled();
  });
});
