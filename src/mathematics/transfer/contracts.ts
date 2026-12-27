import type { SimulationBody, SimulationDefinition, SimulationSnapshot } from "../../simulation/core";

export const TRANSFER_MODEL_VERSION = "physics-sandbox.transfer/1" as const;

export const TRANSFER_SOFTENING_RELATIVE_TOLERANCE = 1e-12;
export const TRANSFER_MAX_SPACECRAFT_MASS_RATIO = 1e-6;
export const TRANSFER_MAX_THIRD_BODY_ACCELERATION_RATIO = 1e-6;
export const TRANSFER_MAX_RADIAL_SPEED_RATIO = 0.01;
export const TRANSFER_MAX_CIRCULAR_SPEED_ERROR = 0.01;

export type TransferReliability =
  | "analytical-estimate"
  | "outside-reliable-conditions"
  | "unavailable";

export interface TransferRegimeEvidence {
  readonly primaryBodyId: string;
  readonly vehicleBodyId: string;
  readonly separation: number | null;
  readonly gravitationalParameter: number | null;
  readonly massRatio: number | null;
  readonly thirdBodyAccelerationRatio: number | null;
  readonly radialVelocity: number | null;
  readonly tangentialVelocity: number | null;
  readonly circularSpeed: number | null;
  readonly radialSpeedRatio: number | null;
  readonly circularSpeedError: number | null;
}
export interface TransferAvailability {
  readonly modelVersion: typeof TRANSFER_MODEL_VERSION;
  readonly reliability: TransferReliability;
  readonly evidence: TransferRegimeEvidence;
  readonly assumptions: readonly string[];
  readonly failedAssumptions: readonly string[];
  readonly explanation: string;
}

export interface TransferStateInput {
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly primaryBodyId: string;
  readonly vehicleBodyId: string;
}

export interface QualifiedTransferEstimate<T> extends TransferAvailability {
  readonly value: T | null;
}

export interface RelativeOrbitalState {
  readonly primary: SimulationBody;
  readonly vehicle: SimulationBody;
  readonly relativePosition: { readonly x: number; readonly y: number };
  readonly relativeVelocity: { readonly x: number; readonly y: number };
  readonly separation: number;
  readonly radialVelocity: number;
  readonly tangentialVelocity: number;
}
