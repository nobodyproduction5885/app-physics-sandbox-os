import React from "react";
import { act, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationEvent
} from "../simulation/core";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import { useUniverseStore } from "../state/universeStore";
import { LongRunRetentionPanel } from "./LongRunRetentionPanel";

beforeEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({
    playing: false,
    simulationSnapshot: null,
    simulationEvents: [],
    measurement: null,
    simulationTime: 0,
    diagnostics: {
      totalKineticEnergy: 12,
      totalPotentialEnergy: -10,
      totalAngularMomentum: 3
    }
  });
});

afterEach(() => {
  useUniverseStore.getState().loadPreset("circular-two-body");
});

describe("LongRunRetentionPanel", () => {
  it("states the actual bounded caps and does not invent unavailable measurement history", () => {
    render(<LongRunRetentionPanel />);

    expect(screen.getByRole("heading", { name: /long-run retention/i })).toBeInTheDocument();
    expect(screen.getByText("0 / 4,000 points")).toBeInTheDocument();
    expect(screen.getByText("0 / 120 events")).toBeInTheDocument();
    expect(screen.getByText("1 / 160 samples")).toBeInTheDocument();
    expect(screen.getByText("0 current readings")).toBeInTheDocument();
    expect(screen.getByText(/retained ruler history is unavailable/i)).toBeInTheDocument();
    expect(screen.getByText(/not a browser-memory estimate/i)).toBeInTheDocument();
  });

  it("reads retained trail, event, and measurement values from the live state", () => {
    const state = useUniverseStore.getState();
    const definition = createLiveSimulationDefinition(
      state.bodies ?? [],
      state.params,
      "retention-panel-test"
    );
    const snapshot = advanceSimulation(
      createSimulationSnapshot(definition),
      definition,
      3
    ).snapshot;
    const event: SimulationEvent = {
      id: "event:v2:1:1:retention:1:x",
      type: "impulse",
      simulationTime: snapshot.time,
      involvedBodyIds: [snapshot.bodies[0]?.id ?? "body"],
      measurements: { magnitude: 3, relativeSpeed: 2 },
      explanation: "Test event measurement payload.",
      source: "orbital-lab.commands/1"
    };

    useUniverseStore.setState({
      simulationSnapshot: snapshot,
      simulationEvents: [event],
      measurement: {
        start: { x: 0, y: 0 },
        end: { x: 3, y: 4 }
      },
      simulationTime: snapshot.time,
      diagnostics: {
        totalKineticEnergy: 9,
        totalPotentialEnergy: -7,
        totalAngularMomentum: 3
      }
    });

    render(<LongRunRetentionPanel />);

    expect(screen.getByText("8 / 4,000 points")).toBeInTheDocument();
    expect(screen.getByText("1 / 120 events")).toBeInTheDocument();
    expect(screen.getByText("1 current reading")).toBeInTheDocument();
    expect(screen.getByText("2 retained values")).toBeInTheDocument();
    expect(screen.getByText(/inherit the bounded event ledger/i)).toBeInTheDocument();
  });

  it("increments the bounded energy observation count only when simulation time changes", () => {
    render(<LongRunRetentionPanel />);

    expect(screen.getByText("1 / 160 samples")).toBeInTheDocument();

    act(() => {
      useUniverseStore.setState({
        simulationTime: 0.25,
        diagnostics: {
          totalKineticEnergy: 11,
          totalPotentialEnergy: -8,
          totalAngularMomentum: 3
        }
      });
    });

    expect(screen.getByText("2 / 160 samples")).toBeInTheDocument();

    act(() => {
      useUniverseStore.setState({
        diagnostics: {
          totalKineticEnergy: 15,
          totalPotentialEnergy: -13,
          totalAngularMomentum: 3
        }
      });
    });

    expect(screen.getByText("2 / 160 samples")).toBeInTheDocument();
  });
});
