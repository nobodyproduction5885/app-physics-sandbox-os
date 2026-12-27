/**
 * Small, allocation-friendly 2D vector helpers shared by the simulation and
 * mathematics layers.  The functions never mutate their arguments.
 */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export const ZERO_VEC2: Vec2 = Object.freeze({ x: 0, y: 0 });

export function vec2(x = 0, y = 0): Vec2 {
  return { x, y };
}

export function add(left: Vec2, right: Vec2): Vec2 {
  return { x: left.x + right.x, y: left.y + right.y };
}

export function subtract(left: Vec2, right: Vec2): Vec2 {
  return { x: left.x - right.x, y: left.y - right.y };
}

export function scale(vector: Vec2, scalar: number): Vec2 {
  return { x: vector.x * scalar, y: vector.y * scalar };
}

export function negate(vector: Vec2): Vec2 {
  return { x: -vector.x, y: -vector.y };
}

export function dot(left: Vec2, right: Vec2): number {
  return left.x * right.x + left.y * right.y;
}

/** The scalar z component of the 3D cross product of two 2D vectors. */
export function cross(left: Vec2, right: Vec2): number {
  return left.x * right.y - left.y * right.x;
}

export function magnitudeSquared(vector: Vec2): number {
  return dot(vector, vector);
}

export function magnitude(vector: Vec2): number {
  return Math.hypot(vector.x, vector.y);
}

export function distance(left: Vec2, right: Vec2): number {
  return magnitude(subtract(right, left));
}

export function normalize(vector: Vec2): Vec2 {
  const length = magnitude(vector);
  return length > 0 && Number.isFinite(length)
    ? scale(vector, 1 / length)
    : ZERO_VEC2;
}

export function clampMagnitude(vector: Vec2, maximum: number): Vec2 {
  const length = magnitude(vector);
  return length > maximum && maximum >= 0 ? scale(vector, maximum / length) : vector;
}

export function midpoint(left: Vec2, right: Vec2): Vec2 {
  return scale(add(left, right), 0.5);
}

export function lerp(from: Vec2, to: Vec2, amount: number): Vec2 {
  return add(from, scale(subtract(to, from), amount));
}

export function rotate(vector: Vec2, radians: number): Vec2 {
  const cosine = Math.cos(radians);
  const sine = Math.sin(radians);
  return {
    x: vector.x * cosine - vector.y * sine,
    y: vector.x * sine + vector.y * cosine,
  };
}

export function isFiniteVec2(vector: Vec2): boolean {
  return Number.isFinite(vector.x) && Number.isFinite(vector.y);
}

/**
 * A deterministic fallback normal for coincident bodies.  It avoids an
 * arbitrary Math.random() branch, which would otherwise break replay hashes.
 */
export function stableUnitFromIds(leftId: string, rightId: string): Vec2 {
  const key = [leftId, rightId].sort().join("\u0000");
  let hash = 2166136261;
  for (let index = 0; index < key.length; index += 1) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  const angle = ((hash >>> 0) / 0x1_0000_0000) * Math.PI * 2;
  const direction = { x: Math.cos(angle), y: Math.sin(angle) };
  return leftId <= rightId ? direction : negate(direction);
}
