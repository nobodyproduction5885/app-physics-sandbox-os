import React from "react";
import { fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getChallengeDefinition } from "../challenges/catalog/challengeCatalog";
import type { Body, UniverseParams } from "../physics/types";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import {
  calculateViewportAccelerations,
  isKeplerianOrbitGuideEligible,
  PhysicsViewport,
  toViewportDynamicVector
} from "./PhysicsViewport";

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

const body = (overrides: Partial<Body> = {}): Body => ({
  id: "editable",
  position: { x: 0, y: 0 },
  velocity: { x: 0, y: 0 },
  mass: 1,
  radius: 5,
  color: "#ffffff",
  ...overrides
});

const orbitalParams = (overrides: Partial<UniverseParams> = {}): UniverseParams => ({
  G: 6,
  gravityExponent: 2,
  dt: 0.01,
  softening: 0,
  ...overrides
});

beforeEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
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
    activeTool: "select",
    selectedBodyId: null,
    measurement: null,
    editPast: [],
    editFuture: [],
    viewport: { zoom: 4, panX: 0, panY: 0 }
  });
});

afterEach(() => {
  useLaboratoryUiStore.getState().clearChallengeSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("PhysicsViewport", () => {
  it("renders a canvas", () => {
    const { getByLabelText } = render(<PhysicsViewport />);
    expect(getByLabelText("Interactive toy universe")).toBeInstanceOf(
      HTMLCanvasElement
    );
  });

  it("leaves Delete and Backspace to focused native controls", () => {
    const selectedBodyId = useUniverseStore.getState().bodies?.[0]?.id;
    expect(selectedBodyId).toBeDefined();
    useUniverseStore.setState({ selectedBodyId: selectedBodyId ?? null });
    const beforeBodies = useUniverseStore.getState().bodies;
    const { getByRole } = render(
      <>
        <PhysicsViewport />
        <button>Focusable action</button>
        <a href="#focusable">Focusable link</a>
      </>
    );

    fireEvent.keyDown(getByRole("button", { name: "Focusable action" }), {
      key: "Delete"
    });
    fireEvent.keyDown(getByRole("link", { name: "Focusable link" }), {
      key: "Backspace"
    });

    expect(useUniverseStore.getState().bodies).toEqual(beforeBodies);
    expect(useUniverseStore.getState().selectedBodyId).toBe(selectedBodyId);
  });

  it("creates a body and velocity from one drag gesture", () => {
    useUniverseStore.setState({ activeTool: "create" });
    const beforeCount = useUniverseStore.getState().bodies?.length ?? 0;
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 1,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 1,
      clientX: 240,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 1,
      clientX: 240,
      clientY: 150
    });

    const state = useUniverseStore.getState();
    expect(state.bodies).toHaveLength(beforeCount + 1);
    const created = state.bodies?.find((candidate) => candidate.id === state.selectedBodyId);
    expect(created?.position.x).toBeCloseTo(0, 8);
    expect(created?.position.y).toBeCloseTo(0, 8);
    expect(created?.velocity.x).toBeCloseTo(5, 8);
    expect(created?.velocity.y).toBeCloseTo(0, 8);
  });

  it("does not let a stale disallowed canvas tool bypass active challenge rules", () => {
    const stableOrbit = getChallengeDefinition("stable-orbit");
    if (!stableOrbit) throw new Error("Stable Orbit challenge is required for this test.");
    useLaboratoryUiStore.getState().startChallengeSession(stableOrbit);
    useUniverseStore.setState({ activeTool: "create" });
    const beforeCount = useUniverseStore.getState().bodies?.length ?? 0;
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 11,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 11,
      clientX: 240,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 11,
      clientX: 240,
      clientY: 150
    });

    expect(useUniverseStore.getState().bodies).toHaveLength(beforeCount);
  });

  it("replaces a body velocity with the velocity tool", () => {
    useUniverseStore.setState({ activeTool: "velocity", bodies: [body()] });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 2,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 2,
      clientX: 240,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 2,
      clientX: 240,
      clientY: 150
    });

    expect(useUniverseStore.getState().bodies?.[0].velocity.x).toBeCloseTo(5, 8);
  });

  it("repositions a paused body with the select tool", () => {
    useUniverseStore.setState({ activeTool: "select", bodies: [body()] });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 3,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 3,
      clientX: 220,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 3,
      clientX: 220,
      clientY: 150
    });

    expect(useUniverseStore.getState().bodies?.[0].position).toEqual({
      x: 5,
      y: 0
    });
  });

  it("preserves the pointer-to-center offset during an off-center drag", () => {
    useUniverseStore.setState({
      activeTool: "select",
      bodies: [body({ position: { x: 10, y: 0 }, radius: 8 })]
    });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    // World x=12 is inside the body but two units right of its center.
    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 4,
      clientX: 248,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 4,
      clientX: 268,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 4,
      clientX: 268,
      clientY: 150
    });

    // The pointer moved five world units, so the center moves from 10 to 15—not 17.
    expect(useUniverseStore.getState().bodies?.[0].position).toEqual({
      x: 15,
      y: 0
    });
  });

  it("does not create edit history for a selection click with no movement", () => {
    useUniverseStore.setState({ activeTool: "select", bodies: [body()] });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 5,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 5,
      clientX: 200,
      clientY: 150
    });

    const state = useUniverseStore.getState();
    expect(state.selectedBodyId).toBe("editable");
    expect(state.bodies?.[0].position).toEqual({ x: 0, y: 0 });
    expect(state.editPast).toHaveLength(0);
  });

  it("records a world-space measurement", () => {
    useUniverseStore.setState({ activeTool: "measure" });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 6,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 6,
      clientX: 240,
      clientY: 150
    });
    fireEvent.pointerUp(canvas, {
      pointerId: 6,
      clientX: 240,
      clientY: 150
    });

    const measurement = useUniverseStore.getState().measurement;
    expect(measurement).not.toBeNull();
    expect(
      Math.hypot(
        (measurement?.end.x ?? 0) - (measurement?.start.x ?? 0),
        (measurement?.end.y ?? 0) - (measurement?.start.y ?? 0)
      )
    ).toBeCloseTo(10, 8);
  });

  it("restores the previous measurement when a gesture is cancelled", () => {
    useUniverseStore.setState({
      activeTool: "measure",
      measurement: { start: { x: -1, y: 0 }, end: { x: 1, y: 0 } }
    });
    const { getByLabelText } = render(<PhysicsViewport />);
    const canvas = getByLabelText("Interactive toy universe");

    fireEvent.pointerDown(canvas, {
      button: 0,
      pointerId: 7,
      clientX: 200,
      clientY: 150
    });
    fireEvent.pointerMove(canvas, {
      pointerId: 7,
      clientX: 240,
      clientY: 150
    });
    fireEvent.pointerCancel(canvas, {
      pointerId: 7,
      clientX: 240,
      clientY: 150
    });

    expect(useUniverseStore.getState().measurement).toEqual({
      start: { x: -1, y: 0 },
      end: { x: 1, y: 0 }
    });
  });
});

