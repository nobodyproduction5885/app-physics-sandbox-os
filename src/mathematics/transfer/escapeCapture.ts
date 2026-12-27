import { assessTransferAvailability } from "./availability";
import type { QualifiedTransferEstimate, TransferStateInput } from "./contracts";

export interface EscapeCaptureEstimate {
  readonly circularSpeed: number;
  readonly periapsisSpeed: number;
  readonly deltaV: number;
  readonly hyperbolicExcessSpeed: number;
}

export function calculateEscapeBurn(
  gravitationalParameter: number,
  periapsisRadius: number,
  hyperbolicExcessSpeed = 0,
): EscapeCaptureEstimate {
  assertInputs(gravitationalParameter, periapsisRadius, hyperbolicExcessSpeed);
  const circularSpeed = Math.sqrt(gravitationalParameter / periapsisRadius);
  const periapsisSpeed = Math.sqrt(
    hyperbolicExcessSpeed ** 2 + (2 * gravitationalParameter) / periapsisRadius,
  );
  return {
    circularSpeed,
    periapsisSpeed,
    deltaV: periapsisSpeed - circularSpeed,
    hyperbolicExcessSpeed,
  };
}

export function calculateCaptureBurn(
  gravitationalParameter: number,
  periapsisRadius: number,
  hyperbolicExcessSpeed = 0,
): EscapeCaptureEstimate {
  return calculateEscapeBurn(gravitationalParameter, periapsisRadius, hyperbolicExcessSpeed);
}

export function planEscapeBurn(
  input: TransferStateInput & { readonly hyperbolicExcessSpeed?: number },
): QualifiedTransferEstimate<EscapeCaptureEstimate> {
  const availability = assessTransferAvailability(input, { requireCircular: true });
  if (availability.reliability !== "analytical-estimate") return { ...availability, value: null };
  try {
    return {
      ...availability,
      value: calculateEscapeBurn(
        availability.evidence.gravitationalParameter!,
        availability.evidence.separation!,
        input.hyperbolicExcessSpeed ?? 0,
      ),
    };
  } catch (error) {
    const explanation = error instanceof Error ? error.message : "Invalid escape input.";
    return { ...availability, reliability: "unavailable", failedAssumptions: [explanation], explanation, value: null };
  }
}

function assertInputs(mu: number, radius: number, excess: number): void {
  if (!Number.isFinite(mu) || mu <= 0) throw new RangeError("Gravitational parameter must be finite and positive.");
  if (!Number.isFinite(radius) || radius <= 0) throw new RangeError("Periapsis radius must be finite and positive.");
  if (!Number.isFinite(excess) || excess < 0) throw new RangeError("Hyperbolic excess speed must be finite and non-negative.");
}
