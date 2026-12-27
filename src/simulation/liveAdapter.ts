import type { Body, UniverseParams } from "../physics/types";
import type { CollisionPolicy } from "./collisions/policies";
import {
  ANALYSIS_RUNTIME,
  createSimulationSnapshot,
  DEFAULT_SIMULATION_DEFINITION,
  INTERACTIVE_RUNTIME,
  PRECISION_RUNTIME,
  type SimulationBody,
  type SimulationDefinition,
  type SimulationEvent,
  type SimulationRuntimeDefinition,
  type SimulationSnapshot
} from "./core";
import {
  RK4_DEFINITION,
  VELOCITY_VERLET_DEFINITION
} from "./integrators";

/**
 * Adapts the legacy, UI-facing body shape to the deterministic engine without
 * allowing React state or color metadata into the pure simulation core.
 */
export function createLiveSimulationDefinition(
  bodies: readonly Body[],
  params: UniverseParams,
  id = "live-orbital-laboratory"
): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id,
    bodies: bodies.map(toSimulationBody),
    forceModel: {
      gravity: {
        kind: "gravity",
        strength: params.G,
        exponent: params.gravityExponent,
        softening: params.softening
      },
      ...(params.airDensity && params.airDensity > 0
        ? {
            drag: {
              kind: "drag" as const,
              coefficient: params.airDensity,
              model: "quadratic" as const
            }
          }
        : {})
    },
    collisionPolicy: collisionPolicyFromParams(params),
    integrator:
      params.integrator === "rk4" ? RK4_DEFINITION : VELOCITY_VERLET_DEFINITION,
    runtime: runtimeFromParams(params)
  };
}

export interface LiveSimulationSnapshotSeed {
  /** Visible elapsed simulation time in the live store. */
  readonly simulationTime: number;
  /** Outer logical-step count in the live store, not a core microstep count. */
  readonly logicalStepCount: number;
  readonly selectedBodyId: string | null;
  /** Existing core microstep preserved across an in-memory intervention rebase. */
  readonly coreStep?: number;
  /** Prevents a reload seed from reusing IDs of retained pure-core events. */
  readonly minimumCoreStep?: number;
}

/**
 * Reconstructs pure-core state from the live store without losing its visible
 * timeline. The core counts integration substeps, while the UI deliberately
 * continues to count completed outer logical steps.
 */
export function createSeededLiveSimulationSnapshot(
  definition: SimulationDefinition,
  seed: LiveSimulationSnapshotSeed
): SimulationSnapshot {
  const coreStep =
    seed.coreStep ??
    toCoreMicrostep(seed.logicalStepCount, definition.runtime.substeps);
  const minimumCoreStep = seed.minimumCoreStep ?? 0;
  assertCoreMicrostep(coreStep, "Live core step");
  assertCoreMicrostep(minimumCoreStep, "Minimum retained core step");
  return createSimulationSnapshot(
    definition,
    seed.selectedBodyId ? [seed.selectedBodyId] : [],
    {
      time: seed.simulationTime,
      step: Math.max(coreStep, minimumCoreStep)
    }
  );
}

export function highestRetainedCoreEventStep(
  events: readonly Pick<SimulationEvent, "id">[]
): number {
  let highestStep = 0;
  for (const event of events) {
    const match = /^event:v2:(\d+):/.exec(event.id);
    if (!match) continue;
    const step = Number(match[1]);
    if (Number.isSafeInteger(step) && step >= 0) highestStep = Math.max(highestStep, step);
  }
  return highestStep;
}

export function toCoreMicrostep(logicalStepCount: number, activeSubsteps: number): number {
  if (!Number.isSafeInteger(logicalStepCount) || logicalStepCount < 0) {
    throw new RangeError("Live logical step count must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(activeSubsteps) || activeSubsteps < 1) {
    throw new RangeError("Live substep count must be a positive safe integer.");
  }

  const microstep = logicalStepCount * activeSubsteps;
  if (!Number.isSafeInteger(microstep) || microstep < 0) {
    throw new RangeError("Mapped core microstep must be a non-negative safe integer.");
  }
  return microstep;
}

function assertCoreMicrostep(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer.`);
  }
}

export function toSimulationBody(body: Body): SimulationBody {
  return {
    id: body.id,
    mass: body.mass,
    radius: body.radius,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.fixed === undefined ? {} : { fixed: body.fixed }),
    ...(body.absorber === undefined ? {} : { absorber: body.absorber }),
    ...(body.density === undefined ? {} : { density: body.density }),
    ...(body.restitution === undefined ? {} : { restitution: body.restitution }),
    ...(body.dragCoefficient === undefined
      ? {}
      : { dragCoefficient: body.dragCoefficient }),
    ...(body.thrust === undefined ? {} : { thrust: { ...body.thrust } })
  };
}

/** Reattaches display metadata after an immutable core step or collision merge. */
export function toLiveBodies(
  bodies: readonly SimulationBody[],
  sourceBodies: readonly Body[]
): Body[] {
  const sourceById = new Map(sourceBodies.map((body) => [body.id, body]));
  return bodies.map((body) => {
    const source = sourceById.get(body.id);
    return {
      id: body.id,
      color: source?.color ?? "#d8ecff",
      mass: body.mass,
      radius: body.radius,
      position: { ...body.position },
      velocity: { ...body.velocity },
      ...(body.fixed === undefined ? {} : { fixed: body.fixed }),
      ...(body.absorber === undefined ? {} : { absorber: body.absorber }),
      ...(body.density === undefined ? {} : { density: body.density }),
      ...(body.restitution === undefined ? {} : { restitution: body.restitution }),
      ...(body.dragCoefficient === undefined
        ? {}
        : { dragCoefficient: body.dragCoefficient }),
      ...(body.thrust === undefined ? {} : { thrust: { ...body.thrust } })
    };
  });
}

export function collisionPolicyFromParams(params: UniverseParams): CollisionPolicy {
  switch (params.collisionPolicy ?? "elastic") {
    case "pass-through":
      return { type: "pass-through" };
    case "merge":
      return { type: "merge", survivor: "lowest-id" };
    case "inelastic":
      return { type: "inelastic" };
    case "absorb":
      return { type: "absorb" };
    case "elastic":
    default:
      return {
        type: "elastic",
        restitution: clamp(params.restitution ?? 0.8, 0, 1)
      };
  }
}

function runtimeFromParams(params: UniverseParams): SimulationRuntimeDefinition {
  const selected =
    params.accuracyMode === "precision"
      ? PRECISION_RUNTIME
      : params.accuracyMode === "analysis"
        ? ANALYSIS_RUNTIME
        : params.accuracyMode === "large-system"
          ? {
              ...INTERACTIVE_RUNTIME,
              accuracyMode: "large-system" as const,
              maxStepsPerFrame: 16
            }
          : INTERACTIVE_RUNTIME;
  const defaultSubsteps = selected.accuracyMode === "precision" ? 2 : 1;
  return {
    ...selected,
    timestep: params.dt,
    substeps: clampInteger(params.substeps ?? defaultSubsteps, 1, 16)
  };
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function clampInteger(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}
