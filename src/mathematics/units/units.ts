/**
 * Orbital Laboratory uses coherent named simulation units by default.  They
 * are dimensionless scale factors rather than an assertion that values are SI.
 * A UI can map them to SI later without changing the simulation state.
 */
export interface SimulationUnitSystem {
  readonly id: "simulation";
  readonly length: "LU";
  readonly mass: "MU";
  readonly time: "TU";
  readonly description: string;
}

export const SIMULATION_UNITS: SimulationUnitSystem = Object.freeze({
  id: "simulation",
  length: "LU",
  mass: "MU",
  time: "TU",
  description:
    "Coherent named simulation units. Values are not implicitly SI quantities.",
});

export type UnitLabel =
  | "LU"
  | "MU"
  | "TU"
  | "LU/TU"
  | "LU/TU²"
  | "LU²/TU²"
  | "MU·LU/TU"
  | "MU·LU²/TU"
  | "MU·LU²/TU²"
  | "MU·LU/TU²"
  | "1";

export interface Quantity {
  readonly value: number;
  readonly unit: UnitLabel;
}

export function quantity(value: number, unit: UnitLabel): Quantity {
  return { value, unit };
}

export function formatQuantity(
  value: number,
  unit: UnitLabel,
  significantDigits = 5,
): string {
  if (!Number.isFinite(value)) return `unavailable ${unit}`;
  return `${Number(value.toPrecision(significantDigits))} ${unit}`;
}
