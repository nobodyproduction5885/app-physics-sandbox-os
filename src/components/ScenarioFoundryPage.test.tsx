import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderEvidenceReportJson } from "../reports/exporters";
const { downloadMock } = vi.hoisted(() => ({ downloadMock: vi.fn() }));
vi.mock("./experimentBridge", async (importOriginal) => {
  const original = await importOriginal<typeof import("./experimentBridge")>();
  return { ...original, downloadPortableText: downloadMock };
});
import {
  createMountedScenarioLabScriptSource,
  createScenarioFoundryController,
  type ScenarioFoundryClock,
} from "../orchestration/scenario/scenarioFoundryController";
import { MemoryScenarioFoundryPersistence } from "../orchestration/scenario/scenarioFoundryStorage";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { ScenarioFoundryPage } from "./ScenarioFoundryPage";

class AdvancingClock implements ScenarioFoundryClock {
  private calls = 0;
  public now(): string {
    const value = new Date(Date.UTC(2026, 7, 24, 20, this.calls, 0)).toISOString();
    this.calls += 1;
    return value;
  }
}

describe("ScenarioFoundryPage", () => {
  beforeEach(() => downloadMock.mockReset());

  it("downloads the retained current-Scenario report without recomputing execution", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:download-original",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new AdvancingClock(),
    });
    await controller.initialize();
    const scenario = await controller.createScenario({
      id: "scenario:download-original", title: "Download retained evidence",
      summary: "No replacement Scenario required", preset: "raising-transfer",
    });
    await controller.execute();
    const artifact = await controller.curateReport();
    const report = (artifact.payload as { report: Parameters<typeof renderEvidenceReportJson>[0] }).report;
    const expected = renderEvidenceReportJson(report);
    const count = controller.getSnapshot().artifacts.length;
    render(<ScenarioFoundryPage controller={controller} />);
    fireEvent.click(screen.getByRole("tab", { name: /Curate/u }));
    fireEvent.click(screen.getByRole("button", { name: "Download exact report JSON" }));
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(downloadMock).toHaveBeenCalledWith(expected.filename, expected.content, expected.mimeType);
    expect(controller.getSnapshot().artifacts).toHaveLength(count);
    expect(controller.getSnapshot().activeScenario?.id).toBe(scenario.id);
  }, 30_000);

  it("consumes a profile-bound Launchpad create command through the normal Foundry path", async () => {
    const profileId = "profile:launchpad-create";
    const controller = createScenarioFoundryController({ profileId, persistence: new MemoryScenarioFoundryPersistence(), clock: new AdvancingClock() });
    useLaboratoryUiStore.setState({ launchpadIntent: null });
    useLaboratoryUiStore.getState().requestLaunchpadNavigation({
      actionId: "launchpad.new-scenario",
      profileId,
      targetId: null,
      expectedHash: null,
    });

    render(<ScenarioFoundryPage controller={controller} />);
    await waitFor(() => expect(controller.getSnapshot().activeScenario?.title).toBe("Untitled Launchpad Scenario"));
    expect(controller.getSnapshot().documents).toHaveLength(1);
    expect(useLaboratoryUiStore.getState().launchpadIntent).toBeNull();
  });

  it("clones only the exact immutable template binding supplied by Launchpad", async () => {
    const profileId = "profile:launchpad-template";
    const controller = createScenarioFoundryController({ profileId, persistence: new MemoryScenarioFoundryPersistence(), clock: new AdvancingClock() });
    const template = BUILT_IN_SCENARIO_TEMPLATES.find((candidate) => candidate.id === "template:circularization");
    if (!template) throw new Error("Expected circularization template.");
    useLaboratoryUiStore.setState({ launchpadIntent: null });
    useLaboratoryUiStore.getState().requestLaunchpadNavigation({
      actionId: "launchpad.clone-qualified-template",
      profileId,
      targetId: template.id,
      expectedHash: template.definitionHash,
    });

    const view = render(<ScenarioFoundryPage controller={controller} />);
    await waitFor(() => expect(controller.getSnapshot().activeScenario?.title).toBe(`${template.title} study`));
    expect(controller.getSnapshot().activeScenario?.summary).toContain(template.definitionHash);
    view.unmount();

    const rejected = createScenarioFoundryController({ profileId: `${profileId}:rejected`, persistence: new MemoryScenarioFoundryPersistence(), clock: new AdvancingClock() });
    useLaboratoryUiStore.getState().requestLaunchpadNavigation({
      actionId: "launchpad.clone-qualified-template",
      profileId: `${profileId}:rejected`,
      targetId: template.id,
      expectedHash: "fnv1a32:00000000",
    });
    render(<ScenarioFoundryPage controller={rejected} />);
    await waitFor(() => expect(rejected.getSnapshot().initialized).toBe(true));
    expect(rejected.getSnapshot().activeScenario).toBeNull();
    expect(useLaboratoryUiStore.getState().launchpadIntent).toBeNull();
  });

  it("starts with no fixture authority, saves a mounted command, and durably reopens by profile", async () => {
    const persistence = new MemoryScenarioFoundryPersistence();
    const controller = createScenarioFoundryController({ profileId: "profile:ui", persistence, clock: new AdvancingClock() });
    const view = render(<ScenarioFoundryPage controller={controller} />);

    expect(screen.getByRole("heading", { name: /Compose one authority/u })).toBeInTheDocument();
    await screen.findByRole("heading", { name: "Create a distinct mutable Scenario" });
    expect(screen.getByRole("status")).toHaveTextContent("no mutable Scenario");
    expect(screen.queryByText("Custom orbital raising transfer")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "New Scenario" }));
    await screen.findByLabelText("Mounted authority");
    expect(screen.getByText("0 / generation 0")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Mounted UI transfer revised" } });
    fireEvent.click(screen.getByRole("button", { name: "Stage metadata" }));
    expect(screen.getByRole("status")).toHaveTextContent("staged for CAS save");
    fireEvent.click(screen.getByRole("button", { name: "Save exact revision" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved Scenario revision 1"));
    expect(screen.getByText("1 / generation 0")).toBeInTheDocument();
    expect(screen.getByLabelText("Mounted exact workspace")).toHaveValue("scenario-mount:profile:ui");
    expect(screen.getByLabelText("Mounted workspace identity")).toHaveTextContent("scenario-authoring");
    expect(screen.getByLabelText("Mounted workspace identity")).toHaveTextContent(
      `profile:ui / ${controller.getSnapshot().sessionGeneration}`,
    );

    const compose = screen.getByRole("tab", { name: /Compose/u });
    fireEvent.keyDown(compose, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: /Validate/u })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Exact Scenario authority passes" })).toBeInTheDocument();

    view.unmount();
    const reloaded = createScenarioFoundryController({ profileId: "profile:ui", persistence, clock: new AdvancingClock() });
    render(<ScenarioFoundryPage controller={reloaded} />);
    await screen.findByDisplayValue("Mounted UI transfer revised");
    expect(screen.getByRole("status")).toHaveTextContent("Reopened exact Scenario");
  });

  it("retains execution, replay, checkpoint, branch, and exact comparison through mounted controls", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:journey",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new AdvancingClock(),
    });
    await controller.initialize();
    await controller.createScenario({
      id: "scenario:journey",
      title: "Journey transfer",
      summary: "Mounted retained-evidence journey.",
      preset: "raising-transfer",
    });
    render(<ScenarioFoundryPage controller={controller} />);

    fireEvent.click(screen.getByRole("tab", { name: /Execute/u }));
    fireEvent.click(screen.getByRole("button", { name: "Execute mounted authority" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained execution"), { timeout: 20_000 });
    expect(screen.getByText("execution", { selector: "strong" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Retain replay" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained deterministic replay"));
    fireEvent.click(screen.getByRole("button", { name: "Retain checkpoint" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained checkpoint"));
    fireEvent.click(screen.getByRole("button", { name: "Create branch" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained branch"));

    fireEvent.click(screen.getByRole("tab", { name: /Compare/u }));
    fireEvent.click(screen.getByRole("button", { name: "Run exact comparison" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained comparison"));
    expect(screen.getByText("comparison", { selector: "strong" })).toBeInTheDocument();
    const workspacePicker = screen.getByLabelText("Mounted exact workspace");
    const maneuverOption = [...(workspacePicker as HTMLSelectElement).options]
      .find((option) => option.text.includes("maneuver-timeline"));
    expect(maneuverOption).toBeDefined();
    fireEvent.change(workspacePicker, { target: { value: maneuverOption!.value } });
    expect(screen.getByLabelText("Mounted workspace identity")).toHaveTextContent("maneuver-timeline");
    expect(screen.getByLabelText("Mounted workspace identity")).toHaveTextContent("active-mutable");
  }, 30_000);

  it("announces stale uncertainty resume and completes the same retained partial on compatible authority", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:resume-ui",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new AdvancingClock(),
    });
    await controller.initialize();
    const source = await controller.createScenario({
      id: "scenario:resume-source",
      title: "Resume source",
      summary: "Retains partial uncertainty authority.",
      preset: "raising-transfer",
    });
    const sourceExecution = await controller.execute();
    let cancellationRequested = false;
    const unsubscribe = controller.subscribe(() => {
      if (!cancellationRequested && /Uncertainty progress [1-9]/u.test(controller.getSnapshot().status)) {
        cancellationRequested = true;
        controller.cancelStudy();
      }
    });
    const partial = await controller.runUncertainty({ sampleCount: 8, workerCount: 1, seed: "seed:resume-ui" });
    unsubscribe();
    expect((partial.payload as { result: { cancelled: boolean; samples: unknown[] } }).result).toMatchObject({ cancelled: true });
    expect((partial.payload as { result: { samples: unknown[] } }).result.samples.length).toBeGreaterThan(0);
    const newerBranch = await controller.branch(sourceExecution.id);
    await controller.executeBranch(newerBranch.id);

    await controller.createScenario({
      id: "scenario:resume-incompatible",
      title: "Resume incompatible",
      summary: "A distinct authority must reject the retained partial.",
      preset: "escape-capture",
    });
    await controller.execute();
    render(<ScenarioFoundryPage controller={controller} />);
    fireEvent.click(screen.getByRole("tab", { name: /Execute/u }));
    fireEvent.click(screen.getByRole("button", { name: "Resume retained uncertainty" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("refused stale Scenario generation or content authority"));

    fireEvent.change(screen.getByLabelText("Mounted authority"), { target: { value: source.id } });
    await waitFor(() => expect(screen.getByLabelText("Mounted authority")).toHaveValue(source.id));
    fireEvent.click(screen.getByRole("button", { name: "Resume retained uncertainty" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Retained completed uncertainty result"), { timeout: 20_000 });
  }, 30_000);

  it("mounts the independent import target, re-exports it, and preserves the source after target-only mutation", async () => {
    const persistence = new MemoryScenarioFoundryPersistence();
    const controller = createScenarioFoundryController({
      profileId: "profile:ui-target",
      persistence,
      clock: new AdvancingClock(),
    });
    await controller.initialize();
    const source = await controller.createScenario({
      id: "scenario:ui-target-source",
      title: "UI target source",
      summary: "Exact mounted target import acceptance.",
      preset: "raising-transfer",
    });
    await controller.composeLabScript(createMountedScenarioLabScriptSource(source, "scenario:mission-control-script-editor"));
    const execution = await controller.execute();
    await controller.retainReplay(execution.id);
    await controller.retainCheckpoint(execution.id);
    const branch = await controller.branch(execution.id);
    const branchExecution = await controller.executeBranch(branch.id);
    await controller.compare(execution.id, branchExecution.id);
    await controller.runUncertainty({ sampleCount: 4, workerCount: 1, seed: "seed:ui-target" });
    const optimization = await controller.runOptimization({ steps: 3, workerCount: 1 });
    const candidate = (optimization.payload as {
      result: { candidates: Array<{ candidateId: string; feasible: boolean | null; status: string }> };
    }).result.candidates.find((entry) => entry.status === "completed" && entry.feasible === true);
    expect(candidate).toBeDefined();
    const promotion = await controller.promoteCandidate(optimization.id, candidate!.candidateId);
    const promotedExecution = await controller.executePromotion(promotion.id);
    await controller.compare(execution.id, promotedExecution.id);
    await controller.curateReport();
    await controller.publishGuidedBook();
    for (let index = 0; index < 4; index += 1) await controller.advanceLearner();
    await controller.exportRetainedLaboratory();

    const view = render(<ScenarioFoundryPage controller={controller} />);
    fireEvent.click(screen.getByRole("tab", { name: /Reuse/u }));
    fireEvent.click(screen.getByRole("button", { name: "Download exact Lab Pack (.pslab)" }));
    const expectedPack = (controller.getSnapshot().artifacts.find((item) => item.kind === "package")!.payload as {
      pack: { filename: string; text: string }
    }).pack;
    expect(downloadMock).toHaveBeenCalledTimes(1);
    expect(downloadMock).toHaveBeenCalledWith(expectedPack.filename, expectedPack.text, "application/json");
    fireEvent.click(screen.getByRole("button", { name: "Stage and commit mounted import" }));
    const openTarget = await screen.findByRole("button", { name: "Open independent imported target" }, { timeout: 20_000 });
    fireEvent.click(openTarget);
    await waitFor(() => expect(screen.getByLabelText("Foundry authority")).toHaveTextContent("profile:ui-target:import-target"));
    expect(screen.getByLabelText("Target portable authority")).toHaveTextContent("profile:ui-target");
    expect(screen.getByLabelText("Target portable authority")).toHaveTextContent("mission-control-script-editor:copy:");
    expect(screen.getByLabelText("Target portable authority")).toHaveTextContent("current entries");
    const targetWorkspace = screen.getByLabelText("Mounted exact workspace") as HTMLSelectElement;
    const clonedLabScriptWorkspace = [...targetWorkspace.options].find((option) =>
      option.text.includes("labscript") && option.text.includes("mission-control-script-editor:copy:"));
    expect(clonedLabScriptWorkspace).toBeDefined();
    fireEvent.change(targetWorkspace, { target: { value: clonedLabScriptWorkspace!.value } });
    expect(screen.getByLabelText("Mounted workspace identity")).toHaveTextContent("mission-control-script-editor:copy:");
    fireEvent.click(screen.getByRole("button", { name: "Re-export independent target" }));
    const firstTargetExport = screen.getByText(/Re-exported .* from independent profile/u).textContent;
    expect(firstTargetExport).toMatch(/source pack:complete-/u);

    fireEvent.click(screen.getByRole("tab", { name: /Compose/u }));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Imported target Scenario UI mutation" } });
    fireEvent.click(screen.getByRole("button", { name: "Stage metadata" }));
    fireEvent.click(screen.getByRole("button", { name: "Save exact revision" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Saved Scenario revision"));
    fireEvent.click(screen.getByRole("tab", { name: /Reuse/u }));
    fireEvent.click(screen.getByRole("button", { name: "Re-export independent target" }));
    await waitFor(() => expect(screen.getByText(/Re-exported .* from independent profile/u).textContent).not.toBe(firstTargetExport));
    const changedTargetExport = screen.getByText(/Re-exported .* from independent profile/u).textContent!;
    const changedTargetHash = changedTargetExport.match(/fnv1a32:[0-9a-f]{8}/u)?.[0];
    expect(changedTargetHash).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Import target export into second clean profile" }));
    await waitFor(() => expect(screen.getByLabelText("Foundry authority"))
      .toHaveTextContent("profile:ui-target:import-target:second-target"));
    const secondImportStatus = screen.getByText(/Imported pack-target:profile:profile:ui-target:import-target:/u);
    expect(secondImportStatus).toHaveTextContent(changedTargetHash!);
    expect(screen.getByLabelText("Target portable authority")).toHaveTextContent(changedTargetHash!);
    expect((screen.getByLabelText("Mounted authority") as HTMLSelectElement).selectedOptions[0].textContent)
      .toContain("Imported target Scenario UI mutation");
    fireEvent.click(screen.getByRole("button", { name: "Return to source profile" }));
    await waitFor(() => expect(screen.getByLabelText("Foundry authority")).toHaveTextContent("profile:ui-target"));
    expect(screen.getByLabelText("Mounted authority")).not.toHaveDisplayValue("Imported target Scenario UI mutation");

    const targetEnvelope = await persistence.load("profile:ui-target:import-target");
    const targetPackage = targetEnvelope?.artifacts.find((artifact) => artifact.id === "package-target:profile:ui-target:import-target");
    const persistedTargetHash = (targetPackage?.payload as { targetPackHash?: string } | undefined)?.targetPackHash;
    expect(persistedTargetHash).toMatch(/^fnv1a32:/u);
    view.unmount();
    const targetReloaded = createScenarioFoundryController({
      profileId: "profile:ui-target:import-target",
      persistence,
      clock: new AdvancingClock(),
    });
    const reloadedView = render(<ScenarioFoundryPage controller={targetReloaded} />);
    await waitFor(() => expect(screen.getByLabelText("Mounted authority")).toHaveValue("scenario:mission-control-script-editor"));
    expect((screen.getByLabelText("Mounted authority") as HTMLSelectElement).selectedOptions[0].textContent)
      .toContain("Imported target Scenario UI mutation");
    fireEvent.click(screen.getByRole("tab", { name: /Reuse/u }));
    expect(screen.getByLabelText("Target portable authority")).toHaveTextContent(persistedTargetHash!);
    const reloadedWorkspaces = screen.getByLabelText("Mounted exact workspace") as HTMLSelectElement;
    expect([...reloadedWorkspaces.options].some((option) =>
      option.text.includes("labscript") && option.text.includes("mission-control-script-editor:copy:"))).toBe(true);
    reloadedView.unmount();
  }, 180_000);
});
