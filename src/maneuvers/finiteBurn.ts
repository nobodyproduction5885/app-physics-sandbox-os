export const FINITE_BURN_ALIGNMENT_RELATIVE_TOLERANCE = 1e-12;

export interface FiniteBurnSchedule {
  readonly microstepDuration: number;
  readonly microstepCount: number;
  readonly startStep: number;
  readonly endStepExclusive: number;
  readonly startTime: number;
  readonly endTime: number;
}
export function scheduleFiniteBurn(input: {
  readonly duration: number;
  readonly startStep: number;
  readonly startTime: number;
  readonly timestep: number;
  readonly substeps: number;
}): FiniteBurnSchedule {
  if (!Number.isFinite(input.duration) || input.duration <= 0) {
    throw new RangeError("Finite-burn duration must be finite and positive.");
  }
  if (!Number.isSafeInteger(input.startStep) || input.startStep < 0 || !Number.isFinite(input.startTime) || input.startTime < 0) {
    throw new RangeError("Finite-burn start step and time are invalid.");
  }
  if (!Number.isFinite(input.timestep) || input.timestep <= 0 || !Number.isSafeInteger(input.substeps) || input.substeps <= 0) {
    throw new RangeError("Runtime timestep and substeps are invalid.");
  }
  const microstepDuration = input.timestep / input.substeps;
  const rawCount = input.duration / microstepDuration;
  const roundedCount = Math.round(rawCount);
  const alignmentError = Math.abs(rawCount - roundedCount);
  const allowedError = FINITE_BURN_ALIGNMENT_RELATIVE_TOLERANCE * Math.max(1, Math.abs(rawCount));
  if (!Number.isSafeInteger(roundedCount) || roundedCount <= 0 || alignmentError > allowedError) {
    throw new RangeError("Finite-burn duration must align exactly with an integer number of active core microsteps.");
  }
  const endStepExclusive = input.startStep + roundedCount;
  if (!Number.isSafeInteger(endStepExclusive)) {
    throw new RangeError("Finite-burn end step exceeds the safe integer range.");
  }
  return {
    microstepDuration,
    microstepCount: roundedCount,
    startStep: input.startStep,
    endStepExclusive,
    startTime: input.startTime,
    endTime: input.startTime + roundedCount * microstepDuration,
  };
}
