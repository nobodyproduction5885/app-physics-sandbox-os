import React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { AnalysisTray, getCircularVelocityRecommendation, getOrbitalPairReading } from "./AnalysisTray";
import type { Body, UniverseParams } from "../physics/types";
import {
  advanceSimulation,
  applySimulationCommand,
  createSimulationSnapshot,
  rebaseSimulationSnapshot,
  type SimulationSnapshot,
} from "../simulation/core";
import { createLiveSimulationDefinition, toLiveBodies } from "../simulation/liveAdapter";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";

const ANALYSIS_BODIES: Body[] = [
  {
    id: "alpha",
    mass: 10,
    radius: 0.12,
    position: { x: -1, y: 0 },
    velocity: { x: 0, y: -0.2 },
    color: "#ffffff",
  },
  {
    id: "beta",
    mass: 1,
    radius: 0.06,
    position: { x: 1, y: 0 },
    velocity: { x: 0, y: 2 },
    color: "#00ffff",
  },
];

function conservativeParams(overrides: Partial<UniverseParams> = {}): UniverseParams {
  return {
    ...useUniverseStore.getState().params,
    G: 0.1,
    gravityExponent: 2,
    dt: 0.01,
    softening: 0,
    airDensity: 0,
    collisionPolicy: "pass-through",
    restitution: 1,
    integrator: "velocity-verlet",
    substeps: 1,
    ...overrides,
  };
}

function seededSnapshot(
  bodies: readonly Body[] = ANALYSIS_BODIES,
  params: UniverseParams = conservativeParams(),
  time = 25,
  step = 500,
): SimulationSnapshot {
  return createSimulationSnapshot(
    createLiveSimulationDefinition(bodies, params, "analysis-tray-test"),
    ["beta"],
    { time, step },
  );
}

function setLiveAnalysisState(
  snapshot: SimulationSnapshot,
  bodies: readonly Body[],
  params: UniverseParams,
): void {
  useUniverseStore.setState({
    bodies: bodies.map((body) => ({
      ...body,
      position: { ...body.position },
      velocity: { ...body.velocity },
      ...(body.thrust ? { thrust: { ...body.thrust } } : {}),
    })),
    params,
    simulationSnapshot: snapshot,
    simulationTime: snapshot.time,
    stepCount: snapshot.step,
    selectedBodyId: "beta",
    playing: false,
  });
}

function withDrift(
  snapshot: SimulationSnapshot,
  energyDrift: number,
  conservationExpected = snapshot.metrics.conservationExpected,
): SimulationSnapshot {
  return {
    ...snapshot,
    metrics: {
      ...snapshot.metrics,
      energyDrift,
      momentumDrift: energyDrift / 2,
      angularMomentumDrift: energyDrift / 4,
      conservationExpected,
    },
  };
}

beforeEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({
    playing: false,
    selectedBodyId: "satellite",
    simulationSnapshot: null,
    simulationEvents: [],
    diagnostics: {
      totalKineticEnergy: 12,
      totalPotentialEnergy: -10,
      totalAngularMomentum: 3,
    },
  });
  useLaboratoryUiStore.setState({ analysisOpen: true, activeChallenge: null, eventNotices: [] });
});

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useLaboratoryUiStore.setState({ analysisOpen: true, activeChallenge: null, eventNotices: [] });
});

