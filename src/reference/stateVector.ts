import { convertVector3 } from "../units/convert";
import {
  validateUnitQualifiedVector3,
  type UnitQualifiedVector3
} from "../units/quantity";
import type { UnitContext } from "../units/unitSystem";
import {
  SIMULATION_PLANE_FRAME,
  validateReferenceEpoch,
  validateReferenceFrame,
  type ReferenceEpoch,
  type ReferenceFrameDefinition
} from "./frame";
import { validateReferenceProvenance, type ReferenceProvenance } from "./provenance";

export const REFERENCE_STATE_VECTOR_SCHEMA_VERSION = 1 as const;
export const STATE_VECTOR_PROJECTION_SCHEMA_VERSION = 1 as const;
export const MAX_STATE_VECTOR_IMPORT_BYTES = 65_536;
export const MAX_STATE_VECTOR_JSON_DEPTH = 16;
export const STATE_VECTOR_PLANAR_CAUTION_RATIO = 1e-12;
export const STATE_VECTOR_PLANAR_UNRELIABLE_RATIO = 1e-6;

export interface StateVectorProjection {
  readonly schemaVersion: typeof STATE_VECTOR_PROJECTION_SCHEMA_VERSION;
  readonly kind: "drop-axis";
  readonly droppedAxis: "x" | "y" | "z";
  readonly outputFrameId: typeof SIMULATION_PLANE_FRAME.id;
  readonly acknowledged: true;
  readonly rationale: string;
}

export interface ReferenceStateVectorDocument {
  readonly schemaVersion: typeof REFERENCE_STATE_VECTOR_SCHEMA_VERSION;
  readonly id: string;
  readonly targetBodyId: string;
  readonly centerBodyId: string;
  readonly frame: ReferenceFrameDefinition;
  readonly epoch: ReferenceEpoch;
  readonly position: UnitQualifiedVector3<"length">;
  readonly velocity: UnitQualifiedVector3<"velocity">;
  readonly projection: StateVectorProjection | null;
  readonly provenance: ReferenceProvenance;
}

export interface ProjectedStateVector {
  readonly targetBodyId: string;
  readonly centerBodyId: string;
  readonly epoch: ReferenceEpoch;
  readonly frameId: typeof SIMULATION_PLANE_FRAME.id;
  readonly position: { readonly x: number; readonly y: number };
  readonly velocity: { readonly x: number; readonly y: number };
  readonly projectionLossRatio: number;
  readonly reliability: "reliable" | "caution" | "outside-reliable-conditions";
  readonly warnings: readonly string[];
  readonly provenance: ReferenceProvenance;
}

export type StateVectorValidationResult =
  | { readonly ok: true; readonly value: ReferenceStateVectorDocument }
  | { readonly ok: false; readonly error: string };

export function validateReferenceStateVector(
  value: unknown,
  unitContext: UnitContext
): StateVectorValidationResult {
  const keys = ["schemaVersion", "id", "targetBodyId", "centerBodyId", "frame", "epoch", "position", "velocity", "projection", "provenance"];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== REFERENCE_STATE_VECTOR_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isIdentifier(value.targetBodyId) || !isIdentifier(value.centerBodyId) || value.targetBodyId === value.centerBodyId) {
    return { ok: false, error: "Reference state vector identity is malformed or ambiguous." };
  }
  const frame = validateReferenceFrame(value.frame);
  if (!frame.ok || frame.value.kind === "not-applicable") {
    return { ok: false, error: frame.ok ? "A state vector requires an applicable reference frame." : frame.error };
  }
  if (frame.value.centerBodyId !== null && frame.value.centerBodyId !== value.centerBodyId) {
    return { ok: false, error: "State-vector center body contradicts the reference frame center." };
  }
  const epoch = validateReferenceEpoch(value.epoch);
  if (!epoch.ok || epoch.value.kind === "not-applicable") {
    return { ok: false, error: epoch.ok ? "A state vector requires an explicit epoch and time scale." : epoch.error };
  }
  const position = validateUnitQualifiedVector3(value.position, unitContext.customUnits);
  if (!position.ok || position.value.dimension !== "length") {
    return { ok: false, error: position.ok ? "State-vector position must have length units." : position.error };
  }
  const velocity = validateUnitQualifiedVector3(value.velocity, unitContext.customUnits);
  if (!velocity.ok || velocity.value.dimension !== "velocity") {
    return { ok: false, error: velocity.ok ? "State-vector velocity must have velocity units." : velocity.error };
  }
  const provenance = validateReferenceProvenance(value.provenance);
  if (!provenance.ok || provenance.value.dataStatus !== "source-state-vector") {
    return { ok: false, error: provenance.ok ? "State-vector provenance must identify source-state-vector data." : provenance.error };
  }
  const projection = validateProjection(value.projection);
  if (!projection.ok) return projection;
  if (frame.value.kind === "simulation-plane") {
    if (projection.value !== null || position.value.value.z !== 0 || velocity.value.value.z !== 0) {
      return { ok: false, error: "A simulation-plane vector requires z=0 and must not declare a 3D projection." };
    }
  } else if (projection.value === null) {
    return { ok: false, error: "A 3D state vector requires an explicit acknowledged planar projection." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: REFERENCE_STATE_VECTOR_SCHEMA_VERSION,
      id: value.id,
      targetBodyId: value.targetBodyId,
      centerBodyId: value.centerBodyId,
      frame: frame.value,
      epoch: epoch.value,
      position: position.value as UnitQualifiedVector3<"length">,
      velocity: velocity.value as UnitQualifiedVector3<"velocity">,
      projection: projection.value,
      provenance: provenance.value
    }
  };
}

