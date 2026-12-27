import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Body, FluidCell, Qubit } from "../physics/types";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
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
  toJSON: () => ({}),
} as DOMRect;

const contextMethods = [
  "arc", "beginPath", "clearRect", "closePath", "ellipse", "fill", "fillRect", "fillText",
  "lineTo", "moveTo", "restore", "rotate", "save", "scale", "setLineDash", "setTransform",
  "stroke", "strokeRect", "translate",
] as const;

let frameQueue: FrameRequestCallback[];
let context: CanvasRenderingContext2D;

beforeEach(() => {
  frameQueue = [];
  context = Object.fromEntries(contextMethods.map((method) => [method, vi.fn()])) as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context);
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(canvasRect);
  vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
    frameQueue.push(callback);
    return frameQueue.length;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  Object.defineProperty(HTMLCanvasElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLCanvasElement.prototype, "releasePointerCapture", { configurable: true, value: vi.fn() });
  Object.defineProperty(HTMLCanvasElement.prototype, "hasPointerCapture", { configurable: true, value: vi.fn(() => true) });
  useUniverseStore.getState().loadPreset("near-newtonian");
  useUniverseStore.setState({
    playing: false,
    activeTool: "select",
    selectedBodyId: null,
    measurement: null,
    simulationEvents: [],
    cameraFollowMode: "none",
    cameraFollowTargetId: null,
    viewport: { zoom: 4, panX: 0, panY: 0 },
  });
  useLaboratoryUiStore.getState().applyVisualPreset("analyze");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function nextFrame(timestamp: number): void {
  const callback = frameQueue.shift();
  if (!callback) throw new Error("Physics viewport did not schedule its next frame.");
  act(() => callback(timestamp));
}

function body(overrides: Partial<Body>): Body {
  return {
    id: "body",
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    mass: 1,
    radius: 1,
    color: "#ffffff",
    ...overrides,
  };
}

describe("PhysicsViewport rendered scientific layers", () => {
  it("draws the bounded N-body evidence layers and interaction previews", () => {
    const primary = body({ id: "primary", mass: 100, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } });
    const orbiter = body({
      id: "orbiter",
      mass: 1,
      position: { x: 10, y: 0 },
      velocity: { x: 0, y: Math.sqrt(101 / 10) },
      color: "#00ffff",
    });
    useUniverseStore.setState({
      simulationType: "nbody",
      bodies: [primary, orbiter],
      params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0, collisionPolicy: "pass-through", restitution: 1 },
      selectedBodyId: "orbiter",
      measurement: { start: { x: 0, y: 0 }, end: { x: 10, y: 0 } },
      simulationTime: 0,
      simulationEvents: [{
        id: "event:collision",
        type: "collision",
        simulationTime: 0,
        involvedBodyIds: ["orbiter"],
        measurements: {},
        explanation: "render marker",
        source: "orbital-lab.events/1",
      }],
    });
    const view = render(<PhysicsViewport />);
    const canvas = view.getByLabelText("Interactive toy universe");

    nextFrame(0);
    act(() => useUniverseStore.setState({
      simulationTime: 0.1,
      bodies: [primary, { ...orbiter, position: { x: 10, y: 0.1 } }],
    }));
    nextFrame(100);

    act(() => useUniverseStore.setState({ activeTool: "create" }));
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 200, clientY: 150 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 240, clientY: 170 });
    nextFrame(200);
    fireEvent.pointerCancel(canvas, { pointerId: 1, clientX: 240, clientY: 170 });

    act(() => useUniverseStore.setState({ activeTool: "select" }));
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 2, shiftKey: true, clientX: 180, clientY: 130 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 230, clientY: 180 });
    nextFrame(300);
    fireEvent.pointerCancel(canvas, { pointerId: 2, clientX: 230, clientY: 180 });

    fireEvent.pointerDown(canvas, { button: 0, pointerId: 3, clientX: 240, clientY: 150 });
    fireEvent.pointerMove(canvas, { pointerId: 3, clientX: 250, clientY: 160 });
    nextFrame(400);
    fireEvent.pointerCancel(canvas, { pointerId: 3, clientX: 250, clientY: 160 });

    act(() => useUniverseStore.setState({ activeTool: "velocity" }));
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 4, clientX: 240, clientY: 150 });
    fireEvent.pointerMove(canvas, { pointerId: 4, clientX: 260, clientY: 150 });
    nextFrame(500);
    fireEvent.pointerCancel(canvas, { pointerId: 4, clientX: 260, clientY: 150 });

    expect(context.clearRect).toHaveBeenCalled();
    expect(context.ellipse).toHaveBeenCalled();
    expect(context.fillText).toHaveBeenCalledWith("18 u", 22, 268);
    expect(context.strokeRect).toHaveBeenCalled();
    expect(context.arc).toHaveBeenCalled();
  });

  it("draws quantum amplitudes and phases through the same frame loop", () => {
    const qubits: Qubit[] = [{
      id: "q:one",
      alpha: Math.SQRT1_2,
      beta: Math.SQRT1_2,
      phase: Math.PI / 4,
      position: { x: 1, y: -1 },
    }];
    useUniverseStore.setState({ simulationType: "quantum", qubits, bodies: undefined, fluidGrid: undefined });
    render(<PhysicsViewport />);
    nextFrame(0);
    expect(context.fillRect).toHaveBeenCalledTimes(2);
    expect(context.arc).toHaveBeenCalledTimes(2);
  });

  it("draws fluid cells and velocity vectors while accepting an empty grid", () => {
    const grid: FluidCell[][] = [
      [
        { x: 0, y: 0, velocityX: 0, velocityY: 0, pressure: 1, density: 1 },
        { x: 1, y: 0, velocityX: 0.2, velocityY: -0.1, pressure: 1, density: 1 },
      ],
      [
        { x: 0, y: 1, velocityX: -0.3, velocityY: 0.1, pressure: 1, density: 1 },
        { x: 1, y: 1, velocityX: 0, velocityY: 0, pressure: 1, density: 1 },
      ],
    ];
    useUniverseStore.setState({ simulationType: "fluid", fluidGrid: grid, bodies: undefined, qubits: undefined });
    render(<PhysicsViewport />);
    nextFrame(0);
    expect(context.fillRect).toHaveBeenCalledTimes(4);
    expect(context.lineTo).toHaveBeenCalled();
    act(() => useUniverseStore.setState({ fluidGrid: [] }));
    nextFrame(16);
  });
});