describe("AnalysisTray orbital diagnostics", () => {
  it("renders shared anchored-central elements and applies the eligible selected-body circular speed", () => {
    const state = useUniverseStore.getState();
    const reading = getOrbitalPairReading(state.bodies ?? [], state.params, "satellite");
    if (!reading) throw new Error("The circular two-body preset is required for this test.");

    expect(reading.anchoredPrimary).toBe(true);
    expect(reading.analysis.circularOrbitVelocity.value).toBeCloseTo(Math.sqrt(5), 10);
    expect(getCircularVelocityRecommendation(reading, "satellite")?.velocity).toEqual({
      x: 0,
      y: Math.sqrt(5),
    });

    render(<AnalysisTray />);

    expect(screen.getByText("Semi-major axis").parentElement).toHaveTextContent("analytic estimate");
    expect(screen.getByText("Periapsis").parentElement).toHaveTextContent("analytic estimate");
    expect(screen.getByText("Apoapsis").parentElement).toHaveTextContent("analytic estimate");
    expect(screen.getByText("Period").parentElement).toHaveTextContent("analytic estimate");
    expect(screen.getByText("True anomaly").parentElement).toHaveTextContent("analytic estimate");
    expect(screen.getByText("Barycenter").parentElement).toHaveTextContent("instantaneous mass center");

    fireEvent.click(screen.getByRole("button", { name: /set satellite to circular speed/i }));

    const satellite = useUniverseStore.getState().bodies?.find((body) => body.id === "satellite");
    expect(satellite?.velocity.x).toBeCloseTo(0, 12);
    expect(satellite?.velocity.y).toBeCloseTo(Math.sqrt(5), 12);
  });

  it("withholds Keplerian quantities and the helper when the active force law is modified", () => {
    const state = useUniverseStore.getState();
    useUniverseStore.setState({
      params: { ...state.params, gravityExponent: 2.4 },
    });

    render(<AnalysisTray />);

    expect(screen.getByText("Semi-major axis").parentElement).toHaveTextContent("Outside model");
    expect(screen.getByText("Semi-major axis").parentElement).toHaveTextContent("outside reliable conditions");
    expect(screen.getByText(/orbital elements are shown as outside reliable conditions/i)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /set satellite to circular speed/i })).not.toBeInTheDocument();
    expect(screen.getByText(/circular-velocity helper unavailable/i)).toHaveTextContent(/inverse-square/i);
  });

  it("does not fabricate a two-body reading for an N-body scene", () => {
    useUniverseStore.getState().loadPreset("near-newtonian");
    useUniverseStore.setState({ playing: false, selectedBodyId: "p1", simulationSnapshot: null });

    render(<AnalysisTray />);

    expect(screen.getByRole("status")).toHaveTextContent(/reduce to exactly two live bodies/i);
    expect(screen.queryByText("Semi-major axis")).not.toBeInTheDocument();
  });
});

