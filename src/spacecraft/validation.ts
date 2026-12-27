import type { SimulationBody } from "../simulation/core";
import {
  SI_UNIT_CONTEXT,
  toSimulationScalar,
  unitContextHash,
  unitQualifiedScalar,
  type UnitContext,
} from "../units";
import { validateEngineDefinition, type EngineDefinition } from "./engine";
import { validateSpacecraftDefinition, type SpacecraftDefinition } from "./spacecraft";

export const SPACECRAFT_MASS_RELATIVE_TOLERANCE = 1e-12;

export interface ResolvedSpacecraftPropulsion {
  readonly spacecraftId: string;
  readonly bodyId: string;
  readonly dryAndPayloadMass: number;
  /** Engine thrust already converted into the active simulation force unit. */
  readonly maximumThrust: number;
  /** Specific impulse converted into the active simulation time unit. */
  readonly specificImpulseSimulationTime: number;
  /** Exact g0 converted into active simulation acceleration units. */
  readonly standardGravity: number;
  readonly minimumThrottle: number;
  readonly maximumContinuousBurnDuration: number;
  readonly unitContextHash: string;
}

export type SpacecraftResolutionResult =
  | { readonly ok: true; readonly value: ResolvedSpacecraftPropulsion; readonly wetMass: number; readonly propellantMass: number }
  | { readonly ok: false; readonly error: string };

export function resolveSpacecraftPropulsion(
  spacecraftValue: unknown,
  engineValue: unknown,
  unitContext: UnitContext,
  body?: SimulationBody,
): SpacecraftResolutionResult {
  const contextHash = unitContextHash(unitContext);
  const spacecraft = validateSpacecraftDefinition(spacecraftValue, unitContext, contextHash);
  if (!spacecraft.ok) return spacecraft;
  const engine = validateEngineDefinition(engineValue, unitContext);
  if (!engine.ok) return engine;
  if (spacecraft.value.engineId !== engine.value.id) {
    return failure("Spacecraft engineId does not reference the supplied engine definition.");
  }
  const dry = simulation(spacecraft.value.dryMass, unitContext);
  const payload = simulation(spacecraft.value.payloadMass, unitContext);
  const propellant = simulation(spacecraft.value.propellantMass, unitContext);
  const wet = simulation(spacecraft.value.wetMass, unitContext);
  const reserve = simulation(spacecraft.value.minimumReservePropellant, unitContext);
  const thrust = simulation(engine.value.maximumThrust, unitContext);
  const specificImpulse = simulation(engine.value.specificImpulse, unitContext);
  const maximumDuration = toSimulationScalar(engine.value.maximumContinuousBurnDuration, unitContext);
  const standardGravity = toSimulationScalar(
    unitQualifiedScalar(9.80665, "acceleration", "si.meter-per-second-squared"),
    unitContext,
  );
  const quantities = [dry, payload, propellant, wet, reserve, thrust, specificImpulse, standardGravity, maximumDuration];
  const failed = quantities.find((result) => !result.ok);
  if (failed && !failed.ok) return failure(failed.error);
  const values = quantities.map((result) => result.ok ? result.value : Number.NaN);
  const [dryMass, payloadMass, propellantMass, wetMass, reserveMass, maximumThrust, impulse, g0, maximumContinuousBurnDuration] = values;
  if (!approximatelyEqual(wetMass, dryMass + payloadMass + propellantMass)) {
    return failure("Spacecraft wetMass must equal dryMass + payloadMass + propellantMass in simulation units.");
  }
  if (reserveMass > propellantMass) {
    return failure("Spacecraft minimum reserve cannot exceed available propellant.");
  }
  if (body) {
    if (body.id !== spacecraft.value.bodyId) return failure("Spacecraft is bound to a different simulation body.");
    if (!approximatelyEqual(body.mass, wetMass)) {
      return failure("Bound body mass must equal spacecraft wet mass at the validation boundary.");
    }
  }
  return {
    ok: true,
    value: {
      spacecraftId: spacecraft.value.id,
      bodyId: spacecraft.value.bodyId,
      dryAndPayloadMass: dryMass + payloadMass + reserveMass,
      maximumThrust,
      specificImpulseSimulationTime: impulse,
      standardGravity: g0,
      minimumThrottle: engine.value.minimumThrottle,
      maximumContinuousBurnDuration,
      unitContextHash: contextHash,
    },
    wetMass,
    propellantMass,
  };
}

/** A convenience fixture/reference, not a default for normalized documents. */
export function siPropulsionReference() {
  return {
    context: SI_UNIT_CONTEXT,
    standardGravity: unitQualifiedScalar(9.80665, "acceleration", "si.meter-per-second-squared"),
  } as const;
}

function simulation(
  value: SpacecraftDefinition["dryMass"] | EngineDefinition["maximumThrust"] | EngineDefinition["specificImpulse"],
  context: UnitContext,
) {
  return toSimulationScalar(value, context);
}

function approximatelyEqual(left: number, right: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  // Simulation mass units may be normalized to any positive scale. An absolute
  // floor of one simulation unit would therefore admit contradictory tiny masses.
  const scale = Math.max(Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= SPACECRAFT_MASS_RELATIVE_TOLERANCE * scale;
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
