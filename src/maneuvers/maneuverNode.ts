import type { Vec2 } from "../mathematics/vectors";

export const MANEUVER_NODE_SCHEMA_VERSION = 1 as const;
export const MAX_MANEUVER_NODES = 512;
export const MAX_MANEUVER_DURATION = 1_000_000_000;

export type ManeuverFrame =
  | { readonly kind: "inertial" }
  | { readonly kind: "local-orbital"; readonly primaryBodyId: string };

interface ManeuverNodeBase {
  readonly schemaVersion: typeof MANEUVER_NODE_SCHEMA_VERSION;
  readonly id: string;
  readonly spacecraftId: string;
  readonly bodyId: string;
  readonly sequence: number;
  readonly simulationTime: number;
  readonly coreStep: number;
  /** Hash of the enclosing unit context that qualifies all scalar components. */
  readonly unitContextHash: string;
  readonly frame: ManeuverFrame;
  readonly label: string;
}

export interface ImpulseManeuverNode extends ManeuverNodeBase {
  readonly kind: "impulse";
  /** Inertial x/y or local radial/tangential delta-v components. */
  readonly deltaVelocity: Vec2;
}

export interface FiniteBurnManeuverNode extends ManeuverNodeBase {
  readonly kind: "finite-burn";
  /** Inertial x/y or local radial/tangential direction, normalized by the compiler. */
  readonly direction: Vec2;
  readonly throttle: number;
  readonly duration: number;
}

export type ManeuverNode = ImpulseManeuverNode | FiniteBurnManeuverNode;

export type ManeuverNodeValidationResult =
  | { readonly ok: true; readonly value: ManeuverNode }
  | { readonly ok: false; readonly error: string };

export function validateManeuverNode(value: unknown): ManeuverNodeValidationResult {
  if (!record(value)) return failure("Maneuver node must be an object.");
  if (value.schemaVersion !== MANEUVER_NODE_SCHEMA_VERSION) {
    return failure(`Maneuver node schemaVersion must be ${MANEUVER_NODE_SCHEMA_VERSION}.`);
  }
  const baseKeys = [
    "schemaVersion", "id", "spacecraftId", "bodyId", "sequence", "simulationTime",
    "coreStep", "unitContextHash", "frame", "label", "kind",
  ];
  const expectedKeys = value.kind === "impulse"
    ? [...baseKeys, "deltaVelocity"]
    : value.kind === "finite-burn"
      ? [...baseKeys, "direction", "throttle", "duration"]
      : baseKeys;
  const keyError = exactKeys(value, expectedKeys);
  if (keyError) return failure(keyError);
  for (const key of ["id", "spacecraftId", "bodyId"] as const) {
    if (!identifier(value[key])) return failure(`Maneuver node ${key} is invalid.`);
  }
  if (!hash(value.unitContextHash)) return failure("Maneuver node unitContextHash is invalid.");
  if (!Number.isSafeInteger(value.sequence) || (value.sequence as number) < 0) {
    return failure("Maneuver node sequence must be a non-negative safe integer.");
  }
  if (!finiteNonNegative(value.simulationTime)) {
    return failure("Maneuver node simulationTime must be finite and non-negative.");
  }
  if (!Number.isSafeInteger(value.coreStep) || (value.coreStep as number) < 0) {
    return failure("Maneuver node coreStep must be a non-negative safe integer.");
  }
  if (typeof value.label !== "string" || value.label.length > 160) {
    return failure("Maneuver node label must contain at most 160 characters.");
  }
  const frame = validateFrame(value.frame);
  if (!frame.ok) return frame;
  if (value.kind === "impulse") {
    if (!nonzeroFiniteVector(value.deltaVelocity)) {
      return failure("Impulse deltaVelocity must be a finite non-zero vector.");
    }
    return {
      ok: true,
      value: {
        schemaVersion: MANEUVER_NODE_SCHEMA_VERSION,
        id: value.id as string,
        spacecraftId: value.spacecraftId as string,
        bodyId: value.bodyId as string,
        sequence: value.sequence as number,
        simulationTime: value.simulationTime as number,
        coreStep: value.coreStep as number,
        unitContextHash: value.unitContextHash as string,
        frame: frame.value,
        label: value.label,
        kind: "impulse",
        deltaVelocity: cloneVector(value.deltaVelocity),
      },
    };
  }
  if (value.kind === "finite-burn") {
    if (!nonzeroFiniteVector(value.direction)) {
      return failure("Finite-burn direction must be a finite non-zero vector.");
    }
    if (!Number.isFinite(value.throttle) || (value.throttle as number) <= 0 || (value.throttle as number) > 1) {
      return failure("Finite-burn throttle must be in the interval (0, 1].");
    }
    if (!Number.isFinite(value.duration) || (value.duration as number) <= 0 || (value.duration as number) > MAX_MANEUVER_DURATION) {
      return failure(`Finite-burn duration must be in (0, ${MAX_MANEUVER_DURATION}].`);
    }
    return {
      ok: true,
      value: {
        schemaVersion: MANEUVER_NODE_SCHEMA_VERSION,
        id: value.id as string,
        spacecraftId: value.spacecraftId as string,
        bodyId: value.bodyId as string,
        sequence: value.sequence as number,
        simulationTime: value.simulationTime as number,
        coreStep: value.coreStep as number,
        unitContextHash: value.unitContextHash as string,
        frame: frame.value,
        label: value.label,
        kind: "finite-burn",
        direction: cloneVector(value.direction),
        throttle: value.throttle as number,
        duration: value.duration as number,
      },
    };
  }
  return failure("Maneuver node kind is unsupported.");
}

export function cloneManeuverNode(node: ManeuverNode): ManeuverNode {
  const validated = validateManeuverNode(node);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function validateFrame(value: unknown):
  | { ok: true; value: ManeuverFrame }
  | { ok: false; error: string } {
  if (!record(value)) return failure("Maneuver frame must be an object.");
  if (value.kind === "inertial") {
    const error = exactKeys(value, ["kind"]);
    return error ? failure(error) : { ok: true, value: { kind: "inertial" } };
  }
  if (value.kind === "local-orbital") {
    const error = exactKeys(value, ["kind", "primaryBodyId"]);
    if (error) return failure(error);
    if (!identifier(value.primaryBodyId)) return failure("Local-orbital primaryBodyId is invalid.");
    return { ok: true, value: { kind: "local-orbital", primaryBodyId: value.primaryBodyId } };
  }
  return failure("Maneuver frame kind is unsupported.");
}

function cloneVector(value: unknown): Vec2 {
  const vector = value as Record<string, number>;
  return { x: vector.x, y: vector.y };
}

function nonzeroFiniteVector(value: unknown): value is Vec2 {
  return record(value) && exactKeys(value, ["x", "y"]) === null &&
    typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y) &&
    (value.x !== 0 || value.y !== 0);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): string | null {
  const allowed = new Set(expected);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return `Maneuver object contains unsupported key '${key}'.`;
  }
  for (const key of expected) {
    if (!Object.hasOwn(value, key)) return `Maneuver object is missing required key '${key}'.`;
  }
  return null;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
