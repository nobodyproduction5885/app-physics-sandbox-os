import type { DimensionId } from "./dimensions";
import { UNIT_DEFINITIONS, type UnitDefinition } from "./unitDefinition";
import { UNIT_QUALIFIED_VALUE_SCHEMA_VERSION, type UnitQualifiedScalar } from "./quantity";
import type { UnitContext } from "./unitSystem";

export const MAX_UNIT_INPUT_LENGTH = 160;

export type UnitParseResult<D extends DimensionId = DimensionId> =
  | { readonly ok: true; readonly value: UnitQualifiedScalar<D> }
  | { readonly ok: false; readonly error: string };

const NUMBER_WITH_SUFFIX = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s+(.+)$/u;

export function parseUnitQualifiedScalar<D extends DimensionId>(
  text: string,
  expectedDimension: D,
  context: UnitContext
): UnitParseResult<D> {
  if (text.length === 0 || text.length > MAX_UNIT_INPUT_LENGTH || text.trim() !== text) {
    return { ok: false, error: `Quantity text must be trimmed and at most ${MAX_UNIT_INPUT_LENGTH} characters.` };
  }
  if (text.includes(",")) {
    return { ok: false, error: "Persisted and scientific quantity input must use '.' as the decimal separator." };
  }
  const match = NUMBER_WITH_SUFFIX.exec(text);
  if (!match) return { ok: false, error: "Quantity requires a finite number followed by an explicit unit suffix." };
  const value = Number(match[1]);
  if (!Number.isFinite(value)) return { ok: false, error: "Quantity value must be finite." };
  const suffix = match[2];
  const matches = [...UNIT_DEFINITIONS, ...context.customUnits].filter((unit) =>
    unit.dimension === expectedDimension && (unit.id === suffix || unit.symbol === suffix || unit.aliases.includes(suffix))
  );
  if (matches.length === 0) return { ok: false, error: `Unit suffix '${suffix}' is unsupported for ${expectedDimension}.` };
  if (matches.length > 1) return { ok: false, error: `Unit suffix '${suffix}' is ambiguous for ${expectedDimension}.` };
  return {
    ok: true,
    value: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: Object.is(value, -0) ? 0 : value,
      dimension: expectedDimension,
      unitId: (matches[0] as UnitDefinition).id
    }
  };
}
