import React from "react";
import { fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getChallengeDefinition } from "./challenges/catalog/challengeCatalog";
import { useLaboratoryUiStore } from "./state/laboratoryUiStore";
import { App } from "./App";
import { useUniverseStore } from "./state/universeStore";

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  useLaboratoryUiStore.getState().clearChallengeSession();
  useLaboratoryUiStore.getState().setActiveWorkspace("laboratory");

  useUniverseStore.getState().loadPreset("near-newtonian");
  const firstBody = useUniverseStore.getState().bodies?.[0];
  useUniverseStore.setState({
    playing: false,
    activeTool: "select",
    selectedBodyId: firstBody?.id ?? null,
    editPast: [],
    editFuture: []
  });
});

afterEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("App orbital keyboard shortcuts", () => {
  it("selects an orbital tool in supported N-body mode", () => {
    render(<App />);

    fireEvent.keyDown(window, { code: "KeyC" });

    expect(useUniverseStore.getState().activeTool).toBe("create");
  });

  it("does not select orbital tools for unsupported legacy modes", () => {
    useUniverseStore.setState({
      simulationType: "quantum",
      qubits: [],
      bodies: undefined,
      activeTool: "select"
    });
    render(<App />);

    fireEvent.keyDown(window, { code: "KeyC" });

    expect(useUniverseStore.getState().activeTool).toBe("select");
  });

  it("does not resume unsupported legacy playback with Space", () => {
    useUniverseStore.setState({
      simulationType: "fluid",
      fluidGrid: [],
      bodies: undefined,
      playing: false
    });
    render(<App />);

    fireEvent.keyDown(window, { code: "Space" });

    expect(useUniverseStore.getState().playing).toBe(false);
  });

  it("loads unsupported legacy presets paused and keeps Space inert", () => {
    useUniverseStore.getState().loadPreset("quantum-bell-state");
    render(<App />);

    expect(useUniverseStore.getState().playing).toBe(false);
    fireEvent.keyDown(window, { code: "Space" });
    expect(useUniverseStore.getState().playing).toBe(false);
  });

  it("recovers from a loaded unsupported preset with R", () => {
    useUniverseStore.getState().loadPreset("fluid-flow");
    render(<App />);

    fireEvent.keyDown(window, { code: "KeyR" });

    const state = useUniverseStore.getState();
    expect(state.simulationType).toBe("nbody");
    expect(state.currentPresetId).toBe("circular-two-body");
    expect(state.playing).toBe(false);
  });

  it("does not fire global tool shortcuts while a form field is focused", () => {
    const { getByLabelText } = render(<App />);
    const positionX = getByLabelText("Position X");

    fireEvent.keyDown(positionX, { code: "KeyC" });

    expect(useUniverseStore.getState().activeTool).toBe("select");
  });

  it("leaves Space and tool keys to a focused native button", () => {
    const { getByRole } = render(<App />);
    const helpButton = getByRole("button", { name: "Help and keyboard shortcuts" });

    fireEvent.keyDown(helpButton, { code: "Space", key: " " });
    fireEvent.keyDown(helpButton, { code: "KeyC", key: "c" });

    expect(useUniverseStore.getState().playing).toBe(false);
    expect(useUniverseStore.getState().activeTool).toBe("select");
  });

  it("leaves native Start disclosures to the browser, independent of lazy routing", () => {
    useLaboratoryUiStore.getState().setActiveWorkspace("launchpad");
    const { container } = render(<App />);
    // Test App's global keyboard ownership. Launchpad's own component and
    // native browser disclosure behavior have separate acceptance tests.
    // Do not wait on the asynchronously imported Launchpad route here.
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "More options";
    details.append(summary);
    container.append(details);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter", code: "Enter", bubbles: true, cancelable: true,
    });
    const space = new KeyboardEvent("keydown", {
      key: " ", code: "Space", bubbles: true, cancelable: true,
    });
    summary.dispatchEvent(enter);
    summary.dispatchEvent(space);

    // jsdom does not simulate native summary activation; assert only that the
    // window shortcut listener neither cancels it nor toggles orbital playback.
    expect(enter.defaultPrevented).toBe(false);
    expect(space.defaultPrevented).toBe(false);
    expect(useUniverseStore.getState().playing).toBe(false);
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("launchpad");
  });

  it("does not consume Space or reset the simulation from non-laboratory views", () => {
    useLaboratoryUiStore.getState().setActiveWorkspace("launchpad");
    useUniverseStore.getState().loadPreset("fluid-flow");
    render(<App />);
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: "r", code: "KeyR" });
    expect(useUniverseStore.getState().simulationType).toBe("fluid");
    expect(useUniverseStore.getState().playing).toBe(false);
  });

  it("does not consume a native summary's Space while the Laboratory is selected", () => {
    const { container } = render(<App />);
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Native laboratory disclosure";
    details.append(summary);
    container.append(details);
    const event = new KeyboardEvent("keydown", {
      key: " ", code: "Space", bubbles: true, cancelable: true,
    });
    summary.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(useUniverseStore.getState().playing).toBe(false);
  });

  it("retains Space playback for unowned keys in the Laboratory", () => {
    render(<App />);
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(useUniverseStore.getState().playing).toBe(true);
  });

  it("does not let a keyboard shortcut bypass an active challenge tool restriction", () => {
    const stableOrbit = getChallengeDefinition("stable-orbit");
    if (!stableOrbit) throw new Error("Stable Orbit challenge is required for this test.");
    useLaboratoryUiStore.getState().startChallengeSession(stableOrbit);
    render(<App />);

    fireEvent.keyDown(window, { code: "KeyC" });
    expect(useUniverseStore.getState().activeTool).toBe("select");

    fireEvent.keyDown(window, { code: "KeyL" });
    expect(useUniverseStore.getState().activeTool).toBe("velocity");
  });
});
