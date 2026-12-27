import { BoundedTrail, TrailRegistry, trailPointOpacity } from "./BoundedTrail";

describe("BoundedTrail", () => {
  it("keeps only the configured newest points without growing its backing storage", () => {
    const trail = new BoundedTrail({ capacity: 3 });
    const bytes = trail.byteLength;
    for (let time = 0; time < 5; time += 1) {
      expect(trail.append({ x: time, y: -time, time })).toBe(true);
    }

    expect(trail.size).toBe(3);
    expect(trail.toArray()).toEqual([
      { x: 2, y: -2, time: 2 },
      { x: 3, y: -3, time: 3 },
      { x: 4, y: -4, time: 4 }
    ]);
    expect(trail.byteLength).toBe(bytes);
  });

  it("samples deterministically by simulation time and rejects out-of-order data", () => {
    const trail = new BoundedTrail({ capacity: 4, sampleInterval: 0.5 });
    expect(trail.sample({ x: 0, y: 0, time: 0 })).toBe(true);
    expect(trail.sample({ x: 1, y: 0, time: 0.2 })).toBe(false);
    expect(trail.sample({ x: 2, y: 0, time: 0.5 })).toBe(true);
    expect(trail.sample({ x: 3, y: 0, time: 0.4 })).toBe(false);
    expect(trail.toArray()).toEqual([
      { x: 0, y: 0, time: 0 },
      { x: 2, y: 0, time: 0.5 }
    ]);
  });

  it("bounds a registry by body count and can drop deleted-body trails", () => {
    const trails = new TrailRegistry({ capacity: 2, maxTrails: 2 });
    expect(trails.sample("a", { x: 0, y: 0, time: 0 })).toBe(true);
    expect(trails.sample("b", { x: 0, y: 0, time: 0 })).toBe(true);
    expect(trails.sample("c", { x: 0, y: 0, time: 0 })).toBe(false);
    expect(trails.size).toBe(2);
    expect(trails.byteLength).toBe(2 * 2 * 3 * Float64Array.BYTES_PER_ELEMENT);

    trails.retain(new Set(["b"]));
    expect(trails.get("a")).toBeUndefined();
    expect(trails.get("b")?.size).toBe(1);
  });

  it("interpolates a readable tail fade", () => {
    expect(trailPointOpacity(0, 5, 0.1)).toBeCloseTo(0.1);
    expect(trailPointOpacity(4, 5, 0.1)).toBe(1);
  });

  it("exposes chronological indexed and allocation-free traversal across wraparound", () => {
    const trail = new BoundedTrail({ capacity: 2 });
    expect(trail.newestTime).toBeNull();
    expect(trail.oldestTime).toBeNull();
    trail.append({ x: 1, y: 2, time: 1 });
    trail.append({ x: 3, y: 4, time: 2 });
    trail.append({ x: 5, y: 6, time: 3 });
    expect(trail.isFull).toBe(true);
    expect(trail.oldestTime).toBe(2);
    expect(trail.newestTime).toBe(3);
    expect(trail.at(0)).toEqual({ x: 3, y: 4, time: 2 });
    expect(trail.at(1)).toEqual({ x: 5, y: 6, time: 3 });
    expect(trail.at(-1)).toBeNull();
    expect(trail.at(2)).toBeNull();
    expect(trail.at(0.5)).toBeNull();
    const raw: number[][] = [];
    trail.forEachRaw((x, y, time, index) => raw.push([x, y, time, index]));
    expect(raw).toEqual([[3, 4, 2, 0], [5, 6, 3, 1]]);
    trail.clear();
    expect(trail.size).toBe(0);
    expect(trail.reset({ x: 7, y: 8, time: 4 })).toBe(true);
    expect(trail.reset()).toBe(true);
    expect(trail.toArray()).toEqual([]);
  });

  it("rejects invalid trail options, points, and registry identifiers", () => {
    expect(() => new BoundedTrail({ capacity: 0 })).toThrow(/capacity/u);
    expect(() => new BoundedTrail({ capacity: 1.5 })).toThrow(/capacity/u);
    expect(() => new BoundedTrail({ capacity: 1, sampleInterval: -1 })).toThrow(/interval/u);
    expect(() => new BoundedTrail({ capacity: 1, sampleInterval: Number.NaN })).toThrow(/interval/u);
    expect(() => new TrailRegistry({ capacity: 1, maxTrails: 0 })).toThrow(/trail count/u);
    const trail = new BoundedTrail({ capacity: 1 });
    expect(trail.append({ x: Number.NaN, y: 0, time: 0 })).toBe(false);
    expect(trail.sample({ x: 0, y: Number.POSITIVE_INFINITY, time: 0 })).toBe(false);
    const registry = new TrailRegistry({ capacity: 1, maxTrails: 1 });
    expect(registry.append(" ", { x: 0, y: 0, time: 0 })).toBe(false);
    expect(registry.append("a", { x: 0, y: 0, time: 0 })).toBe(true);
    expect([...registry.entries()].map(([id]) => id)).toEqual(["a"]);
    registry.clear();
    expect(registry.size).toBe(0);
  });

  it("clamps opacity inputs and keeps degenerate trails fully visible", () => {
    expect(trailPointOpacity(0, 1, -1)).toBe(1);
    expect(trailPointOpacity(0.5, 4, 2)).toBe(1);
    expect(trailPointOpacity(-2, 4, 0.2)).toBe(0.2);
    expect(trailPointOpacity(20, 4, 0.2)).toBe(1);
  });
});
