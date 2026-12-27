import { add, scale, type Vec2, ZERO_VEC2 } from "../../mathematics/vectors";
import type { SimulationBody } from "../core/contracts";
import {
  type AccelerationFunction,
  type SimulationIntegrator,
  VELOCITY_VERLET_DEFINITION,
} from "./types";

function accelerationAt(accelerations: readonly Vec2[], index: number): Vec2 {
  return accelerations[index] ?? ZERO_VEC2;
}

/**
 * Kick-drift-kick Velocity Verlet.  Drag and thrust are sampled at the two
 * half-kicks, making its behavior deterministic even for velocity-dependent
 * force fields while retaining its usual conservative-system properties.
 */
export const velocityVerletIntegrator: SimulationIntegrator = Object.freeze({
  definition: VELOCITY_VERLET_DEFINITION,
  advance(
    bodies: readonly SimulationBody[],
    timestep: number,
    acceleration: AccelerationFunction,
  ): readonly SimulationBody[] {
    const initialAccelerations = acceleration(bodies);
    const halfStep = timestep * 0.5;
    const drifted = bodies.map((body, index) => {
      if (body.fixed) return { ...body, position: { ...body.position }, velocity: { ...body.velocity } };
      const halfVelocity = add(
        body.velocity,
        scale(accelerationAt(initialAccelerations, index), halfStep),
      );
      return {
        ...body,
        position: add(body.position, scale(halfVelocity, timestep)),
        velocity: halfVelocity,
      };
    });
    const finalAccelerations = acceleration(drifted);

    return drifted.map((body, index) => {
      if (body.fixed) return body;
      return {
        ...body,
        velocity: add(
          body.velocity,
          scale(accelerationAt(finalAccelerations, index), halfStep),
        ),
      };
    });
  },
});
