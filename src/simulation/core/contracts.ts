import type { ConservationMetrics } from "../../mathematics/conservation/conservation";
import type { Vec2 } from "../../mathematics/vectors";
import type { CollisionPolicy } from "../collisions/policies";
import type { ForceModelDefinition } from "../forces/gravity";
import type { IntegratorDefinition, IntegratorKind } from "../integrators/types";

export const SIMULATION_SCHEMA_VERSION = 2 as const;
export const ACTIVE_FINITE_BURN_SCHEMA_VERSION = 1 as const;
/** Relative tolerance used when persisted propulsion evidence is checked against the rocket and mass-flow equations. */
export const PROPULSION_RELATIVE_TOLERANCE = 1e-10;

export interface SimulationBody {
  readonly id: string;
  readonly label?: string;
  readonly mass: number;
  readonly radius: number;
  readonly position: Vec2;
  readonly velocity: Vec2;
  /** Anchored bodies exert force but are not advanced by an integrator. */
  readonly fixed?: boolean;
  /** Allows this body to consume another under the absorb collision policy. */
  readonly absorber?: boolean;
  readonly restitution?: number;
  readonly dragCoefficient?: number;
  /** A continuous force in simulation force units, not an instantaneous impulse. */
  readonly thrust?: Vec2;
  readonly density?: number;
}

export type AccuracyMode = "interactive" | "precision" | "large-system" | "analysis";

export interface SimulationRuntimeDefinition {
  readonly timestep: number;
  readonly substeps: number;
  readonly maxStepsPerFrame: number;
  readonly maxCatchUpSeconds: number;
  readonly accuracyMode: AccuracyMode;
}

export interface EventDetectionDefinition {
  readonly escapeDistance: number;
  readonly captureDistance: number;
  readonly numericalDriftTolerance: number;
  /** Avoid re-emitting threshold events until the body leaves this multiplier. */
  readonly hysteresisRatio: number;
  /** Bounded pair history used for turning-point events. */
  readonly maxTrackedPairs: number;
}

export interface TrailDefinition {
  readonly capacity: number;
  readonly sampleEverySteps: number;
}

export interface SimulationLimits {
  readonly maxBodies: number;
  readonly maxEventHistory: number;
}

export interface SimulationDefinition {
  readonly schemaVersion: typeof SIMULATION_SCHEMA_VERSION;
  readonly id: string;
  readonly bodies: readonly SimulationBody[];
  readonly forceModel: ForceModelDefinition;
  readonly collisionPolicy: CollisionPolicy;
  readonly integrator: IntegratorDefinition;
  readonly runtime: SimulationRuntimeDefinition;
  readonly events: EventDetectionDefinition;
  readonly trails: TrailDefinition;
  readonly limits: SimulationLimits;
}

export interface SimulationMetrics {
  readonly conservation: ConservationMetrics;
  readonly baseline: ConservationMetrics;
  readonly energyDrift: number;
  readonly momentumDrift: number;
  readonly angularMomentumDrift: number;
  readonly conservationExpected: boolean;
}

export interface PairHistory {
  readonly distance: number;
  readonly radialVelocity: number;
}

export interface EventDetectorState {
  readonly pairs: Readonly<Record<string, PairHistory>>;
  readonly escapedBodyIds: readonly string[];
  readonly capturedBodyIds: readonly string[];
  readonly toleranceExceeded: boolean;
}

export interface TrailPoint {
  readonly time: number;
  readonly position: Vec2;
}

/** A serializable bounded ring-buffer snapshot. */
export interface BodyTrailSnapshot {
  readonly capacity: number;
  readonly head: number;
  readonly size: number;
  readonly points: readonly (TrailPoint | null)[];
}

/**
 * Deterministic propulsion state retained across pause, durable recovery,
 * replay, and Worker transport. Local orbital frames are resolved by the
 * maneuver compiler at ignition; the core receives a fixed inertial force.
 */
export interface ActiveFiniteBurn {
  readonly schemaVersion: typeof ACTIVE_FINITE_BURN_SCHEMA_VERSION;
  readonly id: string;
  readonly maneuverId: string;
  readonly executionId: string;
  readonly bodyId: string;
  readonly inertialThrust: Vec2;
  /** Effective exhaust velocity in simulation length units per simulation time unit. */
  readonly effectiveExhaustVelocity: number;
  /** Propellant mass consumed per simulation time unit. */
  readonly massFlowRate: number;
  /** Dry mass plus payload mass; propulsion must never cross this floor. */
  readonly minimumMass: number;
  readonly startStep: number;
  /** Exclusive core-microstep boundary. */
  readonly endStepExclusive: number;
}