describe("AnalysisTray conservation truth", () => {
  it("displays authoritative numerical drift for a conservative orbit", () => {
    const params = conservativeParams();
    const snapshot = withDrift(seededSnapshot(ANALYSIS_BODIES, params), 0.001, true);
    setLiveAnalysisState(snapshot, ANALYSIS_BODIES, params);

    render(<AnalysisTray />);

    expect(screen.getByRole("heading", { name: "Numerical integration drift" })).toBeInTheDocument();
    expect(screen.getAllByText("1.00e-1%").length).toBeGreaterThan(0);
    expect(screen.getByText("Momentum drift").parentElement).toHaveTextContent("numerical integration drift");
    expect(screen.getByText("Angular momentum drift").parentElement).toHaveTextContent("numerical integration drift");
    expect(screen.getByText(/numerical integration drift remains within the exploratory tolerance/i)).toBeInTheDocument();
  });

  it("resets the bounded series and announces an impulse rebase without a false timestep warning", () => {
    const params = conservativeParams();
    const definition = createLiveSimulationDefinition(ANALYSIS_BODIES, params, "analysis-impulse-test");
    const initial = createSimulationSnapshot(definition, ["beta"], { time: 25, step: 500 });
    const advanced = advanceSimulation(initial, definition, 1).snapshot;
    setLiveAnalysisState(initial, ANALYSIS_BODIES, params);
    render(<AnalysisTray />);

    act(() => {
      setLiveAnalysisState(advanced, toLiveBodies(advanced.bodies, ANALYSIS_BODIES), params);
    });
    expect(screen.getByRole("img", { name: /energy series ranging/i })).toBeInTheDocument();

    const intervention = applySimulationCommand(definition, advanced, {
      id: "analysis-impulse",
      type: "apply-impulse",
      bodyId: "beta",
      impulse: { x: 0.5, y: 0.25 },
    });
    act(() => {
      setLiveAnalysisState(
        intervention.snapshot,
        toLiveBodies(intervention.snapshot.bodies, ANALYSIS_BODIES),
        params,
      );
    });

    expect(screen.getByText(/analysis baseline reset after intervention/i)).toBeInTheDocument();
    expect(screen.getByText(/collecting deterministic samples/i)).toBeInTheDocument();
    expect(screen.queryByRole("img", { name: /energy series ranging/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();
  });

  it.each([
    ["mass", { mass: 2 }],
    ["velocity", { velocity: { x: 0.4, y: 1.6 } }],
  ] as const)("resets the authoritative baseline after a body %s edit", (_label, patch) => {
    const params = conservativeParams();
    const initial = seededSnapshot(ANALYSIS_BODIES, params);
    setLiveAnalysisState(initial, ANALYSIS_BODIES, params);
    render(<AnalysisTray />);

    const editedBodies = ANALYSIS_BODIES.map((body) =>
      body.id === "beta" ? { ...body, ...patch } : body,
    );
    const editedDefinition = createLiveSimulationDefinition(
      editedBodies,
      params,
      "analysis-body-edit-test",
    );
    const rebased = rebaseSimulationSnapshot(
      initial,
      editedDefinition,
      editedDefinition.bodies,
      ["beta"],
    );
    act(() => {
      setLiveAnalysisState(rebased, editedBodies, params);
    });

    expect(screen.getByText(/analysis baseline reset after intervention/i)).toBeInTheDocument();
    expect(screen.getAllByText("0.00e+0%").length).toBeGreaterThan(0);
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();
  });

  it("resets the baseline when the gravity law changes at nonzero time", () => {
    const params = conservativeParams();
    const initial = seededSnapshot(ANALYSIS_BODIES, params);
    setLiveAnalysisState(initial, ANALYSIS_BODIES, params);
    render(<AnalysisTray />);

    const modifiedParams = { ...params, gravityExponent: 2.4 };
    const modifiedDefinition = createLiveSimulationDefinition(
      ANALYSIS_BODIES,
      modifiedParams,
      "analysis-gravity-edit-test",
    );
    const rebased = rebaseSimulationSnapshot(
      initial,
      modifiedDefinition,
      modifiedDefinition.bodies,
      ["beta"],
    );
    act(() => {
      setLiveAnalysisState(rebased, ANALYSIS_BODIES, modifiedParams);
    });

    expect(screen.getByText(/analysis baseline reset after intervention/i)).toBeInTheDocument();
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();
  });

  it("identifies drag and continuous thrust as non-conservative without timestep-error messaging", () => {
    const dragBodies = ANALYSIS_BODIES.map((body) =>
      body.id === "beta" ? { ...body, dragCoefficient: 0.25 } : body,
    );
    const dragParams = conservativeParams({ airDensity: 0.2 });
    const dragSnapshot = withDrift(seededSnapshot(dragBodies, dragParams), 0.5);
    setLiveAnalysisState(dragSnapshot, dragBodies, dragParams);
    render(<AnalysisTray />);

    expect(screen.getByText(/conservation is not expected/i)).toHaveTextContent("drag active");
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();

    const thrustBodies = ANALYSIS_BODIES.map((body) =>
      body.id === "beta" ? { ...body, thrust: { x: 0.2, y: 0 } } : body,
    );
    const thrustParams = conservativeParams();
    const thrustSnapshot = withDrift(seededSnapshot(thrustBodies, thrustParams), 0.5);
    act(() => {
      setLiveAnalysisState(thrustSnapshot, thrustBodies, thrustParams);
    });

    expect(screen.getByText(/conservation is not expected/i)).toHaveTextContent("continuous thrust active");
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();
  });

  it.each([
    ["merge", "merge collision model"],
    ["inelastic", "inelastic collision model"],
    ["absorb", "absorb collision model"],
  ] as const)("does not present %s collision energy change as timestep error", (collisionPolicy, reason) => {
    const params = conservativeParams({ collisionPolicy });
    const snapshot = withDrift(seededSnapshot(ANALYSIS_BODIES, params), 0.5);
    setLiveAnalysisState(snapshot, ANALYSIS_BODIES, params);

    render(<AnalysisTray />);

    expect(screen.getByText(/conservation is not expected/i)).toHaveTextContent(reason);
    expect(screen.getByText(/relative changes describe the active model/i)).toBeInTheDocument();
    expect(screen.queryByText(/reduce the timestep or use precision mode/i)).not.toBeInTheDocument();
  });

  it("names anchored constraints and non-unit restitution instead of making a conservation claim", () => {
    const anchoredBodies = ANALYSIS_BODIES.map((body) =>
      body.id === "alpha" ? { ...body, fixed: true } : body,
    );
    const params = conservativeParams({ collisionPolicy: "elastic", restitution: 0.6 });
    const snapshot = withDrift(seededSnapshot(anchoredBodies, params), 0.1);
    setLiveAnalysisState(snapshot, anchoredBodies, params);

    render(<AnalysisTray />);

    const status = screen.getByText(/conservation is not expected/i);
    expect(status).toHaveTextContent("anchored body constraint");
    expect(status).toHaveTextContent("non-unit restitution");
    expect(status).not.toHaveTextContent(/drift remains within tolerance/i);
  });

  it("shows unavailable rather than inferring drift from legacy diagnostics", () => {
    useUniverseStore.setState({
      simulationSnapshot: null,
      diagnostics: {
        totalKineticEnergy: 1_000,
        totalPotentialEnergy: -1,
        totalAngularMomentum: 50,
      },
    });

    render(<AnalysisTray />);

    expect(screen.getByRole("heading", { name: "Energy analysis" })).toBeInTheDocument();
    expect(screen.getByText(/numerical drift is unavailable until the deterministic core/i)).toBeInTheDocument();
    expect(screen.queryByText(/drift remains within/i)).not.toBeInTheDocument();
  });
});
