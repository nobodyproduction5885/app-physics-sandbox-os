import type { Body, UniverseParams, Vec2 } from "../../physics/types";

export const ADVANCED_OVERLAY_MODEL_VERSION = "orbital-lab.overlays/2" as const;
export const LAGRANGE_ROOT_TOLERANCE = 1e-12;
export const OVERLAY_SOFTENING_RELATIVE_TOLERANCE = 1e-12;
export const LAGRANGE_MAX_MASS_RATIO = 0.1;
export const LAGRANGE_MAX_RADIAL_SPEED_RATIO = 0.05;
export const LAGRANGE_MAX_CIRCULAR_SPEED_ERROR = 0.05;
/** Withhold restricted-three-body evidence above one part per million of differential third-body acceleration. */
export const MAX_THIRD_BODY_ACCELERATION_RATIO = 1e-6;
const MAX_ROOT_ITERATIONS = 160;

export type OverlayReliability = "available" | "outside-reliable-conditions" | "unavailable";

export interface ScalarOverlayEstimate {
  value: number | null;
  unit: "LU";
  reliability: OverlayReliability;
  explanation: string;
}

export interface CircularFrameEvidence {
  relativePosition: Vec2;
  separation: number;
  relativeVelocity: Vec2;
  radialVelocity: number;
  tangentialVelocity: number;
  expectedCircularSpeed: number | null;
  radialSpeedRatio: number | null;
  circularSpeedError: number | null;
  massRatio: number;
  thirdBodySignificance: number;
}

export interface LagrangeOverlayEstimate {
  points: Readonly<Record<"L1" | "L2" | "L3" | "L4" | "L5", Vec2>> | null;
  tolerance: number;
  reliability: OverlayReliability;
  explanation: string;
  frame: CircularFrameEvidence;
}

export interface AdvancedOrbitalOverlayEvidence {
  modelVersion: typeof ADVANCED_OVERLAY_MODEL_VERSION;
  primaryId: string;
  secondaryId: string;
  separation: number;
  massRatio: number;
  hillSphere: ScalarOverlayEstimate;
  sphereOfInfluence: ScalarOverlayEstimate;
  lagrange: LagrangeOverlayEstimate;
  collisionThreshold: number;
  selectedPairSeparation: number;
}

