import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { getChallengeDefinition } from "../challenges/catalog/challengeCatalog";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { UniverseToolbar } from "./UniverseToolbar";

beforeEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    playing: false,
    activeTool: "select",
    editPast: [],
    editFuture: []
  });
});

describe("UniverseToolbar", () => {
  it("shows every explicit interaction mode", () => {
    render(<UniverseToolbar />);

    expect(screen.getByRole("button", { name: /select/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /create/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /velocity/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /measure/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /pan/i })).toBeInTheDocument();
  });

  it("makes the selected tool visible", () => {
    render(<UniverseToolbar />);

    const create = screen.getByRole("button", { name: /create/i });
    fireEvent.click(create);

    expect(create).toHaveAttribute("aria-pressed", "true");
    expect(useUniverseStore.getState().activeTool).toBe("create");
  });

  it("disables edit history while the simulation is playing", () => {
    useUniverseStore.setState({ playing: true });
    render(<UniverseToolbar />);

    expect(screen.getByRole("button", { name: /undo/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /redo/i })).toBeDisabled();
    expect(screen.getByText(/pause to edit bodies/i)).toBeInTheDocument();
  });

  it("disables disallowed challenge tools while keeping safe navigation visible", () => {
    const stableOrbit = getChallengeDefinition("stable-orbit");
    if (!stableOrbit) throw new Error("Stable Orbit challenge is required for this test.");
    useLaboratoryUiStore.getState().startChallengeSession(stableOrbit);

    render(<UniverseToolbar />);

    expect(screen.getByRole("button", { name: /create/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /velocity/i })).toBeEnabled();
    expect(screen.getByRole("button", { name: /measure/i })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent(/stable orbit rules active/i);
  });
});
