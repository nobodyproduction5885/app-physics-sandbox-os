import { describe, expect, it } from "vitest";
import {
  alignTrajectorySeries,
  appendTrajectorySample,
  segmentTrajectoryRows,
  trajectorySeriesToCsv,
  trajectoryTimeX,
  validateTrajectorySeries,
  type TrajectoryMetric,
  type TrajectoryReliability,
  type TrajectorySeries
} from "./trajectorySeries";

function series(
  id: string,
  source: "control" | "variant",
  samples: Array<[number, number | null, TrajectoryReliability?]>,
  options: { bodyIds?: string[]; unit?: string; metric?: TrajectoryMetric } = {}
): TrajectorySeries {
  return {
    schemaVersion: 1,
    id,
    metric: options.metric ?? "speed",
    label: "Trajectory",
    samples: samples.map(([simulationTime, value, reliability]) => ({
      simulationTime,
      value,
      bodyIds: options.bodyIds ?? ["probe"],
      unit: options.unit ?? "LU/TU",
      source,
      executionId: `execution:${simulationTime}`,
      reliability: reliability ?? (value === null ? "unavailable" : "numerical")
    }))
  };
}

describe("trajectory-time series", () => {
  it("aligns exact timestamps and discloses bounded interpolation", () => {
    const aligned = alignTrajectorySeries(series("control", "control", [[0, 0], [1, 2], [2, 4]]), series("variant", "variant", [[0, 0], [2, 6]]), { allowInterpolation: true, maximumInterpolationGap: 2 });
    expect(aligned.find((point) => point.simulationTime === 1)).toMatchObject({ alignment: "interpolated", variant: { value: 3, reliability: "interpolated" } });
    const unavailable = alignTrajectorySeries(series("control", "control", [[0, 0], [1, 2]]), series("variant", "variant", [[0, 0], [4, 8]]), { allowInterpolation: true, maximumInterpolationGap: 2 });
    expect(unavailable.find((point) => point.simulationTime === 1)?.alignment).toBe("unavailable");
  });

  it.each([
    ["different ordered body IDs", series("variant", "variant", [[0, 1]], { bodyIds: ["other"] }), /body identity/i],
    ["reversed body pair", series("variant", "variant", [[0, 1]], { bodyIds: ["secondary", "primary"] }), /body identity/i],
    ["different units", series("variant", "variant", [[0, 1]], { unit: "LU" }), /units/i],
    ["different metrics", series("variant", "variant", [[0, 1]], { metric: "position-x" }), /metrics/i],
    ["Control against Control", series("variant", "control", [[0, 1]]), /Variant source/i]
  ])("rejects %s instead of producing a numeric comparison", (_label, variant, error) => {
    const bodyIds = _label === "reversed body pair" ? ["primary", "secondary"] : undefined;
    expect(() => alignTrajectorySeries(series("control", "control", [[0, 1]], { bodyIds }), variant)).toThrow(error);
  });

  it("uses true simulation time for irregular chart positions", () => {
    expect(trajectoryTimeX(1, 0, 10)).toBe(10);
    expect(trajectoryTimeX(9, 0, 10)).toBe(90);
    expect(trajectoryTimeX(5, 5, 5)).toBe(0);
  });

  it("creates visible gaps at null and unreliable samples", () => {
    const rows = alignTrajectorySeries(
      series("control", "control", [[0, 1], [1, null], [2, 3]]),
      series("variant", "variant", [[0, 2], [1, 2.5, "unreliable"], [2, 4]])
    );
    expect(rows[1].alignment).toBe("unavailable");
    expect(segmentTrajectoryRows(rows, "control")).toEqual([
      [{ simulationTime: 0, value: 1 }],
      [{ simulationTime: 2, value: 3 }]
    ]);
    expect(segmentTrajectoryRows(rows, "variant")).toHaveLength(2);
  });

  it("does not interpolate through unreliable endpoints or discontinuity events", () => {
    const control = series("control", "control", [[0, 0], [1, 1], [2, 2]]);
    const unreliable = series("variant", "variant", [[0, 0, "unreliable"], [2, 2]]);
    expect(alignTrajectorySeries(control, unreliable, { allowInterpolation: true, maximumInterpolationGap: 2 })[1].alignment).toBe("unavailable");
    const reliable = series("variant", "variant", [[0, 0], [2, 2]]);
    expect(alignTrajectorySeries(control, reliable, { allowInterpolation: true, maximumInterpolationGap: 2, discontinuityTimes: [0.5] })[1].alignment).toBe("unavailable");
    const unreliableExact = series("control", "control", [[0, 0], [1, 1, "unreliable"], [2, 2]]);
    expect(alignTrajectorySeries(unreliableExact, reliable, { allowInterpolation: true, maximumInterpolationGap: 2 })[1].alignment).toBe("unavailable");
  });

  it("segments exact samples across excessive time gaps and discontinuity events", () => {
    const rows = alignTrajectorySeries(
      series("control", "control", [[0, 0], [10, 10]]),
      series("variant", "variant", [[0, 1], [10, 11]])
    );
    expect(segmentTrajectoryRows(rows, "control", { maximumGap: 1 })).toHaveLength(2);
    expect(segmentTrajectoryRows(rows, "variant", { discontinuityTimes: [5] })).toHaveLength(2);
  });

  it("enforces stable identity semantics inside each retained series", () => {
    const current = series("control", "control", [[0, 0]]);
    expect(() => appendTrajectorySample(current, { simulationTime: 1, value: 1, bodyIds: ["other"], unit: "LU/TU", source: "control", executionId: "execution:1", reliability: "numerical" })).toThrow(/stable/i);
  });

  it("keeps cached normalized series immutable while avoiding repeated full validation", () => {
    const validation = validateTrajectorySeries(series("control", "control", [[0, 0], [1, 1]]));
    expect(validation.ok).toBe(true);
    if (!validation.ok) return;
    const current = validation.value;
    expect(Object.isFrozen(current)).toBe(true);
    expect(Object.isFrozen(current.samples)).toBe(true);
    expect(Object.isFrozen(current.samples[0])).toBe(true);
    expect(Object.isFrozen(current.samples[0].bodyIds)).toBe(true);
    expect(() => { current.samples[0].simulationTime = 100; }).toThrow();
    expect(() => { current.samples[0].bodyIds[0] = "other"; }).toThrow();
    const appended = appendTrajectorySample(current, {
      simulationTime: 2,
      value: 2,
      bodyIds: ["probe"],
      unit: "LU/TU",
      source: "control",
      executionId: "execution:2",
      reliability: "numerical"
    });
    expect(appended.samples.map((sample) => sample.simulationTime)).toEqual([0, 1, 2]);
    expect(validateTrajectorySeries(appended)).toMatchObject({ ok: true });
  });

  it("bounds retained samples and exports formula-safe independent-arm provenance", () => {
    let current = series("control", "control", []);
    for (let index = 0; index < 2_010; index += 1) {
      current = appendTrajectorySample(current, { simulationTime: index, value: index, bodyIds: ["probe"], unit: "LU/TU", source: "control", executionId: `execution:${index}`, reliability: "numerical" });
    }
    expect(current.samples).toHaveLength(2_000);
    const rows = alignTrajectorySeries(series("control", "control", [[0, 1]]), series("variant", "variant", [[0, 2]]));
    const csv = trajectorySeriesToCsv(rows, {
      comparisonId: "comparison:one",
      controlExperimentId: "experiment:control",
      variantExperimentId: "experiment:variant",
      executionId: "execution:one",
      metric: "speed",
      lineageId: "=unsafe",
      studyId: "study:one",
      eventMarkers: [{
        id: "control:event:one",
        simulationTime: 0.5,
        label: "+event",
        bodyIds: ["probe", "primary", "observer"],
        source: "control",
        executionId: "execution:event",
        eventType: "impulse"
      }]
    });
    expect(csv).toContain("'=unsafe");
    expect(csv).toContain("'+event");
    expect(csv).toContain("comparison:one");
    expect(csv).toContain("experiment:control");
    expect(csv).toContain("experiment:variant");
    expect(csv).toContain("controlExecutionId");
    expect(csv).toContain("eventExecutionId");
    expect(csv).toContain("control:event:one");
    expect(csv).toContain("execution:event");
    expect(csv).toContain("0.5,event");
  });
});
