import type { DimensionId } from "./dimensions";

export const UNIT_DEFINITION_SCHEMA_VERSION = 1 as const;
export const MAX_CUSTOM_UNIT_DEFINITIONS = 64;
export const MAX_UNIT_ALIASES = 8;
export const MAX_UNIT_ID_LENGTH = 128;
export const MAX_UNIT_TEXT_LENGTH = 80;

export type UnitId = string;

export type UnitConversionDefinition =
  | { readonly kind: "fixed-si-scale"; readonly scaleToSi: number }
  | { readonly kind: "simulation-coherent" };

export interface UnitDefinition {
  readonly schemaVersion: typeof UNIT_DEFINITION_SCHEMA_VERSION;
  readonly id: UnitId;
  readonly dimension: DimensionId;
  readonly symbol: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly conversion: UnitConversionDefinition;
}

export type UnitDefinitionValidationResult =
  | { readonly ok: true; readonly value: UnitDefinition }
  | { readonly ok: false; readonly error: string };

const AU_METERS = 149_597_870_700;
const DAY_SECONDS = 86_400;

const definitions: readonly UnitDefinition[] = [
  fixed("unit.dimensionless.one", "dimensionless", "1", "one", 1),
  fixed("angle.radian", "angle", "rad", "radian", 1),
  fixed("angle.degree", "angle", "deg", "degree", Math.PI / 180, ["°"]),
  fixed("si.meter", "length", "m", "meter", 1),
  fixed("si.kilometer", "length", "km", "kilometer", 1_000),
  fixed("iau.astronomical-unit", "length", "AU", "astronomical unit", AU_METERS, ["au"]),
  fixed("si.kilogram", "mass", "kg", "kilogram", 1),
  fixed("si.second", "time", "s", "second", 1),
  fixed("time.day", "time", "d", "day", DAY_SECONDS, ["day"]),
  fixed("si.meter-per-second", "velocity", "m/s", "meter per second", 1),
  fixed("si.kilometer-per-second", "velocity", "km/s", "kilometer per second", 1_000),
  fixed("si.meter-per-second-squared", "acceleration", "m/s^2", "meter per second squared", 1, ["m/s²"]),
  fixed("si.newton", "force", "N", "newton", 1),
  fixed("si.joule", "energy", "J", "joule", 1),
  fixed("si.kilogram-meter-per-second", "momentum", "kg*m/s", "kilogram meter per second", 1, ["kg·m/s"]),
  fixed("si.kilogram-meter-squared-per-second", "angular-momentum", "kg*m^2/s", "kilogram meter squared per second", 1, ["kg·m²/s"]),
  fixed("si.cubic-meter-per-second-squared", "gravitational-parameter", "m^3/s^2", "cubic meter per second squared", 1, ["m³/s²"]),
  fixed("si.cubic-meter-per-kilogram-second-squared", "gravitational-strength", "m^3/(kg*s^2)", "cubic meter per kilogram second squared", 1, ["m³/(kg·s²)"]),
  fixed("si.kilogram-per-second", "mass-flow", "kg/s", "kilogram per second", 1),
  fixed("si.kilogram-per-cubic-meter", "density", "kg/m^3", "kilogram per cubic meter", 1, ["kg/m³"]),
  fixed("si.second-specific-impulse", "specific-impulse", "s", "second of specific impulse", 1),
  coherent("simulation.length-unit", "length", "LU", "simulation length unit"),
  coherent("simulation.mass-unit", "mass", "MU", "simulation mass unit"),
  coherent("simulation.time-unit", "time", "TU", "simulation time unit"),
  coherent("simulation.velocity-unit", "velocity", "LU/TU", "simulation velocity unit"),
  coherent("simulation.acceleration-unit", "acceleration", "LU/TU^2", "simulation acceleration unit", ["LU/TU²"]),
  coherent("simulation.force-unit", "force", "MU*LU/TU^2", "simulation force unit", ["MU·LU/TU²"]),
  coherent("simulation.energy-unit", "energy", "MU*LU^2/TU^2", "simulation energy unit", ["MU·LU²/TU²"]),
  coherent("simulation.momentum-unit", "momentum", "MU*LU/TU", "simulation momentum unit", ["MU·LU/TU"]),
  coherent("simulation.angular-momentum-unit", "angular-momentum", "MU*LU^2/TU", "simulation angular momentum unit", ["MU·LU²/TU"]),
  coherent("simulation.gravitational-parameter-unit", "gravitational-parameter", "LU^3/TU^2", "simulation gravitational parameter unit", ["LU³/TU²"]),
  coherent("simulation.gravitational-strength-unit", "gravitational-strength", "LU^3/(MU*TU^2)", "simulation gravitational strength unit", ["LU³/(MU·TU²)"]),
  coherent("simulation.mass-flow-unit", "mass-flow", "MU/TU", "simulation mass flow unit"),
  coherent("simulation.density-unit", "density", "MU/LU^3", "simulation density unit", ["MU/LU³"]),
  coherent("simulation.specific-impulse-unit", "specific-impulse", "TU", "simulation specific impulse unit")
];

export const UNIT_DEFINITIONS: readonly UnitDefinition[] = Object.freeze(definitions);

const BUILT_IN_BY_ID = new Map(UNIT_DEFINITIONS.map((definition) => [definition.id, definition]));

