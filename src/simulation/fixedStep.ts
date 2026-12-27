export interface FixedStepResult {
  steps: number;
  accumulatorSeconds: number;
  discardedSeconds: number;
}

export const DEFAULT_MAX_FRAME_SECONDS = 0.25;
export const DEFAULT_MAX_STEPS_PER_FRAME = 8;

const STEP_EPSILON_RATIO = 1e-9;

export function consumeFixedSteps(
  accumulatorSeconds: number,
  elapsedSeconds: number,
  fixedStepSeconds: number,
  playbackSpeed: number,
  maxSteps = DEFAULT_MAX_STEPS_PER_FRAME,
  maxFrameSeconds = DEFAULT_MAX_FRAME_SECONDS
): FixedStepResult {
  if (!Number.isFinite(fixedStepSeconds) || fixedStepSeconds <= 0) {
    return {
      steps: 0,
      accumulatorSeconds: 0,
      discardedSeconds: Math.max(0, accumulatorSeconds + elapsedSeconds)
    };
  }

  const boundedElapsed = Math.min(
    maxFrameSeconds,
    Math.max(0, Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0)
  );
  const safeSpeed = Math.max(
    0,
    Number.isFinite(playbackSpeed) ? playbackSpeed : 0
  );
  let accumulator =
    Math.max(0, accumulatorSeconds) + boundedElapsed * safeSpeed;

  const epsilon = fixedStepSeconds * STEP_EPSILON_RATIO;
  const availableSteps = Math.floor(
    (accumulator + epsilon) / fixedStepSeconds
  );
  const steps = Math.min(Math.max(0, maxSteps), availableSteps);
  accumulator = Math.max(0, accumulator - steps * fixedStepSeconds);

  let discardedSeconds = 0;
  if (availableSteps > steps) {
    const retainedRemainder = accumulator % fixedStepSeconds;
    discardedSeconds = accumulator - retainedRemainder;
    accumulator = retainedRemainder;
  }

  return {
    steps,
    accumulatorSeconds: accumulator,
    discardedSeconds
  };
}
