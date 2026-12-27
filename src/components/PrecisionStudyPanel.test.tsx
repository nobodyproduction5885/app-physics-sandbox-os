import React from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { PrecisionStudyPanel } from "./PrecisionStudyPanel";
import { useUniverseStore } from "../state/universeStore";

beforeEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationTime: 1.25, stepCount: 37, simulationSnapshot: null });
});

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
});

describe("PrecisionStudyPanel", () => {
  it("captures the current live scene without mutating it and reports all four branches", () => {
    const bodiesBefore = structuredClone(useUniverseStore.getState().bodies);

    render(<PrecisionStudyPanel />);

    fireEvent.change(screen.getByLabelText("Precision study duration"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Precision study coarse timestep"), { target: { value: "0.04" } });
    fireEvent.click(screen.getByRole("button", { name: /run precision study/i }));

    expect(screen.getByText(/Captured baseline: step 37 · t = 1.250 TU/i)).toBeInTheDocument();
    expect(screen.getByText(/Velocity Verlet · coarse/i)).toBeInTheDocument();
    expect(screen.getByText(/Velocity Verlet · fine/i)).toBeInTheDocument();
    expect(screen.getByText(/Runge–Kutta 4 · coarse/i)).toBeInTheDocument();
    expect(screen.getByText(/Runge–Kutta 4 · fine/i)).toBeInTheDocument();
    expect(screen.getByText(/Fine RK4 is a numerical reference, not analytic ground truth/i)).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/relative ΔE is a state change/i);
    expect(useUniverseStore.getState().bodies).toEqual(bodiesBefore);
    expect(useUniverseStore.getState().simulationTime).toBe(1.25);
    expect(useUniverseStore.getState().stepCount).toBe(37);
  });
});
