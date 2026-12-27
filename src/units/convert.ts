import { DIMENSIONS, dimensionForGravityStrength, type DimensionId, type DimensionVector } from "./dimensions";
import { getUnitDefinition, type UnitDefinition, type UnitId } from "./unitDefinition";
import type { UnitContext, UnitSystemDefinition } from "./unitSystem";
import {
  UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
  validateUnitQualifiedScalar,
  validateUnitQualifiedVector2,
  validateUnitQualifiedVector3,
  type UnitQualifiedScalar,
  type UnitQualifiedVector2,
  type UnitQualifiedVector3
} from "./quantity";

export type ConversionErrorCode =
  | "invalid-value"
  | "unknown-unit"
  | "dimension-mismatch"
  | "uncalibrated-unit-system"
  | "overflow"
  | "underflow";

export type ConversionResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: ConversionErrorCode; readonly error: string };

export function convertScalar<D extends DimensionId>(
  quantity: UnitQualifiedScalar<D>,
  targetUnitId: UnitId,
  context: UnitContext
): ConversionResult<UnitQualifiedScalar<D>> {
  const parsed = validateUnitQualifiedScalar(quantity, context.customUnits);
  if (!parsed.ok) return failure("invalid-value", parsed.error);
  const target = getUnitDefinition(targetUnitId, context.customUnits);
  if (!target) return failure("unknown-unit", `Unknown target unit '${targetUnitId}'.`);
  if (target.dimension !== quantity.dimension) {
    return failure("dimension-mismatch", `Unit '${targetUnitId}' cannot represent ${quantity.dimension}.`);
  }
  if (quantity.unitId === targetUnitId) {
    return { ok: true, value: { ...quantity, value: normalizeZero(quantity.value) } };
  }
  const source = getUnitDefinition(quantity.unitId, context.customUnits);
  if (!source) return failure("unknown-unit", `Unknown source unit '${quantity.unitId}'.`);
  const converted = convertBetweenUnitDefinitions(quantity.value, source, target, context.system);
  if (!converted.ok) return converted;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: converted.value,
      dimension: quantity.dimension,
      unitId: targetUnitId
    }
  };
}

export function convertVector2<D extends DimensionId>(
  quantity: UnitQualifiedVector2<D>,
  targetUnitId: UnitId,
  context: UnitContext
): ConversionResult<UnitQualifiedVector2<D>> {
  const parsed = validateUnitQualifiedVector2(quantity, context.customUnits);
  if (!parsed.ok) return failure("invalid-value", parsed.error);
  const x = convertScalar({ ...quantity, value: quantity.value.x }, targetUnitId, context);
  if (!x.ok) return x;
  const y = convertScalar({ ...quantity, value: quantity.value.y }, targetUnitId, context);
  if (!y.ok) return y;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: x.value.value, y: y.value.value },
      dimension: quantity.dimension,
      unitId: targetUnitId
    }
  };
}

export function convertVector3<D extends DimensionId>(
  quantity: UnitQualifiedVector3<D>,
  targetUnitId: UnitId,
  context: UnitContext
): ConversionResult<UnitQualifiedVector3<D>> {
  const parsed = validateUnitQualifiedVector3(quantity, context.customUnits);
  if (!parsed.ok) return failure("invalid-value", parsed.error);
  const x = convertScalar({ ...quantity, value: quantity.value.x }, targetUnitId, context);
  if (!x.ok) return x;
  const y = convertScalar({ ...quantity, value: quantity.value.y }, targetUnitId, context);
  if (!y.ok) return y;
  const z = convertScalar({ ...quantity, value: quantity.value.z }, targetUnitId, context);
  if (!z.ok) return z;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: x.value.value, y: y.value.value, z: z.value.value },
      dimension: quantity.dimension,
      unitId: targetUnitId
    }
  };
}

export function toSimulationScalar<D extends DimensionId>(
  quantity: UnitQualifiedScalar<D>,
  targetContext: UnitContext
): ConversionResult<number> {
  const unitId = simulationUnitForDimension(quantity.dimension);
  const converted = convertScalar(quantity, unitId, targetContext);
  return converted.ok ? { ok: true, value: converted.value.value } : converted;
}

export function fromSimulationScalar<D extends DimensionId>(
  value: number,
  dimension: D,
  targetUnitId: UnitId,
  sourceContext: UnitContext
): ConversionResult<UnitQualifiedScalar<D>> {
  if (!Number.isFinite(value)) return failure("invalid-value", "Simulation scalar must be finite.");
  return convertScalar({
    schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
    value,
    dimension,
    unitId: simulationUnitForDimension(dimension)
  }, targetUnitId, sourceContext);
}

export function convertUnitSystemScalar(
  value: number,
  dimension: DimensionId,
  sourceSystem: UnitSystemDefinition,
  targetSystem: UnitSystemDefinition
): ConversionResult<number> {
  return convertUnitSystemScalarByVector(value, DIMENSIONS[dimension], sourceSystem, targetSystem);
}

export function convertGravityStrength(
  value: number,
  forceExponent: number,
  sourceSystem: UnitSystemDefinition,
  targetSystem: UnitSystemDefinition
): ConversionResult<number> {
  let dimension: DimensionVector;
  try {
    dimension = dimensionForGravityStrength(forceExponent);
  } catch (error) {
    return failure("invalid-value", error instanceof Error ? error.message : "Gravity exponent is invalid.");
  }
  return convertUnitSystemScalarByVector(value, dimension, sourceSystem, targetSystem);
}

