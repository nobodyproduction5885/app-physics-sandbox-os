import React from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { launchpadOnboardingStorageKey, createOnboardingDocument, saveLaunchpadOnboarding, updateOnboardingDocument } from "../launchpad";
import { resetMissionControlOsStore, useMissionControlOsStore } from "../state/missionControlOsStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { LaunchpadPage } from "./LaunchpadPage";
import { MissionControlOsPage } from "./MissionControlOsPage";

describe("LaunchpadPage", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMissionControlOsStore();
    useLaboratoryUiStore.setState({ activeWorkspace: "launchpad", launchpadIntent: null });
  });

  it("shows one recommended blank-profile action with optional choices initially collapsed", () => {
    render(<LaunchpadPage />);
    expect(within(screen.getByRole("article", { name: "Recommended action" })).getByRole("button", { name: "Create a Scenario" })).toBeInTheDocument();
    const moreOptionsSummary = screen.getByText("More options");
    const moreOptions = moreOptionsSummary.closest("details");
    const technicalSummary = screen.getByText("Technical app details");
    const technical = technicalSummary.closest("details");
    if (!moreOptions || !technical) throw new Error("Expected native disclosure sections.");
    expect(moreOptions).not.toHaveAttribute("open");
    expect(technical).not.toHaveAttribute("open");
    expect(screen.getByText(/Document storage check:/i)).toBeInTheDocument();
    fireEvent.click(moreOptionsSummary);
    expect(moreOptions).toHaveAttribute("open");
    expect(within(moreOptions).getByRole("button", { name: "Installation and updates" })).toBeInTheDocument();
    fireEvent.click(technicalSummary);
    expect(technical).toHaveAttribute("open");
    fireEvent.click(moreOptionsSummary);
    expect(moreOptions).not.toHaveAttribute("open");
  });

  it("offers optional orientation in a reversible native disclosure", () => {
    render(<LaunchpadPage />);
    const summary = screen.getByText("Tips and preferences (optional)");
    const details = summary.closest("details");
    if (!details) throw new Error("Expected optional orientation disclosure.");
    expect(details).not.toHaveAttribute("open");
    fireEvent.click(summary);
    expect(details).toHaveAttribute("open");
    expect(within(details).getByRole("button", { name: "Mark orientation complete" })).toBeInTheDocument();
    expect(within(details).getByRole("checkbox", { name: /reopen the last exact document/i })).toBeInTheDocument();
    fireEvent.click(summary);
    expect(details).not.toHaveAttribute("open");
  });
  it("prefers exact recent work over new creation for a returning profile", () => {
    const state = useMissionControlOsStore.getState();
    const target = state.libraryIndex.entries.find((entry) => entry.repositoryId === "mission-authority");
    if (!target) throw new Error("Expected a source document.");
    useMissionControlOsStore.setState({ libraryIndex: { ...state.libraryIndex, entries: state.libraryIndex.entries.map((entry) =>
      entry.documentKey === target.documentKey ? { ...entry, repositoryId: "profile-user-repository", recentRank: 0 } : entry),
    } });
    render(<LaunchpadPage />);
    expect(within(screen.getByRole("article", { name: "Recommended action" })).getByRole("button", { name: "Open recent work" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create a Scenario" })).toBeInTheDocument();
  });
  it("renders a truthful blank-profile entry and routes create through Scenario Foundry authority", async () => {
    render(<LaunchpadPage />);

    expect(screen.getByRole("heading", { name: "What would you like to do?" })).toBeInTheDocument();
    expect(screen.getByText(/No active experiment is ready to continue/i)).toBeInTheDocument();
    expect(screen.queryByText("Release version")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Create a Scenario" }));
    await waitFor(() => expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("mission-control"));
    expect(useMissionControlOsStore.getState().selectedSection).toBe("foundry");
    expect(useLaboratoryUiStore.getState().launchpadIntent).toMatchObject({
      actionId: "launchpad.new-scenario",
      profileId: useMissionControlOsStore.getState().activeProfileId,
      targetId: null,
      expectedHash: null,
    });
  });

  it("uses real guided-book, import, update, and quick-open product destinations", async () => {
    const sourceBook = structuredClone(useMissionControlOsStore.getState().guidedBook);
    const sourceProgress = structuredClone(useMissionControlOsStore.getState().learnerProgress);
    const view = render(<LaunchpadPage />);
    fireEvent.click(screen.getByRole("button", { name: "Begin a guided example" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("books"));
    expect(screen.getByRole("status")).toHaveTextContent(new RegExp(sourceBook.id, "u"));
    expect(useMissionControlOsStore.getState().guidedBook).toEqual(sourceBook);
    expect(useMissionControlOsStore.getState().learnerProgress).toEqual(sourceProgress);

    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    view.rerender(<LaunchpadPage />);
    fireEvent.click(screen.getByText("More options"));
    fireEvent.click(screen.getByRole("button", { name: "Import a .pslab" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("packs"));

    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    view.rerender(<LaunchpadPage />);
    fireEvent.click(screen.getByRole("button", { name: "Installation and updates" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("offline"));

    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    view.rerender(<LaunchpadPage />);
    fireEvent.click(screen.getByRole("button", { name: "Quick Open" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().quickOpen.open).toBe(true));
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("mission-control");
  });

  it("routes complete-profile Restore directly and through the command palette to the mounted recovery surface", async () => {
    setDurableRecoveryAvailable();
    const direct = render(<LaunchpadPage />);
    fireEvent.click(screen.getByText("More options"));
    fireEvent.click(screen.getByRole("button", { name: "Restore a backup" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("diagnostics"));
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("mission-control");
    direct.unmount();

    const mounted = render(<MissionControlOsPage />);
    expect(await screen.findByRole("heading", { name: "Restore a complete backup" })).toBeInTheDocument();
    expect(screen.getByLabelText("Backup JSON")).toBeInTheDocument();
    mounted.unmount();

    resetMissionControlOsStore();
    setDurableRecoveryAvailable();
    useLaboratoryUiStore.setState({ activeWorkspace: "launchpad", launchpadIntent: null });
    render(<LaunchpadPage />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Launchpad commands" });
    fireEvent.change(within(dialog).getByLabelText("Search Launchpad commands"), { target: { value: "restore" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /Restore a backup/iu }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("diagnostics"));
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("mission-control");
  });

  it("reopens the exact persisted guided-book progress on Launchpad reload", async () => {
    await act(async () => {
      await expect(useMissionControlOsStore.getState().advanceGuidedBook()).resolves.toBe(true);
    });
    expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(1);

    resetMissionControlOsStore();
    render(<LaunchpadPage />);
    await waitFor(() => expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Begin a guided example" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("books"));
    expect(screen.getByRole("status")).toHaveTextContent(/progress-hohmann-default/iu);
  });

  it("does not substitute a same-title book with a different exact identity", () => {
    const state = useMissionControlOsStore.getState();
    useMissionControlOsStore.setState({ guidedBook: { ...state.guidedBook, id: "book-same-title-wrong-id" } });
    render(<LaunchpadPage />);
    expect(screen.getByRole("button", { name: "No exact compatible guided book is available." })).toBeDisabled();
  });

  it("keeps valid actions and all onboarding controls non-blocking when storage throws", async () => {
    const storageWrite = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("quota", "QuotaExceededError"); });
    render(<LaunchpadPage />);
    fireEvent.click(screen.getByRole("button", { name: "Create a Scenario" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().selectedSection).toBe("foundry"));
    expect(screen.getByRole("status")).toHaveTextContent(/volatile and was not saved/iu);
    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    fireEvent.click(screen.getByText("Tips and preferences (optional)"));
    fireEvent.click(screen.getByRole("checkbox", { name: /reopen the last exact document/i }));
    expect(screen.getByRole("status")).toHaveTextContent(/volatile session only/iu);
    fireEvent.click(screen.getByRole("button", { name: "Mark orientation complete" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss guide" }));
    fireEvent.click(screen.getByRole("button", { name: "Reset guide" }));
    expect(screen.getByRole("status")).toHaveTextContent(/volatile and was not saved/iu);
    storageWrite.mockRestore();
  });

  it("persists bounded onboarding preferences only inside the active profile", () => {
    render(<LaunchpadPage />);
    const profileId = useMissionControlOsStore.getState().activeProfileId;

    fireEvent.click(screen.getByRole("button", { name: "Toggle exact details" }));
    expect(screen.getByText("Release version")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Tips and preferences (optional)"));
    fireEvent.click(screen.getByRole("checkbox", { name: /reopen the last exact document/i }));

    const stored = localStorage.getItem(launchpadOnboardingStorageKey(profileId));
    expect(stored).toContain('"reopenPolicy":"last-exact-document"');
    expect(localStorage.getItem(launchpadOnboardingStorageKey("another-profile"))).toBeNull();
  });

  it("exposes every real Launchpad action through a focusable command palette and suppresses form shortcuts", () => {
    render(<LaunchpadPage />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Launchpad commands" })).toBeInTheDocument();
    const search = screen.getByLabelText("Search Launchpad commands");
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "template" } });
    expect(within(screen.getByRole("dialog", { name: "Launchpad commands" })).getByRole("button", { name: /Clone a qualified template/iu })).toBeInTheDocument();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Launchpad commands" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Tips and preferences (optional)"));
    const preference = screen.getByRole("checkbox", { name: /reopen the last exact document/i });
    preference.focus();
    fireEvent.keyDown(preference, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Launchpad commands" })).not.toBeInTheDocument();
  });

  it("reopens only an exact current document under the explicit saved policy", async () => {
    const state = useMissionControlOsStore.getState();
    const target = state.libraryIndex.entries.find((entry) => entry.repositoryId === "mission-authority");
    if (!target) throw new Error("Expected Mission authority.");
    useMissionControlOsStore.setState({
      libraryIndex: {
        ...state.libraryIndex,
        entries: state.libraryIndex.entries.map((entry) => entry.documentKey === target.documentKey
          ? { ...entry, repositoryId: "profile-user-repository", recentRank: 0 }
          : entry),
      },
    });
    const onboarding = updateOnboardingDocument(
      createOnboardingDocument(state.activeProfileId, "2026-08-27T12:00:00.000Z"),
      { reopenPolicy: "last-exact-document" },
      "2026-08-27T12:01:00.000Z",
    );
    saveLaunchpadOnboarding(localStorage, onboarding);

    render(<LaunchpadPage />);
    await waitFor(() => expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("mission-control"));
    expect(useMissionControlOsStore.getState().workspaceLayout.activeTabId).toBe(`tab:${target.documentKey}`);
  });

  it("opens exact recent and pinned shortcuts after their workspace publication changes session generation", async () => {
    const state = useMissionControlOsStore.getState();
    const target = state.libraryIndex.entries.find((entry) => entry.repositoryId === "mission-authority");
    if (!target) throw new Error("Expected Mission authority.");
    useMissionControlOsStore.getState().toggleLibraryPin(target.documentKey);
    const pinnedState = useMissionControlOsStore.getState();
    useMissionControlOsStore.setState({
      libraryIndex: {
        ...pinnedState.libraryIndex,
        entries: pinnedState.libraryIndex.entries.map((entry) => entry.documentKey === target.documentKey
          ? { ...entry, repositoryId: "profile-user-repository", recentRank: 0, pinned: true }
          : entry),
      },
    });
    const view = render(<LaunchpadPage />);
    fireEvent.click(screen.getByRole("button", { name: "Open recent work" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Opened exact/iu));
    expect(screen.getByRole("status")).not.toHaveTextContent(/authority changed/iu);

    act(() => useLaboratoryUiStore.getState().setActiveWorkspace("launchpad"));
    view.rerender(<LaunchpadPage />);
    fireEvent.click(screen.getByText("More options"));
    fireEvent.click(screen.getByRole("button", { name: "Open pinned work" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/Opened exact/iu));
    expect(screen.getByRole("status")).not.toHaveTextContent(/authority changed/iu);
  });
});

function setDurableRecoveryAvailable(): void {
  const state = useMissionControlOsStore.getState();
  useMissionControlOsStore.setState({
    offlineObservation: {
      ...state.offlineObservation,
      localProfileStorageAvailable: true,
      localProfileStorageProbe: "passed",
      indexedDbStorageAvailable: true,
      indexedDbStorageProbe: "passed",
    },
  });
}
