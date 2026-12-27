import type { SimulationBody } from "../../simulation/core";
import {
  TRANSFER_MAX_CIRCULAR_SPEED_ERROR,
  TRANSFER_MAX_RADIAL_SPEED_RATIO,
  TRANSFER_MAX_SPACECRAFT_MASS_RATIO,
  TRANSFER_MAX_THIRD_BODY_ACCELERATION_RATIO,
  TRANSFER_MODEL_VERSION,
  TRANSFER_SOFTENING_RELATIVE_TOLERANCE,
  type RelativeOrbitalState,
  type TransferAvailability,
  type TransferRegimeEvidence,
  type TransferStateInput,
} from "./contracts";

const BASE_ASSUMPTIONS = Object.freeze([
  "Planar two-body analytical approximation.",
  `Vehicle-to-primary mass ratio <= ${TRANSFER_MAX_SPACECRAFT_MASS_RATIO}.`,
  `Third-body differential acceleration ratio <= ${TRANSFER_MAX_THIRD_BODY_ACCELERATION_RATIO}.`,
  "Positive inverse-square gravity with effectively zero softening.",
  "No drag or continuous thrust during the analytical coast.",
  "The vehicle is dynamic rather than fixed or anchored.",
]);

export function relativeOrbitalState(input: TransferStateInput): RelativeOrbitalState | null {
  const primary = input.snapshot.bodies.find((body) => body.id === input.primaryBodyId);
  const vehicle = input.snapshot.bodies.find((body) => body.id === input.vehicleBodyId);
  if (!primary || !vehicle || primary.id === vehicle.id || !finiteBody(primary) || !finiteBody(vehicle)) {
    return null;
  }
  const relativePosition = {
    x: vehicle.position.x - primary.position.x,
    y: vehicle.position.y - primary.position.y,
  };
  const relativeVelocity = {
    x: vehicle.velocity.x - primary.velocity.x,
    y: vehicle.velocity.y - primary.velocity.y,
  };
  const separation = Math.hypot(relativePosition.x, relativePosition.y);
  if (!(separation > 0) || !Number.isFinite(separation)) return null;
  return {
    primary,
    vehicle,
    relativePosition,
    relativeVelocity,
    separation,
    radialVelocity:
      (relativePosition.x * relativeVelocity.x + relativePosition.y * relativeVelocity.y) /
      separation,
    tangentialVelocity:
      (relativePosition.x * relativeVelocity.y - relativePosition.y * relativeVelocity.x) /
      separation,
  };
}

