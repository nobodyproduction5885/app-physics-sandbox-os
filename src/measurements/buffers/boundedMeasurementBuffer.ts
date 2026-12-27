import {
  validateMeasurementSample,
  type MeasurementDefinition,
  type MeasurementSample
} from "../definitions/measurementDefinitions";

export const MAX_MEASUREMENT_BUFFER_CAPACITY = 100_000;

/** A fixed-allocation FIFO ring buffer with predictable storage use. */
export class BoundedRingBuffer<Value> {
  private readonly entries: Array<Value | undefined>;
  private nextIndex = 0;
  private entryCount = 0;

  constructor(readonly capacity: number) {
    if (!Number.isSafeInteger(capacity) || capacity < 1 || capacity > MAX_MEASUREMENT_BUFFER_CAPACITY) {
      throw new Error(`Buffer capacity must be a safe integer between 1 and ${MAX_MEASUREMENT_BUFFER_CAPACITY}.`);
    }
    this.entries = Array<Value | undefined>(capacity);
  }

  get size(): number {
    return this.entryCount;
  }

  get isFull(): boolean {
    return this.entryCount === this.capacity;
  }

  push(value: Value): Value | undefined {
    const replaced = this.entries[this.nextIndex];
    this.entries[this.nextIndex] = value;
    this.nextIndex = (this.nextIndex + 1) % this.capacity;
    this.entryCount = Math.min(this.capacity, this.entryCount + 1);
    return replaced;
  }

  at(index: number): Value | undefined {
    if (!Number.isSafeInteger(index) || index < 0 || index >= this.entryCount) return undefined;
    const oldestIndex = (this.nextIndex - this.entryCount + this.capacity) % this.capacity;
    return this.entries[(oldestIndex + index) % this.capacity];
  }

  values(): Value[] {
    const values: Value[] = [];
    for (let index = 0; index < this.entryCount; index += 1) {
      const value = this.at(index);
      if (value !== undefined) values.push(value);
    }
    return values;
  }

  clear(): void {
    this.entries.fill(undefined);
    this.nextIndex = 0;
    this.entryCount = 0;
  }
}

export class BoundedMeasurementBuffer {
  private readonly samples: BoundedRingBuffer<MeasurementSample>;
  private latestTime = -Infinity;

  constructor(
    readonly definition: MeasurementDefinition,
    capacity: number
  ) {
    this.samples = new BoundedRingBuffer<MeasurementSample>(capacity);
  }

  get capacity(): number {
    return this.samples.capacity;
  }

  get size(): number {
    return this.samples.size;
  }

  append(sample: MeasurementSample): MeasurementSample | undefined {
    if (!validateMeasurementSample(sample)) {
      throw new Error("Cannot append an invalid measurement sample.");
    }
    if (sample.time < this.latestTime) {
      throw new Error("Measurement sample times must be monotonic.");
    }
    this.latestTime = sample.time;
    return this.samples.push({ ...sample });
  }

  values(): MeasurementSample[] {
    return this.samples.values().map((sample) => ({ ...sample }));
  }

  latest(): MeasurementSample | undefined {
    const value = this.samples.at(this.samples.size - 1);
    return value ? { ...value } : undefined;
  }

  clear(): void {
    this.samples.clear();
    this.latestTime = -Infinity;
  }
}
