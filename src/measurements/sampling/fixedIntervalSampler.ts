import {
  type MeasurementSample
} from "../definitions/measurementDefinitions";
import { BoundedMeasurementBuffer } from "../buffers/boundedMeasurementBuffer";

export const DEFAULT_MAX_SAMPLES_PER_OBSERVATION = 64;

export interface SamplingResult<Value> {
  samples: Value[];
  skippedIntervals: number;
  rejectedAsOutOfOrder: boolean;
}

/**
 * Produces samples at fixed simulated-time intervals. It bounds catch-up work
 * and advances over skipped times rather than allocating one sample per missed
 * interval after a large time warp.
 */
export class FixedIntervalSampler {
  private nextSampleTime: number;
  private lastObservedTime: number;

  constructor(
    readonly interval: number,
    readonly maxSamplesPerObservation = DEFAULT_MAX_SAMPLES_PER_OBSERVATION,
    startTime = 0
  ) {
    if (!Number.isFinite(interval) || interval <= 0) {
      throw new Error("Sampling interval must be a finite positive number.");
    }
    if (!Number.isSafeInteger(maxSamplesPerObservation) || maxSamplesPerObservation < 1) {
      throw new Error("Maximum samples per observation must be a positive safe integer.");
    }
    if (!Number.isFinite(startTime) || startTime < 0) {
      throw new Error("Sampling start time must be finite and non-negative.");
    }
    this.nextSampleTime = startTime;
    this.lastObservedTime = startTime;
  }

  observe<Value>(
    simulationTime: number,
    capture: (scheduledTime: number) => Value
  ): SamplingResult<Value> {
    if (!Number.isFinite(simulationTime) || simulationTime < 0) {
      throw new Error("Simulation time must be finite and non-negative.");
    }
    if (simulationTime < this.lastObservedTime) {
      return { samples: [], skippedIntervals: 0, rejectedAsOutOfOrder: true };
    }
    this.lastObservedTime = simulationTime;
    if (simulationTime + samplingEpsilon(this.interval) < this.nextSampleTime) {
      return { samples: [], skippedIntervals: 0, rejectedAsOutOfOrder: false };
    }

    const available = Math.max(1, Math.floor((simulationTime - this.nextSampleTime) / this.interval) + 1);
    const sampleCount = Math.min(available, this.maxSamplesPerObservation);
    const samples: Value[] = [];
    for (let index = 0; index < sampleCount; index += 1) {
      samples.push(capture(this.nextSampleTime + index * this.interval));
    }
    const skippedIntervals = Math.max(0, available - sampleCount);
    const candidateNext = this.nextSampleTime + available * this.interval;
    this.nextSampleTime = Number.isFinite(candidateNext) && candidateNext > simulationTime
      ? candidateNext
      : simulationTime + this.interval;
    return { samples, skippedIntervals, rejectedAsOutOfOrder: false };
  }

  reset(startTime = 0): void {
    if (!Number.isFinite(startTime) || startTime < 0) {
      throw new Error("Sampling start time must be finite and non-negative.");
    }
    this.nextSampleTime = startTime;
    this.lastObservedTime = startTime;
  }
}

export class BoundedMeasurementSampler {
  constructor(
    readonly buffer: BoundedMeasurementBuffer,
    readonly sampler = new FixedIntervalSampler(buffer.definition.sampleInterval)
  ) {}

  observe(
    simulationTime: number,
    capture: (scheduledTime: number) => Omit<MeasurementSample, "time">
  ): SamplingResult<MeasurementSample> {
    const result = this.sampler.observe(simulationTime, (scheduledTime) => {
      const sample: MeasurementSample = { time: scheduledTime, ...capture(scheduledTime) };
      this.buffer.append(sample);
      return sample;
    });
    return {
      ...result,
      samples: result.samples.map((sample) => ({ ...sample }))
    };
  }
}

function samplingEpsilon(interval: number): number {
  return Math.max(1e-12, interval * 1e-9);
}
