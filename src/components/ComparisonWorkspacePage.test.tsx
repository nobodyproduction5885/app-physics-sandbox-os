import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { ComparisonWorkspacePage } from "./ComparisonWorkspacePage";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import {
  cloneExperimentDocument,
  type ExperimentDocument
} from "../experiments/model/experimentDocument";
import {
  createComparisonDocument,
  replaceComparisonVariant,
  type ComparisonDocument
} from "../comparisons/model/comparisonDocument";
import { comparisonSeries, useComparisonAnalysisStore } from "../comparisons/analysis/comparisonAnalysisStore";

const { downloadPortableTextMock } = vi.hoisted(() => ({
  downloadPortableTextMock: vi.fn()
}));

vi.mock("./experimentBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./experimentBridge")>();
  return { ...actual, downloadPortableText: downloadPortableTextMock };
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  useUniverseStore.getState().loadPreset("circular-two-body");
  useLaboratoryUiStore.getState().clearEventNotices();
  useComparisonAnalysisStore.getState().clear();
});

function comparisonWithUncontrolledMass(source: ExperimentDocument) {
  const comparison = createComparisonDocument(source, { title: "Control / Variant" });
  const variant = cloneExperimentDocument(comparison.variant.experiment);
  const target = [...variant.initialUniverse.bodies]
    .sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id))[1];
  if (!target) throw new Error("Comparison fixture requires a secondary body.");
  target.mass += 0.25;
  variant.currentUniverse.bodies = variant.currentUniverse.bodies.map((body) => (
    body.id === target.id ? { ...body, mass: target.mass } : body
  ));
  return replaceComparisonVariant(comparison, variant, comparison.createdAt);
}

function comparisonWithReorderedBodies(source: ExperimentDocument) {
  const comparison = createComparisonDocument(source, { title: "Control / Variant" });
  const variant = cloneExperimentDocument(comparison.variant.experiment);
  variant.initialUniverse.bodies.reverse();
  variant.currentUniverse.bodies.reverse();
  return replaceComparisonVariant(comparison, variant, comparison.createdAt);
}

function comparisonWithStaleDeclaration(source: ExperimentDocument) {
  const comparison = createComparisonDocument(source, { title: "Control / Variant" });
  comparison.changedVariables = [{
    path: "initialUniverse.params.G",
    label: "stale imported gravity declaration",
    controlValue: source.initialUniverse.params.G,
    variantValue: source.initialUniverse.params.G
  }];
  return comparison;
}

function malformedComparison(source: ExperimentDocument): ComparisonDocument {
  return {
    ...createComparisonDocument(source, { title: "Rejected comparison" }),
    schemaVersion: 999
  } as unknown as ComparisonDocument;
}

function comparisonWithDuplicateArmIdentity(source: ExperimentDocument): ComparisonDocument {
  const comparison = createComparisonDocument(source, { title: "Rejected duplicate-arm comparison" });
  comparison.variant.experiment.id = comparison.control.experiment.id;
  return comparison;
}

