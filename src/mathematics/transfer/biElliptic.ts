import { assessTransferAvailability } from "./availability";
import type { QualifiedTransferEstimate, TransferStateInput } from "./contracts";

export interface BiEllipticTransfer {
  readonly initialRadius: number;
  readonly targetRadius: number;
  readonly intermediateApoapsisRadius: number;
  readonly firstBurnDeltaV: number;
  readonly secondBurnDeltaV: number;
  readonly thirdBurnDeltaV: number;
  readonly totalDeltaV: number;
  readonly transferTime: number;
}

export function calculateBiEllipticTransfer(
  gravitationalParameter: number,
  initialRadius: number,
  targetRadius: number,
  intermediateApoapsisRadius: number,
): BiEllipticTransfer {
  for (const [value, label] of [
    [gravitationalParameter, "Gravitational parameter"],
    [initialRadius, "Initial radius"],
    [targetRadius, "Target radius"],
    [intermediateApoapsisRadius, "Intermediate apoapsis radius"],
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be finite and positive.`);
  }
  if (intermediateApoapsisRadius <= Math.max(initialRadius, targetRadius)) {
    throw new RangeError("Intermediate apoapsis radius must exceed both circular-orbit radii.");
  }
  const firstAxis = (initialRadius + intermediateApoapsisRadius) / 2;
  const secondAxis = (targetRadius + intermediateApoapsisRadius) / 2;
  const circularInitial = Math.sqrt(gravitationalParameter / initialRadius);
  const firstPeriapsis = visViva(gravitationalParameter, initialRadius, firstAxis);
  const firstApoapsis = visViva(gravitationalParameter, intermediateApoapsisRadius, firstAxis);
  const secondApoapsis = visViva(gravitationalParameter, intermediateApoapsisRadius, secondAxis);
  const secondPeriapsis = visViva(gravitationalParameter, targetRadius, secondAxis);
  const circularTarget = Math.sqrt(gravitationalParameter / targetRadius);
  const first = Math.abs(firstPeriapsis - circularInitial);
  const second = Math.abs(secondApoapsis - firstApoapsis);
  const third = Math.abs(circularTarget - secondPeriapsis);
  return {
    initialRadius,
    targetRadius,
    intermediateApoapsisRadius,
    firstBurnDeltaV: first,
    secondBurnDeltaV: second,
    thirdBurnDeltaV: third,
    totalDeltaV: first + second + third,
    transferTime:
      Math.PI * Math.sqrt(firstAxis ** 3 / gravitationalParameter) +
      Math.PI * Math.sqrt(secondAxis ** 3 / gravitationalParameter),
  };
}

export function planBiEllipticTransfer(
  input: TransferStateInput & {
    readonly targetRadius: number;
    readonly intermediateApoapsisRadius: number;
  },
): QualifiedTransferEstimate<BiEllipticTransfer> {
  const availability = assessTransferAvailability(input, { requireCircular: true });
  if (availability.reliability !== "analytical-estimate") return { ...availability, value: null };
  try {
    return {
      ...availability,
      value: calculateBiEllipticTransfer(
        availability.evidence.gravitationalParameter!,
        availability.evidence.separation!,
        input.targetRadius,
        input.intermediateApoapsisRadius,
      ),
    };
  } catch (error) {
    const explanation = error instanceof Error ? error.message : "Invalid bi-elliptic transfer input.";
    return { ...availability, reliability: "unavailable", failedAssumptions: [explanation], explanation, value: null };
  }
}

function visViva(mu: number, radius: number, semiMajorAxis: number): number {
  return Math.sqrt(mu * (2 / radius - 1 / semiMajorAxis));
}
