import type { UnitContext, UnitQualifiedScalar } from "../units";
import { validateUnitQualifiedScalar } from "../units";

export const SPACECRAFT_DEFINITION_SCHEMA_VERSION = 1 as const;
export const MAX_SPACECRAFT_DEFINITIONS = 64;

export interface SpacecraftDefinition {
  readonly schemaVersion: typeof SPACECRAFT_DEFINITION_SCHEMA_VERSION;
  readonly id: string;
  readonly bodyId: string;
  readonly label: string;
  readonly unitContextHash: string;
  readonly engineId: string;
  readonly dryMass: UnitQualifiedScalar<"mass">;
  readonly payloadMass: UnitQualifiedScalar<"mass">;
  readonly propellantMass: UnitQualifiedScalar<"mass">;
  readonly wetMass: UnitQualifiedScalar<"mass">;
  readonly minimumReservePropellant: UnitQualifiedScalar<"mass">;
}

export type SpacecraftValidationResult =
  | { readonly ok: true; readonly value: SpacecraftDefinition }
  | { readonly ok: false; readonly error: string };

export function validateSpacecraftDefinition(
  value: unknown,
  unitContext: UnitContext,
  expectedUnitContextHash?: string,
): SpacecraftValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "bodyId", "label", "unitContextHash", "engineId",
    "dryMass", "payloadMass", "propellantMass", "wetMass", "minimumReservePropellant",
  ])) {
    return failure("Spacecraft definition contains missing or unknown fields.");
  }
  if (value.schemaVersion !== SPACECRAFT_DEFINITION_SCHEMA_VERSION ||
    !identifier(value.id) || !identifier(value.bodyId) || !identifier(value.engineId) ||
    !hash(value.unitContextHash)) {
    return failure(`Spacecraft schemaVersion must be ${SPACECRAFT_DEFINITION_SCHEMA_VERSION} and identity fields must be valid.`);
  }
  if (expectedUnitContextHash !== undefined && value.unitContextHash !== expectedUnitContextHash) {
    return failure("Spacecraft unitContextHash does not match the enclosing mission unit context.");
  }
  if (typeof value.label !== "string" || value.label.trim().length === 0 || value.label.length > 160) {
    return failure("Spacecraft label must be bounded nonempty text.");
  }
  const masses = ["dryMass", "payloadMass", "propellantMass", "wetMass", "minimumReservePropellant"] as const;
  const parsed: Partial<Record<typeof masses[number], UnitQualifiedScalar<"mass">>> = {};
  for (const field of masses) {
    const result = validateUnitQualifiedScalar(value[field], unitContext.customUnits);
    if (!result.ok || result.value.dimension !== "mass" || result.value.value < 0) {
      return failure(`Spacecraft ${field} must be a finite non-negative mass.`);
    }
    parsed[field] = result.value as UnitQualifiedScalar<"mass">;
  }
  if (parsed.dryMass!.value <= 0 || parsed.wetMass!.value <= 0) {
    return failure("Spacecraft dryMass and wetMass must be positive.");
  }
  return {
    ok: true,
    value: {
      schemaVersion: SPACECRAFT_DEFINITION_SCHEMA_VERSION,
      id: value.id,
      bodyId: value.bodyId,
      label: value.label,
      unitContextHash: value.unitContextHash,
      engineId: value.engineId,
      dryMass: parsed.dryMass!,
      payloadMass: parsed.payloadMass!,
      propellantMass: parsed.propellantMass!,
      wetMass: parsed.wetMass!,
      minimumReservePropellant: parsed.minimumReservePropellant!,
    },
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
