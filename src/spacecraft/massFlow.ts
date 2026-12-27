import {
  availableDeltaV,
  effectiveExhaustVelocity,
  type RocketMassState,
} from "./rocketEquation";

export const MASS_FLOW_MODEL_VERSION = "physics-sandbox.mass-flow/1" as const;

export interface FiniteBurnEvidence {
  modelVersion: typeof MASS_FLOW_MODEL_VERSION;
  status: "available" | "infeasible";
  thrustNewtons: number;
  throttle: number;
  durationSeconds: number;
  massFlowKilogramsPerSecond: number;
  propellantRequiredKilograms: number;
  propellantAvailableKilograms: number;
  finalMassKilograms: number | null;
  idealDeltaVMetresPerSecond: number | null;
  maximumDurationSeconds: number;
  explanation: string;
}

export function massFlowRate(
  thrustNewtons: number,
  throttle: number,
  specificImpulseSeconds: number,
): number {
  assertFinitePositive(thrustNewtons, "Thrust");
  if (!Number.isFinite(throttle) || throttle <= 0 || throttle > 1) {
    throw new RangeError("Throttle must be finite and in the interval (0, 1].");
  }
  const exhaustVelocity = effectiveExhaustVelocity(specificImpulseSeconds);
  return massFlowRateAtExhaustVelocity(thrustNewtons, throttle, exhaustVelocity);
}

/** Unit-coherent form for a calibrated simulation context. */
export function massFlowRateAtExhaustVelocity(
  thrustInActiveUnits: number,
  throttle: number,
  effectiveExhaustVelocityInActiveUnits: number,
): number {
  assertFinitePositive(thrustInActiveUnits, "Thrust");
  if (!Number.isFinite(throttle) || throttle <= 0 || throttle > 1) {
    throw new RangeError("Throttle must be finite and in the interval (0, 1].");
  }
  assertFinitePositive(effectiveExhaustVelocityInActiveUnits, "Effective exhaust velocity");
  const flow = (thrustInActiveUnits * throttle) / effectiveExhaustVelocityInActiveUnits;
  assertFinitePositive(flow, "Mass-flow rate");
  return flow;
}

export function evaluateFiniteBurn(input: {
  masses: RocketMassState;
  thrustNewtons: number;
  throttle: number;
  specificImpulseSeconds: number;
  durationSeconds: number;
}): FiniteBurnEvidence {
  assertFinitePositive(input.masses.initialMassKilograms, "Initial mass");
  assertFinitePositive(input.masses.dryAndPayloadMassKilograms, "Dry-and-payload mass");
  if (input.masses.dryAndPayloadMassKilograms > input.masses.initialMassKilograms) {
    throw new RangeError("Dry-and-payload mass cannot exceed initial mass.");
  }
  assertFinitePositive(input.durationSeconds, "Burn duration");
  const flow = massFlowRate(input.thrustNewtons, input.throttle, input.specificImpulseSeconds);
  const propellantAvailable = input.masses.initialMassKilograms - input.masses.dryAndPayloadMassKilograms;
  const maximumDuration = propellantAvailable / flow;
  const required = flow * input.durationSeconds;
  const base = {
    modelVersion: MASS_FLOW_MODEL_VERSION,
    thrustNewtons: input.thrustNewtons,
    throttle: input.throttle,
    durationSeconds: input.durationSeconds,
    massFlowKilogramsPerSecond: flow,
    propellantRequiredKilograms: required,
    propellantAvailableKilograms: propellantAvailable,
    maximumDurationSeconds: maximumDuration,
  } as const;
  if (required > propellantAvailable) {
    return {
      ...base,
      status: "infeasible",
      finalMassKilograms: null,
      idealDeltaVMetresPerSecond: null,
      explanation: "The scheduled burn would cross the dry-and-payload mass floor before its requested end time.",
    };
  }
  const exactBoundary = required === propellantAvailable || input.durationSeconds === maximumDuration;
  const finalMass = exactBoundary
    ? input.masses.dryAndPayloadMassKilograms
    : input.masses.initialMassKilograms - required;
  const idealDeltaV = effectiveExhaustVelocity(input.specificImpulseSeconds) * Math.log(
    input.masses.initialMassKilograms / finalMass,
  );
  if (!Number.isFinite(idealDeltaV) || idealDeltaV < 0) {
    throw new RangeError("Finite-burn ideal delta-v is invalid.");
  }
  return {
    ...base,
    status: "available",
    finalMassKilograms: finalMass,
    idealDeltaVMetresPerSecond: idealDeltaV,
    explanation: "Constant-thrust mass flow; the reported ideal delta-v excludes gravity, drag, steering, and discretization losses.",
  };
}

export function maximumFiniteBurnDeltaV(
  masses: RocketMassState,
  specificImpulseSeconds: number,
): number {
  return availableDeltaV(masses, specificImpulseSeconds);
}

function assertFinitePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be finite and greater than zero.`);
  }
}
