import React from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLaboratoryUiStore, type LaboratoryWorkspace } from "../state/laboratoryUiStore";
import { LaboratoryHelp } from "./LaboratoryHelp";
import { LaboratoryHeader } from "./LaboratoryHeader";
import { LaboratoryWorkspaceRouter } from "./LaboratoryWorkspaceRouter";

vi.mock("./ChallengeGalaxyPage", () => ({ ChallengeGalaxyPage: () => <div data-testid="challenges-workspace" /> }));
vi.mock("./ComparisonWorkspacePage", () => ({ ComparisonWorkspacePage: () => <div data-testid="comparison-workspace" /> }));
vi.mock("./ExperimentStudioPage", () => ({ ExperimentStudioPage: () => <div data-testid="experiments-workspace" /> }));
vi.mock("./SweepLaboratoryPage", () => ({ SweepLaboratoryPage: () => <div data-testid="sweeps-workspace" /> }));
vi.mock("./UniverseStudioPage", () => ({ UniverseStudioPage: () => <div data-testid="studio-workspace" /> }));
vi.mock("./MissionControlOsPage", () => ({ MissionControlOsPage: () => <div data-testid="mission-control-workspace" /> }));
vi.mock("./LaunchpadPage", () => ({ LaunchpadPage: () => <div data-testid="launchpad-workspace" /> }));

const resetLaboratoryChrome = () => {
  useLaboratoryUiStore.setState({ activeWorkspace: "laboratory", helpOpen: false });
};

beforeEach(resetLaboratoryChrome);
afterEach(resetLaboratoryChrome);

describe("laboratory chrome", () => {
  it("exposes Start and every workspace in one labeled navigation group", () => {
    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    render(<LaboratoryHeader />);

    const navigation = screen.getByRole("navigation", { name: "Laboratory workspaces" });
    expect(within(navigation).getAllByRole("button")).toHaveLength(8);
    expect(within(navigation).getByRole("button", { name: "Start" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("group", { name: "Simulation playback" })).toBeInTheDocument();

    fireEvent.click(within(navigation).getByRole("button", { name: "Experiments" }));
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("experiments");
    expect(within(navigation).getByRole("button", { name: "Experiments" })).toHaveAttribute("aria-current", "page");
  });

  it("mounts each lazy workspace selected by the authoritative UI store", async () => {
    const view = render(<LaboratoryWorkspaceRouter />);
    expect(view.container).toBeEmptyDOMElement();
    const workspaces: Exclude<LaboratoryWorkspace, "laboratory">[] = [
      "launchpad", "studio", "experiments", "comparison", "sweeps", "mission-control", "challenges",
    ];
    for (const workspace of workspaces) {
      act(() => useLaboratoryUiStore.getState().setActiveWorkspace(workspace));
      expect(await screen.findByTestId(`${workspace}-workspace`)).toBeInTheDocument();
    }
  });

  it("opens a modal shortcut reference, traps backdrop clicks, and closes by all visible seams", () => {
    const view = render(<LaboratoryHelp />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => useLaboratoryUiStore.getState().setHelpOpen(true));
    const dialog = screen.getByRole("dialog", { name: "How the laboratory works" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByText("Run or pause the active orbital experiment")).toBeVisible();
    expect(screen.getByRole("button", { name: "Close help" })).toHaveFocus();

    fireEvent.mouseDown(dialog);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => useLaboratoryUiStore.getState().setHelpOpen(true));
    fireEvent.click(screen.getByRole("button", { name: "Close help" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    act(() => useLaboratoryUiStore.getState().setHelpOpen(true));
    const backdrop = screen.getByRole("dialog").parentElement;
    if (!backdrop) throw new Error("Help dialog backdrop is required.");
    fireEvent.mouseDown(backdrop);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.unmount();
  });
});
