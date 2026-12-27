import type { DimensionId } from "./dimensions";
import { convertScalar, fromSimulationScalar, type ConversionErrorCode } from "./convert";
import { getUnitDefinition } from "./unitDefinition";
import type { UnitQualifiedScalar } from "./quantity";
import type { UnitContext } from "./unitSystem";

export const DISPLAY_ROUNDING_RELATIVE_TOLERANCE = 128 * Number.EPSILON;

export interface UnitFormatResult {
  readonly ok: true;
  readonly text: string;
  readonly value: number;
  readonly unitId: string;
  readonly rounded: boolean;
  readonly warning: "display-rounded" | null;
}

export interface UnitFormatFailure {
  readonly ok: false;
  readonly code: ConversionErrorCode | "invalid-format";
  readonly error: string;
}

export function formatUnitQualifiedScalar<D extends DimensionId>(
  quantity: UnitQualifiedScalar<D>,
  context: UnitContext
): UnitFormatResult | UnitFormatFailure {
  const targetUnitId = context.display.units[quantity.dimension];
  const converted = convertScalar(quantity, targetUnitId, context);
  if (!converted.ok) return converted;
  const unit = getUnitDefinition(targetUnitId, context.customUnits);
  if (!unit) return { ok: false, code: "invalid-format", error: `Display unit '${targetUnitId}' is unavailable.` };
  const formattedNumber = formatNumber(converted.value.value, context.display.significantDigits, context.display.notation);
  const parsedNumber = Number(formattedNumber);
  const scale = Math.max(Math.abs(parsedNumber), Math.abs(converted.value.value));
  const rounded = Number.isFinite(parsedNumber) && parsedNumber !== converted.value.value &&
    (scale === 0 || Math.abs(parsedNumber - converted.value.value) / scale > DISPLAY_ROUNDING_RELATIVE_TOLERANCE);
  return {
    ok: true,
    text: `${formattedNumber} ${unit.symbol}`,
    value: converted.value.value,
    unitId: targetUnitId,
    rounded,
    warning: rounded ? "display-rounded" : null
  };
}

export function formatSimulationScalar<D extends DimensionId>(
  value: number,
  dimension: D,
  context: UnitContext
): UnitFormatResult | UnitFormatFailure {
  const targetUnitId = context.display.units[dimension];
  const quantity = fromSimulationScalar(value, dimension, targetUnitId, context);
  if (!quantity.ok) return quantity;
  return formatUnitQualifiedScalar(quantity.value, context);
}

function formatNumber(value: number, significantDigits: number, notation: "auto" | "decimal" | "scientific"): string {
  if (notation === "scientific") return value.toExponential(significantDigits - 1);
  if (notation === "decimal") {
    if (value === 0) return "0";
    const decimalPlaces = Math.min(100, Math.max(0, significantDigits - 1 - Math.floor(Math.log10(Math.abs(value)))));
    return value.toFixed(decimalPlaces);
  }
  return Number(value.toPrecision(significantDigits)).toString();
}
