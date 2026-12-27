import type { Vec2 } from "../../mathematics/vectors";
import type { SimulationBody } from "../core/contracts";

export type IntegratorKind = "velocity-verlet" | "rk4";

export interface IntegratorDefinition {
  readonly id: IntegratorKind;
  readonly label: string;
  readonly order: 2 | 4;
  readonly symplectic: boolean;
  readonly description: string;
}

export const VELOCITY_VERLET_DEFINITION: IntegratorDefinition = Object.freeze({
  id: "velocity-verlet",
  label: "Velocity Verlet",
  order: 2,
  symplectic: true,
  description:
    "A second-order symplectic method, preferred for long conservative orbital runs.",
});

export const RK4_DEFINITION: IntegratorDefinition = Object.freeze({
  id: "rk4",
  label: "Runge–Kutta 4",
  order: 4,
  symplectic: false,
  description:
    "A fourth-order reference method. It is not symplectic and can drift over long conservative runs.",
});

export type AccelerationFunction = (
  bodies: readonly SimulationBody[],
) => readonly Vec2[];

export interface SimulationIntegrator {
  readonly definition: IntegratorDefinition;
  advance(
    bodies: readonly SimulationBody[],
    timestep: number,
    acceleration: AccelerationFunction,
  ): readonly SimulationBody[];
}
