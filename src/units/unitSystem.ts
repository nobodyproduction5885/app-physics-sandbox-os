import type { DimensionId } from "./dimensions";
import {
  MAX_UNIT_ID_LENGTH,
  UNIT_DEFINITIONS,
  validateCustomUnitDefinitions,
  type UnitDefinition,
  type UnitId
} from "./unitDefinition";

export const UNIT_SYSTEM_SCHEMA_VERSION = 1 as const;
export const UNIT_DISPLAY_PROFILE_SCHEMA_VERSION = 1 as const;
export const UNIT_CONTEXT_SCHEMA_VERSION = 1 as const;
export const UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION = 1 as const;
export const MAX_UNIT_CONTEXT_BYTES = 65_536;
export const MAX_UNIT_LIMITATIONS = 16;
export const MAX_UNIT_PROVENANCE_TEXT = 1_024;

export type UnitSystemKind = "normalized" | "si" | "custom";
export type UnitDisplayKind = "normalized" | "si" | "astronomical-display" | "custom";

export type UnitCalibration =
  | { readonly kind: "unscaled-normalized" }
  | {
      readonly kind: "si-scaled";
      readonly lengthMetersPerUnit: number;
      readonly massKilogramsPerUnit: number;
      readonly timeSecondsPerUnit: number;
    };

export interface UnitSystemProvenance {
  readonly schemaVersion: typeof UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION;
  readonly kind: "built-in" | "legacy-migration" | "custom";
  readonly source: string;
  readonly sourceVersion: string;
  readonly citation: string | null;
  readonly limitations: readonly string[];
}

export interface UnitSystemDefinition {
  readonly schemaVersion: typeof UNIT_SYSTEM_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly kind: UnitSystemKind;
  readonly calibration: UnitCalibration;
  readonly provenance: UnitSystemProvenance;
}

export type UnitDisplayUnits = Readonly<Record<DimensionId, UnitId>>;

export interface UnitDisplayProfile {
  readonly schemaVersion: typeof UNIT_DISPLAY_PROFILE_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly kind: UnitDisplayKind;
  readonly units: UnitDisplayUnits;
  readonly significantDigits: number;
  readonly notation: "auto" | "decimal" | "scientific";
}

export interface UnitContext {
  readonly schemaVersion: typeof UNIT_CONTEXT_SCHEMA_VERSION;
  readonly id: string;
  readonly system: UnitSystemDefinition;
  readonly display: UnitDisplayProfile;
  readonly customUnits: readonly UnitDefinition[];
}

export type UnitContextValidationResult =
  | { readonly ok: true; readonly value: UnitContext }
  | { readonly ok: false; readonly error: string };

const SIMULATION_DISPLAY_UNITS: UnitDisplayUnits = Object.freeze({
  dimensionless: "unit.dimensionless.one",
  angle: "angle.degree",
  length: "simulation.length-unit",
  mass: "simulation.mass-unit",
  time: "simulation.time-unit",
  velocity: "simulation.velocity-unit",
  acceleration: "simulation.acceleration-unit",
  force: "simulation.force-unit",
  energy: "simulation.energy-unit",
  momentum: "simulation.momentum-unit",
  "angular-momentum": "simulation.angular-momentum-unit",
  "gravitational-parameter": "simulation.gravitational-parameter-unit",
  "gravitational-strength": "simulation.gravitational-strength-unit",
  "mass-flow": "simulation.mass-flow-unit",
  density: "simulation.density-unit",
  "specific-impulse": "simulation.specific-impulse-unit"
});

const SI_DISPLAY_UNITS: UnitDisplayUnits = Object.freeze({
  dimensionless: "unit.dimensionless.one",
  angle: "angle.degree",
  length: "si.meter",
  mass: "si.kilogram",
  time: "si.second",
  velocity: "si.meter-per-second",
  acceleration: "si.meter-per-second-squared",
  force: "si.newton",
  energy: "si.joule",
  momentum: "si.kilogram-meter-per-second",
  "angular-momentum": "si.kilogram-meter-squared-per-second",
  "gravitational-parameter": "si.cubic-meter-per-second-squared",
  "gravitational-strength": "si.cubic-meter-per-kilogram-second-squared",
  "mass-flow": "si.kilogram-per-second",
  density: "si.kilogram-per-cubic-meter",
  "specific-impulse": "si.second-specific-impulse"
});

