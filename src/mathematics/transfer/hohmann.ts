import { assessTransferAvailability } from "./availability";
import type { QualifiedTransferEstimate, TransferStateInput } from "./contracts";

export interface HohmannTransfer {
  readonly initialRadius: number;
  readonly targetRadius: number;
  readonly firstBurnDeltaV: number;
  readonly secondBurnDeltaV: number;
  readonly totalDeltaV: number;
  readonly transferTime: number;
}
export function calculateHohmannTransfer(
  gravitationalParameter: number,
  initialRadius: number,
  targetRadius: number,
): HohmannTransfer {
  assertPositive(gravitationalParameter, "Gravitational parameter");
  assertPositive(initialRadius, "Initial radius");
  assertPositive(targetRadius, "Target radius");
  const transferSemiMajorAxis = (initialRadius + targetRadius) / 2;
  const initialCircularSpeed = Math.sqrt(gravitationalParameter / initialRadius);
  const targetCircularSpeed = Math.sqrt(gravitationalParameter / targetRadius);
  const speedAtInitial = Math.sqrt(
    gravitationalParameter * (2 / initialRadius - 1 / transferSemiMajorAxis),
  );
  const speedAtTarget = Math.sqrt(
    gravitationalParameter * (2 / targetRadius - 1 / transferSemiMajorAxis),
  );
  const firstBurn = Math.abs(speedAtInitial - initialCircularSpeed);
  const secondBurn = Math.abs(targetCircularSpeed - speedAtTarget);
  const time = Math.PI * Math.sqrt(
    transferSemiMajorAxis ** 3 / gravitationalParameter,
  );
  return {
    initialRadius,
    targetRadius,
    firstBurnDeltaV: firstBurn,
    secondBurnDeltaV: secondBurn,
    totalDeltaV: firstBurn + secondBurn,
    transferTime: time,
  };
}

export function planHohmannTransfer(
  input: TransferStateInput & { readonly targetRadius: number },
): QualifiedTransferEstimate<HohmannTransfer> {
  const availability = assessTransferAvailability(input, { requireCircular: true });
  if (availability.reliability !== "analytical-estimate") {
    return { ...availability, value: null };
  }
  try {
    return {
      ...availability,
      value: calculateHohmannTransfer(
        availability.evidence.gravitationalParameter!,
        availability.evidence.separation!,
        input.targetRadius,
      ),
    };
  } catch (error) {
    return {
      ...availability,
      reliability: "unavailable",
      failedAssumptions: [error instanceof Error ? error.message : "Invalid transfer input."],
      explanation: error instanceof Error ? error.message : "Invalid transfer input.",
      value: null,
    };
  }
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} must be finite and positive.`);
}
