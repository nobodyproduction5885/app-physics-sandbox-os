import { consumeFixedSteps } from "../fixedStep";
import type { SimulationDefinition } from "./contracts";

export interface SimulationFramePlan {
  readonly steps: number;
  readonly accumulatorSeconds: number;
  readonly discardedSeconds: number;
}

/**
 * Separates real-time rendering cadence from deterministic fixed simulation
 * time. The caller runs exactly `steps` logical simulation steps afterwards.
 */
export function planSimulationFrame(
  accumulatorSeconds: number,
  elapsedSeconds: number,
  playbackSpeed: number,
  definition: Pick<SimulationDefinition, "runtime">,
): SimulationFramePlan {
  return consumeFixedSteps(
    accumulatorSeconds,
    elapsedSeconds,
    definition.runtime.timestep,
    playbackSpeed,
    definition.runtime.maxStepsPerFrame,
    definition.runtime.maxCatchUpSeconds,
  );
}