export function scaleToSiForDimension(
  system: UnitSystemDefinition,
  dimension: DimensionVector
): ConversionResult<number> {
  if (dimension.length === 0 && dimension.mass === 0 && dimension.time === 0) {
    return { ok: true, value: 1 };
  }
  if (system.calibration.kind === "unscaled-normalized") {
    return failure(
      "uncalibrated-unit-system",
      `Unit system '${system.id}' is normalized but uncalibrated; SI conversion is unavailable.`
    );
  }
  const calibration = system.calibration;
  const factors = [
    Math.pow(calibration.lengthMetersPerUnit, dimension.length),
    Math.pow(calibration.massKilogramsPerUnit, dimension.mass),
    Math.pow(calibration.timeSecondsPerUnit, dimension.time)
  ];
  const scale = factors.reduce((product, factor) => product * factor, 1);
  if (!factors.every((factor) => Number.isFinite(factor) && factor > 0) || !Number.isFinite(scale) || scale <= 0) {
    return failure("overflow", "The requested dimensional unit scale cannot be represented as a finite number.");
  }
  return { ok: true, value: scale };
}

function convertBetweenUnitDefinitions(
  value: number,
  source: UnitDefinition,
  target: UnitDefinition,
  system: UnitSystemDefinition
): ConversionResult<number> {
  const sourceScale = scaleForDefinition(source, system);
  if (!sourceScale.ok) return sourceScale;
  const targetScale = scaleForDefinition(target, system);
  if (!targetScale.ok) return targetScale;
  return applyScale(value, sourceScale.value, targetScale.value);
}

function scaleForDefinition(unit: UnitDefinition, system: UnitSystemDefinition): ConversionResult<number> {
  if (unit.conversion.kind === "fixed-si-scale") return { ok: true, value: unit.conversion.scaleToSi };
  return scaleToSiForDimension(system, DIMENSIONS[unit.dimension]);
}

function convertUnitSystemScalarByVector(
  value: number,
  dimension: DimensionVector,
  sourceSystem: UnitSystemDefinition,
  targetSystem: UnitSystemDefinition
): ConversionResult<number> {
  if (!Number.isFinite(value)) return failure("invalid-value", "Value must be finite.");
  if (sourceSystem.id === targetSystem.id && sameCalibration(sourceSystem, targetSystem)) {
    return { ok: true, value: normalizeZero(value) };
  }
  const sourceScale = scaleToSiForDimension(sourceSystem, dimension);
  if (!sourceScale.ok) return sourceScale;
  const targetScale = scaleToSiForDimension(targetSystem, dimension);
  if (!targetScale.ok) return targetScale;
  return applyScale(value, sourceScale.value, targetScale.value);
}

function applyScale(value: number, sourceScale: number, targetScale: number): ConversionResult<number> {
  if (!Number.isFinite(value)) return failure("invalid-value", "Value must be finite.");
  const ratio = sourceScale / targetScale;
  if (!Number.isFinite(ratio)) return failure("overflow", "Unit conversion scale overflowed.");
  const result = value * ratio;
  if (!Number.isFinite(result)) return failure("overflow", "Converted value overflowed.");
  if (value !== 0 && result === 0) return failure("underflow", "Converted value underflowed to zero.");
  return { ok: true, value: normalizeZero(result) };
}

function simulationUnitForDimension(dimension: DimensionId): string {
  const unit = SIMULATION_UNITS.get(dimension);
  if (!unit) throw new Error(`No simulation-coherent unit exists for ${dimension}.`);
  return unit;
}

const SIMULATION_UNITS = new Map<DimensionId, string>([
  ["dimensionless", "unit.dimensionless.one"],
  ["angle", "angle.radian"],
  ["length", "simulation.length-unit"],
  ["mass", "simulation.mass-unit"],
  ["time", "simulation.time-unit"],
  ["velocity", "simulation.velocity-unit"],
  ["acceleration", "simulation.acceleration-unit"],
  ["force", "simulation.force-unit"],
  ["energy", "simulation.energy-unit"],
  ["momentum", "simulation.momentum-unit"],
  ["angular-momentum", "simulation.angular-momentum-unit"],
  ["gravitational-parameter", "simulation.gravitational-parameter-unit"],
  ["gravitational-strength", "simulation.gravitational-strength-unit"],
  ["mass-flow", "simulation.mass-flow-unit"],
  ["density", "simulation.density-unit"],
  ["specific-impulse", "simulation.specific-impulse-unit"]
]);

function sameCalibration(left: UnitSystemDefinition, right: UnitSystemDefinition): boolean {
  if (left.calibration.kind !== right.calibration.kind) return false;
  if (left.calibration.kind === "unscaled-normalized" || right.calibration.kind === "unscaled-normalized") return true;
  return left.calibration.lengthMetersPerUnit === right.calibration.lengthMetersPerUnit &&
    left.calibration.massKilogramsPerUnit === right.calibration.massKilogramsPerUnit &&
    left.calibration.timeSecondsPerUnit === right.calibration.timeSecondsPerUnit;
}

function normalizeZero(value: number): number {
  return Object.is(value, -0) ? 0 : value;
}

function failure(code: ConversionErrorCode, error: string): ConversionResult<never> {
  return { ok: false, code, error };
}
