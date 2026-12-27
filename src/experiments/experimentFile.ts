import type { Body, UniverseParams } from "../physics/types";
import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  cloneUnitContext,
  validateUnitContext,
  type UnitContext
} from "../units";

export const EXPERIMENT_SCHEMA_VERSION = 2 as const;
export const EXPERIMENT_MODEL_VERSION = "nbody-toy-v1" as const;
export const MAX_EXPERIMENT_FILE_BYTES = 2_000_000;
export const MAX_EXPERIMENT_JSON_DEPTH = 48;

const MAX_BODY_COUNT = 5000;
const MAX_JSON_NODES = 100_000;
const MAX_ABS_COORDINATE = 1e12;
const MAX_MASS = 1e15;
const MAX_RADIUS = 1e9;

export interface ExperimentViewport {
  zoom: number;
  panX: number;
  panY: number;
}

export interface ImportedExperiment {
  params: UniverseParams;
  bodies: Body[];
  viewport: ExperimentViewport;
  stepCount: number;
  simulationTime: number;
  playbackSpeed: number;
  unitContext?: UnitContext;
}

export interface ExperimentFileV2 extends ImportedExperiment {
  schemaVersion: typeof EXPERIMENT_SCHEMA_VERSION;
  unitContext: UnitContext;
  modelVersion: typeof EXPERIMENT_MODEL_VERSION;
  simulationType: "nbody";
  createdAt: string;
}

export type ExperimentParseResult =
  | { ok: true; value: ExperimentFileV2 }
  | { ok: false; error: string };

export function createExperimentFile(
  experiment: ImportedExperiment,
  createdAt = new Date().toISOString()
): ExperimentFileV2 {
  return {
    schemaVersion: EXPERIMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(experiment.unitContext ?? LEGACY_NORMALIZED_UNIT_CONTEXT),
    modelVersion: EXPERIMENT_MODEL_VERSION,
    simulationType: "nbody",
    createdAt,
    params: cloneParams(experiment.params),
    bodies: experiment.bodies.map(cloneBody),
    viewport: { ...experiment.viewport },
    stepCount: experiment.stepCount,
    simulationTime: experiment.simulationTime,
    playbackSpeed: experiment.playbackSpeed
  };
}

export function serializeExperimentFile(file: ExperimentFileV2): string {
  return JSON.stringify(file, null, 2);
}

