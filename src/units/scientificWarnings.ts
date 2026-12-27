export const SCALE_DYNAMIC_RANGE_CAUTION = 1e12;
export const SCALE_DYNAMIC_RANGE_UNRELIABLE = 1e15;
export const TIMESTEP_MICROSTEPS_PER_PERIOD_CAUTION = 100;
export const TIMESTEP_MICROSTEPS_PER_PERIOD_UNRELIABLE = 20;
export const RK4_LONG_HORIZON_PERIODS = 10;

export type ScientificWarningSeverity = "information" | "caution" | "outside-reliable-conditions";

export interface ScientificWarning {
  readonly code:
    | "scale-dynamic-range"
    | "scale-floating-resolution"
    | "timestep-resolution"
    | "integrator-long-horizon";
  readonly severity: ScientificWarningSeverity;
  readonly explanation: string;
  readonly value: number;
  readonly threshold: number;
}

export function assessScaleReliability(input: {
  readonly maximumMagnitude: number;
  readonly minimumMeaningfulScale: number;
}): readonly ScientificWarning[] {
  if (!Number.isFinite(input.maximumMagnitude) || !Number.isFinite(input.minimumMeaningfulScale) ||
    input.maximumMagnitude < 0 || input.minimumMeaningfulScale <= 0) {
    throw new Error("Scale assessment requires finite nonnegative magnitude and positive meaningful scale.");
  }
  const dynamicRange = input.maximumMagnitude / input.minimumMeaningfulScale;
  const floatingResolutionRatio = Number.EPSILON * input.maximumMagnitude / input.minimumMeaningfulScale;
  const warnings: ScientificWarning[] = [];
  if (dynamicRange >= SCALE_DYNAMIC_RANGE_CAUTION) {
    const severe = dynamicRange >= SCALE_DYNAMIC_RANGE_UNRELIABLE;
    warnings.push({
      code: "scale-dynamic-range",
      severity: severe ? "outside-reliable-conditions" : "caution",
      explanation: `Coordinate-to-feature dynamic range is ${dynamicRange.toExponential(3)}; small separations may lose precision.`,
      value: dynamicRange,
      threshold: severe ? SCALE_DYNAMIC_RANGE_UNRELIABLE : SCALE_DYNAMIC_RANGE_CAUTION
    });
  }
  if (floatingResolutionRatio >= 1e-9) {
    warnings.push({
      code: "scale-floating-resolution",
      severity: floatingResolutionRatio >= 1e-6 ? "outside-reliable-conditions" : "caution",
      explanation: "Estimated floating-point spacing is material relative to the smallest meaningful scale.",
      value: floatingResolutionRatio,
      threshold: floatingResolutionRatio >= 1e-6 ? 1e-6 : 1e-9
    });
  }
  return warnings;
}

export function assessTimestepResolution(input: {
  readonly timestep: number;
  readonly substeps: number;
  readonly characteristicPeriod: number;
}): ScientificWarning | null {
  if (!Number.isFinite(input.timestep) || input.timestep <= 0 || !Number.isSafeInteger(input.substeps) || input.substeps <= 0 ||
    !Number.isFinite(input.characteristicPeriod) || input.characteristicPeriod <= 0) {
    throw new Error("Timestep assessment requires positive finite timestep/period and positive integer substeps.");
  }
  const microstepsPerPeriod = input.characteristicPeriod / (input.timestep / input.substeps);
  if (microstepsPerPeriod >= TIMESTEP_MICROSTEPS_PER_PERIOD_CAUTION) return null;
  const severe = microstepsPerPeriod < TIMESTEP_MICROSTEPS_PER_PERIOD_UNRELIABLE;
  return {
    code: "timestep-resolution",
    severity: severe ? "outside-reliable-conditions" : "caution",
    explanation: `Only ${microstepsPerPeriod.toFixed(1)} integration microsteps resolve the characteristic period; this is a heuristic, not a stability guarantee.`,
    value: microstepsPerPeriod,
    threshold: severe ? TIMESTEP_MICROSTEPS_PER_PERIOD_UNRELIABLE : TIMESTEP_MICROSTEPS_PER_PERIOD_CAUTION
  };
}

export function assessIntegratorSuitability(input: {
  readonly integratorId: "velocity-verlet" | "rk4";
  readonly conservationExpected: boolean;
  readonly simulatedDuration: number;
  readonly characteristicPeriod: number;
}): ScientificWarning | null {
  if (!Number.isFinite(input.simulatedDuration) || input.simulatedDuration < 0 ||
    !Number.isFinite(input.characteristicPeriod) || input.characteristicPeriod <= 0) {
    throw new Error("Integrator assessment requires nonnegative duration and positive finite period.");
  }
  const periods = input.simulatedDuration / input.characteristicPeriod;
  if (input.integratorId !== "rk4" || !input.conservationExpected || periods <= RK4_LONG_HORIZON_PERIODS) return null;
  return {
    code: "integrator-long-horizon",
    severity: "caution",
    explanation: "RK4 is non-symplectic; long conservative runs can accumulate energy drift. Compare with velocity Verlet and timestep convergence.",
    value: periods,
    threshold: RK4_LONG_HORIZON_PERIODS
  };
}
