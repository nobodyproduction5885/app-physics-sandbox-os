export const MAX_DIMENSION_EXPONENT = 16;

export interface DimensionVector {
  readonly length: number;
  readonly mass: number;
  readonly time: number;
}

export type DimensionId =
  | "dimensionless"
  | "angle"
  | "length"
  | "mass"
  | "time"
  | "velocity"
  | "acceleration"
  | "force"
  | "energy"
  | "momentum"
  | "angular-momentum"
  | "gravitational-parameter"
  | "gravitational-strength"
  | "mass-flow"
  | "density"
  | "specific-impulse";

export const DIMENSIONS: Readonly<Record<DimensionId, DimensionVector>> = Object.freeze({
  dimensionless: Object.freeze({ length: 0, mass: 0, time: 0 }),
  angle: Object.freeze({ length: 0, mass: 0, time: 0 }),
  length: Object.freeze({ length: 1, mass: 0, time: 0 }),
  mass: Object.freeze({ length: 0, mass: 1, time: 0 }),
  time: Object.freeze({ length: 0, mass: 0, time: 1 }),
  velocity: Object.freeze({ length: 1, mass: 0, time: -1 }),
  acceleration: Object.freeze({ length: 1, mass: 0, time: -2 }),
  force: Object.freeze({ length: 1, mass: 1, time: -2 }),
  energy: Object.freeze({ length: 2, mass: 1, time: -2 }),
  momentum: Object.freeze({ length: 1, mass: 1, time: -1 }),
  "angular-momentum": Object.freeze({ length: 2, mass: 1, time: -1 }),
  "gravitational-parameter": Object.freeze({ length: 3, mass: 0, time: -2 }),
  "gravitational-strength": Object.freeze({ length: 3, mass: -1, time: -2 }),
  "mass-flow": Object.freeze({ length: 0, mass: 1, time: -1 }),
  density: Object.freeze({ length: -3, mass: 1, time: 0 }),
  "specific-impulse": Object.freeze({ length: 0, mass: 0, time: 1 })
});

export type DimensionValidationResult =
  | { readonly ok: true; readonly value: DimensionVector }
  | { readonly ok: false; readonly error: string };

export function validateDimensionVector(value: unknown): DimensionValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, ["length", "mass", "time"])) {
    return { ok: false, error: "Dimension vector must contain exactly length, mass, and time." };
  }
  for (const key of ["length", "mass", "time"] as const) {
    if (!Number.isFinite(value[key]) || Math.abs(value[key] as number) > MAX_DIMENSION_EXPONENT) {
      return {
        ok: false,
        error: `Dimension exponent '${key}' must be finite and between -${MAX_DIMENSION_EXPONENT} and ${MAX_DIMENSION_EXPONENT}.`
      };
    }
  }
  return {
    ok: true,
    value: {
      length: normalizeZero(value.length as number),
      mass: normalizeZero(value.mass as number),
      time: normalizeZero(value.time as number)
    }
  };
}

/** Exact equality is intentional: persisted dimension identity is not a numerical observation. */
export function dimensionsEqual(left: DimensionVector, right: DimensionVector): boolean {
  return left.length === right.length && left.mass === right.mass && left.time === right.time;
}

export function dimensionIdsCompatible(left: DimensionId, right: DimensionId): boolean {
  return dimensionsEqual(DIMENSIONS[left], DIMENSIONS[right]);
}

export function multiplyDimensions(left: DimensionVector, right: DimensionVector): DimensionVector {
  return checkedDimension({
    length: left.length + right.length,
    mass: left.mass + right.mass,
    time: left.time + right.time
  });
}

export function divideDimensions(left: DimensionVector, right: DimensionVector): DimensionVector {
  return checkedDimension({
    length: left.length - right.length,
    mass: left.mass - right.mass,
    time: left.time - right.time
  });
}

export function powDimension(dimension: DimensionVector, exponent: number): DimensionVector {
  if (!Number.isFinite(exponent)) throw new Error("Dimension power must be finite.");
  return checkedDimension({
    length: dimension.length * exponent,
    mass: dimension.mass * exponent,
    time: dimension.time * exponent
  });
}

/**
 * The sandbox supports a generalized acceleration proportional to m / r^p.
 * Its strength therefore has dimensions L^(p+1) M^-1 T^-2. Newtonian p=2
 * reduces to the familiar L^3 M^-1 T^-2.
 */
export function dimensionForGravityStrength(forceExponent: number): DimensionVector {
  if (!Number.isFinite(forceExponent)) throw new Error("Gravity force exponent must be finite.");
  return checkedDimension({ length: forceExponent + 1, mass: -1, time: -2 });
}

function checkedDimension(value: DimensionVector): DimensionVector {
  const result = validateDimensionVector(value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