export function calculateAdvancedOrbitalOverlays(
  bodies: readonly Body[],
  primaryId: string,
  secondaryId: string,
  params: Pick<UniverseParams, "G" | "gravityExponent" | "softening" | "airDensity">
): AdvancedOrbitalOverlayEvidence {
  const primary = bodies.find((body) => body.id === primaryId);
  const secondary = bodies.find((body) => body.id === secondaryId);
  if (!primary || !secondary || primary.id === secondary.id) throw new Error("Advanced overlays require two distinct available bodies.");
  assertFiniteBody(primary);
  assertFiniteBody(secondary);
  const frame = circularFrameEvidence(bodies, primary, secondary, params.G);
  const { separation, massRatio } = frame;
  const base = {
    modelVersion: ADVANCED_OVERLAY_MODEL_VERSION,
    primaryId,
    secondaryId,
    separation,
    massRatio,
    collisionThreshold: primary.radius + secondary.radius,
    selectedPairSeparation: separation
  } as const;

  const forceFailure = forceModelFailure(params, separation);
  if (forceFailure || !(separation > 0) || !(primary.mass > 0) || !(secondary.mass > 0)) {
    const explanation = forceFailure ?? "Bodies require positive mass and nonzero separation.";
    const unavailable: ScalarOverlayEstimate = { value: null, unit: "LU", reliability: "unavailable", explanation };
    return { ...base, hillSphere: unavailable, sphereOfInfluence: { ...unavailable }, lagrange: lagrangeUnavailable(frame, "unavailable", explanation) };
  }

  const hillRadius = separation * Math.cbrt(secondary.mass / (3 * primary.mass));
  const soiRadius = separation * Math.pow(secondary.mass / primary.mass, 2 / 5);
  const scalarReasons = approximationReasons(bodies, massRatio, frame.thirdBodySignificance);
  const scalarReliability: OverlayReliability = scalarReasons.length === 0 ? "available" : "outside-reliable-conditions";
  const scalarNote = scalarReasons.length === 0
    ? `Small-secondary approximation satisfies mass ratio <= ${LAGRANGE_MAX_MASS_RATIO} and third-body differential-acceleration ratio <= ${MAX_THIRD_BODY_ACCELERATION_RATIO}.`
    : scalarReasons.join(" ");

  const lagrangeFailures = [
    ...scalarReasons,
    ...nonConservativeReasons(bodies, params),
    ...circularityReasons(frame)
  ];
  let lagrange: LagrangeOverlayEstimate;
  if (lagrangeFailures.length > 0) {
    lagrange = lagrangeUnavailable(frame, "outside-reliable-conditions", lagrangeFailures.join(" "));
  } else {
    try {
      lagrange = {
        points: calculateLagrangePoints(primary, secondary),
        tolerance: LAGRANGE_ROOT_TOLERANCE,
        reliability: "available",
        explanation: `Circular restricted three-body assumptions pass: radial-speed ratio <= ${LAGRANGE_MAX_RADIAL_SPEED_RATIO}, circular-speed error <= ${LAGRANGE_MAX_CIRCULAR_SPEED_ERROR}, and root tolerance ${LAGRANGE_ROOT_TOLERANCE}.`,
        frame
      };
    } catch {
      lagrange = lagrangeUnavailable(frame, "outside-reliable-conditions", "The bounded double-precision solver could not bracket every collinear Lagrange root in this extreme mass regime; coordinates are withheld.");
    }
  }

  return {
    ...base,
    hillSphere: { value: hillRadius, unit: "LU", reliability: scalarReliability, explanation: `Hill estimate r(m/3M)^(1/3). ${scalarNote}` },
    sphereOfInfluence: { value: soiRadius, unit: "LU", reliability: scalarReliability, explanation: `Laplace sphere of influence r(m/M)^(2/5); it is not the Hill radius. ${scalarNote}` },
    lagrange
  };
}

export function calculateLagrangePoints(
  primary: Pick<Body, "mass" | "position">,
  secondary: Pick<Body, "mass" | "position">
): Record<"L1" | "L2" | "L3" | "L4" | "L5", Vec2> {
  const separation = distance(primary.position, secondary.position);
  if (!(primary.mass > 0) || !(secondary.mass > 0) || !(separation > 0)) throw new Error("Lagrange calculation requires positive masses and separation.");
  const mu = secondary.mass / (primary.mass + secondary.mass);
  const first = -mu;
  const second = 1 - mu;
  const epsilon = Math.max(1e-9, mu * 1e-6);
  const equation = (x: number) => x - (1 - mu) * (x + mu) / Math.pow(Math.abs(x + mu), 3) - mu * (x - second) / Math.pow(Math.abs(x - second), 3);
  const normalized = {
    L1: bisect(equation, first + epsilon, second - epsilon),
    L2: bisect(equation, second + epsilon, 5),
    L3: bisect(equation, -5, first - epsilon),
    L4: 0.5 - mu,
    L5: 0.5 - mu
  };
  const barycenter = {
    x: (primary.position.x * primary.mass + secondary.position.x * secondary.mass) / (primary.mass + secondary.mass),
    y: (primary.position.y * primary.mass + secondary.position.y * secondary.mass) / (primary.mass + secondary.mass)
  };
  const axis = { x: (secondary.position.x - primary.position.x) / separation, y: (secondary.position.y - primary.position.y) / separation };
  const perpendicular = { x: -axis.y, y: axis.x };
  const project = (x: number, y = 0): Vec2 => ({
    x: barycenter.x + separation * (axis.x * x + perpendicular.x * y),
    y: barycenter.y + separation * (axis.y * x + perpendicular.y * y)
  });
  return {
    L1: project(normalized.L1), L2: project(normalized.L2), L3: project(normalized.L3),
    L4: project(normalized.L4, Math.sqrt(3) / 2), L5: project(normalized.L5, -Math.sqrt(3) / 2)
  };
}