describe("ComparisonWorkspacePage", () => {
  it("declares only the launch velocity difference and exports it without an uncontrolled warning", () => {
    render(<ComparisonWorkspacePage />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));

    expect(screen.getByRole("status")).toHaveTextContent(/all detected initial differences are declared/i);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).toContain("declared difference");
    expect(csv).toContain("launch velocity");
    expect(csv).not.toContain("uncontrolled difference");
  });

  it("announces and exports an injected mass difference as uncontrolled beside the declared launch change", () => {
    render(<ComparisonWorkspacePage comparisonFactory={comparisonWithUncontrolledMass} />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));

    const warning = screen.getByRole("alert");
    expect(warning).toHaveTextContent(/1 uncontrolled comparison difference/i);
    expect(warning).toHaveTextContent(/mass/i);

    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).toContain("declared difference");
    expect(csv).toContain("uncontrolled difference");
    expect(csv).toContain("mass");
  });

  it("exposes a DEV acceptance control for a second uncontrolled difference", () => {
    render(<ComparisonWorkspacePage allowAcceptanceMassInjection />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", {
      name: /acceptance: add uncontrolled mass difference/i
    }));

    expect(screen.getByRole("alert")).toHaveTextContent(/uncontrolled comparison difference/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/mass/i);
    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).toContain("declared difference");
    expect(csv).toContain("uncontrolled difference");
  });

  it("keeps launch declarations stable when the Variant body order differs", () => {
    render(<ComparisonWorkspacePage comparisonFactory={comparisonWithReorderedBodies} />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).toContain("declared difference");
    expect(csv).not.toContain("uncontrolled difference");
  });

  it("drops stale preconstructed declarations before display or CSV export", () => {
    render(<ComparisonWorkspacePage comparisonFactory={comparisonWithStaleDeclaration} />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    expect(screen.queryByText("Declared differences")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).not.toContain("stale imported gravity declaration");
    expect(csv).not.toContain("declared difference");
  });

  it("rejects malformed preconstructed data atomically and retains the mounted comparison", () => {
    const { rerender } = render(<ComparisonWorkspacePage />);
    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    expect(screen.getByText("Declared differences")).toBeInTheDocument();

    rerender(<ComparisonWorkspacePage comparisonFactory={malformedComparison} />);
    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));

    expect(screen.getByRole("status")).toHaveTextContent(/rejected atomically/i);
    expect(screen.getByText("Declared differences")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /export comparison csv/i })).toBeInTheDocument();
  });

  it("keeps the mounted comparison when analysis validation rejects duplicate arm identities", () => {
    const { rerender } = render(<ComparisonWorkspacePage />);
    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    const retainedAnalysisId = useComparisonAnalysisStore.getState().document?.comparisonId;
    expect(screen.getByText("Declared differences")).toBeInTheDocument();

    rerender(<ComparisonWorkspacePage comparisonFactory={comparisonWithDuplicateArmIdentity} />);
    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));

    expect(screen.getByRole("status")).toHaveTextContent(/rejected atomically/i);
    expect(screen.getByText("Declared differences")).toBeInTheDocument();
    expect(useComparisonAnalysisStore.getState().document?.comparisonId).toBe(retainedAnalysisId);
  });

  it("renders retained arm evidence, comparison deltas, and CSV export after running both arms", () => {
    useUniverseStore.setState({
      simulationType: "nbody",
      params: {
        G: 0,
        gravityExponent: 2,
        dt: 1,
        softening: 0.1,
        collisionPolicy: "pass-through"
      },
      bodies: [
        {
          id: "alpha",
          position: { x: -3, y: 0 },
          velocity: { x: 1, y: 0 },
          mass: 2,
          radius: 0.1,
          color: "#ffffff"
        },
        {
          id: "beta",
          position: { x: 3, y: 0 },
          velocity: { x: -1, y: 0 },
          mass: 1,
          radius: 0.1,
          color: "#d8ecff"
        }
      ],
      simulationTime: 0,
      stepCount: 0,
      playing: false,
      simulationEvents: [],
      simulationSnapshot: null
    });

    render(<ComparisonWorkspacePage />);

    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    fireEvent.change(screen.getByLabelText("Batch fixed steps"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: /run both batch/i }));

    expect(screen.getByRole("button", { name: /export comparison csv/i })).toBeInTheDocument();
    expect(screen.getByText("Retained measurement evidence")).toBeInTheDocument();
    expect(screen.getByText("Event-time differences")).toBeInTheDocument();
    expect(screen.getByText("Closest-approach Δ")).toBeInTheDocument();
    expect(screen.getByText("Energy-drift Δ")).toBeInTheDocument();
    expect(screen.getAllByText(/retained measurements/i)).toHaveLength(2);
    expect(screen.getByText("comparison-closest-approach")).toBeInTheDocument();
    const analysis = useComparisonAnalysisStore.getState().document;
    expect(analysis).not.toBeNull();
    expect(comparisonSeries(analysis!, "speed", "control")?.samples.at(-1)).toMatchObject({ source: "control", simulationTime: 4 });
    expect(comparisonSeries(analysis!, "speed", "variant")?.samples.at(-1)).toMatchObject({ source: "variant", simulationTime: 4 });
  });

  it("keeps both arms in lockstep through step, playback, pause, and reset", () => {
    vi.useFakeTimers();
    useUniverseStore.setState({
      simulationType: "nbody",
      params: {
        G: 0,
        gravityExponent: 2,
        dt: 1,
        softening: 0.1,
        collisionPolicy: "pass-through"
      },
      bodies: [
        {
          id: "alpha",
          position: { x: -3, y: 0 },
          velocity: { x: 1, y: 0 },
          mass: 2,
          radius: 0.1,
          color: "#ffffff"
        },
        {
          id: "beta",
          position: { x: 3, y: 0 },
          velocity: { x: -1, y: 0 },
          mass: 1,
          radius: 0.1,
          color: "#d8ecff"
        }
      ],
      simulationTime: 0,
      stepCount: 0,
      playing: false,
      simulationEvents: [],
      simulationSnapshot: null
    });

    render(<ComparisonWorkspacePage />);
    fireEvent.click(screen.getByRole("button", { name: /clone active experiment/i }));
    fireEvent.change(screen.getByLabelText("Variant Δ launch speed"), { target: { value: "0.25" } });
    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    fireEvent.change(screen.getByLabelText("Batch fixed steps"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: /step both/i }));

    expect(screen.getAllByText("1 steps")).toHaveLength(2);
    expect(screen.getByText("comparison-closest-approach")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Playback speed"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: /play both/i }));
    act(() => { vi.advanceTimersByTime(41); });

    expect(screen.getByRole("button", { name: /pause both/i })).toBeInTheDocument();
    expect(screen.getAllByText("3 steps")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /pause both/i }));
    act(() => { vi.advanceTimersByTime(200); });
    expect(screen.getAllByText("3 steps")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /apply to variant/i }));
    expect(screen.getAllByText("0 steps")).toHaveLength(2);
    expect(screen.queryByText("comparison-closest-approach")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /step both/i }));
    expect(screen.getAllByText("1 steps")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: /reset both/i }));
    expect(screen.getAllByText("0 steps")).toHaveLength(2);
    expect(screen.queryByText("comparison-closest-approach")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /export comparison csv/i }));
    const csv = downloadPortableTextMock.mock.calls[0]?.[1] as string;
    expect(csv).toContain("declared difference");
    expect(csv).toContain("launch velocity");
  });
});
