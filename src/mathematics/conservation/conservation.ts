import {
  add,
  cross,
  magnitude,
  magnitudeSquared,
  scale,
  type Vec2,
  ZERO_VEC2,
} from "../vectors";
import type { GravityModelDefinition } from "../../simulation/forces/gravity";

export interface MassPoint2D {
  readonly id: string;
  readonly mass: number;
  readonly position: Vec2;
  readonly velocity: Vec2;
}

export interface ConservationMetrics {
  readonly kineticEnergy: number;
  readonly potentialEnergy: number;
  readonly totalEnergy: number;
  readonly linearMomentum: Vec2;
  readonly angularMomentum: number;
  readonly centerOfMass: Vec2;
  /** p = 1 potentials have an arbitrary additive reference. */
  readonly potentialReference: "zero-at-infinity" | "arbitrary";
}

export interface ConservationDrift {
  readonly energy: number;
  readonly momentum: number;
  readonly angularMomentum: number;
}

const DRIFT_EPSILON = 1e-12;

function ordered<T extends MassPoint2D>(bodies: readonly T[]): readonly T[] {
  return [...bodies].sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * Potential matching the softened vector gravity law:
 * F = Gm₁m₂ r / (r² + ε²)^((p + 1) / 2).
 */
export function pairPotentialEnergy(
  first: Pick<MassPoint2D, "mass" | "position">,
  second: Pick<MassPoint2D, "mass" | "position">,
  gravity: GravityModelDefinition,
): number {
  const dx = second.position.x - first.position.x;
  const dy = second.position.y - first.position.y;
  const softenedRadius = Math.sqrt(
    dx * dx + dy * dy + gravity.softening * gravity.softening,
  );
  if (!(softenedRadius > 0) || !Number.isFinite(softenedRadius)) return 0;
  const coefficient = gravity.strength * first.mass * second.mass;
  if (gravity.exponent === 1) return coefficient * Math.log(softenedRadius);
  return (
    (-coefficient / (gravity.exponent - 1)) *
    Math.pow(softenedRadius, 1 - gravity.exponent)
  );
}

export function calculateConservationMetrics(
  bodies: readonly MassPoint2D[],
  gravity: GravityModelDefinition,
): ConservationMetrics {
  let kineticEnergy = 0;
  let potentialEnergy = 0;
  let linearMomentum: Vec2 = ZERO_VEC2;
  let angularMomentum = 0;
  let totalMass = 0;
  let weightedPosition: Vec2 = ZERO_VEC2;
  const stableBodies = ordered(bodies);

  for (const body of stableBodies) {
    kineticEnergy += 0.5 * body.mass * magnitudeSquared(body.velocity);
    linearMomentum = add(linearMomentum, scale(body.velocity, body.mass));
    angularMomentum += body.mass * cross(body.position, body.velocity);
    totalMass += body.mass;
    weightedPosition = add(weightedPosition, scale(body.position, body.mass));
  }
  for (let leftIndex = 0; leftIndex < stableBodies.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < stableBodies.length; rightIndex += 1) {
      potentialEnergy += pairPotentialEnergy(
        stableBodies[leftIndex],
        stableBodies[rightIndex],
        gravity,
      );
    }
  }

  return {
    kineticEnergy,
    potentialEnergy,
    totalEnergy: kineticEnergy + potentialEnergy,
    linearMomentum,
    angularMomentum,
    centerOfMass: totalMass > 0 ? scale(weightedPosition, 1 / totalMass) : ZERO_VEC2,
    potentialReference:
      gravity.exponent === 1 ? "arbitrary" : "zero-at-infinity",
  };
}

function relativeDifference(current: number, baseline: number): number {
  return Math.abs(current - baseline) / Math.max(Math.abs(baseline), DRIFT_EPSILON);
}

export function calculateConservationDrift(
  baseline: ConservationMetrics,
  current: ConservationMetrics,
): ConservationDrift {
  const momentumDelta = magnitude({
    x: current.linearMomentum.x - baseline.linearMomentum.x,
    y: current.linearMomentum.y - baseline.linearMomentum.y,
  });
  const baselineMomentum = magnitude(baseline.linearMomentum);
  return {
    energy: relativeDifference(current.totalEnergy, baseline.totalEnergy),
    // A system initially at rest should report its absolute residual, rather
    // than magnifying floating-point noise by dividing by an artificial floor.
    momentum:
      baselineMomentum < DRIFT_EPSILON
        ? momentumDelta
        : momentumDelta / baselineMomentum,
    angularMomentum: relativeDifference(
      current.angularMomentum,
      baseline.angularMomentum,
    ),
  };
}

export function isFiniteConservationMetrics(metrics: ConservationMetrics): boolean {
  return [
    metrics.kineticEnergy,
    metrics.potentialEnergy,
    metrics.totalEnergy,
    metrics.linearMomentum.x,
    metrics.linearMomentum.y,
    metrics.angularMomentum,
    metrics.centerOfMass.x,
    metrics.centerOfMass.y,
  ].every(Number.isFinite);
}
