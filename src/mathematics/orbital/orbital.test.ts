import { describe, expect, it } from "vitest";
import { analyzeTwoBodyOrbit, estimateClosestApproach } from "./orbital";
import { calculateConservationMetrics } from "../conservation";
import { add, cross, normalize, stableUnitFromIds, vec2 } from "../vectors";

const primary = {
  id: "primary",
  mass: 1000,
  position: { x: 0, y: 0 },
  velocity: { x: 0, y: 0 },
};

const secondary = {
  id: "secondary",
  mass: 1,
  position: { x: 10, y: 0 },
  velocity: { x: 0, y: Math.sqrt(1001 / 10) },
};

describe("orbital mathematics", () => {
  it("calculates honest Newtonian circular-orbit quantities", () => {
    const analysis = analyzeTwoBodyOrbit(primary, secondary, {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    });
    expect(analysis.separation).toMatchObject({ status: "exact-current-state", value: 10 });
    expect(analysis.eccentricity.value).toBeCloseTo(0, 10);
    expect(analysis.circularOrbitVelocity.value).toBeCloseTo(Math.sqrt(100.1), 10);
    expect(analysis.escapeVelocity.value).toBeCloseTo(Math.sqrt(200.2), 10);
    expect(analysis.estimatedOrbitalPeriod.value).toBeCloseTo(2 * Math.PI * Math.sqrt(1_000 / 1001), 10);
    expect(analysis.lagrangePoints.status).toBe("analytic-estimate");
  });

  it("does not present Keplerian elements under alternative gravity", () => {
    const analysis = analyzeTwoBodyOrbit(primary, secondary, {
      gravity: { kind: "gravity", strength: 1, exponent: 1.5, softening: 0 },
    });
    expect(analysis.eccentricity.status).toBe("outside-reliable-conditions");
    expect(analysis.estimatedOrbitalPeriod.status).toBe("outside-reliable-conditions");
  });

  it("uses the anchored primary's actual central-field parameter and withholds free-pair-only quantities", () => {
    const anchoredPrimary = { ...primary, fixed: true };
    const anchoredSecondary = {
      ...secondary,
      velocity: { x: 0, y: Math.sqrt(1000 / 10) },
    };
    const analysis = analyzeTwoBodyOrbit(anchoredPrimary, anchoredSecondary, {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    });

    expect(analysis.circularOrbitVelocity).toMatchObject({
      status: "analytic-estimate",
      value: Math.sqrt(100),
    });
    expect(analysis.estimatedOrbitalPeriod.value).toBeCloseTo(2 * Math.PI, 10);
    expect(analysis.hillSphere.status).toBe("unavailable");
    expect(analysis.lagrangePoints.status).toBe("outside-reliable-conditions");
  });

  it("does not infer elements for an anchored secondary", () => {
    const analysis = analyzeTwoBodyOrbit(primary, { ...secondary, fixed: true }, {
      gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 },
    });

    expect(analysis.semiMajorAxis.status).toBe("outside-reliable-conditions");
    expect(analysis.circularOrbitVelocity.status).toBe("outside-reliable-conditions");
  });

  it("reports a bounded numerical closest approach estimate", () => {
    const result = estimateClosestApproach([
      { time: 0, firstPosition: vec2(0, 0), secondPosition: vec2(10, 0) },
      { time: 1, firstPosition: vec2(0, 0), secondPosition: vec2(2, 0) },
      { time: 2, firstPosition: vec2(0, 0), secondPosition: vec2(5, 0) },
    ]);
    expect(result).toMatchObject({ status: "numerical-estimate", time: 1, separation: 2 });
  });

  it("calculates conservation quantities and deterministic vector fallbacks", () => {
    const metrics = calculateConservationMetrics([primary, secondary], {
      kind: "gravity",
      strength: 1,
      exponent: 2,
      softening: 0,
    });
    expect(metrics.totalEnergy).toBeCloseTo(-49.95, 9);
    expect(metrics.centerOfMass.x).toBeCloseTo(10 / 1001, 12);
    expect(cross(vec2(1, 0), vec2(0, 1))).toBe(1);
    expect(normalize(add(vec2(1, 0), vec2(0, 1))).x).toBeCloseTo(Math.SQRT1_2, 12);
    expect(stableUnitFromIds("a", "b")).toEqual(stableUnitFromIds("a", "b"));
  });
});
