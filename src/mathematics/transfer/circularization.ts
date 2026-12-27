import { assessTransferAvailability, relativeOrbitalState } from "./availability";
import type { QualifiedTransferEstimate, TransferStateInput } from "./contracts";

export interface CircularizationEstimate {
  readonly targetCircularSpeed: number;
  readonly deltaVelocity: { readonly x: number; readonly y: number };
  readonly deltaV: number;
  readonly direction: "prograde" | "retrograde";
}
export function planCircularization(
  input: TransferStateInput & { readonly direction?: "prograde" | "retrograde" },
): QualifiedTransferEstimate<CircularizationEstimate> {
  const availability = assessTransferAvailability(input);
  const state = relativeOrbitalState(input);
  if (availability.reliability !== "analytical-estimate" || !state) {
    return { ...availability, value: null };
  }
  const direction = input.direction ?? (state.tangentialVelocity < 0 ? "retrograde" : "prograde");
  const sign = direction === "prograde" ? 1 : -1;
  const tangent = {
    x: (-state.relativePosition.y / state.separation) * sign,
    y: (state.relativePosition.x / state.separation) * sign,
  };
  const targetSpeed = availability.evidence.circularSpeed!;
  const targetRelativeVelocity = { x: tangent.x * targetSpeed, y: tangent.y * targetSpeed };
  const deltaVelocity = {
    x: targetRelativeVelocity.x - state.relativeVelocity.x,
    y: targetRelativeVelocity.y - state.relativeVelocity.y,
  };
  return {
    ...availability,
    value: {
      targetCircularSpeed: targetSpeed,
      deltaVelocity,
      deltaV: Math.hypot(deltaVelocity.x, deltaVelocity.y),
      direction,
    },
  };
}
