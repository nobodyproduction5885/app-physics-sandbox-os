import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MissionControlOsPage } from "./MissionControlOsPage";
import {
  missionControlOsStorageKey,
  resetMissionControlOsStore,
  useMissionControlOsStore,
  type MissionControlPersistenceStorage,
} from "../state/missionControlOsStore";
import {
  createMissionArtifactDocument,
  createMissionArtifactRepository,
  type MissionArtifactRepository,
} from "../missions/persistence";
import {
  createEarthManeuverTimeline,
  createEarthTransferMissionPlanDocument,
  executeEarthTransferMission,
  planEarthTransferMission,
  qualifyEarthManeuverTimeline,
} from "../missions/ui";
import { createLabScriptEditorDocument } from "../labscript";
import { createCanonicalGuidedHohmannPlan } from "../labbooks";
import {
  authoredLabBookLabPackAdapter,
  evidenceReportLabPackAdapter,
  exportLabPack,
  labScriptLabPackAdapter,
} from "../labpacks";
import {
  cacheNameForVersion,
  getPwaBrowserRuntimeState,
  MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE,
  MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME,
  MISSION_CONTROL_ACTIVATION_STATE_KEY,
  MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
  missionControlServiceWorkerPath,
  precacheManifestPath,
  registerMissionControlServiceWorker,
} from "../pwa";

const { downloadPortableTextMock } = vi.hoisted(() => ({
  downloadPortableTextMock: vi.fn()
}));

vi.mock("./experimentBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./experimentBridge")>();
  return { ...actual, downloadPortableText: downloadPortableTextMock };
});

