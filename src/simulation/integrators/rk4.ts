import { add, scale, type Vec2, ZERO_VEC2 } from "../../mathematics/vectors";
import type { SimulationBody } from "../core/contracts";
import {
  type AccelerationFunction,
  type SimulationIntegrator,
  RK4_DEFINITION,
} from "./types";

interface Derivative {
  readonly position: Vec2;
  readonly velocity: Vec2;
}

function evaluate(
  bodies: readonly SimulationBody[],
  acceleration: AccelerationFunction,
): readonly Derivative[] {
  const accelerations = acceleration(bodies);
  return bodies.map((body, index) =>
    body.fixed
      ? { position: ZERO_VEC2, velocity: ZERO_VEC2 }
      : { position: body.velocity, velocity: accelerations[index] ?? ZERO_VEC2 },
  );
}

function advanceBy(
  base: readonly SimulationBody[],
  derivative: readonly Derivative[],
  scaleFactor: number,
): readonly SimulationBody[] {
  return base.map((body, index) => {
    if (body.fixed) return { ...body, position: { ...body.position }, velocity: { ...body.velocity } };
    const current = derivative[index] ?? { position: ZERO_VEC2, velocity: ZERO_VEC2 };
    return {
      ...body,
      position: add(body.position, scale(current.position, scaleFactor)),
      velocity: add(body.velocity, scale(current.velocity, scaleFactor)),
    };
  });
}

function weighted(
  first: Vec2,
  second: Vec2,
  third: Vec2,
  fourth: Vec2,
): Vec2 {
  return scale(
    add(add(first, scale(second, 2)), add(scale(third, 2), fourth)),
    1 / 6,
  );
}

/** Classical fourth-order Runge–Kutta reference integrator. */
export const rk4Integrator: SimulationIntegrator = Object.freeze({
  definition: RK4_DEFINITION,
  advance(
    bodies: readonly SimulationBody[],
    timestep: number,
    acceleration: AccelerationFunction,
  ): readonly SimulationBody[] {
    const k1 = evaluate(bodies, acceleration);
    const k2 = evaluate(advanceBy(bodies, k1, timestep / 2), acceleration);
    const k3 = evaluate(advanceBy(bodies, k2, timestep / 2), acceleration);
    const k4 = evaluate(advanceBy(bodies, k3, timestep), acceleration);

    return bodies.map((body, index) => {
      if (body.fixed) return { ...body, position: { ...body.position }, velocity: { ...body.velocity } };
      const one = k1[index] ?? { position: ZERO_VEC2, velocity: ZERO_VEC2 };
      const two = k2[index] ?? { position: ZERO_VEC2, velocity: ZERO_VEC2 };
      const three = k3[index] ?? { position: ZERO_VEC2, velocity: ZERO_VEC2 };
      const four = k4[index] ?? { position: ZERO_VEC2, velocity: ZERO_VEC2 };
      return {
        ...body,
        position: add(body.position, scale(weighted(one.position, two.position, three.position, four.position), timestep)),
        velocity: add(body.velocity, scale(weighted(one.velocity, two.velocity, three.velocity, four.velocity), timestep)),
      };
    });
  },
});
