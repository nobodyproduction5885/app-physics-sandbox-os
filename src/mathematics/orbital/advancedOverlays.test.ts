import { describe, expect, it } from "vitest";
import type { Body, UniverseParams } from "../../physics/types";
import {
  LAGRANGE_MAX_CIRCULAR_SPEED_ERROR,
  LAGRANGE_MAX_RADIAL_SPEED_RATIO,
  calculateAdvancedOrbitalOverlays,
  calculateLagrangePoints
} from "./advancedOverlays";

const params: Pick<UniverseParams, "G" | "gravityExponent" | "softening" | "airDensity"> = {
  G: 1, gravityExponent: 2, softening: 0, airDensity: 0
};

function circularPair(primaryMass = 1_000, secondaryMass = 1): Body[] {
  const separation = 10;
  const circularSpeed = Math.sqrt((primaryMass + secondaryMass) / separation);
  return [
    { id: "primary", mass: primaryMass, radius: 1, color: "#fff", position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 } },
    { id: "secondary", mass: secondaryMass, radius: 0.1, color: "#0ff", position: { x: separation, y: 0 }, velocity: { x: 0, y: circularSpeed } }
  ];
}

describe("advanced orbital overlays", () => {
  it("keeps Hill and Laplace SOI distinct and exposes valid near-circular frame evidence", () => {
    const bodies = circularPair(332_946, 1);
    const evidence = calculateAdvancedOrbitalOverlays(bodies, "primary", "secondary", params);
    expect(evidence.hillSphere.value).toBeCloseTo(10 * Math.cbrt(1 / (3 * 332_946)), 12);
    expect(evidence.sphereOfInfluence.value).toBeCloseTo(10 * Math.pow(1 / 332_946, 0.4), 12);
    expect(evidence.hillSphere.value).not.toBe(evidence.sphereOfInfluence.value);
    expect(evidence.lagrange.points).not.toBeNull();
    expect(evidence.lagrange.frame.radialSpeedRatio).toBe(0);
    expect(evidence.lagrange.frame.circularSpeedError).toBeCloseTo(0, 12);
    expect(evidence.lagrange.frame.expectedCircularSpeed).toBeCloseTo(Math.sqrt(332_947 / 10), 12);
  });

  it("converges L1-L5 and uses exact triangular geometry", () => {
    const points = calculateLagrangePoints(
      { mass: 1000, position: { x: 0, y: 0 } },
      { mass: 1, position: { x: 10, y: 0 } }
    );
    expect(points.L1.x).toBeGreaterThan(0);
    expect(points.L1.x).toBeLessThan(10);
    expect(points.L2.x).toBeGreaterThan(10);
    expect(points.L3.x).toBeLessThan(0);
    expect(Math.abs(points.L4.y)).toBeCloseTo(10 * Math.sqrt(3) / 2, 10);
    expect(points.L5.y).toBeCloseTo(-points.L4.y, 12);
  });

  it.each([
    ["high radial velocity", (bodies: Body[]) => { bodies[1].velocity.x = Math.sqrt(100.1); }, /radial-speed ratio/i],
    ["tangential speed far below circular", (bodies: Body[]) => { bodies[1].velocity.y *= 0.5; }, /circular-speed error/i],
    ["tangential speed far above circular", (bodies: Body[]) => { bodies[1].velocity.y *= 1.5; }, /circular-speed error/i],
    ["eccentric trajectory", (bodies: Body[]) => { bodies[1].velocity.x = 1; bodies[1].velocity.y *= 0.8; }, /radial-speed ratio|circular-speed error/i]
  ])("withholds Lagrange coordinates for %s", (_label, mutate, reason) => {
    const bodies = circularPair();
    mutate(bodies);
    const evidence = calculateAdvancedOrbitalOverlays(bodies, "primary", "secondary", params);
    expect(evidence.lagrange).toMatchObject({ points: null, reliability: "outside-reliable-conditions" });
    expect(evidence.lagrange.explanation).toMatch(reason);
    expect(evidence.lagrange.frame.radialSpeedRatio === null || evidence.lagrange.frame.radialSpeedRatio > LAGRANGE_MAX_RADIAL_SPEED_RATIO ||
      evidence.lagrange.frame.circularSpeedError === null || evidence.lagrange.frame.circularSpeedError > LAGRANGE_MAX_CIRCULAR_SPEED_ERROR).toBe(true);
  });

  it("applies separate mass-regime rules to scalar and Lagrange evidence", () => {
    const evidence = calculateAdvancedOrbitalOverlays(circularPair(1, 1), "primary", "secondary", params);
    expect(evidence.hillSphere).toMatchObject({ reliability: "outside-reliable-conditions", value: expect.any(Number) });
    expect(evidence.sphereOfInfluence).toMatchObject({ reliability: "outside-reliable-conditions", value: expect.any(Number) });
    expect(evidence.lagrange).toMatchObject({ reliability: "outside-reliable-conditions", points: null });
    expect(evidence.lagrange.explanation).toMatch(/mass ratio/i);
  });

  it("discloses and rejects a dynamically significant third body for the circular frame", () => {
    const bodies = circularPair();
    bodies.push({ id: "third", mass: 1, radius: 0.1, color: "#f0f", position: { x: 0, y: 10 }, velocity: { x: 0, y: 0 } });
    const evidence = calculateAdvancedOrbitalOverlays(bodies, "primary", "secondary", params);
    expect(evidence.lagrange.points).toBeNull();
    expect(evidence.lagrange.frame.thirdBodySignificance).toBeGreaterThan(0);
    expect(evidence.lagrange.explanation).toMatch(/third-body differential-acceleration ratio/i);
  });

  it("rejects a low-mass third body whose local tidal perturbation dominates the secondary", () => {
    const bodies = circularPair(100, 1);
    bodies.push({ id: "near-secondary", mass: 1e-6, radius: 1e-12, color: "#f0f", position: { x: 10 + 1e-9, y: 0 }, velocity: { x: 0, y: 0 } });
    const evidence = calculateAdvancedOrbitalOverlays(bodies, "primary", "secondary", params);
    expect(evidence.lagrange).toMatchObject({ points: null, reliability: "outside-reliable-conditions" });
    expect(evidence.lagrange.frame.thirdBodySignificance).toBeGreaterThan(1);
    expect(evidence.lagrange.explanation).toMatch(/differential-acceleration ratio/i);
  });

  it.each([
    ["drag", circularPair(), { ...params, airDensity: 1 }, /drag/i],
    ["thrust", circularPair().map((body, index) => index === 1 ? { ...body, thrust: { x: 1, y: 0 } } : body), params, /thrust/i],
    ["softened gravity", circularPair(), { ...params, softening: 1 }, /softening/i],
    ["non-inverse-square law", circularPair(), { ...params, gravityExponent: 3 }, /inverse-square/i]
  ])("reports truthful unavailable Lagrange evidence for %s", (_label, bodies, model, reason) => {
    const evidence = calculateAdvancedOrbitalOverlays(bodies, "primary", "secondary", model);
    expect(evidence.lagrange.points).toBeNull();
    expect(evidence.lagrange.explanation).toMatch(reason);
  });

  it("uses actual separation for softening and withholds roots in an extreme numerical mass regime", () => {
    const tinySeparation = circularPair();
    tinySeparation[1].position.x = 1e-9;
    tinySeparation[1].velocity.y = Math.sqrt((tinySeparation[0].mass + tinySeparation[1].mass) / 1e-9);
    expect(calculateAdvancedOrbitalOverlays(
      tinySeparation,
      "primary",
      "secondary",
      { ...params, softening: 5e-13 }
    ).lagrange).toMatchObject({ points: null, reliability: "unavailable", explanation: expect.stringMatching(/softening/i) });

    const extreme = circularPair(1e30, 1);
    const evidence = calculateAdvancedOrbitalOverlays(extreme, "primary", "secondary", params);
    expect(evidence.lagrange).toMatchObject({
      points: null,
      reliability: "outside-reliable-conditions",
      explanation: expect.stringMatching(/double-precision solver/i)
    });
  });
});