function circularFrameEvidence(bodies: readonly Body[], primary: Body, secondary: Body, gravity: number): CircularFrameEvidence {
  const relativePosition = { x: secondary.position.x - primary.position.x, y: secondary.position.y - primary.position.y };
  const relativeVelocity = { x: secondary.velocity.x - primary.velocity.x, y: secondary.velocity.y - primary.velocity.y };
  const separation = Math.hypot(relativePosition.x, relativePosition.y);
  const radialVelocity = separation > 0 ? (relativeVelocity.x * relativePosition.x + relativeVelocity.y * relativePosition.y) / separation : Number.NaN;
  const tangentialVelocity = separation > 0 ? (relativePosition.x * relativeVelocity.y - relativePosition.y * relativeVelocity.x) / separation : Number.NaN;
  const expectedCircularSpeed = gravity > 0 && separation > 0 && primary.mass > 0 && secondary.mass > 0
    ? Math.sqrt(gravity * (primary.mass + secondary.mass) / separation)
    : null;
  return {
    relativePosition,
    separation,
    relativeVelocity,
    radialVelocity,
    tangentialVelocity,
    expectedCircularSpeed,
    radialSpeedRatio: expectedCircularSpeed && Number.isFinite(radialVelocity) ? Math.abs(radialVelocity) / expectedCircularSpeed : null,
    circularSpeedError: expectedCircularSpeed && Number.isFinite(tangentialVelocity) ? Math.abs(Math.abs(tangentialVelocity) - expectedCircularSpeed) / expectedCircularSpeed : null,
    massRatio: secondary.mass / primary.mass,
    thirdBodySignificance: thirdBodySignificance(bodies, primary, secondary, separation)
  };
}

function thirdBodySignificance(bodies: readonly Body[], primary: Body, secondary: Body, separation: number): number {
  if (!(separation > 0) || !(primary.mass + secondary.mass > 0)) return Number.POSITIVE_INFINITY;
  const selectedPairAcceleration = (primary.mass + secondary.mass) / (separation * separation);
  let differentialAcceleration = 0;
  for (const body of bodies) {
    if (body.id === primary.id || body.id === secondary.id) continue;
    const onPrimary = pointMassAcceleration(primary.position, body);
    const onSecondary = pointMassAcceleration(secondary.position, body);
    if (!onPrimary || !onSecondary) return Number.POSITIVE_INFINITY;
    differentialAcceleration += Math.hypot(
      onSecondary.x - onPrimary.x,
      onSecondary.y - onPrimary.y
    );
  }
  return differentialAcceleration / selectedPairAcceleration;
}

function forceModelFailure(params: Pick<UniverseParams, "G" | "gravityExponent" | "softening">, separation: number): string | null {
  if (!Number.isFinite(params.G) || !(params.G > 0) || params.gravityExponent !== 2) return "Requires positive Newtonian inverse-square gravity.";
  if (!Number.isFinite(params.softening) || params.softening < 0 || Math.abs(params.softening) > OVERLAY_SOFTENING_RELATIVE_TOLERANCE * separation) return `Requires softening <= ${OVERLAY_SOFTENING_RELATIVE_TOLERANCE} times the selected-system separation.`;
  return null;
}