export function parseExperimentText(text: string): ExperimentParseResult {
  if (new TextEncoder().encode(text).byteLength > MAX_EXPERIMENT_FILE_BYTES) {
    return failure(`Experiment file exceeds ${MAX_EXPERIMENT_FILE_BYTES} bytes.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "The selected file is not valid JSON." };
  }
  return parseExperimentFile(value);
}

export function parseExperimentFile(value: unknown): ExperimentParseResult {
  const envelope = validateJsonEnvelope(value);
  if (!envelope.ok) return envelope;
  if (!isRecord(value)) {
    return failure("Experiment data must be a JSON object.");
  }
  value = migrateExperimentFile(value);
  if (!isRecord(value)) return failure("Experiment data must remain an object after migration.");
  const rootKeys = exactKeys(
    value,
    [
      "schemaVersion", "unitContext", "modelVersion", "simulationType", "createdAt",
      "params", "bodies", "viewport", "stepCount", "simulationTime", "playbackSpeed"
    ],
    [],
    "experiment"
  );
  if (!rootKeys.ok) return rootKeys;
  if (value.schemaVersion !== EXPERIMENT_SCHEMA_VERSION) {
    return failure(
      `Unsupported experiment schema version. Expected ${EXPERIMENT_SCHEMA_VERSION}.`
    );
  }
  if (value.modelVersion !== EXPERIMENT_MODEL_VERSION) {
    return failure(
      `Unsupported physics model version. Expected ${EXPERIMENT_MODEL_VERSION}.`
    );
  }
  if (value.simulationType !== "nbody") {
    return failure("Only supported Orbital Laboratory N-body experiments can be imported.");
  }
  const unitContext = validateUnitContext(value.unitContext);
  if (!unitContext.ok) return failure(`unitContext is invalid: ${unitContext.error}`);
  if (typeof value.createdAt !== "string" || !isValidIsoDate(value.createdAt)) {
    return failure("createdAt must be a valid ISO-8601 timestamp.");
  }

  const paramsResult = parseParams(value.params);
  if (!paramsResult.ok) return paramsResult;

  const bodiesResult = parseBodies(value.bodies);
  if (!bodiesResult.ok) return bodiesResult;

  const viewportResult = parseViewport(value.viewport);
  if (!viewportResult.ok) return viewportResult;

  if (!isSafeNonNegativeInteger(value.stepCount)) {
    return failure("stepCount must be a non-negative safe integer.");
  }
  if (!isFiniteInRange(value.simulationTime, 0, Number.MAX_SAFE_INTEGER)) {
    return failure("simulationTime must be a finite non-negative number.");
  }
  if (!isFiniteInRange(value.playbackSpeed, 0.1, 8)) {
    return failure("playbackSpeed must be between 0.1 and 8.");
  }

  return {
    ok: true,
    value: {
      schemaVersion: EXPERIMENT_SCHEMA_VERSION,
      unitContext: unitContext.value,
      modelVersion: EXPERIMENT_MODEL_VERSION,
      simulationType: "nbody",
      createdAt: value.createdAt,
      params: paramsResult.value,
      bodies: bodiesResult.value,
      viewport: viewportResult.value,
      stepCount: value.stepCount,
      simulationTime: value.simulationTime,
      playbackSpeed: value.playbackSpeed
    }
  };
}

function migrateExperimentFile(value: Record<string, unknown>): Record<string, unknown> {
  if (value.schemaVersion !== 1 || Object.hasOwn(value, "unitContext")) return value;
  return {
    ...value,
    schemaVersion: EXPERIMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT)
  };
}

function parseParams(value: unknown):
  | { ok: true; value: UniverseParams }
  | { ok: false; error: string } {
  if (!isRecord(value)) return failure("params must be an object.");
  const keys = exactKeys(
    value,
    ["G", "gravityExponent", "dt", "softening"],
    ["airDensity", "collisionPolicy", "restitution", "integrator", "accuracyMode", "substeps"],
    "params"
  );
  if (!keys.ok) return keys;
  if (!isFiniteInRange(value.G, -1000, 1000)) {
    return failure("params.G must be finite and between -1000 and 1000.");
  }
  if (!isFiniteInRange(value.gravityExponent, 0.01, 10)) {
    return failure("params.gravityExponent must be between 0.01 and 10.");
  }
  if (!isFiniteInRange(value.dt, 0.000001, 1)) {
    return failure("params.dt must be greater than 0 and no greater than 1.");
  }
  if (!isFiniteInRange(value.softening, 0, 1e6)) {
    return failure("params.softening must be finite and non-negative.");
  }
  if (
    value.airDensity !== undefined &&
    !isFiniteInRange(value.airDensity, 0, 1e6)
  ) {
    return failure("params.airDensity must be finite and non-negative when provided.");
  }
  if (value.collisionPolicy !== undefined && !isCollisionPolicy(value.collisionPolicy)) {
    return failure("params.collisionPolicy is not supported.");
  }
  if (value.restitution !== undefined && !isFiniteInRange(value.restitution, 0, 1)) {
    return failure("params.restitution must be between 0 and 1 when provided.");
  }
  if (value.integrator !== undefined && !isIntegrator(value.integrator)) {
    return failure("params.integrator is not supported.");
  }
  if (value.accuracyMode !== undefined && !isAccuracyMode(value.accuracyMode)) {
    return failure("params.accuracyMode is not supported.");
  }
  if (
    value.substeps !== undefined &&
    (!Number.isInteger(value.substeps) || !isFiniteInRange(value.substeps, 1, 16))
  ) {
    return failure("params.substeps must be an integer between 1 and 16 when provided.");
  }

  return {
    ok: true,
    value: {
      G: value.G,
      gravityExponent: value.gravityExponent,
      dt: value.dt,
      softening: value.softening,
      ...(value.airDensity === undefined ? {} : { airDensity: value.airDensity }),
      ...(value.collisionPolicy === undefined
        ? {}
        : { collisionPolicy: value.collisionPolicy }),
      ...(value.restitution === undefined ? {} : { restitution: value.restitution }),
      ...(value.integrator === undefined ? {} : { integrator: value.integrator }),
      ...(value.accuracyMode === undefined
        ? {}
        : { accuracyMode: value.accuracyMode }),
      ...(value.substeps === undefined ? {} : { substeps: value.substeps })
    }
  };
}

function parseBodies(value: unknown):
  | { ok: true; value: Body[] }
  | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return failure("bodies must contain at least one body.");
  }
  if (value.length > MAX_BODY_COUNT) {
    return failure(`bodies cannot contain more than ${MAX_BODY_COUNT} entries.`);
  }

  const ids = new Set<string>();
  const bodies: Body[] = [];
  for (let index = 0; index < value.length; index++) {
    const result = parseBody(value[index], index);
    if (!result.ok) return result;
    if (ids.has(result.value.id)) {
      return failure(`bodies contains duplicate id '${result.value.id}'.`);
    }
    ids.add(result.value.id);
    bodies.push(result.value);
  }
  return { ok: true, value: bodies };
}

function parseBody(value: unknown, index: number):
  | { ok: true; value: Body }
  | { ok: false; error: string } {
  const prefix = `bodies[${index}]`;
  if (!isRecord(value)) return failure(`${prefix} must be an object.`);
  const keys = exactKeys(
    value,
    ["id", "position", "velocity", "mass", "radius", "color"],
    ["dragCoefficient", "fixed", "absorber", "density", "restitution", "thrust"],
    prefix
  );
  if (!keys.ok) return keys;
  if (
    typeof value.id !== "string" ||
    value.id.trim().length === 0 ||
    value.id.length > 128
  ) {
    return failure(`${prefix}.id must be a non-empty string of at most 128 characters.`);
  }
  const position = parseVector(value.position, `${prefix}.position`);
  if (!position.ok) return position;
  const velocity = parseVector(value.velocity, `${prefix}.velocity`);
  if (!velocity.ok) return velocity;
  if (!isFiniteInRange(value.mass, Number.MIN_VALUE, MAX_MASS)) {
    return failure(`${prefix}.mass must be finite and greater than 0.`);
  }
  if (!isFiniteInRange(value.radius, Number.MIN_VALUE, MAX_RADIUS)) {
    return failure(`${prefix}.radius must be finite and greater than 0.`);
  }
  if (
    typeof value.color !== "string" ||
    value.color.length === 0 ||
    value.color.length > 64
  ) {
    return failure(`${prefix}.color must be a non-empty string of at most 64 characters.`);
  }
  if (
    value.dragCoefficient !== undefined &&
    !isFiniteInRange(value.dragCoefficient, 0, 1e6)
  ) {
    return failure(`${prefix}.dragCoefficient must be finite and non-negative.`);
  }
  if (value.fixed !== undefined && typeof value.fixed !== "boolean") {
    return failure(`${prefix}.fixed must be boolean when provided.`);
  }
  if (value.absorber !== undefined && typeof value.absorber !== "boolean") {
    return failure(`${prefix}.absorber must be boolean when provided.`);
  }
  if (
    value.density !== undefined &&
    !isFiniteInRange(value.density, Number.MIN_VALUE, MAX_MASS)
  ) {
    return failure(`${prefix}.density must be finite and greater than zero when provided.`);
  }
  if (
    value.restitution !== undefined &&
    !isFiniteInRange(value.restitution, 0, 1)
  ) {
    return failure(`${prefix}.restitution must be between 0 and 1 when provided.`);
  }
  const thrust =
    value.thrust === undefined ? undefined : parseVector(value.thrust, `${prefix}.thrust`);
  if (thrust && !thrust.ok) return thrust;

  return {
    ok: true,
    value: {
      id: value.id,
      position: position.value,
      velocity: velocity.value,
      mass: value.mass,
      radius: value.radius,
      color: value.color,
      ...(value.dragCoefficient === undefined
        ? {}
        : { dragCoefficient: value.dragCoefficient }),
      ...(value.fixed === undefined ? {} : { fixed: value.fixed }),
      ...(value.absorber === undefined ? {} : { absorber: value.absorber }),
      ...(value.density === undefined ? {} : { density: value.density }),
      ...(value.restitution === undefined ? {} : { restitution: value.restitution }),
      ...(thrust === undefined ? {} : { thrust: thrust.value })
    }
  };
}

function parseVector(value: unknown, path: string):
  | { ok: true; value: { x: number; y: number } }
  | { ok: false; error: string } {
  if (!isRecord(value)) return failure(`${path} must be an object.`);
  const keys = exactKeys(value, ["x", "y"], [], path);
  if (!keys.ok) return keys;
  if (!isFiniteInRange(value.x, -MAX_ABS_COORDINATE, MAX_ABS_COORDINATE)) {
    return failure(`${path}.x must be a finite coordinate.`);
  }
  if (!isFiniteInRange(value.y, -MAX_ABS_COORDINATE, MAX_ABS_COORDINATE)) {
    return failure(`${path}.y must be a finite coordinate.`);
  }
  return { ok: true, value: { x: value.x, y: value.y } };
}

function parseViewport(value: unknown):
  | { ok: true; value: ExperimentViewport }
  | { ok: false; error: string } {
  if (!isRecord(value)) return failure("viewport must be an object.");
  const keys = exactKeys(value, ["zoom", "panX", "panY"], [], "viewport");
  if (!keys.ok) return keys;
  if (!isFiniteInRange(value.zoom, 0.05, 100)) {
    return failure("viewport.zoom must be between 0.05 and 100.");
  }
  if (!isFiniteInRange(value.panX, -MAX_ABS_COORDINATE, MAX_ABS_COORDINATE)) {
    return failure("viewport.panX must be finite.");
  }
  if (!isFiniteInRange(value.panY, -MAX_ABS_COORDINATE, MAX_ABS_COORDINATE)) {
    return failure("viewport.panY must be finite.");
  }
  return {
    ok: true,
    value: { zoom: value.zoom, panX: value.panX, panY: value.panY }
  };
}

function cloneParams(params: UniverseParams): UniverseParams {
  return {
    G: params.G,
    gravityExponent: params.gravityExponent,
    dt: params.dt,
    softening: params.softening,
    ...(params.airDensity === undefined ? {} : { airDensity: params.airDensity }),
    ...(params.collisionPolicy === undefined
      ? {}
      : { collisionPolicy: params.collisionPolicy }),
    ...(params.restitution === undefined ? {} : { restitution: params.restitution }),
    ...(params.integrator === undefined ? {} : { integrator: params.integrator }),
    ...(params.accuracyMode === undefined
      ? {}
      : { accuracyMode: params.accuracyMode }),
    ...(params.substeps === undefined ? {} : { substeps: params.substeps })
  };
}

function cloneBody(body: Body): Body {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
  path: string
): { ok: true } | { ok: false; error: string } {
  const allowed = new Set([...required, ...optional]);
  const unknown = Object.keys(value).find((key) => !allowed.has(key));
  if (unknown !== undefined) return failure(`${path}.${unknown} is not a supported field.`);
  const missing = required.find((key) => !Object.hasOwn(value, key));
  if (missing !== undefined) return failure(`${path}.${missing} is required.`);
  return { ok: true };
}

function validateJsonEnvelope(value: unknown): { ok: true } | { ok: false; error: string } {
  const stack: Array<{ value: unknown; depth: number; path: string }> = [
    { value, depth: 0, path: "experiment" }
  ];
  const seen = new WeakSet<object>();
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) break;
    nodes += 1;
    if (nodes > MAX_JSON_NODES) return failure("Experiment data exceeds its JSON node bound.");
    if (current.depth > MAX_EXPERIMENT_JSON_DEPTH) {
      return failure(`Experiment data exceeds JSON depth ${MAX_EXPERIMENT_JSON_DEPTH}.`);
    }
    const item = current.value;
    if (item === null || typeof item === "string" || typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item))) continue;
    if (typeof item !== "object") return failure(`${current.path} contains a non-JSON value.`);
    if (seen.has(item)) return failure("Experiment data contains a cyclic reference.");
    seen.add(item);
    if (Array.isArray(item)) {
      for (let index = item.length - 1; index >= 0; index -= 1) {
        stack.push({ value: item[index], depth: current.depth + 1, path: `${current.path}[${index}]` });
      }
      continue;
    }
    const record = item as Record<string, unknown>;
    for (const [key, child] of Object.entries(record)) {
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        return failure(`${current.path} contains unsafe key '${key}'.`);
      }
      stack.push({ value: child, depth: current.depth + 1, path: `${current.path}.${key}` });
    }
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return failure("Experiment data is not serializable JSON.");
  }
  if (new TextEncoder().encode(serialized).byteLength > MAX_EXPERIMENT_FILE_BYTES) {
    return failure(`Experiment file exceeds ${MAX_EXPERIMENT_FILE_BYTES} bytes.`);
  }
  return { ok: true };
}

function isFiniteInRange(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= minimum &&
    value <= maximum
  );
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isCollisionPolicy(
  value: unknown
): value is NonNullable<UniverseParams["collisionPolicy"]> {
  return (
    value === "pass-through" ||
    value === "merge" ||
    value === "elastic" ||
    value === "inelastic" ||
    value === "absorb"
  );
}

function isIntegrator(value: unknown): value is NonNullable<UniverseParams["integrator"]> {
  return value === "velocity-verlet" || value === "rk4";
}

function isAccuracyMode(
  value: unknown
): value is NonNullable<UniverseParams["accuracyMode"]> {
  return (
    value === "interactive" ||
    value === "precision" ||
    value === "large-system" ||
    value === "analysis"
  );
}

function isValidIsoDate(value: string): boolean {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toISOString() === value;
}

function failure(error: string): { ok: false; error: string } {
  return { ok: false, error };
}
