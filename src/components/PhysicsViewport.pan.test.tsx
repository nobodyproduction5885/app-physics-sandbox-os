import React from "react";
import { fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUniverseStore } from "../state/universeStore";
import { PhysicsViewport } from "./PhysicsViewport";

const canvasRect = {
  x: 0,
  y: 0,
  left: 0,
  top: 0,
  right: 400,
  bottom: 300,
  width: 400,
  height: 300,
  toJSON: () => ({})
} as DOMRect;

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(
    canvasRect
  );
  vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "releasePointerCapture", {
    configurable: true,
    value: vi.fn()
  });
  Object.defineProperty(HTMLCanvasElement.prototype, "hasPointerCapture", {
    configurable: true,
    value: vi.fn(() => true)
  });

  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    simulationType: "nbody",
    playing: false,
    activeTool: "pan",
    viewport: { zoom: 4, panX: 0, panY: 0 },
    editPast: [],
    editFuture: []
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function dragCanvas(
  canvas: HTMLElement,
  options: { button: number; pointerId: number; shiftKey?: boolean }
) {
  fireEvent.pointerDown(canvas, {
    button: options.button,
    pointerId: options.pointerId,
    shiftKey: options.shiftKey ?? false,
    clientX: 100,
    clientY: 100
  });
  fireEvent.pointerMove(canvas, {
    pointerId: options.pointerId,
    clientX: 125,
    clientY: 130
  });
  fireEvent.pointerUp(canvas, {
    pointerId: options.pointerId,
    clientX: 125,
    clientY: 130
  });
}

function expectCameraOnlyPan(bodiesBefore: ReturnType<typeof useUniverseStore.getState>["bodies"]) {
  expect(useUniverseStore.getState().viewport).toEqual({
    zoom: 4,
    panX: 25,
    panY: 30
  });
  expect(useUniverseStore.getState().bodies).toBe(bodiesBefore);
  expect(useUniverseStore.getState().editPast).toHaveLength(0);
}

describe("PhysicsViewport pan gestures", () => {
  it("moves the camera with the visible pan tool without editing bodies", () => {
    const bodiesBefore = useUniverseStore.getState().bodies;
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    dragCanvas(canvas, { button: 0, pointerId: 8 });

    expectCameraOnlyPan(bodiesBefore);
  });

  it("uses Shift-left-drag for additive rectangle selection instead of panning", () => {
    const bodies = (useUniverseStore.getState().bodies ?? []).slice(0, 2).map((body, index) => ({
      ...body,
      radius: 0.1,
      position: index === 0 ? { x: 0, y: 0 } : { x: 4, y: 4 }
    }));
    useUniverseStore.setState((state) => ({
      activeTool: "select",
      bodies,
      editorSession: { ...state.editorSession, selectedBodyIds: [bodies[0].id] }
    }));
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, { button: 0, pointerId: 9, shiftKey: true, clientX: 180, clientY: 130 });
    fireEvent.pointerMove(canvas, { pointerId: 9, clientX: 224, clientY: 174 });
    fireEvent.pointerUp(canvas, { pointerId: 9, clientX: 224, clientY: 174 });

    expect(useUniverseStore.getState().viewport).toEqual({ zoom: 4, panX: 0, panY: 0 });
    expect(useUniverseStore.getState().editorSession.selectedBodyIds).toEqual(
      bodies.map((body) => body.id).sort()
    );
    expect(useUniverseStore.getState().editPast).toHaveLength(0);
  });

  it("uses middle-button drag as temporary pan outside the pan tool", () => {
    useUniverseStore.setState({ activeTool: "select" });
    const bodiesBefore = useUniverseStore.getState().bodies;
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    dragCanvas(canvas, { button: 1, pointerId: 10 });

    expectCameraOnlyPan(bodiesBefore);
  });
});