const ASTRONOMICAL_DISPLAY_UNITS: UnitDisplayUnits = Object.freeze({
  ...SI_DISPLAY_UNITS,
  length: "iau.astronomical-unit",
  time: "time.day",
  velocity: "si.kilometer-per-second"
});

const LEGACY_PROVENANCE: UnitSystemProvenance = Object.freeze({
  schemaVersion: UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
  kind: "legacy-migration",
  source: "Physics Sandbox OS pre-3.0 scalar documents",
  sourceVersion: "orbital-laboratory-2.0",
  citation: null,
  limitations: Object.freeze([
    "LU, MU, and TU were not calibrated to SI values.",
    "Physical conversion is unavailable until the user supplies an explicit calibration."
  ])
});

export const LEGACY_NORMALIZED_UNIT_SYSTEM: UnitSystemDefinition = Object.freeze({
  schemaVersion: UNIT_SYSTEM_SCHEMA_VERSION,
  id: "orbital-lab.normalized-v1",
  label: "Orbital Laboratory normalized units",
  kind: "normalized",
  calibration: Object.freeze({ kind: "unscaled-normalized" }),
  provenance: LEGACY_PROVENANCE
});

export const SI_UNIT_SYSTEM: UnitSystemDefinition = Object.freeze({
  schemaVersion: UNIT_SYSTEM_SCHEMA_VERSION,
  id: "si.mks-v1",
  label: "SI meter-kilogram-second",
  kind: "si",
  calibration: Object.freeze({
    kind: "si-scaled",
    lengthMetersPerUnit: 1,
    massKilogramsPerUnit: 1,
    timeSecondsPerUnit: 1
  }),
  provenance: Object.freeze({
    schemaVersion: UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
    kind: "built-in",
    source: "International System of Units (SI)",
    sourceVersion: "SI Brochure 9th edition",
    citation: "https://www.bipm.org/en/publications/si-brochure",
    limitations: Object.freeze([])
  })
});

export const NORMALIZED_DISPLAY_PROFILE: UnitDisplayProfile = Object.freeze({
  schemaVersion: UNIT_DISPLAY_PROFILE_SCHEMA_VERSION,
  id: "display.normalized-v1",
  label: "Normalized LU/MU/TU",
  kind: "normalized",
  units: SIMULATION_DISPLAY_UNITS,
  significantDigits: 8,
  notation: "auto"
});

export const SI_DISPLAY_PROFILE: UnitDisplayProfile = Object.freeze({
  schemaVersion: UNIT_DISPLAY_PROFILE_SCHEMA_VERSION,
  id: "display.si-v1",
  label: "SI display",
  kind: "si",
  units: SI_DISPLAY_UNITS,
  significantDigits: 8,
  notation: "auto"
});

export const ASTRONOMICAL_DISPLAY_PROFILE: UnitDisplayProfile = Object.freeze({
  schemaVersion: UNIT_DISPLAY_PROFILE_SCHEMA_VERSION,
  id: "display.astronomical-v1",
  label: "Astronomical display",
  kind: "astronomical-display",
  units: ASTRONOMICAL_DISPLAY_UNITS,
  significantDigits: 8,
  notation: "auto"
});

export const LEGACY_NORMALIZED_UNIT_CONTEXT: UnitContext = Object.freeze({
  schemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
  id: "orbital-lab.normalized-context-v1",
  system: LEGACY_NORMALIZED_UNIT_SYSTEM,
  display: NORMALIZED_DISPLAY_PROFILE,
  customUnits: Object.freeze([])
});

export const SI_UNIT_CONTEXT: UnitContext = Object.freeze({
  schemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
  id: "si.mks-context-v1",
  system: SI_UNIT_SYSTEM,
  display: SI_DISPLAY_PROFILE,
  customUnits: Object.freeze([])
});

