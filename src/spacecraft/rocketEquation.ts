export const STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED = 9.80665 as const;
export const ROCKET_EQUATION_MODEL_VERSION = "physics-sandbox.rocket-equation/1" as const;

export interface RocketMassState {
  initialMassKilograms: number;
  dryAndPayloadMassKilograms: number;
}

export interface RocketEquationEvidence {
  modelVersion: typeof ROCKET_EQUATION_MODEL_VERSION;
  status: "available" | "infeasible";
  requestedDeltaVMetresPerSecond: number;
  availableDeltaVMetresPerSecond: number;
  propellantRequiredKilograms: number | null;
  propellantAvailableKilograms: number;
  finalMassKilograms: number | null;
  effectiveExhaustVelocityMetresPerSecond: number;
  explanation: string;
}

export function effectiveExhaustVelocity(
  specificImpulseSeconds: number,
  standardGravityMetresPerSecondSquared = STANDARD_GRAVITY_METERS_PER_SECOND_SQUARED,
): number {
  assertFinitePositive(specificImpulseSeconds, "Specific impulse");
  assertFinitePositive(standardGravityMetresPerSecondSquared, "Standard gravity");
  const velocity = specificImpulseSeconds * standardGravityMetresPerSecondSquared;
  assertFinitePositive(velocity, "Effective exhaust velocity");
  return velocity;
}

export function availableDeltaV(
  masses: RocketMassState,
  specificImpulseSeconds: number,
): number {
  const validated = validateMassState(masses);
  const exhaustVelocity = effectiveExhaustVelocity(specificImpulseSeconds);
  return availableDeltaVAtExhaustVelocity(validated, exhaustVelocity);
}

/** Unit-coherent form for a calibrated simulation context. */
export function availableDeltaVAtExhaustVelocity(
  masses: RocketMassState,
  effectiveExhaustVelocityInActiveUnits: number,
): number {
  const validated = validateMassState(masses);
  assertFinitePositive(effectiveExhaustVelocityInActiveUnits, "Effective exhaust velocity");
  if (validated.initialMassKilograms === validated.dryAndPayloadMassKilograms) return 0;
  const deltaV = effectiveExhaustVelocityInActiveUnits * Math.log(
    validated.initialMassKilograms / validated.dryAndPayloadMassKilograms,
  );
  if (!Number.isFinite(deltaV) || deltaV < 0) {
    throw new RangeError("Available delta-v must be finite and non-negative.");
  }
  return deltaV;
}

export function propellantRequiredForDeltaV(
  initialMassKilograms: number,
  requestedDeltaVMetresPerSecond: number,
  specificImpulseSeconds: number,
): number {
  assertFinitePositive(initialMassKilograms, "Initial mass");
  assertFiniteNonNegative(requestedDeltaVMetresPerSecond, "Requested delta-v");
  const exhaustVelocity = effectiveExhaustVelocity(specificImpulseSeconds);
  return propellantRequiredForDeltaVAtExhaustVelocity(
    initialMassKilograms,
    requestedDeltaVMetresPerSecond,
    exhaustVelocity,
  );
}

/** Unit-coherent form for a calibrated simulation context. */
export function propellantRequiredForDeltaVAtExhaustVelocity(
  initialMass: number,
  requestedDeltaVInActiveUnits: number,
  effectiveExhaustVelocityInActiveUnits: number,
): number {
  assertFinitePositive(initialMass, "Initial mass");
  assertFiniteNonNegative(requestedDeltaVInActiveUnits, "Requested delta-v");
  assertFinitePositive(effectiveExhaustVelocityInActiveUnits, "Effective exhaust velocity");
  if (requestedDeltaVInActiveUnits === 0) return 0;
  const massFraction = -Math.expm1(
    -requestedDeltaVInActiveUnits / effectiveExhaustVelocityInActiveUnits,
  );
  const propellant = initialMass * massFraction;
  if (!Number.isFinite(propellant) || propellant < 0 || propellant >= initialMass) {
    throw new RangeError("Requested delta-v produces an invalid propellant mass.");
  }
  return propellant;
}

export function evaluateRocketEquation(input: {
  masses: RocketMassState;
  specificImpulseSeconds: number;
  requestedDeltaVMetresPerSecond: number;
}): RocketEquationEvidence {
  const masses = validateMassState(input.masses);
  assertFiniteNonNegative(input.requestedDeltaVMetresPerSecond, "Requested delta-v");
  const exhaustVelocity = effectiveExhaustVelocity(input.specificImpulseSeconds);
  const propellantAvailable = masses.initialMassKilograms - masses.dryAndPayloadMassKilograms;
  const maximumDeltaV = availableDeltaV(masses, input.specificImpulseSeconds);
  if (input.requestedDeltaVMetresPerSecond > maximumDeltaV) {
    return {
      modelVersion: ROCKET_EQUATION_MODEL_VERSION,
      status: "infeasible",
      requestedDeltaVMetresPerSecond: input.requestedDeltaVMetresPerSecond,
      availableDeltaVMetresPerSecond: maximumDeltaV,
      propellantRequiredKilograms: null,
      propellantAvailableKilograms: propellantAvailable,
      finalMassKilograms: null,
      effectiveExhaustVelocityMetresPerSecond: exhaustVelocity,
      explanation: "The requested ideal impulse exceeds the delta-v available above the dry-and-payload mass floor.",
    };
  }
  const required = input.requestedDeltaVMetresPerSecond === maximumDeltaV
    ? propellantAvailable
    : propellantRequiredForDeltaV(
        masses.initialMassKilograms,
        input.requestedDeltaVMetresPerSecond,
        input.specificImpulseSeconds,
      );
  const finalMass = input.requestedDeltaVMetresPerSecond === maximumDeltaV
    ? masses.dryAndPayloadMassKilograms
    : masses.initialMassKilograms - required;
  return {
    modelVersion: ROCKET_EQUATION_MODEL_VERSION,
    status: "available",
    requestedDeltaVMetresPerSecond: input.requestedDeltaVMetresPerSecond,
    availableDeltaVMetresPerSecond: maximumDeltaV,
    propellantRequiredKilograms: required,
    propellantAvailableKilograms: propellantAvailable,
    finalMassKilograms: finalMass,
    effectiveExhaustVelocityMetresPerSecond: exhaustVelocity,
    explanation: "Ideal Tsiolkovsky estimate using vₑ = Isp·g₀; gravity, drag, steering, and finite-burn losses are excluded.",
  };
}

function validateMassState(masses: RocketMassState): RocketMassState {
  assertFinitePositive(masses.initialMassKilograms, "Initial mass");
  assertFinitePositive(masses.dryAndPayloadMassKilograms, "Dry-and-payload mass");
  if (masses.dryAndPayloadMassKilograms > masses.initialMassKilograms) {
    throw new RangeError("Dry-and-payload mass cannot exceed initial mass.");
  }
  return { ...masses };
}

function assertFinitePositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be finite and greater than zero.`);
  }
}

function assertFiniteNonNegative(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be finite and non-negative.`);
  }
}