export function getUnitDefinition(
  id: UnitId,
  customDefinitions: readonly UnitDefinition[] = []
): UnitDefinition | null {
  return customDefinitions.find((definition) => definition.id === id) ?? BUILT_IN_BY_ID.get(id) ?? null;
}

export function unitSupportsDimension(unit: UnitDefinition, dimension: DimensionId): boolean {
  return unit.dimension === dimension;
}

export function validateUnitDefinition(value: unknown): UnitDefinitionValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "dimension", "symbol", "name", "aliases", "conversion"])) {
    return { ok: false, error: "Unit definition contains missing or unknown fields." };
  }
  if (value.schemaVersion !== UNIT_DEFINITION_SCHEMA_VERSION) {
    return { ok: false, error: `Unit definition schemaVersion must be ${UNIT_DEFINITION_SCHEMA_VERSION}.` };
  }
  if (!isIdentifier(value.id) || !isText(value.symbol, MAX_UNIT_TEXT_LENGTH) || !isText(value.name, MAX_UNIT_TEXT_LENGTH)) {
    return { ok: false, error: "Unit id, symbol, and name must be bounded nonempty text." };
  }
  if (!isDimensionId(value.dimension)) return { ok: false, error: "Unit dimension is unsupported." };
  if (!Array.isArray(value.aliases) || value.aliases.length > MAX_UNIT_ALIASES ||
    value.aliases.some((alias) => !isText(alias, MAX_UNIT_TEXT_LENGTH)) || new Set(value.aliases).size !== value.aliases.length) {
    return { ok: false, error: `Unit aliases must be unique bounded text with at most ${MAX_UNIT_ALIASES} entries.` };
  }
  const conversion = validateConversion(value.conversion);
  if (!conversion.ok) return conversion;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_DEFINITION_SCHEMA_VERSION,
      id: value.id,
      dimension: value.dimension,
      symbol: value.symbol,
      name: value.name,
      aliases: [...value.aliases],
      conversion: conversion.value
    }
  };
}

export function validateCustomUnitDefinitions(value: unknown):
  | { readonly ok: true; readonly value: readonly UnitDefinition[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > MAX_CUSTOM_UNIT_DEFINITIONS) {
    return { ok: false, error: `Custom units must be an array with at most ${MAX_CUSTOM_UNIT_DEFINITIONS} entries.` };
  }
  const parsed: UnitDefinition[] = [];
  for (const candidate of value) {
    const result = validateUnitDefinition(candidate);
    if (!result.ok) return result;
    if (result.value.conversion.kind !== "fixed-si-scale") {
      return { ok: false, error: "Custom unit definitions must use a fixed SI scale." };
    }
    parsed.push(result.value);
  }
  const ids = parsed.map((unit) => unit.id);
  if (new Set(ids).size !== ids.length || ids.some((id) => BUILT_IN_BY_ID.has(id))) {
    return { ok: false, error: "Custom unit ids must be unique and cannot replace built-in units." };
  }
  const aliases = parsed.flatMap((unit) => [unit.symbol, ...unit.aliases].map((alias) => `${unit.dimension}:${alias}`));
  if (new Set(aliases).size !== aliases.length) {
    return { ok: false, error: "Custom unit symbols and aliases must be unique within a dimension." };
  }
  const builtInAliases = new Set(UNIT_DEFINITIONS.flatMap((unit) =>
    [unit.symbol, ...unit.aliases].map((alias) => `${unit.dimension}:${alias}`)
  ));
  const collision = aliases.find((alias) => builtInAliases.has(alias));
  if (collision) {
    return { ok: false, error: `Custom unit alias '${collision.split(":").slice(1).join(":")}' conflicts with a built-in unit.` };
  }
  return { ok: true, value: parsed };
}

function fixed(
  id: string,
  dimension: DimensionId,
  symbol: string,
  name: string,
  scaleToSi: number,
  aliases: readonly string[] = []
): UnitDefinition {
  return { schemaVersion: UNIT_DEFINITION_SCHEMA_VERSION, id, dimension, symbol, name, aliases, conversion: { kind: "fixed-si-scale", scaleToSi } };
}

function coherent(
  id: string,
  dimension: DimensionId,
  symbol: string,
  name: string,
  aliases: readonly string[] = []
): UnitDefinition {
  return { schemaVersion: UNIT_DEFINITION_SCHEMA_VERSION, id, dimension, symbol, name, aliases, conversion: { kind: "simulation-coherent" } };
}

function validateConversion(value: unknown):
  | { readonly ok: true; readonly value: UnitConversionDefinition }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || typeof value.kind !== "string") return { ok: false, error: "Unit conversion is invalid." };
  if (value.kind === "simulation-coherent" && hasExactKeys(value, ["kind"])) {
    return { ok: true, value: { kind: "simulation-coherent" } };
  }
  if (value.kind === "fixed-si-scale" && hasExactKeys(value, ["kind", "scaleToSi"]) &&
    typeof value.scaleToSi === "number" && Number.isFinite(value.scaleToSi) && value.scaleToSi > 0) {
    return { ok: true, value: { kind: "fixed-si-scale", scaleToSi: value.scaleToSi } };
  }
  return { ok: false, error: "Unit conversion must be a positive finite SI scale or simulation-coherent." };
}

function isDimensionId(value: unknown): value is DimensionId {
  return typeof value === "string" && [
    "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy",
    "momentum", "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density",
    "specific-impulse"
  ].includes(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_UNIT_ID_LENGTH && /^[a-z0-9][a-z0-9._:-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
