import type {
  BodyTrailSnapshot,
  SimulationBody,
  TrailPoint,
} from "./contracts";

function clonePoint(point: TrailPoint): TrailPoint {
  return { time: point.time, position: { ...point.position } };
}

export function createEmptyTrail(capacity: number): BodyTrailSnapshot {
  const safeCapacity = Math.max(1, Math.floor(capacity));
  return {
    capacity: safeCapacity,
    head: 0,
    size: 0,
    points: Array.from({ length: safeCapacity }, () => null),
  };
}

export function appendTrail(
  trail: BodyTrailSnapshot,
  point: TrailPoint,
): BodyTrailSnapshot {
  const points = [...trail.points];
  points[trail.head] = clonePoint(point);
  return {
    ...trail,
    head: (trail.head + 1) % trail.capacity,
    size: Math.min(trail.capacity, trail.size + 1),
    points,
  };
}

export function readTrailChronologically(
  trail: BodyTrailSnapshot,
): readonly TrailPoint[] {
  const result: TrailPoint[] = [];
  const first = trail.size === trail.capacity ? trail.head : 0;
  for (let offset = 0; offset < trail.size; offset += 1) {
    const point = trail.points[(first + offset) % trail.capacity];
    if (point) result.push(clonePoint(point));
  }
  return result;
}

export function initializeTrails(
  bodies: readonly SimulationBody[],
  capacity: number,
  time: number,
): Readonly<Record<string, BodyTrailSnapshot>> {
  const trails: Record<string, BodyTrailSnapshot> = {};
  for (const body of bodies) {
    trails[body.id] = appendTrail(createEmptyTrail(capacity), {
      time,
      position: body.position,
    });
  }
  return trails;
}

export function appendTrails(
  existing: Readonly<Record<string, BodyTrailSnapshot>>,
  bodies: readonly SimulationBody[],
  capacity: number,
  time: number,
): Readonly<Record<string, BodyTrailSnapshot>> {
  const next: Record<string, BodyTrailSnapshot> = {};
  for (const body of bodies) {
    const current = existing[body.id];
    const compatible = current?.capacity === Math.max(1, Math.floor(capacity));
    next[body.id] = appendTrail(current && compatible ? current : createEmptyTrail(capacity), {
      time,
      position: body.position,
    });
  }
  return next;
}

/**
 * Mutable form for hot paths. Capacity is allocated once and never grows.
 * `snapshot()` returns a serialization-safe copy for persistence/replay.
 */
export class BoundedTrailBuffer {
  private readonly slots: (TrailPoint | null)[];
  private head = 0;
  private size = 0;

  public constructor(public readonly capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error("Trail capacity must be a positive integer.");
    }
    this.slots = Array.from({ length: capacity }, () => null);
  }

  public append(point: TrailPoint): void {
    this.slots[this.head] = clonePoint(point);
    this.head = (this.head + 1) % this.capacity;
    this.size = Math.min(this.capacity, this.size + 1);
  }

  public clear(): void {
    this.slots.fill(null);
    this.head = 0;
    this.size = 0;
  }

  public snapshot(): BodyTrailSnapshot {
    return {
      capacity: this.capacity,
      head: this.head,
      size: this.size,
      points: this.slots.map((point) => (point ? clonePoint(point) : null)),
    };
  }
}
