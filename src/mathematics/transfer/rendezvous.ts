import { assessTransferAvailability } from "./availability";
import type { QualifiedTransferEstimate, TransferStateInput } from "./contracts";

export interface CircularRendezvousPhase {
  readonly initialRadius: number;
  readonly targetRadius: number;
  readonly transferTime: number;
  readonly requiredTargetPhaseAngle: number;
  readonly synodicPeriod: number | null;
}

/**
 * Circular coplanar Hohmann phasing. This is not a general intercept solver:
 * arbitrary endpoint targeting would require a separately validated Lambert implementation.
 */
export function calculateCircularHohmannRendezvousPhase(
  gravitationalParameter: number,
  initialRadius: number,
  targetRadius: number,
): CircularRendezvousPhase {
  for (const [value, label] of [
    [gravitationalParameter, "Gravitational parameter"],
    [initialRadius, "Initial radius"],
    [targetRadius, "Target radius"],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be finite and positive.`);
  }
  const transferAxis = (initialRadius + targetRadius) / 2;
  const transferTime = Math.PI * Math.sqrt(transferAxis ** 3 / gravitationalParameter);
  const targetAngularRate = Math.sqrt(gravitationalParameter / targetRadius ** 3);
  const initialAngularRate = Math.sqrt(gravitationalParameter / initialRadius ** 3);
  const phase = normalizeAngle(Math.PI - targetAngularRate * transferTime);
  const rateDifference = Math.abs(initialAngularRate - targetAngularRate);
  return {
    initialRadius,
    targetRadius,
    transferTime,
    requiredTargetPhaseAngle: phase,
    synodicPeriod: rateDifference === 0 ? null : (2 * Math.PI) / rateDifference,
  };
}

export function planCircularHohmannRendezvous(
  input: TransferStateInput & { readonly targetBodyId: string },
): QualifiedTransferEstimate<CircularRendezvousPhase> {
  const vehicleAvailability = assessTransferAvailability(input, { requireCircular: true });
  const targetAvailability = assessTransferAvailability({
    ...input,
    vehicleBodyId: input.targetBodyId,
  }, { requireCircular: true });
  if (vehicleAvailability.reliability !== "analytical-estimate") return { ...vehicleAvailability, value: null };
  if (targetAvailability.reliability !== "analytical-estimate") return { ...targetAvailability, value: null };
  if (input.targetBodyId === input.vehicleBodyId) {
    return {
      ...vehicleAvailability,
      reliability: "unavailable",
      failedAssumptions: ["Rendezvous target and vehicle must be distinct bodies."],
      explanation: "Rendezvous target and vehicle must be distinct bodies.",
      value: null,
    };
  }
  return {
    ...vehicleAvailability,
    value: calculateCircularHohmannRendezvousPhase(
      vehicleAvailability.evidence.gravitationalParameter!,
      vehicleAvailability.evidence.separation!,
      targetAvailability.evidence.separation!,
    ),
  };
}

function normalizeAngle(value: number): number {
  const twoPi = 2 * Math.PI;
  return ((value % twoPi) + twoPi) % twoPi;
}