export function assessTransferAvailability(
  input: TransferStateInput,
  options: { readonly requireCircular?: boolean } = {},
): TransferAvailability {
  const state = relativeOrbitalState(input);
  const emptyEvidence: TransferRegimeEvidence = {
    primaryBodyId: input.primaryBodyId,
    vehicleBodyId: input.vehicleBodyId,
    separation: null,
    gravitationalParameter: null,
    massRatio: null,
    thirdBodyAccelerationRatio: null,
    radialVelocity: null,
    tangentialVelocity: null,
    circularSpeed: null,
    radialSpeedRatio: null,
    circularSpeedError: null,
  };
  if (!state) {
    return unavailable(emptyEvidence, [
      "Primary and vehicle must be distinct, present, finite bodies at nonzero separation.",
    ]);
  }

  const gravity = input.definition.forceModel.gravity;
  const gravitationalParameter = gravity.strength * (state.primary.mass + state.vehicle.mass);
  const circularSpeed = gravitationalParameter > 0
    ? Math.sqrt(gravitationalParameter / state.separation)
    : null;
  const massRatio = state.vehicle.mass / state.primary.mass;
  const thirdBodyRatio = thirdBodyAccelerationRatio(
    input.snapshot.bodies,
    state.primary,
    state.vehicle,
    gravity.strength,
  );
  const radialSpeedRatio = circularSpeed && circularSpeed > 0
    ? Math.abs(state.radialVelocity) / circularSpeed
    : null;
  const circularSpeedError = circularSpeed && circularSpeed > 0
    ? Math.abs(Math.abs(state.tangentialVelocity) - circularSpeed) / circularSpeed
    : null;
  const evidence: TransferRegimeEvidence = {
    primaryBodyId: state.primary.id,
    vehicleBodyId: state.vehicle.id,
    separation: state.separation,
    gravitationalParameter: Number.isFinite(gravitationalParameter) ? gravitationalParameter : null,
    massRatio: Number.isFinite(massRatio) ? massRatio : null,
    thirdBodyAccelerationRatio: Number.isFinite(thirdBodyRatio) ? thirdBodyRatio : null,
    radialVelocity: Number.isFinite(state.radialVelocity) ? state.radialVelocity : null,
    tangentialVelocity: Number.isFinite(state.tangentialVelocity) ? state.tangentialVelocity : null,
    circularSpeed,
    radialSpeedRatio,
    circularSpeedError,
  };

  const invalid: string[] = [];
  if (state.vehicle.fixed) {
    invalid.push("The transfer vehicle must not be fixed or anchored.");
  }
  if (gravity.kind !== "gravity" || gravity.strength <= 0 || gravity.exponent !== 2) {
    invalid.push("Gravity must be a positive inverse-square law.");
  }
  if (gravity.softening / state.separation > TRANSFER_SOFTENING_RELATIVE_TOLERANCE) {
    invalid.push(
      `Relative softening must be <= ${TRANSFER_SOFTENING_RELATIVE_TOLERANCE}.`,
    );
  }
  if (input.definition.forceModel.drag?.coefficient) {
    invalid.push("Drag must be absent during the analytical coast.");
  }
  if (state.primary.thrust || state.vehicle.thrust || input.snapshot.activeFiniteBurns.length > 0) {
    invalid.push("Continuous thrust and active finite burns must be absent.");
  }
  if (!circularSpeed || !Number.isFinite(circularSpeed)) {
    invalid.push("The two-body gravitational parameter must be finite and positive.");
  }
  if (invalid.length > 0) return unavailable(evidence, invalid);

  const outside: string[] = [];
  if (massRatio > TRANSFER_MAX_SPACECRAFT_MASS_RATIO) {
    outside.push(
      `Vehicle-to-primary mass ratio ${massRatio} exceeds ${TRANSFER_MAX_SPACECRAFT_MASS_RATIO}.`,
    );
  }
  if (thirdBodyRatio > TRANSFER_MAX_THIRD_BODY_ACCELERATION_RATIO) {
    outside.push(
      `Third-body differential acceleration ratio ${thirdBodyRatio} exceeds ${TRANSFER_MAX_THIRD_BODY_ACCELERATION_RATIO}.`,
    );
  }
  if (options.requireCircular) {
    if (radialSpeedRatio === null || radialSpeedRatio > TRANSFER_MAX_RADIAL_SPEED_RATIO) {
      outside.push(
        `Radial-speed ratio must be <= ${TRANSFER_MAX_RADIAL_SPEED_RATIO} for a circular-orbit estimate.`,
      );
    }
    if (circularSpeedError === null || circularSpeedError > TRANSFER_MAX_CIRCULAR_SPEED_ERROR) {
      outside.push(
        `Circular-speed error must be <= ${TRANSFER_MAX_CIRCULAR_SPEED_ERROR}.`,
      );
    }
  }
  if (outside.length > 0) {
    return {
      modelVersion: TRANSFER_MODEL_VERSION,
      reliability: "outside-reliable-conditions",
      evidence,
      assumptions: BASE_ASSUMPTIONS,
      failedAssumptions: outside,
      explanation: outside.join(" "),
    };
  }
  return {
    modelVersion: TRANSFER_MODEL_VERSION,
    reliability: "analytical-estimate",
    evidence,
    assumptions: BASE_ASSUMPTIONS,
    failedAssumptions: [],
    explanation: "All declared analytical two-body availability gates pass.",
  };
}

function unavailable(
  evidence: TransferRegimeEvidence,
  failedAssumptions: readonly string[],
): TransferAvailability {
  return {
    modelVersion: TRANSFER_MODEL_VERSION,
    reliability: "unavailable",
    evidence,
    assumptions: BASE_ASSUMPTIONS,
    failedAssumptions,
    explanation: failedAssumptions.join(" "),
  };
}

function thirdBodyAccelerationRatio(
  bodies: readonly SimulationBody[],
  primary: SimulationBody,
  vehicle: SimulationBody,
  gravityStrength: number,
): number {
  const relative = Math.hypot(
    vehicle.position.x - primary.position.x,
    vehicle.position.y - primary.position.y,
  );
  const reference = gravityStrength * primary.mass / (relative * relative);
  if (!(reference > 0) || !Number.isFinite(reference)) return Number.POSITIVE_INFINITY;
  let maximum = 0;
  for (const third of bodies) {
    if (third.id === primary.id || third.id === vehicle.id) continue;
    const onVehicle = pointAcceleration(vehicle, third, gravityStrength);
    const onPrimary = pointAcceleration(primary, third, gravityStrength);
    maximum = Math.max(maximum, Math.hypot(onVehicle.x - onPrimary.x, onVehicle.y - onPrimary.y));
  }
  return maximum / reference;
}

function pointAcceleration(target: SimulationBody, source: SimulationBody, gravity: number) {
  const x = source.position.x - target.position.x;
  const y = source.position.y - target.position.y;
  const radius = Math.hypot(x, y);
  if (!(radius > 0)) return { x: Number.POSITIVE_INFINITY, y: Number.POSITIVE_INFINITY };
  const scale = gravity * source.mass / (radius * radius * radius);
  return { x: x * scale, y: y * scale };
}

function finiteBody(body: SimulationBody): boolean {
  return body.mass > 0 && Number.isFinite(body.mass) &&
    Number.isFinite(body.position.x) && Number.isFinite(body.position.y) &&
    Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y);
}