export function createCustomUnitSystem(input: Omit<UnitSystemDefinition, "schemaVersion" | "kind">): UnitSystemDefinition {
  const candidate: UnitSystemDefinition = { ...input, schemaVersion: UNIT_SYSTEM_SCHEMA_VERSION, kind: "custom" };
  const result = validateUnitSystemDefinition(candidate);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** Strict validation also reconstructs every nested object and array. */
export function cloneUnitContext(context: UnitContext): UnitContext {
  const result = validateUnitContext(context);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function validateUnitContext(value: unknown): UnitContextValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "system", "display", "customUnits"])) {
    return { ok: false, error: "Unit context contains missing or unknown fields." };
  }
  if (value.schemaVersion !== UNIT_CONTEXT_SCHEMA_VERSION || !isIdentifier(value.id)) {
    return { ok: false, error: `Unit context schemaVersion must be ${UNIT_CONTEXT_SCHEMA_VERSION} and id must be valid.` };
  }
  const system = validateUnitSystemDefinition(value.system);
  if (!system.ok) return system;
  const customUnits = validateCustomUnitDefinitions(value.customUnits);
  if (!customUnits.ok) return customUnits;
  const display = validateUnitDisplayProfile(value.display, customUnits.value);
  if (!display.ok) return display;
  const normalized: UnitContext = {
    schemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
    id: value.id,
    system: system.value,
    display: display.value,
    customUnits: customUnits.value
  };
  if (byteLength(JSON.stringify(normalized)) > MAX_UNIT_CONTEXT_BYTES) {
    return { ok: false, error: `Unit context exceeds ${MAX_UNIT_CONTEXT_BYTES} bytes.` };
  }
  return { ok: true, value: normalized };
}

export function validateUnitSystemDefinition(value: unknown):
  | { readonly ok: true; readonly value: UnitSystemDefinition }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "label", "kind", "calibration", "provenance"])) {
    return { ok: false, error: "Unit system contains missing or unknown fields." };
  }
  if (value.schemaVersion !== UNIT_SYSTEM_SCHEMA_VERSION || !isIdentifier(value.id) || !isText(value.label, 160) ||
    !["normalized", "si", "custom"].includes(String(value.kind))) {
    return { ok: false, error: "Unit system schemaVersion, id, label, or kind is invalid." };
  }
  const calibration = validateCalibration(value.calibration);
  if (!calibration.ok) return calibration;
  if (value.kind === "si" && (calibration.value.kind !== "si-scaled" ||
    calibration.value.lengthMetersPerUnit !== 1 || calibration.value.massKilogramsPerUnit !== 1 ||
    calibration.value.timeSecondsPerUnit !== 1)) {
    return { ok: false, error: "The SI unit system must use exact 1 m, 1 kg, and 1 s base scales." };
  }
  if (value.kind !== "normalized" && calibration.value.kind === "unscaled-normalized") {
    return { ok: false, error: "Only a normalized unit system may be explicitly unscaled." };
  }
  const provenance = validateProvenance(value.provenance);
  if (!provenance.ok) return provenance;
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_SYSTEM_SCHEMA_VERSION,
      id: value.id,
      label: value.label,
      kind: value.kind as UnitSystemKind,
      calibration: calibration.value,
      provenance: provenance.value
    }
  };
}

