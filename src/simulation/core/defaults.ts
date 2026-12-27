import {
  SIMULATION_SCHEMA_VERSION,
  type SimulationDefinition,
  type SimulationRuntimeDefinition,
} from "./contracts";
import { DEFAULT_GRAVITY } from "../forces/gravity";
import { DEFAULT_COLLISION_POLICY } from "../collisions/policies";
import { VELOCITY_VERLET_DEFINITION } from "../integrators/types";

export const INTERACTIVE_RUNTIME: SimulationRuntimeDefinition = Object.freeze({
  timestep: 0.01,
  substeps: 1,
  maxStepsPerFrame: 8,
  maxCatchUpSeconds: 0.25,
  accuracyMode: "interactive",
});

export const PRECISION_RUNTIME: SimulationRuntimeDefinition = Object.freeze({
  timestep: 0.0025,
  substeps: 2,
  maxStepsPerFrame: 16,
  maxCatchUpSeconds: 0.25,
  accuracyMode: "precision",
});

export const ANALYSIS_RUNTIME: SimulationRuntimeDefinition = Object.freeze({
  timestep: 0.005,
  substeps: 1,
  maxStepsPerFrame: 64,
  maxCatchUpSeconds: 1,
  accuracyMode: "analysis",
});

export const DEFAULT_SIMULATION_DEFINITION: Omit<SimulationDefinition, "id" | "bodies"> =
  Object.freeze({
    schemaVersion: SIMULATION_SCHEMA_VERSION,
    forceModel: { gravity: DEFAULT_GRAVITY },
    collisionPolicy: DEFAULT_COLLISION_POLICY,
    integrator: VELOCITY_VERLET_DEFINITION,
    runtime: INTERACTIVE_RUNTIME,
    events: {
      escapeDistance: 1_000,
      captureDistance: 100,
      numericalDriftTolerance: 0.01,
      hysteresisRatio: 0.9,
      maxTrackedPairs: 10_000,
    },
    trails: { capacity: 2_000, sampleEverySteps: 1 },
    limits: { maxBodies: 1_000, maxEventHistory: 1_000 },
  });
