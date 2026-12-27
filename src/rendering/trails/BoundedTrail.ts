import type { RenderPoint } from "../canvas/types";

export interface TrailPoint extends RenderPoint {
  time: number;
}

export interface BoundedTrailOptions {
  /** Exact maximum number of retained points. */
  capacity: number;
  /** Minimum simulation-time difference between automatically sampled points. */
  sampleInterval?: number;
}

/**
 * A fixed-size trajectory ring buffer. The backing arrays never grow while a
 * simulation runs; consumers may use forEach when they also need allocation-free
 * iteration for every render frame.
 */
export class BoundedTrail {
  readonly capacity: number;
  readonly sampleInterval: number;

  private readonly xs: Float64Array;
  private readonly ys: Float64Array;
  private readonly times: Float64Array;
  private start = 0;
  private length = 0;
  private lastSampleTime = Number.NEGATIVE_INFINITY;

  constructor(options: BoundedTrailOptions) {
    if (!Number.isInteger(options.capacity) || options.capacity <= 0) {
      throw new RangeError("Trail capacity must be a positive integer.");
    }
    if (
      options.sampleInterval !== undefined &&
      (!Number.isFinite(options.sampleInterval) || options.sampleInterval < 0)
    ) {
      throw new RangeError("Trail sample interval must be a finite non-negative number.");
    }

    this.capacity = options.capacity;
    this.sampleInterval = options.sampleInterval ?? 0;
    this.xs = new Float64Array(options.capacity);
    this.ys = new Float64Array(options.capacity);
    this.times = new Float64Array(options.capacity);
  }

  get size(): number {
    return this.length;
  }

  get isFull(): boolean {
    return this.length === this.capacity;
  }

  /** Approximate retained memory, excluding the small object header. */
  get byteLength(): number {
    return this.xs.byteLength + this.ys.byteLength + this.times.byteLength;
  }

  get newestTime(): number | null {
    if (this.length === 0) return null;
    return this.times[this.indexAt(this.length - 1)];
  }

  get oldestTime(): number | null {
    if (this.length === 0) return null;
    return this.times[this.start];
  }

  /** Adds a point regardless of sample interval. Useful for explicit event points. */
  append(point: TrailPoint): boolean {
    if (!isFiniteTrailPoint(point)) return false;

    const index = this.indexAt(this.length);
    this.xs[index] = point.x;
    this.ys[index] = point.y;
    this.times[index] = point.time;

    if (this.length < this.capacity) {
      this.length += 1;
    } else {
      this.start = (this.start + 1) % this.capacity;
    }
    this.lastSampleTime = point.time;
    return true;
  }

  /**
   * Records only when the configured simulation-time interval has elapsed.
   * Out-of-order samples are ignored, preserving chronological traversal.
   */
  sample(point: TrailPoint): boolean {
    if (!isFiniteTrailPoint(point) || point.time < this.lastSampleTime) return false;
    if (point.time - this.lastSampleTime < this.sampleInterval) return false;
    return this.append(point);
  }

  forEach(callback: (point: TrailPoint, index: number) => void): void {
    for (let offset = 0; offset < this.length; offset += 1) {
      const index = this.indexAt(offset);
      callback({ x: this.xs[index], y: this.ys[index], time: this.times[index] }, offset);
    }
  }

  /** Allocation-free traversal for frame-by-frame canvas rendering. */
  forEachRaw(callback: (x: number, y: number, time: number, index: number) => void): void {
    for (let offset = 0; offset < this.length; offset += 1) {
      const index = this.indexAt(offset);
      callback(this.xs[index], this.ys[index], this.times[index], offset);
    }
  }

  at(index: number): TrailPoint | null {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) return null;
    const internalIndex = this.indexAt(index);
    return {
      x: this.xs[internalIndex],
      y: this.ys[internalIndex],
      time: this.times[internalIndex]
    };
  }

  toArray(): TrailPoint[] {
    const points: TrailPoint[] = [];
    this.forEach((point) => points.push(point));
    return points;
  }

  clear(): void {
    this.start = 0;
    this.length = 0;
    this.lastSampleTime = Number.NEGATIVE_INFINITY;
  }

  /** Explicit reset for a new scenario or replay timeline. */
  reset(point?: TrailPoint): boolean {
    this.clear();
    return point ? this.append(point) : true;
  }

  private indexAt(offset: number): number {
    return (this.start + offset) % this.capacity;
  }
}

export interface TrailRegistryOptions extends BoundedTrailOptions {
  /** Maximum simultaneously retained body trails; prevents unbounded body churn. */
  maxTrails?: number;
}

/** A bounded collection of per-body trails for a single render scene. */
export class TrailRegistry {
  private readonly trails = new Map<string, BoundedTrail>();
  private readonly maxTrails: number;
  private readonly options: BoundedTrailOptions;

  constructor(options: TrailRegistryOptions) {
    if (
      options.maxTrails !== undefined &&
      (!Number.isInteger(options.maxTrails) || options.maxTrails <= 0)
    ) {
      throw new RangeError("Maximum trail count must be a positive integer.");
    }
    this.maxTrails = options.maxTrails ?? 512;
    this.options = {
      capacity: options.capacity,
      sampleInterval: options.sampleInterval
    };
  }

  get size(): number {
    return this.trails.size;
  }

  get byteLength(): number {
    let total = 0;
    for (const trail of this.trails.values()) total += trail.byteLength;
    return total;
  }

  get(id: string): BoundedTrail | undefined {
    return this.trails.get(id);
  }

  sample(id: string, point: TrailPoint): boolean {
    const trail = this.getOrCreate(id);
    return trail ? trail.sample(point) : false;
  }

  append(id: string, point: TrailPoint): boolean {
    const trail = this.getOrCreate(id);
    return trail ? trail.append(point) : false;
  }

  /** Drops trails no longer represented by active body ids. */
  retain(ids: ReadonlySet<string>): void {
    for (const id of this.trails.keys()) {
      if (!ids.has(id)) this.trails.delete(id);
    }
  }

  clear(): void {
    this.trails.clear();
  }

  entries(): IterableIterator<[string, BoundedTrail]> {
    return this.trails.entries();
  }

  private getOrCreate(id: string): BoundedTrail | null {
    const existing = this.trails.get(id);
    if (existing) return existing;
    if (this.trails.size >= this.maxTrails || id.trim().length === 0) return null;

    const trail = new BoundedTrail(this.options);
    this.trails.set(id, trail);
    return trail;
  }
}

export function trailPointOpacity(
  index: number,
  pointCount: number,
  minimumOpacity = 0.08
): number {
  const safeMinimum = Math.max(0, Math.min(1, minimumOpacity));
  if (!Number.isInteger(index) || pointCount <= 1) return 1;
  const progress = Math.max(0, Math.min(1, index / (pointCount - 1)));
  return safeMinimum + (1 - safeMinimum) * progress;
}

function isFiniteTrailPoint(point: TrailPoint): boolean {
  return (
    Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.time)
  );
}