describe("PhysicsViewport scientific overlays", () => {
  const primary = body({
    id: "primary",
    mass: 10,
    position: { x: 0, y: 0 }
  });
  const orbiter = body({
    id: "orbiter",
    mass: 1,
    position: { x: 12, y: 0 },
    velocity: { x: 0, y: 2 }
  });

  it("withholds the conic guide outside an unsoftened, unforced Newtonian pair", () => {
    expect(isKeplerianOrbitGuideEligible([primary, orbiter], orbitalParams())).toBe(true);
    expect(
      isKeplerianOrbitGuideEligible([primary, orbiter], orbitalParams({ G: -6 }))
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible(
        [primary, orbiter],
        orbitalParams({ gravityExponent: 1.9 })
      )
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible([primary, orbiter], orbitalParams({ softening: 0.1 }))
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible([primary, orbiter], orbitalParams({ airDensity: 0.01 }))
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible(
        [primary, { ...orbiter, thrust: { x: 0.01, y: 0 } }],
        orbitalParams()
      )
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible(
        [primary, { ...orbiter, fixed: true }],
        orbitalParams()
      )
    ).toBe(false);
    expect(
      isKeplerianOrbitGuideEligible(
        [primary, orbiter, body({ id: "third", position: { x: -8, y: 0 } })],
        orbitalParams()
      )
    ).toBe(false);
  });

  it("uses the core's softened gravity, drag, thrust, and fixed-body rules", () => {
    const target = body({
      id: "target",
      mass: 2,
      position: { x: 3, y: 4 },
      velocity: { x: 3, y: 4 },
      dragCoefficient: 0.5,
      thrust: { x: 2, y: 0 }
    });
    const source = body({ id: "source", mass: 10, position: { x: 0, y: 0 } });
    const params = orbitalParams({ G: 6, softening: 4, airDensity: 0.8 });

    const [targetAcceleration] = calculateViewportAccelerations([target, source], params);
    const denominator = Math.pow(3 * 3 + 4 * 4 + 4 * 4, 1.5);
    const gravity = { x: (-3 * 6 * 10) / denominator, y: (-4 * 6 * 10) / denominator };
    // Quadratic core drag: -(rho * Cd * |v| / m) * v, then thrust / mass.
    expect(targetAcceleration.x).toBeCloseTo(gravity.x - 3 + 1, 12);
    expect(targetAcceleration.y).toBeCloseTo(gravity.y - 4, 12);

    const [fixedAcceleration] = calculateViewportAccelerations(
      [{ ...target, fixed: true }, source],
      params
    );
    expect(fixedAcceleration).toEqual({ x: 0, y: 0 });
  });

  it("converts the displayed acceleration to net force with the body's mass", () => {
    const acceleration = { x: -1.25, y: 0.5 };
    expect(toViewportDynamicVector({ mass: 4 }, acceleration, "acceleration")).toEqual(
      acceleration
    );
    expect(toViewportDynamicVector({ mass: 4 }, acceleration, "net-force")).toEqual({
      x: -5,
      y: 2
    });
  });
});
