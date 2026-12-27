import React from "react";
import { readFile } from "node:fs/promises";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MissionControlPage } from "./MissionControlPage";
import { useMissionControlOsStore } from "../state/missionControlOsStore";

const { downloadPortableTextMock } = vi.hoisted(() => ({
  downloadPortableTextMock: vi.fn()
}));

vi.mock("./experimentBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./experimentBridge")>();
  return { ...actual, downloadPortableText: downloadPortableTextMock };
});

describe("MissionControlPage", () => {
  afterEach(() => vi.unstubAllGlobals());

  const renderMissionControlPage = async () => {
    let result: ReturnType<typeof render> | undefined;
    await act(async () => {
      result = render(<MissionControlPage />);
    });
    return result as ReturnType<typeof render>;
  };

  it("mounts the bounded responsive hooks and preserves a single-column narrow-screen contract", async () => {
    const { container } = await renderMissionControlPage();
    const page = container.querySelector(".lab-workspace-page.mission-control-page");
    expect(page).toBeInTheDocument();
    expect(page?.querySelector(":scope > .mission-control-grid")).toBeInTheDocument();
    expect(page?.querySelector(".workspace-card .button-row")).toBeInTheDocument();
    expect(page?.querySelector(".mission-maneuver-list")).toBeInTheDocument();

    const css = await readFile("src/laboratory.css", "utf8");
    const missionRules = css.slice(
      css.indexOf(".mission-control-page {"),
      css.indexOf(".timeline-list,")
    );
    const mobileRules = missionRules.slice(missionRules.indexOf("@media (max-width: 480px)"));
    expect(missionRules).toContain("overflow-x: auto");
    expect(missionRules).toContain("grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(missionRules).toContain("flex-wrap: wrap");
    expect(missionRules).toContain(".mission-artifact-restore");
    expect(mobileRules).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(mobileRules).toContain(".mission-control-page .button-row > button");
    expect(mobileRules).toContain("flex: 1 1 100%");
    expect(mobileRules).toContain("width: 100%");
  });

  it("renders qualified offline reference, transfer, propulsion, and assumption evidence", async () => {
    await renderMissionControlPage();
    expect(screen.getByRole("heading", { name: "Mission Control" })).toBeInTheDocument();
    expect(screen.getByText(/mission-control\.offline-reference-v1/i)).toBeInTheDocument();
    expect(screen.getByText("Departure Δv")).toBeInTheDocument();
    expect(screen.getByText("Arrival Δv")).toBeInTheDocument();
    expect(screen.getByText("Engine maximum thrust")).toBeInTheDocument();
    expect(screen.getByLabelText("Predicted finite-burn path")).toHaveTextContent(/numerically propagate/i);
    expect(screen.getByText(/Lambert targeting and general-purpose guidance remain unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/educational planning evidence, not operational navigation/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Mission display units"), { target: { value: "astronomical" } });
    expect(screen.getByText(/km³\/s² · astronomical display/i)).toBeInTheDocument();
  });

  it("withholds numerical output when the spacecraft is infeasible", async () => {
    await renderMissionControlPage();
    fireEvent.change(screen.getByLabelText("Wet mass (kg)"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("Dry and payload mass (kg)"), { target: { value: "900" } });
    expect(screen.getByRole("alert")).toHaveTextContent(/exceeds the available ideal delta-v/i);
    expect(screen.queryByText("Departure Δv")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /run two-burn mission/i })).toBeDisabled();
  });

  it("executes and exports retained deterministic evidence", async () => {
    await renderMissionControlPage();
    fireEvent.click(screen.getByRole("button", { name: /run two-burn mission/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/completed/i));
    expect(screen.getByText("Replay hash")).toBeInTheDocument();
    expect(screen.getByText("Propellant used")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /export evidence json/i }));
    expect(downloadPortableTextMock).toHaveBeenCalledWith(
      expect.stringMatching(/^mission-evidence-/),
      expect.stringContaining('"status": "completed"'),
      "application/json"
    );
    expect(screen.getByText(/2 retained artifact.*volatile memory/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /branch retained result/i }));
    expect(screen.getByLabelText("Independent mission branch")).toHaveTextContent(/deep-independent plan/i);
    expect(screen.getByText("Provenance hash").nextSibling).toHaveTextContent(/^fnv1a32:/i);
    await waitFor(() => expect(screen.getByText(/3 retained artifact.*volatile memory/i)).toBeInTheDocument());
    expect(screen.getByRole("status")).toHaveTextContent(/deep-independent branch/i);
  });

  it("mounts and executes a lowering Hohmann schedule with reversed tangential directions", async () => {
    await renderMissionControlPage();
    fireEvent.change(screen.getByLabelText("Initial orbital radius (km)"), {
      target: { value: "42164" },
    });
    fireEvent.change(screen.getByLabelText("Target orbital radius (km)"), {
      target: { value: "7000" },
    });

    const timeline = screen.getByLabelText("Editable maneuver timeline");
    await waitFor(() => {
      const text = timeline.textContent ?? "";
      expect(text).toMatch(/Departure impulse.*tangential Δv -1\.4339 km\/s/i);
      expect(text).toMatch(/Arrival circularization impulse.*tangential Δv 2\.3368 km\/s/i);
      expect(screen.getByRole("button", { name: /run two-burn mission/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /run two-burn mission/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/completed/i));
    expect(screen.getByText("Final radius").nextSibling).toHaveTextContent(/7,/i);
    expect(screen.getByText("Replay verification").nextSibling).toHaveTextContent("verified");
    expect(screen.getByText("Applied maneuver nodes").nextSibling).toHaveTextContent("2");
  });

  it("executes the mounted compiler-qualified finite burn with ledger, checkpoint, and replay evidence", async () => {
    await renderMissionControlPage();
    expect(screen.getByLabelText("Maximum thrust (N)")).toHaveValue(500_000);
    expect(screen.getByLabelText("Finite-burn throttle (0–1)")).toHaveValue(0.5);
    expect(screen.getByLabelText("Finite-burn duration (s)")).toHaveValue(40);

    fireEvent.click(screen.getByRole("button", { name: /run qualified finite burn/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/finite burn completed/i));
    expect(screen.getByText("Burn ledger phase").nextSibling).toHaveTextContent("burn-start");
    expect(screen.getByText("Replay verification").nextSibling).toHaveTextContent("verified");
    expect(screen.getByText("Checkpoint hash").nextSibling).toHaveTextContent(/^fnv1a32:/i);
  });

  it("renders candidate evidence and promotes a validated feasible result to an independent branch", async () => {
    await renderMissionControlPage();
    fireEvent.click(screen.getByRole("button", { name: /run bounded optimization/i }));
    await waitFor(() => expect(screen.getByLabelText("Completed feasible candidate")).not.toHaveValue(""), {
      timeout: 8_000,
    });
    expect(screen.getByLabelText("Completed feasible candidate")).not.toHaveValue("");
    expect(screen.getAllByText(/Execution result:/i).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /promote candidate to independent branch/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/provenance-checked feasible candidate/i));
    expect(screen.getByLabelText("Independent mission branch")).toHaveTextContent(/candidate/i);
    expect(screen.getByText("Promotion evidence").nextSibling).toHaveTextContent(/^fnv1a32:/i);
  }, 10_000);

  it("compares a promoted candidate branch against the exact compatible executed source", async () => {
    await renderMissionControlPage();
    fireEvent.click(screen.getByRole("button", { name: /run two-burn mission/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/completed/i));

    fireEvent.click(screen.getByRole("button", { name: /run bounded optimization/i }));
    await waitFor(() => expect(screen.getByLabelText("Completed feasible candidate")).not.toHaveValue(""), {
      timeout: 8_000,
    });
    fireEvent.click(screen.getByRole("button", { name: /promote candidate to independent branch/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/provenance-checked feasible candidate/i));

    const branch = screen.getByLabelText("Independent mission branch");
    expect(branch).not.toHaveTextContent(/source executed final radius\s*not executed/i);
    expect(branch).toHaveTextContent(/source executed final radius\s*42,/i);

    fireEvent.click(within(branch).getByRole("button", { name: /execute independent branch/i }));
    await waitFor(() => expect(branch).not.toHaveTextContent(/branch replay hash\s*run branch to compare/i));
    expect(branch).not.toHaveTextContent(/not executed for this arm/i);
    expect(branch).toHaveTextContent(/source replay hash\s*fnv1a32:/i);
    expect(branch).toHaveTextContent(/branch replay hash\s*fnv1a32:/i);
  }, 12_000);

  it("keeps an infeasible optimization arm inspectable without making it promotable", async () => {
    await renderMissionControlPage();
    fireEvent.change(screen.getByLabelText("Wet mass (kg)"), { target: { value: "7100" } });
    fireEvent.click(screen.getByRole("button", { name: /run bounded optimization/i }));

    const infeasibleSummary = await screen.findByText(/optimization-candidate:.* · (?:infeasible|numerical-failure|failed)$/i, {}, { timeout: 8_000 });
    fireEvent.click(infeasibleSummary);
    const detail = infeasibleSummary.closest("details");
    expect(detail).not.toBeNull();
    expect(detail).toHaveTextContent(/candidate status: (?:infeasible|numerical-failure|failed)/i);
    expect(detail).toHaveTextContent(/feasibility: (?:infeasible|unavailable)/i);
    expect(detail).toHaveTextContent(/candidate error:/i);
    expect(detail).toHaveTextContent(/cannot retain enough propellant/i);
    expect(screen.getAllByRole("option", { name: /optimization-candidate:/i })).toHaveLength(4);
  }, 10_000);

  it("falls back after dedicated Worker construction fails and discloses the executor", async () => {
    vi.stubGlobal("Worker", class {
      public constructor() { throw new Error("controlled Worker startup failure"); }
    });
    await renderMissionControlPage();
    fireEvent.click(screen.getByRole("button", { name: /run seeded uncertainty/i }));
    await waitFor(() => expect(screen.getByText(/executor: synchronous fallback/i)).toBeInTheDocument(), { timeout: 4_000 });
    expect(screen.getByRole("status")).toHaveTextContent(/completed|finished/i);
  });

  it("edits the bounded maneuver timeline atomically with cancel, undo, redo, delete, reorder, and preview gating", async () => {
    await renderMissionControlPage();
    expect(screen.getByRole("group", { name: /qualified earth transfer preview path/i })).toBeInTheDocument();
    const timeline = screen.getByLabelText("Editable maneuver timeline");
    expect(within(timeline).getAllByRole("listitem")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Edit Departure impulse" }));
    fireEvent.change(screen.getByLabelText("Maneuver node label"), { target: { value: "Cancelled departure edit" } });
    fireEvent.click(screen.getByRole("button", { name: /cancel maneuver edit/i }));
    expect(within(timeline).queryByText("Cancelled departure edit")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit Departure impulse" }));
    fireEvent.change(screen.getByLabelText("Maneuver node label"), { target: { value: "Reviewed departure impulse" } });
    fireEvent.click(screen.getByRole("button", { name: /save maneuver edit/i }));
    expect(within(timeline).getByText("Reviewed departure impulse")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /undo timeline edit/i }));
    expect(within(timeline).getByText("Departure impulse")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /redo timeline edit/i }));
    expect(within(timeline).getByText("Reviewed departure impulse")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /delete arrival circularization impulse/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/exactly one departure followed by one arrival/i);
    expect(screen.queryByRole("group", { name: /qualified earth transfer preview path/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /run two-burn mission/i })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /undo timeline edit/i }));
    expect(screen.getByRole("group", { name: /qualified earth transfer preview path/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /move arrival circularization impulse earlier/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/departure followed by one arrival/i);
    fireEvent.click(screen.getByRole("button", { name: /undo timeline edit/i }));
    expect(screen.getByRole("button", { name: /run two-burn mission/i })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /add arrival node/i }));
    expect(within(timeline).getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("alert")).toHaveTextContent(/exactly one departure followed by one arrival/i);
  });

  it("rejects invalid node data without partially replacing the retained timeline", async () => {
    await renderMissionControlPage();
    const timeline = screen.getByLabelText("Editable maneuver timeline");
    fireEvent.click(screen.getByRole("button", { name: "Edit Departure impulse" }));
    fireEvent.change(screen.getByLabelText("Maneuver node label"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /save maneuver edit/i }));
    expect(screen.getByRole("alert")).toHaveTextContent(/node 0 is invalid/i);
    expect(within(timeline).getByText("Departure impulse")).toBeInTheDocument();
    expect(screen.getByLabelText("Maneuver node editor")).toBeInTheDocument();
  });

  it("edits a qualified tangential maneuver directly with drag, Escape, keyboard, and undo", async () => {
    await renderMissionControlPage();
    await screen.findByText(/retained artifact.*volatile memory/i);
    const preview = screen.getByRole("group", { name: /qualified earth transfer preview path/i });
    vi.spyOn(preview, "getBoundingClientRect").mockReturnValue({
      x: 0, y: 0, top: 0, left: 0, right: 320, bottom: 180, width: 320, height: 180,
      toJSON: () => ({}),
    });
    const departure = within(preview).getByRole("button", { name: /select and edit departure maneuver vector/i });
    const timeline = screen.getByLabelText("Editable maneuver timeline");
    const originalTimeline = timeline.textContent;

    fireEvent.pointerDown(departure, { pointerId: 6, clientY: 60 });
    fireEvent.pointerUp(preview, { pointerId: 6, clientY: 60 });
    expect(screen.getByLabelText("Direct maneuver vector controls")).toBeInTheDocument();
    expect(timeline.textContent).toBe(originalTimeline);
    expect(screen.getByText(/revision 0, total planned/i)).toBeInTheDocument();
    fireEvent.keyDown(preview, { key: "Escape" });

    fireEvent.pointerDown(departure, { pointerId: 7, clientY: 60 });
    fireEvent.pointerMove(preview, { pointerId: 7, clientY: 54 });
    expect(screen.getByLabelText("Direct maneuver vector controls")).toHaveTextContent(/direct preview: 3 km\/s/i);
    fireEvent.keyDown(preview, { key: "Escape" });
    expect(screen.queryByLabelText("Direct maneuver vector controls")).not.toBeInTheDocument();
    expect(timeline.textContent).toBe(originalTimeline);

    fireEvent.pointerDown(departure, { pointerId: 8, clientY: 60 });
    fireEvent.pointerMove(preview, { pointerId: 8, clientY: 54 });
    fireEvent.pointerUp(preview, { pointerId: 8, clientY: 54 });
    expect(timeline.textContent).toMatch(/departure.*tangential Δv 3(?:\.0+)? km\/s/i);
    expect(preview.nextElementSibling?.textContent).toMatch(/revision 1/i);

    fireEvent.keyDown(departure, { key: "ArrowDown" });
    expect(timeline.textContent).toMatch(/departure.*tangential Δv 2\.99 km\/s/i);
    fireEvent.click(screen.getByRole("button", { name: /undo timeline edit/i }));
    expect(timeline.textContent).toMatch(/departure.*tangential Δv 3(?:\.0+)? km\/s/i);

    fireEvent.pointerDown(departure, { pointerId: 9, clientY: 54 });
    fireEvent.pointerMove(preview, { pointerId: 9, clientY: -300 });
    fireEvent.pointerUp(preview, { pointerId: 9, clientY: -300 });
    expect(screen.getByRole("alert")).toHaveTextContent(/exceeds available ideal delta-v/i);
    expect(timeline.textContent).toMatch(/departure.*tangential Δv 3(?:\.0+)? km\/s/i);
    fireEvent.keyDown(preview, { key: "Escape" });
  });

  it("pauses, resumes, replays, branches, compares, and restores validated mission-plan artifacts", async () => {
    await renderMissionControlPage();
    fireEvent.click(screen.getByRole("button", { name: /run two-burn mission/i }));
    fireEvent.click(screen.getByRole("button", { name: /pause and retain checkpoint/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/cancelled|checkpoint/i));
    expect(screen.getByRole("button", { name: /resume compatible checkpoint/i })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /resume compatible checkpoint/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/completed/i));

    fireEvent.click(screen.getByRole("button", { name: /replay exact last run/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/reproduced/i));
    expect(screen.getByLabelText("Exact mission replay evidence")).toHaveTextContent(/verified identical/i);

    fireEvent.click(screen.getByRole("button", { name: /branch retained result/i }));
    const branch = screen.getByLabelText("Independent mission branch");
    expect(branch).toHaveTextContent(/source plan/i);
    expect(screen.getByLabelText("Source and branch mission comparison")).toHaveTextContent(/run branch to compare/i);
    const executeBranch = within(branch).getByRole("button", { name: /execute independent branch/i });
    await waitFor(() => expect(executeBranch).toBeEnabled());
    fireEvent.click(executeBranch);
    // The cooperative mission executor yields between bounded chunks. Wait for
    // the branch's own evidence, not an earlier generic completion announcement.
    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/mission execution completed with hash-verifiable replay evidence/i);
      expect(screen.getByLabelText("Source and branch mission comparison")).not.toHaveTextContent(/run branch to compare/i);
    }, { timeout: 5_000 });

    const retainedSelect = await screen.findByLabelText("Retained mission source or branch");
    const option = within(retainedSelect).getAllByRole("option").find((candidate) => candidate.getAttribute("value"));
    expect(option).toBeDefined();
    fireEvent.change(retainedSelect, { target: { value: option!.getAttribute("value") } });
    fireEvent.click(screen.getByRole("button", { name: /restore mission artifact for inspection/i }));
    await waitFor(() => expect(screen.getByLabelText("Restored mission source evidence")).toHaveTextContent(/active source unchanged/i));
  }, 15_000);

  it("invalidates every current mission authority when a scientific input changes", async () => {
    await renderMissionControlPage();
    expect(screen.getByLabelText("Seeded uncertainty sample count")).toHaveValue("8");
    expect(within(screen.getByLabelText("Seeded uncertainty sample count")).getAllByRole("option")).toHaveLength(4);
    const originalDeparture = screen.getByText("Departure Δv").nextSibling?.textContent;

    fireEvent.click(screen.getByRole("button", { name: /run two-burn mission/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/completed/i));
    fireEvent.click(screen.getByRole("button", { name: /branch retained result/i }));
    const branch = await screen.findByLabelText("Independent mission branch");
    fireEvent.click(within(branch).getByRole("button", { name: /execute independent branch/i }));
    fireEvent.click(screen.getByRole("button", { name: /pause and retain checkpoint/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/cancelled|checkpoint/i));
    expect(screen.getByRole("button", { name: /resume compatible checkpoint/i })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: /replay exact last run/i }));
    await waitFor(() => expect(screen.getByLabelText("Exact mission replay evidence")).toHaveTextContent(/verified identical|mismatch/i));
    expect(screen.getByLabelText("Source and branch mission comparison")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /run qualified finite burn/i }));
    await waitFor(() => expect(screen.getByText("Burn ledger phase")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /run seeded uncertainty/i }));
    await waitFor(() => expect(screen.getByText("Seeded samples")).toBeInTheDocument(), { timeout: 8_000 });
    fireEvent.click(screen.getByRole("button", { name: /run bounded optimization/i }));
    await waitFor(() => expect(screen.getByLabelText("Completed feasible candidate")).not.toHaveValue(""), { timeout: 8_000 });
    expect(screen.getByText("Candidates")).toBeInTheDocument();
    expect(screen.getByText(/final live 0, active 0, queued 0/i)).toBeInTheDocument();
    const compositeReport = await useMissionControlOsStore.getState().buildTraceableReport();
    expect(compositeReport?.references.map((reference) => reference.kind)).toEqual([
      "mission-artifact", "mission-plan", "study", "study",
    ]);
    expect(compositeReport?.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ category: "maneuver" }),
      expect.objectContaining({ category: "event" }),
      expect.objectContaining({ label: "Seeded uncertainty sample ordering", category: "chart" }),
      expect.objectContaining({ label: "Bounded optimization candidate set", category: "chart" }),
      expect.objectContaining({ label: expect.stringMatching(/^Optimization candidate/u) }),
    ]));
    fireEvent.click(screen.getByRole("button", { name: /promote candidate to independent branch/i }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/provenance-checked feasible candidate/i));

    const retainedSelect = await screen.findByLabelText("Retained mission source or branch");
    const option = within(retainedSelect).getAllByRole("option").find((candidate) => candidate.getAttribute("value"));
    expect(option).toBeDefined();
    fireEvent.change(retainedSelect, { target: { value: option!.getAttribute("value") } });
    fireEvent.click(screen.getByRole("button", { name: /restore mission artifact for inspection/i }));
    await waitFor(() => expect(screen.getByLabelText("Restored mission source evidence")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("Initial orbital radius (km)"), { target: { value: "7100" } });
    await waitFor(() => expect(screen.getByText("Departure Δv").nextSibling?.textContent).not.toBe(originalDeparture));

    expect(screen.getByRole("status")).toHaveTextContent(/prior execution, replay, branch, and study evidence remains available only as retained history/i);
    expect(screen.getByRole("button", { name: /export evidence json/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /replay exact last run/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /resume compatible checkpoint/i })).toBeDisabled();
    expect(screen.getByRole("button", { name: /branch retained result/i })).toBeDisabled();
    expect(screen.queryByLabelText("Exact mission replay evidence")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Independent mission branch")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Source and branch mission comparison")).not.toBeInTheDocument();
    expect(screen.queryByText("Result hash")).not.toBeInTheDocument();
    expect(screen.queryByText("Burn ledger phase")).not.toBeInTheDocument();
    expect(screen.queryByText("Seeded samples")).not.toBeInTheDocument();
    expect(screen.queryByText("Candidates")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Completed feasible candidate")).not.toBeInTheDocument();
    expect(screen.queryByText(/Worker resources:/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Restored mission source evidence")).not.toBeInTheDocument();
    expect(screen.getByText(/Retained evidence history/i)).toBeInTheDocument();
  }, 30_000);
});
