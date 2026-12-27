import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  SIMULATION_SCHEMA_VERSION,
  createSimulationSnapshot,
  migrateSimulationDefinition,
  migrateSimulationSnapshot,
  validateSimulationDefinition,
  validateSimulationSnapshot,
  type SimulationDefinition,
} from ".";

function definition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "migration-fixture",
    bodies: [{
      id: "body",
      mass: 1,
      radius: 0.1,
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
    }],
  };
}

describe("pure-core persisted schema migrations", () => {
  it("migrates the exact v1 definition and snapshot without mutating the source", () => {
    const currentDefinition = definition();
    const currentSnapshot = createSimulationSnapshot(currentDefinition);
    const legacyDefinition = { ...structuredClone(currentDefinition), schemaVersion: 1 };
    const legacySnapshot = structuredClone(currentSnapshot) as unknown as Record<string, unknown>;
    legacySnapshot.schemaVersion = 1;
    delete legacySnapshot.activeFiniteBurns;

    const migratedDefinition = migrateSimulationDefinition(legacyDefinition);
    const migratedSnapshot = migrateSimulationSnapshot(legacySnapshot);
    expect(validateSimulationDefinition(migratedDefinition)).toEqual([]);
    expect(validateSimulationSnapshot(migratedSnapshot, migratedDefinition)).toEqual([]);
    expect(migratedDefinition).toMatchObject({ schemaVersion: SIMULATION_SCHEMA_VERSION });
    expect(migratedSnapshot).toMatchObject({
      schemaVersion: SIMULATION_SCHEMA_VERSION,
      activeFiniteBurns: [],
    });
    expect(legacySnapshot).not.toHaveProperty("activeFiniteBurns");
  });

  it("does not launder unknown keys or unsupported versions", () => {
    const current = definition();
    const legacyWithUnknown = { ...current, schemaVersion: 1, secret: true };
    const future = { ...current, schemaVersion: 99 };
    expect(migrateSimulationDefinition(legacyWithUnknown)).toBe(legacyWithUnknown);
    expect(migrateSimulationDefinition(future)).toBe(future);
    expect(validateSimulationDefinition(migrateSimulationDefinition(legacyWithUnknown))).not.toEqual([]);
    expect(validateSimulationDefinition(migrateSimulationDefinition(future))).not.toEqual([]);
  });
});