export interface SimulationSnapshot {
  readonly schemaVersion: typeof SIMULATION_SCHEMA_VERSION;
  readonly time: number;
  readonly step: number;
  readonly bodies: readonly SimulationBody[];
  readonly selectedBodyIds: readonly string[];
  readonly metrics: SimulationMetrics;
  readonly eventDetectorState: EventDetectorState;
  readonly trails: Readonly<Record<string, BodyTrailSnapshot>>;
  readonly activeFiniteBurns: readonly ActiveFiniteBurn[];
}

export type SimulationEventType =
  | "collision"
  | "merge"
  | "closest-approach"
  | "periapsis"
  | "apoapsis"
  | "escape"
  | "capture"
  | "body-creation"
  | "body-deletion"
  | "impulse"
  | "finite-burn-start"
  | "finite-burn-complete"
  | "finite-burn-exhausted"
  | "finite-burn-cancelled"
  | "finite-burn-terminated"
  | "challenge-success"
  | "challenge-failure"
  | "simulation-instability"
  | "numerical-tolerance-violation";

export interface SimulationEvent {
  readonly id: string;
  readonly type: SimulationEventType;
  readonly simulationTime: number;
  readonly involvedBodyIds: readonly string[];
  readonly measurements: Readonly<Record<string, number>>;
  readonly explanation: string;
  readonly source: "orbital-lab.events/1" | "orbital-lab.commands/1";
}

export interface SimulationStepResult {
  readonly snapshot: SimulationSnapshot;
  readonly events: readonly SimulationEvent[];
}

interface CommandBase {
  readonly id: string;
}

export type SimulationCommand =
  | (CommandBase & { readonly type: "create-body"; readonly body: SimulationBody })
  | (CommandBase & { readonly type: "delete-body"; readonly bodyId: string })
  | (CommandBase & { readonly type: "replace-body"; readonly body: SimulationBody })
  | (CommandBase & { readonly type: "set-body-fixed"; readonly bodyId: string; readonly fixed: boolean })
  | (CommandBase & { readonly type: "set-body-thrust"; readonly bodyId: string; readonly thrust?: Vec2 })
  | (CommandBase & { readonly type: "apply-impulse"; readonly bodyId: string; readonly impulse: Vec2 })
  | (CommandBase & {
      readonly type: "apply-propulsive-impulse";
      readonly bodyId: string;
      readonly deltaVelocity: Vec2;
      readonly postBurnMass: number;
      readonly effectiveExhaustVelocity: number;
      readonly minimumMass: number;
      readonly maneuverId: string;
      readonly executionId: string;
    })
  | (CommandBase & { readonly type: "start-finite-burn"; readonly burn: ActiveFiniteBurn })
  | (CommandBase & {
      readonly type: "stop-finite-burn";
      readonly burnId: string;
      readonly bodyId: string;
      readonly maneuverId: string;
      readonly executionId: string;
      readonly reason: "cancelled" | "manual";
    })
  | (CommandBase & { readonly type: "set-selection"; readonly bodyIds: readonly string[] })
  | (CommandBase & { readonly type: "set-collision-policy"; readonly policy: CollisionPolicy })
  | (CommandBase & { readonly type: "set-force-model"; readonly forceModel: ForceModelDefinition })
  | (CommandBase & { readonly type: "set-integrator"; readonly integrator: IntegratorDefinition })
  | (CommandBase & { readonly type: "set-timestep"; readonly timestep: number });

export interface CommandApplicationResult {
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly events: readonly SimulationEvent[];
}

export interface RecordedSimulationCommand {
  readonly command: SimulationCommand;
  /** The command is applied immediately before this outer integration step. */
  readonly atStep: number;
}

export interface ReplayCheckpoint {
  readonly id: string;
  readonly label: string;
  readonly snapshot: SimulationSnapshot;
  readonly replayHash: string;
}

export interface IntegratorCatalogEntry {
  readonly definition: IntegratorDefinition;
  readonly available: boolean;
}

export type { IntegratorKind };
