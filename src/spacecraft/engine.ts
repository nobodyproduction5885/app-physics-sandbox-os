import {
  type UnitContext,
  type UnitQualifiedScalar,
  validateUnitQualifiedScalar,
} from "../units";

export const ENGINE_DEFINITION_SCHEMA_VERSION = 1 as const;
export const MAX_ENGINE_BURN_DURATION = 1_000_000_000;

export interface EngineDefinition {
  readonly schemaVersion: typeof ENGINE_DEFINITION_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly maximumThrust: UnitQualifiedScalar<"force">;
  readonly specificImpulse: UnitQualifiedScalar<"specific-impulse">;
  readonly minimumThrottle: number;
  readonly maximumContinuousBurnDuration: UnitQualifiedScalar<"time">;
}
export type EngineValidationResult =
  | { readonly ok: true; readonly value: EngineDefinition }
  | { readonly ok: false; readonly error: string };

export function validateEngineDefinition(
  value: unknown,
  unitContext: UnitContext,
): EngineValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "label", "maximumThrust", "specificImpulse",
    "minimumThrottle", "maximumContinuousBurnDuration",
  ])) {
    return failure("Engine definition contains missing or unknown fields.");
  }
  if (value.schemaVersion !== ENGINE_DEFINITION_SCHEMA_VERSION || !identifier(value.id)) {
    return failure(`Engine schemaVersion must be ${ENGINE_DEFINITION_SCHEMA_VERSION} and id must be valid.`);
  }
  if (typeof value.label !== "string" || value.label.trim().length === 0 || value.label.length > 160) {
    return failure("Engine label must be bounded nonempty text.");
  }
  const thrust = quantity(value.maximumThrust, "force", unitContext, true);
  if (!thrust.ok) return thrust;
  const impulse = quantity(value.specificImpulse, "specific-impulse", unitContext, true);
  if (!impulse.ok) return impulse;
  const duration = quantity(value.maximumContinuousBurnDuration, "time", unitContext, true);
  if (!duration.ok || duration.value.value > MAX_ENGINE_BURN_DURATION) {
    return failure(`Engine maximumContinuousBurnDuration must be positive and no greater than ${MAX_ENGINE_BURN_DURATION}.`);
  }
  if (!Number.isFinite(value.minimumThrottle) || (value.minimumThrottle as number) <= 0 || (value.minimumThrottle as number) > 1) {
    return failure("Engine minimumThrottle must be in the interval (0, 1].");
  }
  return {
    ok: true,
    value: {
      schemaVersion: ENGINE_DEFINITION_SCHEMA_VERSION,
      id: value.id,
      label: value.label,
      maximumThrust: thrust.value as UnitQualifiedScalar<"force">,
      specificImpulse: impulse.value as UnitQualifiedScalar<"specific-impulse">,
      minimumThrottle: value.minimumThrottle as number,
      maximumContinuousBurnDuration: duration.value as UnitQualifiedScalar<"time">,
    },
  };
}

function quantity(
  value: unknown,
  expectedDimension: "force" | "specific-impulse" | "time",
  context: UnitContext,
  positive: boolean,
) {
  const result = validateUnitQualifiedScalar(value, context.customUnits);
  if (!result.ok) return result;
  if (result.value.dimension !== expectedDimension || (positive && result.value.value <= 0)) {
    return failure(`Engine quantity must be positive ${expectedDimension}.`);
  }
  return result;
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

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
