import { describe, expect, it } from "vitest";
import {
  createMeasurementDefinition,
  defaultUnitForMeasurement,
  validateMeasurementDefinition,
  validateMeasurementSample,
  type MeasurementKind,
  type MeasurementTarget,
} from "./definitions/measurementDefinitions";
import {
  BoundedMeasurementBuffer,
  BoundedRingBuffer
} from "./buffers/boundedMeasurementBuffer";
import {
  BoundedMeasurementSampler,
  FixedIntervalSampler
} from "./sampling/fixedIntervalSampler";

const speedDefinition = createMeasurementDefinition({
  id: "speed-planet",
  label: "Planet speed",
  kind: "speed",
  target: { kind: "body", bodyId: "planet" },
  unit: "LU/TU",
  sampleInterval: 1,
  enabled: true
});

describe("bounded measurement foundation", () => {
  it("validates target-compatible definitions and reports units", () => {
    expect(validateMeasurementDefinition(speedDefinition)).toMatchObject({ ok: true });
    expect(validateMeasurementDefinition({ ...speedDefinition, target: { kind: "system" } })).toMatchObject({ ok: false });
    expect(defaultUnitForMeasurement("total-energy")).toBe("energy units");
  });

  it("validates every measurement family with its stable target and unit semantics", () => {
    const bodyKinds: MeasurementKind[] = ["position-x", "position-y", "speed"];
    const pairKinds: MeasurementKind[] = ["separation", "closest-approach", "orbital-period", "trajectory-divergence"];
    const systemKinds: MeasurementKind[] = ["kinetic-energy", "potential-energy", "total-energy", "angular-momentum", "energy-drift"];
    const targetFor = (kind: MeasurementKind): MeasurementTarget => bodyKinds.includes(kind)
      ? { kind: "body", bodyId: "vehicle" }
      : pairKinds.includes(kind)
        ? { kind: "pair", primaryBodyId: "primary", secondaryBodyId: "vehicle" }
        : { kind: "system" };
    for (const kind of [...bodyKinds, ...pairKinds, ...systemKinds]) {
      const definition = createMeasurementDefinition({
        id: `measurement:${kind}`,
        label: kind,
        kind,
        target: targetFor(kind),
        unit: defaultUnitForMeasurement(kind),
        sampleInterval: 0.5,
        enabled: false,
      });
      expect(validateMeasurementDefinition(definition)).toEqual({ ok: true, value: definition });
    }
  });

  it("rejects malformed definitions and samples at each trust boundary", () => {
    const invalidDefinitions = [
      null,
      { ...speedDefinition, version: 2 },
      { ...speedDefinition, id: "bad id" },
      { ...speedDefinition, label: "" },
      { ...speedDefinition, kind: "temperature" },
      { ...speedDefinition, target: null },
      { ...speedDefinition, target: { kind: "body", bodyId: "" } },
      { ...speedDefinition, target: { kind: "pair", primaryBodyId: "a", secondaryBodyId: "a" } },
      { ...speedDefinition, unit: "" },
      { ...speedDefinition, sampleInterval: 0 },
      { ...speedDefinition, sampleInterval: 86_401 },
      { ...speedDefinition, enabled: "yes" },
      { ...speedDefinition, kind: "separation", target: { kind: "body", bodyId: "vehicle" } },
    ];
    for (const value of invalidDefinitions) {
      expect(validateMeasurementDefinition(value)).toMatchObject({ ok: false, error: expect.any(String) });
    }
    expect(() => createMeasurementDefinition({
      ...speedDefinition,
      id: "bad id",
    })).toThrow(/id/u);

    expect(validateMeasurementSample({ time: 0, value: 1, status: "available" })).toBe(true);
    expect(validateMeasurementSample({ time: 1, value: null, status: "unavailable" })).toBe(true);
    expect(validateMeasurementSample({ time: -1, value: 1, status: "available" })).toBe(false);
    expect(validateMeasurementSample({ time: 0, value: Number.NaN, status: "available" })).toBe(false);
    expect(validateMeasurementSample({ time: 0, value: 1, status: "invented" })).toBe(false);
  });

  it("keeps ring-buffer storage bounded and ordered", () => {
    const buffer = new BoundedRingBuffer<number>(2);
    expect(buffer.push(1)).toBeUndefined();
    expect(buffer.push(2)).toBeUndefined();
    expect(buffer.push(3)).toBe(1);
    expect(buffer.values()).toEqual([2, 3]);
    expect(buffer.at(-1)).toBeUndefined();
    buffer.clear();
    expect(buffer.values()).toEqual([]);
  });

  it("rejects out-of-order samples while retaining only capacity samples", () => {
    const buffer = new BoundedMeasurementBuffer(speedDefinition, 2);
    buffer.append({ time: 0, value: 1, status: "available" });
    buffer.append({ time: 1, value: 2, status: "available" });
    buffer.append({ time: 2, value: null, status: "unavailable" });
    expect(buffer.values().map((sample) => sample.time)).toEqual([1, 2]);
    expect(() => buffer.append({ time: 1.5, value: 3, status: "available" })).toThrow("monotonic");
  });

  it("samples fixed simulation times with bounded catch-up", () => {
    const sampler = new FixedIntervalSampler(1, 2);
    expect(sampler.observe(0, (time) => time).samples).toEqual([0]);
    expect(sampler.observe(0.5, (time) => time).samples).toEqual([]);
    const result = sampler.observe(3.1, (time) => time);
    expect(result.samples).toEqual([1, 2]);
    expect(result.skippedIntervals).toBe(1);
    expect(sampler.observe(2, (time) => time).rejectedAsOutOfOrder).toBe(true);

    const measurementBuffer = new BoundedMeasurementBuffer(speedDefinition, 2);
    const bounded = new BoundedMeasurementSampler(measurementBuffer);
    bounded.observe(0, () => ({ value: 4, status: "available" }));
    bounded.observe(2, () => ({ value: 5, status: "available" }));
    expect(measurementBuffer.values()).toHaveLength(2);
  });
});
