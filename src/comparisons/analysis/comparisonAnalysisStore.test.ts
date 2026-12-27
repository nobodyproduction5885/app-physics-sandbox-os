import { describe, expect, it } from "vitest";
import { createExperimentDocument, cloneExperimentDocument } from "../../experiments/model/experimentDocument";
import { createComparisonDocument, replaceComparisonVariant } from "../model/comparisonDocument";
import { runSynchronizedComparisonExperiment } from "../execution/runComparisonExperiment";
import {
  appendComparisonExecution,
  comparisonSeries,
  createComparisonAnalysisDocument,
  validateComparisonAnalysisDocument
} from "./comparisonAnalysisStore";

const now = "2026-08-09T00:00:00.000Z";

function comparison() {
  const source = createExperimentDocument({
    id: "experiment:analysis-source",
    title: "Independent arm analysis",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 0, gravityExponent: 2, dt: 1, softening: 0, collisionPolicy: "pass-through" },
      bodies: [
        { id: "primary", mass: 100, radius: 0.1, color: "#fff", position: { x: -10, y: 0 }, velocity: { x: 0, y: 0 } },
        { id: "probe", mass: 1, radius: 0.1, color: "#0ff", position: { x: 10, y: 0 }, velocity: { x: 0, y: 1 } }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
  const created = createComparisonDocument(source, { id: "comparison:analysis", now });
  const variant = cloneExperimentDocument(created.variant.experiment);
  variant.initialUniverse.bodies.find((body) => body.id === "probe")!.velocity.y = 2;
  variant.currentUniverse.bodies.find((body) => body.id === "probe")!.velocity.y = 2;
  return replaceComparisonVariant(created, variant, now);
}

describe("focused comparison trajectory analysis", () => {
  it("retains bounded samples from genuinely independent synchronized arms with execution provenance", () => {
    const source = comparison();
    expect(source.control.experiment.currentUniverse).not.toBe(source.variant.experiment.currentUniverse);
    expect(source.control.experiment.id).toBe("comparison:analysis:control");
    expect(source.variant.experiment.id).toBe("comparison:analysis:variant");
    let analysis = createComparisonAnalysisDocument(source, "probe");
    const run = runSynchronizedComparisonExperiment(source, 2, "2026-08-09T00:00:01.000Z");
    analysis = appendComparisonExecution(analysis, run.comparison, "execution:independent:1");
    const control = comparisonSeries(analysis, "speed", "control")!;
    const variant = comparisonSeries(analysis, "speed", "variant")!;

    expect(control.samples.map((sample) => sample.simulationTime)).toEqual([0, 2]);
    expect(variant.samples.map((sample) => sample.simulationTime)).toEqual([0, 2]);
    expect(control.samples[1]).toMatchObject({ source: "control", executionId: "execution:independent:1", bodyIds: ["probe"], unit: "LU/TU" });
    expect(variant.samples[1]).toMatchObject({ source: "variant", executionId: "execution:independent:1", bodyIds: ["probe"], unit: "LU/TU" });
    expect(control.samples[1].value).not.toBe(variant.samples[1].value);
    expect(analysis.series.length).toBeLessThanOrEqual(64);
  });

  it("rejects shared arms and strictly validates retained comparison evidence", () => {
    const source = comparison();
    const aliased = {
      ...source,
      variant: { ...source.variant, experiment: source.control.experiment }
    };
    expect(() => createComparisonAnalysisDocument(aliased, "probe")).toThrow(/independently retained/i);

    const valid = createComparisonAnalysisDocument(source, "probe");
    expect(validateComparisonAnalysisDocument(valid)).toEqual({ ok: true, value: valid });
    expect(validateComparisonAnalysisDocument({ ...valid, unexpected: true })).toEqual(
      expect.objectContaining({ ok: false })
    );
    const corrupted = structuredClone(valid);
    corrupted.series[0].samples[0].bodyIds = ["different"];
    expect(validateComparisonAnalysisDocument(corrupted)).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/selected-body identity/i) })
    );
    expect(validateComparisonAnalysisDocument({ ...valid, latestExecutionId: "execution:missing" })).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/latest execution/i) })
    );
    const advanced = appendComparisonExecution(
      valid,
      runSynchronizedComparisonExperiment(source, 1, "2026-08-09T00:00:02.000Z").comparison,
      "execution:newest"
    );
    expect(validateComparisonAnalysisDocument({ ...advanced, latestExecutionId: valid.latestExecutionId })).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/final retained sample/i) })
    );
    const wrongSeriesId = structuredClone(valid);
    wrongSeriesId.series[0].id = "trajectory:unrelated:control:speed";
    expect(validateComparisonAnalysisDocument(wrongSeriesId)).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/series ID/i) })
    );
  });

  it("retains valid multi-body events with explicit arm and execution provenance", () => {
    const source = comparison();
    const observer = { id: "observer", mass: 0.1, radius: 0.05, color: "#f0f", position: { x: 30, y: 0 }, velocity: { x: 0, y: 0 } };
    for (const arm of [source.control, source.variant]) {
      arm.experiment.initialUniverse.bodies.push({ ...observer, position: { ...observer.position }, velocity: { ...observer.velocity } });
      arm.experiment.currentUniverse.bodies.push({ ...observer, position: { ...observer.position }, velocity: { ...observer.velocity } });
      arm.experiment.events.push({
        id: "event:multi-body",
        type: "collision",
        simulationTime: 0,
        bodyIds: ["primary", "probe", "observer"],
        measurements: { separation: 0 },
        explanation: "Three-body retained event",
        detectorVersion: "orbital-lab.events/1"
      });
    }
    const analysis = createComparisonAnalysisDocument(source, "probe", "execution:multi-body");
    expect(analysis.eventMarkers).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "control:event:multi-body",
        bodyIds: ["primary", "probe", "observer"],
        source: "control",
        executionId: "execution:multi-body"
      })
    ]));
    expect(validateComparisonAnalysisDocument(analysis)).toMatchObject({ ok: true });
  });
});
