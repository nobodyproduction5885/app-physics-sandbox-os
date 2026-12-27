import {
  add,
  magnitude,
  scale,
  subtract,
  type Vec2,
  ZERO_VEC2,
} from "../../mathematics/vectors";
import type { SimulationBody } from "../core/contracts";

export interface GravityModelDefinition {
  readonly kind: "gravity";
  /** Simulation-unit gravitational strength. */
  readonly strength: number;
  /** Force falls off as 1 / distance^exponent away from softening. */
  readonly exponent: number;
  /** Plummer-like distance softening in simulation length units. */
  readonly softening: number;
}

export interface DragFieldDefinition {
  readonly kind: "drag";
  readonly coefficient: number;
  readonly model: "linear" | "quadratic";
}

export interface ForceModelDefinition {
  readonly gravity: GravityModelDefinition;
  readonly drag?: DragFieldDefinition;
}

export const DEFAULT_GRAVITY: GravityModelDefinition = Object.freeze({
  kind: "gravity",
  strength: 1,
  exponent: 2,
  softening: 0,
});

export function hasDrag(model: ForceModelDefinition): boolean {
  return model.drag !== undefined && model.drag.coefficient > 0;
}

/**
 * Pair acceleration under a softened central law.  The vector form is
 * G*m*r / (r² + e²)^((p + 1) / 2), which approaches inverse-p gravity and is
 * the gradient of the potential used by the conservation layer.
 */
export function gravitationalAcceleration(
  target: Pick<SimulationBody, "position">,
  source: Pick<SimulationBody, "position" | "mass">,
  gravity: GravityModelDefinition,
): Vec2 {
  const displacement = subtract(source.position, target.position);
  const distanceSquared =
    displacement.x * displacement.x +
    displacement.y * displacement.y +
    gravity.softening * gravity.softening;
  if (!(distanceSquared > 0) || !Number.isFinite(distanceSquared)) {
    return ZERO_VEC2;
  }

  const denominator = Math.pow(
    distanceSquared,
    (gravity.exponent + 1) / 2,
  );
  if (!(denominator > 0) || !Number.isFinite(denominator)) {
    return ZERO_VEC2;
  }
  return scale(displacement, (gravity.strength * source.mass) / denominator);
}

export function dragAcceleration(
  body: Pick<SimulationBody, "velocity" | "mass" | "dragCoefficient">,
  drag: DragFieldDefinition | undefined,
): Vec2 {
  if (!drag || drag.coefficient <= 0 || !body.dragCoefficient) return ZERO_VEC2;
  const speed = magnitude(body.velocity);
  if (!(speed > 0) || !Number.isFinite(speed)) return ZERO_VEC2;

  const scalar =
    (drag.coefficient * body.dragCoefficient *
      (drag.model === "quadratic" ? speed : 1)) /
    body.mass;
  return scale(body.velocity, -scalar);
}

/** Returns accelerations in the exact order of `bodies`. */
export function computeAccelerations(
  bodies: readonly SimulationBody[],
  model: ForceModelDefinition,
): readonly Vec2[] {
  return bodies.map((body, bodyIndex) => {
    if (body.fixed) return ZERO_VEC2;
    let acceleration = dragAcceleration(body, model.drag);
    if (body.thrust) {
      acceleration = add(acceleration, scale(body.thrust, 1 / body.mass));
    }

    for (let otherIndex = 0; otherIndex < bodies.length; otherIndex += 1) {
      if (otherIndex === bodyIndex) continue;
      acceleration = add(
        acceleration,
        gravitationalAcceleration(body, bodies[otherIndex], model.gravity),
      );
    }
    return acceleration;
  });
}

export function pairwiseForceMagnitude(
  first: Pick<SimulationBody, "position" | "mass">,
  second: Pick<SimulationBody, "position" | "mass">,
  gravity: GravityModelDefinition,
): number {
  const displacement = subtract(second.position, first.position);
  const radius = magnitude(displacement);
  const softenedRadius = Math.sqrt(
    radius * radius + gravity.softening * gravity.softening,
  );
  if (!(softenedRadius > 0)) return 0;
  return (
    (gravity.strength * first.mass * second.mass * radius) /
    Math.pow(softenedRadius, gravity.exponent + 1)
  );
}
