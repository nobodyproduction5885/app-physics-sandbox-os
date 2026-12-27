import { SIMULATION_SCHEMA_VERSION } from "./contracts";

const LEGACY_SIMULATION_SCHEMA_VERSION = 1;

const DEFINITION_KEYS = [
  "schemaVersion", "id", "bodies", "forceModel", "collisionPolicy",
  "integrator", "runtime", "events", "trails", "limits",
] as const;

const LEGACY_SNAPSHOT_KEYS = [
  "schemaVersion", "time", "step", "bodies", "selectedBodyIds", "metrics",
  "eventDetectorState", "trails",
] as const;

/**
 * Migrates the only accepted legacy pure-core definition. Unknown keys and
 * unknown versions are intentionally retained so strict validation rejects
 * them atomically rather than laundering malformed persisted data.
 */
export function migrateSimulationDefinition(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== LEGACY_SIMULATION_SCHEMA_VERSION ||
    !hasExactKeys(value, DEFINITION_KEYS)) return value;
  return { ...value, schemaVersion: SIMULATION_SCHEMA_VERSION };
}

/** Adds the empty active-burn ledger required by pure-core snapshot v2. */
export function migrateSimulationSnapshot(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== LEGACY_SIMULATION_SCHEMA_VERSION ||
    !hasExactKeys(value, LEGACY_SNAPSHOT_KEYS)) return value;
  return {
    ...value,
    schemaVersion: SIMULATION_SCHEMA_VERSION,
    activeFiniteBurns: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}
