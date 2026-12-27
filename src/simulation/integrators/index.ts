import type { IntegratorDefinition, IntegratorKind, SimulationIntegrator } from "./types";
import { rk4Integrator } from "./rk4";
import { velocityVerletIntegrator } from "./velocityVerlet";

export * from "./types";
export { rk4Integrator } from "./rk4";
export { velocityVerletIntegrator } from "./velocityVerlet";

const INTEGRATORS: Readonly<Record<IntegratorKind, SimulationIntegrator>> = Object.freeze({
  "velocity-verlet": velocityVerletIntegrator,
  rk4: rk4Integrator,
});

export function getIntegrator(
  definition: Pick<IntegratorDefinition, "id">,
): SimulationIntegrator {
  return INTEGRATORS[definition.id];
}