export function parseReferenceStateVectorText(
  text: string,
  unitContext: UnitContext
): StateVectorValidationResult {
  if (new TextEncoder().encode(text).byteLength > MAX_STATE_VECTOR_IMPORT_BYTES) {
    return { ok: false, error: `State-vector import exceeds ${MAX_STATE_VECTOR_IMPORT_BYTES} bytes.` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: "State-vector import is not valid JSON." };
  }
  const depth = jsonDepth(value, 0);
  if (!depth.ok) return depth;
  return validateReferenceStateVector(value, unitContext);
}

export function projectStateVectorToSimulationPlane(
  document: ReferenceStateVectorDocument,
  targetContext: UnitContext
): { readonly ok: true; readonly value: ProjectedStateVector } | { readonly ok: false; readonly error: string } {
  const validated = validateReferenceStateVector(document, targetContext);
  if (!validated.ok) return validated;
  const position = convertVector3(validated.value.position, "simulation.length-unit", targetContext);
  if (!position.ok) return { ok: false, error: position.error };
  const velocity = convertVector3(validated.value.velocity, "simulation.velocity-unit", targetContext);
  if (!velocity.ok) return { ok: false, error: velocity.error };
  const projection = validated.value.projection;
  const droppedAxis = projection?.droppedAxis ?? "z";
  const projectedPosition = retainAxes(position.value.value, droppedAxis);
  const projectedVelocity = retainAxes(velocity.value.value, droppedAxis);
  const positionLoss = componentRatio(position.value.value, droppedAxis);
  const velocityLoss = componentRatio(velocity.value.value, droppedAxis);
  const projectionLossRatio = Math.max(positionLoss, velocityLoss);
  const reliability = projectionLossRatio >= STATE_VECTOR_PLANAR_UNRELIABLE_RATIO
    ? "outside-reliable-conditions"
    : projectionLossRatio >= STATE_VECTOR_PLANAR_CAUTION_RATIO ? "caution" : "reliable";
  const warnings: string[] = [];
  if (projection) {
    warnings.push(`Explicitly dropped the ${droppedAxis}-axis; no inertial-frame rotation or live ephemeris transformation was performed.`);
  }
  if (reliability !== "reliable") {
    warnings.push(`Dropped-component ratio ${projectionLossRatio.toExponential(3)} exceeds the ${reliability === "caution" ? STATE_VECTOR_PLANAR_CAUTION_RATIO : STATE_VECTOR_PLANAR_UNRELIABLE_RATIO} threshold.`);
  }
  return {
    ok: true,
    value: {
      targetBodyId: validated.value.targetBodyId,
      centerBodyId: validated.value.centerBodyId,
      epoch: validated.value.epoch,
      frameId: SIMULATION_PLANE_FRAME.id,
      position: projectedPosition,
      velocity: projectedVelocity,
      projectionLossRatio,
      reliability,
      warnings,
      provenance: validated.value.provenance
    }
  };
}

function validateProjection(value: unknown):
  | { readonly ok: true; readonly value: StateVectorProjection | null }
  | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  const keys = ["schemaVersion", "kind", "droppedAxis", "outputFrameId", "acknowledged", "rationale"];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== STATE_VECTOR_PROJECTION_SCHEMA_VERSION ||
    value.kind !== "drop-axis" || !["x", "y", "z"].includes(String(value.droppedAxis)) ||
    value.outputFrameId !== SIMULATION_PLANE_FRAME.id || value.acknowledged !== true || !isText(value.rationale, 1_024)) {
    return { ok: false, error: "State-vector projection must explicitly acknowledge a bounded drop-axis projection." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: STATE_VECTOR_PROJECTION_SCHEMA_VERSION,
      kind: "drop-axis",
      droppedAxis: value.droppedAxis as StateVectorProjection["droppedAxis"],
      outputFrameId: SIMULATION_PLANE_FRAME.id,
      acknowledged: true,
      rationale: value.rationale
    }
  };
}

function retainAxes(vector: { readonly x: number; readonly y: number; readonly z: number }, droppedAxis: "x" | "y" | "z") {
  if (droppedAxis === "x") return { x: vector.y, y: vector.z };
  if (droppedAxis === "y") return { x: vector.x, y: vector.z };
  return { x: vector.x, y: vector.y };
}

function componentRatio(vector: { readonly x: number; readonly y: number; readonly z: number }, axis: "x" | "y" | "z"): number {
  const magnitude = Math.hypot(vector.x, vector.y, vector.z);
  return magnitude === 0 ? 0 : Math.abs(vector[axis]) / magnitude;
}

function jsonDepth(value: unknown, depth: number):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly error: string } {
  if (depth > MAX_STATE_VECTOR_JSON_DEPTH) return { ok: false, error: `State-vector JSON exceeds depth ${MAX_STATE_VECTOR_JSON_DEPTH}.` };
  if (Array.isArray(value)) {
    let maximum = depth;
    for (const item of value) {
      const child = jsonDepth(item, depth + 1);
      if (!child.ok) return child;
      maximum = Math.max(maximum, child.value);
    }
    return { ok: true, value: maximum };
  }
  if (isRecord(value)) {
    let maximum = depth;
    for (const [key, item] of Object.entries(value)) {
      if (["__proto__", "prototype", "constructor"].includes(key)) return { ok: false, error: `Unsafe JSON key '${key}'.` };
      const child = jsonDepth(item, depth + 1);
      if (!child.ok) return child;
      maximum = Math.max(maximum, child.value);
    }
    return { ok: true, value: maximum };
  }
  return { ok: true, value: depth };
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-z0-9][a-z0-9._:-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