describe("MissionControlOsPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    resetMissionControlOsStore();
    downloadPortableTextMock.mockReset();
  });

  it("mounts the existing mission workspace and searches/opens derived library documents", () => {
    render(<MissionControlOsPage />);
    expect(screen.getByRole("heading", { name: "Mission Control operating workspace" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Mission Control" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Library" }));
    const search = screen.getByLabelText("Search Mission Control library");
    fireEvent.change(search, { target: { value: "LabScript" } });
    expect(screen.getByText("1 bounded library result.")).toBeInTheDocument();
    expect(screen.getByText("Mission Control LabScript")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open isolated workspace" }));
    expect(screen.getByRole("tab", { name: "LabScript" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByLabelText("LabScript source")).toBeInTheDocument();
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs).toHaveLength(2);
  });

  it("labels every LabScript statement family by its actual authority or execution disposition", () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "LabScript" }));
    const dispositions = screen.getByLabelText("LabScript statement execution dispositions");
    const entries = new Map(Array.from(dispositions.querySelectorAll("dt")).map((term) => [
      term.textContent,
      term.nextElementSibling?.textContent,
    ]));
    expect(entries).toEqual(new Map([
      ["units", "transactionally committed authority context"],
      ["body", "transactionally committed body document; preparation-only for numerical execution"],
      ["spacecraft", "transactionally committed spacecraft document; preparation-only for numerical execution"],
      ["maneuver", "add/remove commit maneuver documents; execute is intentionally prepared-not-executed"],
      ["run / step", "intentionally preparation-only retained commands; no implicit core advancement"],
      ["checkpoint", "transactionally committed checkpoint evidence"],
      ["measurement", "transactionally committed measurement definition; preparation-only for numerical execution"],
      ["comparison", "transactionally committed independent-arm comparison document; preparation-only for numerical execution"],
      ["sweep", "transactionally committed deterministic study definition; preparation-only for numerical execution"],
      ["assertion", "transaction gate; failure rolls back the complete candidate"],
      ["report", "transactionally committed report evidence"],
      ["export", "experiment, comparison, study, and Lab Pack prepare documents; Studio, mission, and report are typed unavailable"],
      ["numerical mission", "separate explicit action executes only the strictly validated MissionExecutionInput through the authoritative executor"],
    ]));
  });

  it("mounts and durably reopens exact imported scripts, books, and reports without singleton substitution", async () => {
    const values = new Map<string, string>();
    const storage: MissionControlPersistenceStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    };
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "component-profile")).toBe(true);
    const builtReport = await store.buildTraceableReport();
    expect(builtReport).not.toBeNull();
    if (!builtReport) return;
    const exactSource = "# component exact repository source\nlabscript 1;\nrun {duration: 7, seed: 29};\n";
    const exactBook = {
      ...store.guidedBook,
      id: "component-exact-book",
      title: "Component exact imported book",
      origin: "authored" as const,
    };
    const exactReport = {
      ...builtReport,
      id: "component-exact-report",
      title: "Component exact imported report",
    };
    const pack = exportLabPack({
      id: "pack-component-exact-script",
      title: "Component exact script",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T14:30:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [
        {
          kind: "labscript",
          adapter: labScriptLabPackAdapter,
          document: createLabScriptEditorDocument("component-exact-script", exactSource),
        },
        { kind: "lab-book", adapter: authoredLabBookLabPackAdapter, document: exactBook },
        { kind: "evidence-report", adapter: evidenceReportLabPackAdapter, document: exactReport },
      ],
    });
    store.setPackImportText(pack.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    await expect(store.commitPackImport()).resolves.toBe(true);
    expect(store.openLibraryDocument("labscript:component-exact-script")).toBe(true);

    const view = render(<MissionControlOsPage />);
    expect(screen.getByLabelText("LabScript source")).toHaveValue(exactSource);
    expect(screen.getByLabelText("LabScript source")).toHaveAttribute("readonly");
    expect(screen.getByText(/not relabeled as, or executed against, the singleton Earth-transfer authority/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Parse, analyze, and dry run" })).toBeDisabled();

    act(() => { store.openLibraryDocument("lab-book:component-exact-book"); });
    expect(screen.getByRole("heading", { name: "Component exact imported book" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Learner progress unavailable for imported book" })).toBeDisabled();
    expect(screen.getByText(/does not attach the singleton guided-book learner progress/i)).toBeInTheDocument();

    act(() => { store.openLibraryDocument("evidence-report:component-exact-report"); });
    expect(screen.getByText("Report ID").nextSibling).toHaveTextContent("component-exact-report");
    expect(screen.getByRole("button", { name: "Build from exact retained authority" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Preview JSON" }));
    expect(useMissionControlOsStore.getState().renderedReport?.content).toContain("component-exact-report");
    expect(store.persistShell()).toBe(true);
    view.unmount();

    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "component-profile")).toBe(true);
    render(<MissionControlOsPage />);
    expect(screen.getByText("Report ID").nextSibling).toHaveTextContent("component-exact-report");
    act(() => { useMissionControlOsStore.getState().activateWorkspaceTab("tab:labscript:component-exact-script"); });
    expect(screen.getByLabelText("LabScript source")).toHaveValue(exactSource);
    expect(screen.getAllByText("component-exact-script")).toHaveLength(2);
  });

  it("requires explicit confirmation before closing dirty work and restores it in a new session", async () => {
    render(<MissionControlOsPage />);
    await screen.findByText(/retained artifact\(s\)/iu);
    const before = useMissionControlOsStore.getState().workspaceLayout;
    const tab = before.tabs[0];
    act(() => {
      useMissionControlOsStore.setState({
        workspaceLayout: {
          ...before,
          tabs: before.tabs.map((candidate) => candidate.id === tab.id
            ? { ...candidate, dirtyState: "dirty", saveState: "pending", mutationRevision: candidate.mutationRevision + 1 }
            : candidate),
        },
      });
    });

    fireEvent.click(screen.getByRole("button", { name: `Close ${tab.title}` }));
    expect(screen.getByRole("alertdialog", { name: "Close workspace with pending state?" })).toBeInTheDocument();
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs).toHaveLength(before.tabs.length);
    fireEvent.click(screen.getByRole("button", { name: "Close and retain recovery" }));
    expect(useMissionControlOsStore.getState().workspaceLayout.closedTabs[0].tab.id).toBe(tab.id);

    fireEvent.click(screen.getByRole("button", { name: `Restore ${tab.title}` }));
    const restored = useMissionControlOsStore.getState().workspaceLayout.tabs.find((candidate) => candidate.id === tab.id);
    expect(restored).toMatchObject({ sessionGeneration: tab.sessionGeneration + 1, dirtyState: "dirty", saveState: "pending" });
  });

  it("supports keyboard palette/quick-open, Escape, and form-focus shortcut suppression", () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Library" }));
    const librarySearch = screen.getByLabelText("Search Mission Control library");
    librarySearch.focus();
    fireEvent.keyDown(librarySearch, { key: "k", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Mission Control commands" })).not.toBeInTheDocument();

    librarySearch.blur();
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const commandDialog = screen.getByRole("dialog", { name: "Mission Control commands" });
    expect(commandDialog).toBeInTheDocument();
    const commandSearch = screen.getByLabelText("Search Mission Control commands");
    expect(commandSearch).toHaveFocus();
    fireEvent.change(commandSearch, { target: { value: "Open LabScript" } });
    fireEvent.keyDown(commandSearch, { key: "Enter" });
    expect(screen.getByLabelText("LabScript source")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Mission Control commands" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByLabelText("Search Mission Control commands"), { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Mission Control commands" })).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    const quickSearch = screen.getByLabelText("Search quick open");
    fireEvent.change(quickSearch, { target: { value: "Execute a qualified" } });
    expect(screen.getByRole("option", { name: /Execute a qualified Hohmann transfer/i })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(quickSearch, { key: "ArrowDown" });
    fireEvent.keyDown(quickSearch, { key: "ArrowUp" });
    fireEvent.keyDown(quickSearch, { key: "Enter" });
    expect(screen.getByRole("tab", { name: "Lab Books" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Execute a qualified Hohmann transfer" })).toBeInTheDocument();
  });

  it("implements ARIA tab navigation, active-descendant listboxes, direct option activation, and focus wrapping", () => {
    render(<MissionControlOsPage />);
    const mission = screen.getByRole("tab", { name: "Mission" });
    mission.focus();
    fireEvent.keyDown(mission, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "Scenario Foundry" })).toHaveFocus();
    expect(screen.getByRole("tab", { name: "Scenario Foundry" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "Scenario Foundry" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Recovery & diagnostics" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Recovery & diagnostics" }), { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Offline & updates" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "Offline & updates" }), { key: "Home" });
    expect(mission).toHaveFocus();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = screen.getByRole("combobox", { name: "Search Mission Control commands" });
    expect(input).toHaveAttribute("aria-controls", "mission-command-results");
    expect(input.getAttribute("aria-activedescendant")).toMatch(/^mission-command-option-/u);
    const labScriptOption = screen.getByRole("option", { name: /Open LabScript/i });
    fireEvent.click(labScriptOption);
    expect(screen.getByLabelText("LabScript source")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const reopenedInput = screen.getByRole("combobox", { name: "Search Mission Control commands" });
    const options = screen.getAllByRole("option");
    options.at(-1)!.focus();
    fireEvent.keyDown(options.at(-1)!, { key: "Tab" });
    expect(reopenedInput).toHaveFocus();
    fireEvent.keyDown(reopenedInput, { key: "Tab", shiftKey: true });
    expect(options.at(-1)).toHaveFocus();
  });

  it("does not fabricate missing comparison records and mounts a validated generic repository inspector", () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Library" }));
    fireEvent.change(screen.getByLabelText("Search Mission Control library"), { target: { value: "Control / Variant" } });
    expect(screen.getByText("0 bounded library results.")).toBeInTheDocument();
    expect(screen.getByText(/kinds without a specialized editor open in a bounded read-only repository inspector/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Search Mission Control library"), { target: { value: "speed" } });
    fireEvent.click(screen.getByRole("button", { name: "Inspect repository document" }));
    expect(screen.getByRole("heading", { name: /speed/i })).toBeInTheDocument();
    expect(screen.getByLabelText("Repository document metadata")).toHaveTextContent("extension");
    expect(screen.getByLabelText("Repository document metadata")).toHaveTextContent("builtin.speed");
    expect(screen.getByLabelText("Repository document JSON")).toHaveTextContent("builtin.speed");
    fireEvent.click(screen.getByRole("button", { name: "Download exact JSON" }));
    expect(downloadPortableTextMock).toHaveBeenCalledWith(
      "repository-document.json",
      expect.stringContaining('"id":"builtin.speed"'),
      "application/json",
    );
  });

  it("renders parser diagnostics and preserves atomic LabScript state after a failed assertion", async () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "LabScript" }));
    fireEvent.click(screen.getByRole("button", { name: "Parse, analyze, and dry run" }));
    expect(screen.getByText("Compiled operations").nextSibling).toHaveTextContent("6");
    expect(screen.getByText(/retains qualified units, bodies, spacecraft, maneuver preparations/i)).toBeInTheDocument();
    expect(screen.getByText("Manual / scripted preparation").nextSibling).toHaveTextContent("match");

    fireEvent.click(screen.getByRole("button", { name: "Commit qualified mission transaction" }));
    await waitFor(() => expect(screen.getByText("Last execution").nextSibling).toHaveTextContent("completed"));
    expect(screen.getByText("Retained mission commands").nextSibling).toHaveTextContent("5");
    expect(screen.getByText("Prepared body drafts").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("Checkpoint evidence").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("Report evidence").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("Mission plan").nextSibling).toHaveTextContent("mission-plan:earth-hohmann");

    const source = screen.getByLabelText("LabScript source");
    const invalidAssertion = useMissionControlOsStore.getState().scriptEditor.current.source
      .replace('body {action: "create"', 'body {action: "replace"')
      .replace('id: "after-run"', 'id: "after-run-2"')
      .replace("value: 4", "value: 999");
    fireEvent.change(source, {
      target: { value: invalidAssertion }
    });
    fireEvent.click(screen.getByRole("button", { name: "Commit qualified mission transaction" }));
    await waitFor(() => expect(screen.getByText("Last execution").nextSibling).toHaveTextContent("assertion-failed"));
    expect(screen.getByText("Retained mission commands").nextSibling).toHaveTextContent("5");
  });

  it("exercises pack staging, learner-independent progress, and traceable report export", async () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Lab Packs" }));
    fireEvent.click(screen.getByRole("button", { name: "Export guided lab pack" }));
    expect(screen.getByText("Aggregate hash").nextSibling).toHaveTextContent(/^fnv1a32:/u);
    fireEvent.click(screen.getByRole("button", { name: "Validate and stage" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Commit staged import" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Commit staged import" }));
    await waitFor(() => expect(screen.getByText("Imported documents").nextSibling).toHaveTextContent("0"));
    expect(screen.getByText("Active repository documents").nextSibling).toHaveTextContent("3");

    fireEvent.click(screen.getByRole("tab", { name: "Lab Books" }));
    const sourceBookRevision = useMissionControlOsStore.getState().guidedBook.revision;
    fireEvent.click(screen.getByRole("button", { name: "Evaluate understand-assumptions" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Evaluate produce-evidence" })).toBeInTheDocument());
    useMissionControlOsStore.setState({ guidedEvidenceRepository: await repositoryWithApoapsisEvidence() });
    fireEvent.click(screen.getByRole("button", { name: "Evaluate produce-evidence" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Evaluate interpret-evidence" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Evaluate interpret-evidence" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Guided lab complete" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Guided lab complete" })).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent("Learner progress revision 3");
    expect(useMissionControlOsStore.getState().guidedBook.revision).toBe(sourceBookRevision);

    useMissionControlOsStore.setState({ guidedEvidenceRepository: emptyMissionArtifactRepository() });
    fireEvent.click(screen.getByRole("tab", { name: "Reports" }));
    fireEvent.click(screen.getByRole("button", { name: "Build from exact retained authority" }));
    await waitFor(() => expect(screen.getByText("Sources").nextSibling).toHaveTextContent("1"));
    expect(screen.getByRole("status")).toHaveTextContent("qualified atomic LabScript mission-preparation evidence");
    fireEvent.click(screen.getByRole("button", { name: "Preview CSV" }));
    expect(screen.getByText("Exact report hash").nextSibling).toHaveTextContent(/^fnv1a32:/u);
    expect(screen.getByText(/source_hashes/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Download rendered report" }));
    expect(downloadPortableTextMock).toHaveBeenCalledWith(
      expect.stringMatching(/\.csv$/u),
      expect.stringContaining("source_hashes"),
      "text/csv;charset=utf-8"
    );
  });

  it("builds a mounted report from the exact retained random-ID mission execution", async () => {
    const retained = await repositoryWithRandomExecutedMission();
    useMissionControlOsStore.setState({ guidedEvidenceRepository: retained.repository });
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Reports" }));
    fireEvent.click(screen.getByRole("button", { name: "Build from exact retained authority" }));

    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(
      `newest compatible completed execution artifact '${retained.executionArtifactId}'`,
    ));
    expect(screen.getByText("Sources").nextSibling).toHaveTextContent("2");
    expect(useMissionControlOsStore.getState().report?.references[0]).toMatchObject({
      kind: "mission-artifact",
      documentId: retained.executionArtifactId,
    });
    expect(useMissionControlOsStore.getState().reportStatus).not.toMatch(/mission-preparation evidence/u);
  });

  it("mounts repository organization and staged whole-library recovery controls", async () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Library" }));
    fireEvent.change(screen.getByLabelText("Search Mission Control library"), { target: { value: "Mission Control LabScript" } });
    const tags = screen.getByLabelText(/Comma-separated tags for Mission Control LabScript/i);
    fireEvent.change(tags, { target: { value: "science, transfer" } });
    fireEvent.click(screen.getByRole("button", { name: "Save tags" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to Mission core" }));
    expect(screen.getByText(/Tags: science, transfer/u)).toBeInTheDocument();
    expect(screen.getByText(/Collections: collection:mission-core/u)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(screen.getByText("0 bounded library results.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Include archived organization entries" }));
    expect(screen.getByText("Mission Control LabScript")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Prepare whole-library backup" }));
    expect(screen.getByLabelText("Whole-library backup JSON")).not.toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Validate and stage restore" }));
    expect(screen.getByText(/source remains unchanged/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Commit staged restore durably" }));
    await waitFor(() => expect(screen.getAllByRole("status").some((status) => /committed atomically and durably/u.test(status.textContent ?? ""))).toBe(true));
  });

  it("exports the bounded heterogeneous repository inventory", () => {
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Lab Packs" }));
    expect(screen.getByText("Active repository documents").nextSibling).toHaveTextContent("3");
    fireEvent.click(screen.getByRole("button", { name: "Export supported repository documents" }));
    expect(screen.getByText("Aggregate hash").nextSibling).toHaveTextContent(/^fnv1a32:/u);
    expect(useMissionControlOsStore.getState().packExport?.text).toContain('"kind":"labscript"');
    expect(useMissionControlOsStore.getState().packExport?.text).toContain('"kind":"extension"');
    expect(useMissionControlOsStore.getState().packExport?.text).toContain('"kind":"immutable-catalog"');
  });

  it("mounts explicit same-repository conflict review and commits an unchanged durable skip plan", async () => {
    const values = new Map<string, string>();
    const storage: MissionControlPersistenceStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    };
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "component-pack-noop")).toBe(true);
    const before = await store.packTarget.readInventory();
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Lab Packs" }));
    fireEvent.click(screen.getByRole("button", { name: "Export supported repository documents" }));
    fireEvent.click(screen.getByRole("button", { name: "Validate and stage" }));

    const resolution = await screen.findByRole("combobox", {
      name: "Resolution for labscript:mission-control-script-editor",
    });
    expect(screen.getByText("Conflicts").nextSibling).toHaveTextContent("1");
    expect(screen.getByText("Exact deduplications").nextSibling).toHaveTextContent("2");
    expect(resolution).toHaveTextContent("clone");
    expect(resolution).toHaveTextContent("skip");
    expect(resolution).toHaveTextContent("cancel");
    expect(resolution).not.toHaveTextContent("replace");
    expect(screen.getByRole("button", { name: "Apply conflict resolutions" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Commit staged import" })).toBeDisabled();

    fireEvent.change(resolution, { target: { value: "skip" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply conflict resolutions" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Commit staged import" })).toBeEnabled());
    expect(screen.getByText("Staged operations").nextSibling).toHaveTextContent("0");
    expect(screen.getByText("Explicit skips").nextSibling).toHaveTextContent("1");
    expect(screen.getByRole("status")).toHaveTextContent(/0 atomic operation.*1 explicit skip/u);

    fireEvent.click(screen.getByRole("button", { name: "Commit staged import" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/committed durably.*component-pack-noop.*generation 0/u));
    expect(await store.packTarget.readInventory()).toEqual(before);
    const persisted = JSON.parse(values.get(missionControlOsStorageKey("component-pack-noop"))!) as {
      packInventoryDocuments: unknown;
    };
    expect(persisted.packInventoryDocuments).toEqual(before.documents);
  });

  it("clones the actual built-in LabScript and durably round-trips the independent repository document", async () => {
    const values = new Map<string, string>();
    const storage: MissionControlPersistenceStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    };
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "component-built-in-clone")).toBe(true);
    const sourceId = "mission-control-script-editor";
    const cloneId = "mission-control-script-independent";
    const changedSource = "# independent imported clone\nlabscript 1;\nrun {duration: 9, seed: 41};\n";
    const original = store.packInventoryDocuments.find(
      (document) => document.kind === "labscript" && document.id === sourceId,
    );
    expect(original).toMatchObject({ builtIn: true, mutability: "mutable" });
    const originalHash = original!.contentHash;
    const pack = exportLabPack({
      id: "pack-built-in-script-conflict",
      title: "Built-in script conflict",
      packVersion: "1.0.0",
      createdAt: "2026-08-17T14:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{
        kind: "labscript",
        adapter: labScriptLabPackAdapter,
        document: createLabScriptEditorDocument(sourceId, changedSource),
      }],
    });
    store.setPackImportText(pack.text);

    const view = render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Lab Packs" }));
    fireEvent.click(screen.getByRole("button", { name: "Validate and stage" }));
    const resolution = await screen.findByRole("combobox", { name: `Resolution for labscript:${sourceId}` });
    expect(Array.from(resolution.querySelectorAll("option"), (option) => option.value)).toEqual([
      "", "clone", "skip", "cancel",
    ]);
    fireEvent.change(resolution, { target: { value: "clone" } });
    fireEvent.change(screen.getByRole("textbox", { name: `Clone ID for labscript:${sourceId}` }), {
      target: { value: cloneId },
    });
    fireEvent.click(screen.getByRole("button", { name: "Apply conflict resolutions" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Commit staged import" })).toBeEnabled());
    expect(screen.queryByText("The clone ID collides with another staged operation.")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: `Clone ID for labscript:${sourceId}` })).not.toHaveAttribute(
      "aria-invalid",
    );
    fireEvent.click(screen.getByRole("button", { name: "Commit staged import" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().packInventoryDocuments.some(
      (document) => document.kind === "labscript" && document.id === cloneId,
    )).toBe(true));

    const committed = useMissionControlOsStore.getState();
    const retainedOriginal = committed.packInventoryDocuments.find(
      (document) => document.kind === "labscript" && document.id === sourceId,
    );
    const retainedClone = committed.packInventoryDocuments.find(
      (document) => document.kind === "labscript" && document.id === cloneId,
    );
    expect(retainedOriginal).toMatchObject({ builtIn: true, contentHash: originalHash });
    expect(retainedClone).toMatchObject({ builtIn: false, mutability: "mutable" });
    expect(retainedClone?.contentHash).not.toBe(originalHash);
    expect(retainedClone?.document).toMatchObject({ id: cloneId, current: { source: changedSource } });
    expect(committed.persistShell()).toBe(true);
    view.unmount();

    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "component-built-in-clone")).toBe(true);
    const restored = useMissionControlOsStore.getState();
    expect(restored.openLibraryDocument(`labscript:${cloneId}`)).toBe(true);
    const restoredView = render(<MissionControlOsPage />);
    expect(screen.getByLabelText("LabScript source")).toHaveValue(changedSource);
    expect(screen.getByLabelText("LabScript source")).toHaveAttribute("readonly");
    expect(useMissionControlOsStore.getState().packInventoryDocuments.find(
      (document) => document.kind === "labscript" && document.id === cloneId,
    )?.contentHash).toBe(retainedClone?.contentHash);
    restoredView.unmount();

    const roundTrip = exportLabPack({
      id: "pack-independent-script-round-trip",
      title: "Independent script round trip",
      packVersion: "1.0.0",
      createdAt: "2026-08-17T14:01:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{
        kind: "labscript",
        adapter: labScriptLabPackAdapter,
        document: retainedClone!.document as never,
      }],
    });
    resetMissionControlOsStore();
    const independentStorage = new Map<string, string>();
    const independentPersistence: MissionControlPersistenceStorage = {
      getItem: (key) => independentStorage.get(key) ?? null,
      setItem: (key, value) => { independentStorage.set(key, value); },
    };
    expect(useMissionControlOsStore.getState().persistShell(independentPersistence, "independent-profile")).toBe(true);
    useMissionControlOsStore.getState().setPackImportText(roundTrip.text);
    await expect(useMissionControlOsStore.getState().stagePackImport()).resolves.toBe(true);
    await expect(useMissionControlOsStore.getState().commitPackImport()).resolves.toBe(true);
    const independentlyImported = useMissionControlOsStore.getState().packInventoryDocuments.find(
      (document) => document.kind === "labscript" && document.id === cloneId,
    );
    expect(independentlyImported).toMatchObject({
      contentHash: retainedClone?.contentHash,
      document: { id: cloneId, current: { source: changedSource } },
    });
    expect(independentlyImported?.document).not.toBe(retainedClone?.document);
  });

  it("collects a deep-independent clone ID before restaging a mutable conflict", async () => {
    const values = new Map<string, string>();
    const storage: MissionControlPersistenceStorage = {
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => { values.set(key, value); },
    };
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "component-pack-clone")).toBe(true);
    const sourceId = "component-conflict-script";
    const original = exportLabPack({
      id: "pack-component-conflict-original",
      title: "Component conflict original",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T15:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{
        kind: "labscript",
        adapter: labScriptLabPackAdapter,
        document: createLabScriptEditorDocument(sourceId, "labscript 1;\nrun {duration: 2, seed: 3};\n"),
      }],
    });
    store.setPackImportText(original.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    await expect(store.commitPackImport()).resolves.toBe(true);
    const conflicting = exportLabPack({
      id: "pack-component-conflict-newer",
      title: "Component conflict newer",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T15:01:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{
        kind: "labscript",
        adapter: labScriptLabPackAdapter,
        document: createLabScriptEditorDocument(sourceId, "labscript 1;\nrun {duration: 8, seed: 13};\n"),
      }],
    });
    store.setPackImportText(conflicting.text);

    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Lab Packs" }));
    fireEvent.click(screen.getByRole("button", { name: "Validate and stage" }));
    const resolution = await screen.findByRole("combobox", { name: `Resolution for labscript:${sourceId}` });
    expect(resolution).toHaveTextContent("clone");
    expect(resolution).toHaveTextContent("replace");
    fireEvent.change(resolution, { target: { value: "clone" } });
    const cloneId = screen.getByRole("textbox", { name: `Clone ID for labscript:${sourceId}` });
    expect(screen.getByRole("button", { name: "Apply conflict resolutions" })).toBeDisabled();
    fireEvent.change(cloneId, { target: { value: "__proto__" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/safe clone ID/u);
    expect(screen.getByRole("button", { name: "Apply conflict resolutions" })).toBeDisabled();
    fireEvent.change(cloneId, { target: { value: "component-conflict-script-copy" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply conflict resolutions" }));

    await waitFor(() => expect(screen.getByRole("button", { name: "Commit staged import" })).toBeEnabled());
    expect(useMissionControlOsStore.getState().stagedPack?.operations).toEqual([
      expect.objectContaining({
        action: "insert",
        sourceId,
        id: "component-conflict-script-copy",
      }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Commit staged import" }));
    await waitFor(() => expect(useMissionControlOsStore.getState().packInventoryDocuments.some(
      (document) => document.id === "component-conflict-script-copy",
    )).toBe(true));
  });

  it("labels runtime PWA state truthfully and exposes only a non-mutating update preview", async () => {
    const removeEventListener = vi.fn();
    vi.stubGlobal("matchMedia", vi.fn(() => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }) as MediaQueryList));
    render(<MissionControlOsPage />);
    fireEvent.click(screen.getByRole("tab", { name: "Offline & updates" }));
    await waitFor(() => expect(screen.getByText("Observed runtime control").nextSibling).toHaveTextContent("not observed"));
    expect(screen.getByText("Reduced motion preference").nextSibling).toHaveTextContent("reduce (native media query matched)");
    expect(screen.getByText(/without activating, reloading, or overwriting work/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Preview update safety contract" }));
    expect(screen.getByText("Contract phase").nextSibling).toHaveTextContent("reload-ready");
    expect(removeEventListener).not.toHaveBeenCalled();
  });

  it("does not report a waiting current graph as active while the prior controller remains in control", async () => {
    const policy = useMissionControlOsStore.getState().pwaPolicy;
    const currentVersion = policy.assetVersion;
    const priorVersion = "3.0.0-graph-1111111111111111";
    const currentCacheName = cacheNameForVersion(currentVersion);
    const priorCacheName = cacheNameForVersion(priorVersion);
    const currentRuntimePath = `/assets/runtime-${currentVersion}.js`;
    const priorRuntimePath = `/assets/runtime-${priorVersion}.js`;
    const currentCachedPaths = [...policy.assets.map((asset) => asset.path), currentRuntimePath];
    const priorCachedPaths = [
      "/",
      "/index.html",
      "/manifest.webmanifest",
      "/mission-control-icon.svg",
      precacheManifestPath(priorVersion),
      priorRuntimePath,
    ];
    let activationState: {
      schemaVersion: number;
      phase: "active" | "pending";
      activeCacheName: string | null;
      previousActiveCacheName: string | null;
      pendingCacheName: string | null;
    } = {
      schemaVersion: 1,
      phase: "active",
      activeCacheName: priorCacheName,
      previousActiveCacheName: null,
      pendingCacheName: null,
    };
    let controller = {
      scriptURL: `https://mission.test${missionControlServiceWorkerPath(priorVersion)}`,
      postMessage: vi.fn(),
    };
    let waitingStateChange: EventListener | null = null;
    const waitingWorker = {
      scriptURL: `https://mission.test${missionControlServiceWorkerPath(currentVersion)}`,
      postMessage: vi.fn(),
      addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "statechange") {
          waitingStateChange = typeof listener === "function"
            ? listener
            : (event: Event) => listener.handleEvent(event);
        }
      }),
    };
    const registration = {
      waiting: waitingWorker as unknown as ServiceWorker | null,
      installing: null as ServiceWorker | null,
      addEventListener: vi.fn(),
    };
    let controllerChange: EventListener | null = null;
    let runtimeMessage: EventListener | null = null;
    const serviceWorker = {
      get controller() { return controller; },
      register: vi.fn(async () => registration),
      addEventListener: vi.fn((type: string, listener: EventListenerOrEventListenerObject) => {
        if (type === "controllerchange") {
          controllerChange = typeof listener === "function"
            ? listener
            : (event: Event) => listener.handleEvent(event);
        } else if (type === "message") {
          runtimeMessage = typeof listener === "function"
            ? listener
            : (event: Event) => listener.handleEvent(event);
        }
      }),
    };
    const emitRuntimeMessage = (source: unknown, data: unknown) => {
      const event = new MessageEvent("message", { data });
      Object.defineProperty(event, "source", { configurable: true, value: source });
      runtimeMessage?.(event);
    };
    const requestPath = (request: unknown): string => {
      if (typeof request === "string") return new URL(request, "https://mission.test").pathname;
      if (request instanceof Request) return new URL(request.url).pathname;
      throw new Error("Unsupported cache request in component fixture.");
    };
    const assetCache = (assetVersion: string, cachedPaths: readonly string[], runtimePath: string) => ({
      keys: vi.fn(async () => cachedPaths.map((path) => new Request(`https://mission.test${path}`))),
      match: vi.fn(async (request: unknown) => requestPath(request) === precacheManifestPath(assetVersion)
        ? new Response(JSON.stringify({ schemaVersion: 1, assetVersion, assets: [runtimePath] }))
        : undefined),
    });
    const currentCache = assetCache(currentVersion, currentCachedPaths, currentRuntimePath);
    const priorCache = assetCache(priorVersion, priorCachedPaths, priorRuntimePath);
    const activationCache = {
      keys: vi.fn(async () => []),
      match: vi.fn(async (request: unknown) => requestPath(request) === MISSION_CONTROL_ACTIVATION_STATE_KEY
        ? new Response(JSON.stringify(activationState))
        : undefined),
    };
    const cacheStorage = {
      keys: vi.fn(async () => [
        MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME,
        priorCacheName,
        currentCacheName,
      ]),
      open: vi.fn(async (name: string) => {
        if (name === MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME) return activationCache;
        if (name === priorCacheName) return priorCache;
        if (name === currentCacheName) return currentCache;
        throw new Error(`Unexpected cache ${name}.`);
      }),
    };
    const serviceWorkerDescriptor = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
    const cachesDescriptor = Object.getOwnPropertyDescriptor(globalThis, "caches");
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: serviceWorker });
    Object.defineProperty(globalThis, "caches", { configurable: true, value: cacheStorage });

    try {
      await registerMissionControlServiceWorker(
        { serviceWorker: serviceWorker as unknown as ServiceWorkerContainer },
        null,
      );
      act(() => {
        emitRuntimeMessage(controller, {
          type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
          assetVersion: priorVersion,
        });
        emitRuntimeMessage(waitingWorker, {
          type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
          assetVersion: currentVersion,
        });
      });
      render(<MissionControlOsPage />);
      fireEvent.click(screen.getByRole("tab", { name: "Offline & updates" }));

      await waitFor(() => {
        expect(useMissionControlOsStore.getState().offlineObservation.activeCacheName).toBe(priorCacheName);
      });
      expect(useMissionControlOsStore.getState().offlineStatus.shellAvailable).toBe(false);
      expect(screen.getByText("Waiting update").nextSibling).toHaveTextContent("installed, awaiting explicit activation");
      expect(screen.getByText("Offline state").nextSibling).toHaveTextContent("unavailable");

      activationState = {
        schemaVersion: 1,
        phase: "pending",
        activeCacheName: priorCacheName,
        previousActiveCacheName: null,
        pendingCacheName: currentCacheName,
      };
      controller = {
        scriptURL: `https://mission.test${missionControlServiceWorkerPath(currentVersion)}`,
        postMessage: vi.fn(),
      };
      registration.waiting = null;
      act(() => {
        controllerChange?.(new Event("controllerchange"));
        emitRuntimeMessage(controller, {
          type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
          assetVersion: currentVersion,
        });
      });

      await waitFor(() => {
        expect(useMissionControlOsStore.getState().offlineObservation.activeCacheName).toBeNull();
        expect(useMissionControlOsStore.getState().offlineStatus.shellAvailable).toBe(false);
      });
      expect(screen.getByText("Waiting update").nextSibling).toHaveTextContent("none");

      const pendingSequence = getPwaBrowserRuntimeState().activationCommitSequence;
      act(() => {
        emitRuntimeMessage(controller, {
          type: MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE,
          assetVersion: priorVersion,
        });
      });
      expect(getPwaBrowserRuntimeState().activationCommitSequence).toBe(pendingSequence);

      const pendingRefreshSequence = getPwaBrowserRuntimeState().runtimeRefreshSequence;
      activationState = {
        schemaVersion: 1,
        phase: "active",
        activeCacheName: currentCacheName,
        previousActiveCacheName: priorCacheName,
        pendingCacheName: null,
      };
      act(() => { waitingStateChange?.(new Event("statechange")); });
      await waitFor(() => {
        expect(getPwaBrowserRuntimeState().runtimeRefreshSequence).toBeGreaterThan(pendingRefreshSequence);
        expect(useMissionControlOsStore.getState().offlineObservation.activeCacheName).toBe(currentCacheName);
        expect(useMissionControlOsStore.getState().offlineStatus.shellAvailable).toBe(true);
      });

      act(() => {
        emitRuntimeMessage(controller, {
          type: MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE,
          assetVersion: currentVersion,
        });
      });
      await waitFor(() => {
        expect(getPwaBrowserRuntimeState().activationCommitSequence).toBe(pendingSequence + 1);
        expect(useMissionControlOsStore.getState().offlineObservation.activeCacheName).toBe(currentCacheName);
        expect(useMissionControlOsStore.getState().offlineStatus.shellAvailable).toBe(true);
      });
    } finally {
      if (serviceWorkerDescriptor) Object.defineProperty(navigator, "serviceWorker", serviceWorkerDescriptor);
      else Reflect.deleteProperty(navigator, "serviceWorker");
      if (cachesDescriptor) Object.defineProperty(globalThis, "caches", cachesDescriptor);
      else Reflect.deleteProperty(globalThis, "caches");
    }
  });
});

async function repositoryWithApoapsisEvidence(): Promise<MissionArtifactRepository> {
  const plan = createCanonicalGuidedHohmannPlan(
    "mission-execution:guided-component-fixture",
    "mission-plan:guided-component-fixture",
  );
  const evidence = await executeEarthTransferMission(plan, {
    now: () => "2026-08-16T11:45:00.000Z",
  });
  const artifact = createMissionArtifactDocument({
    id: "artifact:guided-component-fixture",
    kind: "execution-result",
    missionPlanId: evidence.execution.missionPlanId,
    createdAt: "2026-08-16T11:45:00.000Z",
    payload: evidence.execution,
  });
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId: "default",
    forProfile: (profileId) => ({ ...repository, profileId }),
    list: async () => [artifact],
    get: async (id) => id === artifact.id ? artifact : null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => []
  };
  return repository;
}

async function repositoryWithRandomExecutedMission(): Promise<{
  readonly repository: MissionArtifactRepository;
  readonly executionArtifactId: string;
}> {
  const token = globalThis.crypto.randomUUID();
  const missionPlanId = `mission-plan:component-${token}`;
  const executionId = `mission-execution:component-${token}`;
  const timestamp = "2026-08-16T12:30:00.000Z";
  const source = planEarthTransferMission({
    initialRadiusKilometres: 7_000,
    targetRadiusKilometres: 8_000,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 3_000,
    specificImpulseSeconds: 450,
  });
  const qualification = qualifyEarthManeuverTimeline(
    source,
    createEarthManeuverTimeline(source),
    executionId,
    missionPlanId,
  );
  if (!qualification.ok) throw new Error(qualification.error);
  const plan = qualification.value;
  const planDocument = createEarthTransferMissionPlanDocument(
    plan,
    createEarthManeuverTimeline(plan),
    timestamp,
  );
  const evidence = await executeEarthTransferMission(plan, { now: () => timestamp });
  const executionArtifactId = `artifact:execution:${token}`;
  const artifacts = [
    createMissionArtifactDocument({
      id: `artifact:mission-plan:${token}`,
      kind: "mission-plan",
      missionPlanId,
      createdAt: timestamp,
      updatedAt: timestamp,
      payload: planDocument,
    }),
    createMissionArtifactDocument({
      id: executionArtifactId,
      kind: "execution-result",
      missionPlanId,
      createdAt: timestamp,
      updatedAt: timestamp,
      payload: evidence.execution,
    }),
  ];
  const repository = createMissionArtifactRepository({ preferIndexedDb: false });
  for (const artifact of artifacts) await repository.save(artifact, null);
  return { repository, executionArtifactId };
}

function emptyMissionArtifactRepository(): MissionArtifactRepository {
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId: "default",
    forProfile: (profileId) => ({ ...repository, profileId }),
    list: async () => [],
    get: async () => null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => [],
  };
  return repository;
}