function approximationReasons(bodies: readonly Body[], massRatio: number, significance: number): string[] {
  const reasons: string[] = [];
  if (!Number.isFinite(massRatio) || massRatio > LAGRANGE_MAX_MASS_RATIO) reasons.push(`Secondary-to-primary mass ratio ${formatRatio(massRatio)} exceeds ${LAGRANGE_MAX_MASS_RATIO}.`);
  if (!Number.isFinite(significance) || significance > MAX_THIRD_BODY_ACCELERATION_RATIO) reasons.push(`Third-body differential-acceleration ratio ${formatRatio(significance)} exceeds ${MAX_THIRD_BODY_ACCELERATION_RATIO}.`);
  if (bodies.length < 2) reasons.push("Two distinct bodies are required.");
  return reasons;
}

function nonConservativeReasons(bodies: readonly Body[], params: Pick<UniverseParams, "airDensity">): string[] {
  const reasons: string[] = [];
  if ((params.airDensity ?? 0) > 0) reasons.push("Circular rotating-frame evidence is unavailable while drag is active.");
  if (bodies.some((body) => body.thrust && Math.hypot(body.thrust.x, body.thrust.y) > 0)) reasons.push("Circular rotating-frame evidence is unavailable while continuous thrust is active.");
  return reasons;
}

function circularityReasons(frame: CircularFrameEvidence): string[] {
  const reasons: string[] = [];
  if (frame.radialSpeedRatio === null || !Number.isFinite(frame.radialSpeedRatio) || frame.radialSpeedRatio > LAGRANGE_MAX_RADIAL_SPEED_RATIO) reasons.push(`Radial-speed ratio ${formatRatio(frame.radialSpeedRatio)} exceeds ${LAGRANGE_MAX_RADIAL_SPEED_RATIO}.`);
  if (frame.circularSpeedError === null || !Number.isFinite(frame.circularSpeedError) || frame.circularSpeedError > LAGRANGE_MAX_CIRCULAR_SPEED_ERROR) reasons.push(`Circular-speed error ${formatRatio(frame.circularSpeedError)} exceeds ${LAGRANGE_MAX_CIRCULAR_SPEED_ERROR}.`);
  return reasons;
}

function lagrangeUnavailable(frame: CircularFrameEvidence, reliability: Exclude<OverlayReliability, "available">, explanation: string): LagrangeOverlayEstimate {
  return { points: null, tolerance: LAGRANGE_ROOT_TOLERANCE, reliability, explanation, frame };
}

function assertFiniteBody(body: Body): void {
  if (![body.mass, body.radius, body.position.x, body.position.y, body.velocity.x, body.velocity.y].every(Number.isFinite)) throw new Error("Advanced overlays require finite body state.");
}

function formatRatio(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "unavailable" : value.toExponential(3);
}

function bisect(fn: (x: number) => number, leftStart: number, rightStart: number): number {
  let left = leftStart;
  let right = rightStart;
  let leftValue = fn(left);
  const rightValue = fn(right);
  if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue) || Math.sign(leftValue) === Math.sign(rightValue)) throw new Error("Lagrange root could not be bounded.");
  for (let index = 0; index < MAX_ROOT_ITERATIONS; index += 1) {
    const middle = (left + right) / 2;
    const middleValue = fn(middle);
    if (Math.abs(middleValue) <= LAGRANGE_ROOT_TOLERANCE || right - left <= LAGRANGE_ROOT_TOLERANCE) return middle;
    if (Math.sign(middleValue) === Math.sign(leftValue)) { left = middle; leftValue = middleValue; } else right = middle;
  }
  return (left + right) / 2;
}

function distance(first: Vec2, second: Vec2): number {
  return Math.hypot(first.x - second.x, first.y - second.y);
}

function pointMassAcceleration(position: Vec2, source: Pick<Body, "mass" | "position">): Vec2 | null {
  const dx = source.position.x - position.x;
  const dy = source.position.y - position.y;
  const radius = Math.hypot(dx, dy);
  if (!(source.mass > 0) || !(radius > 0) || !Number.isFinite(radius)) return null;
  const scale = source.mass / (radius * radius * radius);
  return { x: dx * scale, y: dy * scale };
}
