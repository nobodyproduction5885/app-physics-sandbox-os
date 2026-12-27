import type { SimulationSnapshot } from "../simulation/core";
import type { Vec2 } from "../mathematics/vectors";
import type { ManeuverFrame } from "./maneuverNode";

export interface ResolvedManeuverVector {
  readonly inertialVector: Vec2;
  readonly magnitude: number;
  readonly frame: ManeuverFrame;
  readonly resolvedAtSimulationTime: number;
  readonly resolvedAtCoreStep: number;
  readonly explanation: string;
}
export function resolveManeuverVector(
  frame: ManeuverFrame,
  components: Vec2,
  bodyId: string,
  ignitionSnapshot: SimulationSnapshot,
): ResolvedManeuverVector {
  assertNonzeroFiniteVector(components);
  if (frame.kind === "inertial") {
    return {
      inertialVector: { ...components },
      magnitude: Math.hypot(components.x, components.y),
      frame: { kind: "inertial" },
      resolvedAtSimulationTime: ignitionSnapshot.time,
      resolvedAtCoreStep: ignitionSnapshot.step,
      explanation: "Vector is already expressed in the simulation inertial x/y frame.",
    };
  }
  const body = ignitionSnapshot.bodies.find((candidate) => candidate.id === bodyId);
  const primary = ignitionSnapshot.bodies.find((candidate) => candidate.id === frame.primaryBodyId);
  if (!body || !primary || body.id === primary.id) {
    throw new Error("Local-orbital resolution requires distinct available vehicle and primary bodies.");
  }
  const dx = body.position.x - primary.position.x;
  const dy = body.position.y - primary.position.y;
  const radius = Math.hypot(dx, dy);
  if (!(radius > 0) || !Number.isFinite(radius)) {
    throw new Error("Local-orbital resolution requires finite nonzero separation at ignition.");
  }
  const radial = { x: dx / radius, y: dy / radius };
  const tangential = { x: -radial.y, y: radial.x };
  const inertialVector = {
    x: radial.x * components.x + tangential.x * components.y,
    y: radial.y * components.x + tangential.y * components.y,
  };
  return {
    inertialVector,
    magnitude: Math.hypot(inertialVector.x, inertialVector.y),
    frame: { ...frame },
    resolvedAtSimulationTime: ignitionSnapshot.time,
    resolvedAtCoreStep: ignitionSnapshot.step,
    explanation: "Local radial/tangential components were resolved to a fixed inertial vector at ignition; continuous guidance is not modeled.",
  };
}

function assertNonzeroFiniteVector(value: Vec2): void {
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y) || (value.x === 0 && value.y === 0)) {
    throw new RangeError("Maneuver vector must be finite and non-zero.");
  }
}