export function validateUnitDisplayProfile(value: unknown, customUnits: readonly UnitDefinition[] = []):
  | { readonly ok: true; readonly value: UnitDisplayProfile }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "label", "kind", "units", "significantDigits", "notation"])) {
    return { ok: false, error: "Unit display profile contains missing or unknown fields." };
  }
  if (value.schemaVersion !== UNIT_DISPLAY_PROFILE_SCHEMA_VERSION || !isIdentifier(value.id) || !isText(value.label, 160) ||
    !["normalized", "si", "astronomical-display", "custom"].includes(String(value.kind)) ||
    !Number.isSafeInteger(value.significantDigits) || (value.significantDigits as number) < 1 || (value.significantDigits as number) > 15 ||
    !["auto", "decimal", "scientific"].includes(String(value.notation))) {
    return { ok: false, error: "Unit display profile metadata is invalid." };
  }
  if (!isRecord(value.units) || !hasExactKeys(value.units, DIMENSION_IDS)) {
    return { ok: false, error: "Unit display profile must define exactly one unit for every supported dimension." };
  }
  const available = new Map([...customUnits].map((unit) => [unit.id, unit]));
  for (const [dimension, unitId] of Object.entries(value.units)) {
    if (typeof unitId !== "string") return { ok: false, error: `Display unit for ${dimension} must be a unit id.` };
    const unit = available.get(unitId) ?? getBuiltIn(unitId);
    if (!unit || unit.dimension !== dimension) {
      return { ok: false, error: `Display unit '${unitId}' is incompatible with ${dimension}.` };
    }
  }
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_DISPLAY_PROFILE_SCHEMA_VERSION,
      id: value.id,
      label: value.label,
      kind: value.kind as UnitDisplayKind,
      units: { ...value.units } as UnitDisplayUnits,
      significantDigits: value.significantDigits as number,
      notation: value.notation as UnitDisplayProfile["notation"]
    }
  };
}

const DIMENSION_IDS: readonly DimensionId[] = [
  "dimensionless", "angle", "length", "mass", "time", "velocity", "acceleration", "force", "energy", "momentum",
  "angular-momentum", "gravitational-parameter", "gravitational-strength", "mass-flow", "density", "specific-impulse"
];

function getBuiltIn(id: string): UnitDefinition | null {
  return BUILT_IN_LOOKUP.get(id) ?? null;
}

const BUILT_IN_LOOKUP = new Map(UNIT_DEFINITIONS.map((unit) => [unit.id, unit]));

function validateCalibration(value: unknown):
  | { readonly ok: true; readonly value: UnitCalibration }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || typeof value.kind !== "string") return { ok: false, error: "Unit calibration is invalid." };
  if (value.kind === "unscaled-normalized" && hasExactKeys(value, ["kind"])) {
    return { ok: true, value: { kind: "unscaled-normalized" } };
  }
  if (value.kind === "si-scaled" && hasExactKeys(value, ["kind", "lengthMetersPerUnit", "massKilogramsPerUnit", "timeSecondsPerUnit"]) &&
    positiveFinite(value.lengthMetersPerUnit) && positiveFinite(value.massKilogramsPerUnit) && positiveFinite(value.timeSecondsPerUnit)) {
    return {
      ok: true,
      value: {
        kind: "si-scaled",
        lengthMetersPerUnit: value.lengthMetersPerUnit,
        massKilogramsPerUnit: value.massKilogramsPerUnit,
        timeSecondsPerUnit: value.timeSecondsPerUnit
      }
    };
  }
  return { ok: false, error: "Unit calibration must be explicitly unscaled or contain positive finite SI base scales." };
}

function validateProvenance(value: unknown):
  | { readonly ok: true; readonly value: UnitSystemProvenance }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "kind", "source", "sourceVersion", "citation", "limitations"]) ||
    value.schemaVersion !== UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION ||
    !["built-in", "legacy-migration", "custom"].includes(String(value.kind)) || !isText(value.source, MAX_UNIT_PROVENANCE_TEXT) ||
    !isText(value.sourceVersion, 160) || (value.citation !== null && !isText(value.citation, MAX_UNIT_PROVENANCE_TEXT)) ||
    !Array.isArray(value.limitations) || value.limitations.length > MAX_UNIT_LIMITATIONS ||
    value.limitations.some((item) => !isText(item, MAX_UNIT_PROVENANCE_TEXT))) {
    return { ok: false, error: "Unit-system provenance is invalid or exceeds its bounds." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
      kind: value.kind as UnitSystemProvenance["kind"],
      source: value.source,
      sourceVersion: value.sourceVersion,
      citation: value.citation as string | null,
      limitations: [...value.limitations] as string[]
    }
  };
}

function positiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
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

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
