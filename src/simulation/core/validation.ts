import { RK4_DEFINITION, VELOCITY_VERLET_DEFINITION } from "../integrators/types";
import {
  ACTIVE_FINITE_BURN_SCHEMA_VERSION,
  PROPULSION_RELATIVE_TOLERANCE,
  SIMULATION_SCHEMA_VERSION,
  type SimulationDefinition,
} from "./contracts";

export interface SimulationValidationIssue {
  readonly path: string;
  readonly message: string;
}

export class SimulationValidationError extends Error {
  public constructor(public readonly issues: readonly SimulationValidationIssue[]) {
    super(issues.map((issue) => `${issue.path}: ${issue.message}`).join(" "));
    this.name = "SimulationValidationError";
  }
}

export const MAX_PERSISTED_SIMULATION_BODIES = 5_000;
export const MAX_PERSISTED_EVENT_PAIRS = 10_000;
export const MAX_PERSISTED_TRAIL_CAPACITY = 2_000;
export const MAX_PERSISTED_EVENT_HISTORY = 5_000;
export const MAX_PERSISTED_SUBSTEPS = 1_024;
export const MAX_PERSISTED_STEPS_PER_FRAME = 4_096;
export const MAX_PERSISTED_CATCH_UP_SECONDS = 3_600;
export const MAX_PERSISTED_TIMESTEP = 1_000_000_000;
export const MAX_ACTIVE_FINITE_BURNS = 512;

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finitePositive(value: unknown): value is number {
  return finite(value) && value > 0;
}

function finiteNonNegative(value: unknown): value is number {
  return finite(value) && value >= 0;
}

function safeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function exactKeys(
  value: UnknownRecord,
  required: readonly string[],
  optional: readonly string[],
  path: string,
  issues: SimulationValidationIssue[],
): void {
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) issues.push({ path: `${path}.${key}`, message: "is not a supported key" });
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) issues.push({ path: `${path}.${key}`, message: "is required" });
  }
}

function validateVec2(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object with finite x and y coordinates" });
    return;
  }
  exactKeys(value, ["x", "y"], [], path, issues);
  if (!finite(value.x)) issues.push({ path: `${path}.x`, message: "must be finite" });
  if (!finite(value.y)) issues.push({ path: `${path}.y`, message: "must be finite" });
}

export function validateActiveFiniteBurn(
  burn: unknown,
  path = "activeFiniteBurn",
): readonly SimulationValidationIssue[] {
  const issues: SimulationValidationIssue[] = [];
  if (!record(burn)) return [{ path, message: "must be an object" }];
  exactKeys(
    burn,
    [
      "schemaVersion", "id", "maneuverId", "executionId", "bodyId",
      "inertialThrust", "effectiveExhaustVelocity", "massFlowRate", "minimumMass", "startStep",
      "endStepExclusive",
    ],
    [],
    path,
    issues,
  );
  if (burn.schemaVersion !== ACTIVE_FINITE_BURN_SCHEMA_VERSION) {
    issues.push({ path: `${path}.schemaVersion`, message: "is not supported" });
  }
  for (const key of ["id", "maneuverId", "executionId", "bodyId"] as const) {
    if (!identifier(burn[key])) {
      issues.push({ path: `${path}.${key}`, message: "must be a bounded portable identifier" });
    }
  }
  validateVec2(burn.inertialThrust, `${path}.inertialThrust`, issues);
  if (record(burn.inertialThrust) && finite(burn.inertialThrust.x) &&
    finite(burn.inertialThrust.y) && burn.inertialThrust.x === 0 &&
    burn.inertialThrust.y === 0) {
    issues.push({ path: `${path}.inertialThrust`, message: "must be non-zero" });
  }
  if (record(burn.inertialThrust) && finite(burn.inertialThrust.x) &&
    finite(burn.inertialThrust.y) &&
    !Number.isFinite(Math.hypot(burn.inertialThrust.x, burn.inertialThrust.y))) {
    issues.push({ path: `${path}.inertialThrust`, message: "must have a finite magnitude" });
  }
  if (!finitePositive(burn.massFlowRate)) {
    issues.push({ path: `${path}.massFlowRate`, message: "must be finite and greater than zero" });
  }
  if (!finitePositive(burn.effectiveExhaustVelocity)) {
    issues.push({ path: `${path}.effectiveExhaustVelocity`, message: "must be finite and greater than zero" });
  }
  if (record(burn.inertialThrust) && finite(burn.inertialThrust.x) &&
    finite(burn.inertialThrust.y) && finitePositive(burn.massFlowRate) &&
    finitePositive(burn.effectiveExhaustVelocity)) {
    const expectedFlow = Math.hypot(burn.inertialThrust.x, burn.inertialThrust.y) /
      burn.effectiveExhaustVelocity;
    if (!relativeAgreement(burn.massFlowRate, expectedFlow, PROPULSION_RELATIVE_TOLERANCE)) {
      issues.push({
        path: `${path}.massFlowRate`,
        message: "must equal thrust magnitude divided by effective exhaust velocity",
      });
    }
  }
  if (!finitePositive(burn.minimumMass)) {
    issues.push({ path: `${path}.minimumMass`, message: "must be finite and greater than zero" });
  }
  if (!safeNonNegativeInteger(burn.startStep)) {
    issues.push({ path: `${path}.startStep`, message: "must be a non-negative safe integer" });
  }
  if (!safeNonNegativeInteger(burn.endStepExclusive)) {
    issues.push({ path: `${path}.endStepExclusive`, message: "must be a non-negative safe integer" });
  }
  if (safeNonNegativeInteger(burn.startStep) &&
    safeNonNegativeInteger(burn.endStepExclusive) &&
    burn.endStepExclusive <= burn.startStep) {
    issues.push({ path: `${path}.endStepExclusive`, message: "must be greater than startStep" });
  }
  return issues;
}

function relativeAgreement(left: number, right: number, tolerance: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  const scale = Math.max(Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= tolerance * scale;
}

export function validateSimulationBody(
  body: unknown,
  path = "body",
): readonly SimulationValidationIssue[] {
  const issues: SimulationValidationIssue[] = [];
  if (!record(body)) return [{ path, message: "must be an object" }];
  exactKeys(
    body,
    ["id", "mass", "radius", "position", "velocity"],
    ["label", "fixed", "absorber", "restitution", "dragCoefficient", "thrust", "density"],
    path,
    issues,
  );
  if (!identifier(body.id)) issues.push({ path: `${path}.id`, message: "must be a bounded portable identifier" });
  if (body.label !== undefined && (typeof body.label !== "string" || body.label.length > 160)) {
    issues.push({ path: `${path}.label`, message: "must be a string no longer than 160 characters" });
  }
  if (!finitePositive(body.mass)) issues.push({ path: `${path}.mass`, message: "must be finite and greater than zero" });
  if (!finitePositive(body.radius)) issues.push({ path: `${path}.radius`, message: "must be finite and greater than zero" });
  validateVec2(body.position, `${path}.position`, issues);
  validateVec2(body.velocity, `${path}.velocity`, issues);
  if (body.thrust !== undefined) validateVec2(body.thrust, `${path}.thrust`, issues);
  if (body.fixed !== undefined && typeof body.fixed !== "boolean") issues.push({ path: `${path}.fixed`, message: "must be boolean" });
  if (body.absorber !== undefined && typeof body.absorber !== "boolean") issues.push({ path: `${path}.absorber`, message: "must be boolean" });
  if (body.dragCoefficient !== undefined && !finiteNonNegative(body.dragCoefficient)) {
    issues.push({ path: `${path}.dragCoefficient`, message: "must be finite and non-negative" });
  }
  if (body.restitution !== undefined && (!finiteNonNegative(body.restitution) || body.restitution > 1)) {
    issues.push({ path: `${path}.restitution`, message: "must be in the range [0, 1]" });
  }
  if (body.density !== undefined && !finitePositive(body.density)) {
    issues.push({ path: `${path}.density`, message: "must be finite and greater than zero" });
  }
  return issues;
}

function validateForceModel(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["gravity"], ["drag"], path, issues);
  if (!record(value.gravity)) {
    issues.push({ path: `${path}.gravity`, message: "must be an object" });
  } else {
    exactKeys(value.gravity, ["kind", "strength", "exponent", "softening"], [], `${path}.gravity`, issues);
    if (value.gravity.kind !== "gravity") issues.push({ path: `${path}.gravity.kind`, message: "must be 'gravity'" });
    if (!finite(value.gravity.strength)) issues.push({ path: `${path}.gravity.strength`, message: "must be finite" });
    if (!finitePositive(value.gravity.exponent)) issues.push({ path: `${path}.gravity.exponent`, message: "must be finite and greater than zero" });
    if (!finiteNonNegative(value.gravity.softening)) issues.push({ path: `${path}.gravity.softening`, message: "must be finite and non-negative" });
  }
  if (value.drag !== undefined) {
    if (!record(value.drag)) {
      issues.push({ path: `${path}.drag`, message: "must be an object" });
    } else {
      exactKeys(value.drag, ["kind", "coefficient", "model"], [], `${path}.drag`, issues);
      if (value.drag.kind !== "drag") issues.push({ path: `${path}.drag.kind`, message: "must be 'drag'" });
      if (!finiteNonNegative(value.drag.coefficient)) issues.push({ path: `${path}.drag.coefficient`, message: "must be finite and non-negative" });
      if (value.drag.model !== "linear" && value.drag.model !== "quadratic") {
        issues.push({ path: `${path}.drag.model`, message: "must be 'linear' or 'quadratic'" });
      }
    }
  }
}

function validateCollisionPolicy(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  if (value.type === "merge") {
    exactKeys(value, ["type", "survivor"], [], path, issues);
    if (value.survivor !== "lowest-id" && value.survivor !== "heaviest") {
      issues.push({ path: `${path}.survivor`, message: "is not supported" });
    }
  } else if (value.type === "elastic") {
    exactKeys(value, ["type"], ["restitution"], path, issues);
    if (value.restitution !== undefined && (!finiteNonNegative(value.restitution) || value.restitution > 1)) {
      issues.push({ path: `${path}.restitution`, message: "must be in the range [0, 1]" });
    }
  } else if (["pass-through", "inelastic", "absorb"].includes(String(value.type))) {
    exactKeys(value, ["type"], [], path, issues);
  } else {
    issues.push({ path: `${path}.type`, message: "is not a supported collision policy" });
  }
}

function validateIntegrator(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["id", "label", "order", "symplectic", "description"], [], path, issues);
  const supported = value.id === "velocity-verlet" ? VELOCITY_VERLET_DEFINITION : value.id === "rk4" ? RK4_DEFINITION : null;
  if (!supported) {
    issues.push({ path: `${path}.id`, message: "is not a supported integrator" });
    return;
  }
  for (const key of ["label", "order", "symplectic", "description"] as const) {
    if (value[key] !== supported[key]) {
      issues.push({ path: `${path}.${key}`, message: `contradicts the supported '${supported.id}' definition` });
    }
  }
}

export function validateSimulationDefinition(
  definition: unknown,
): readonly SimulationValidationIssue[] {
  const issues: SimulationValidationIssue[] = [];
  if (!record(definition)) return [{ path: "definition", message: "must be an object" }];
  exactKeys(definition, ["schemaVersion", "id", "bodies", "forceModel", "collisionPolicy", "integrator", "runtime", "events", "trails", "limits"], [], "definition", issues);
  if (definition.schemaVersion !== SIMULATION_SCHEMA_VERSION) issues.push({ path: "schemaVersion", message: "is not supported" });
  if (!identifier(definition.id)) issues.push({ path: "id", message: "must be a bounded portable identifier" });

  let maxBodies: number | null = null;
  if (!record(definition.limits)) {
    issues.push({ path: "limits", message: "must be an object" });
  } else {
    exactKeys(definition.limits, ["maxBodies", "maxEventHistory"], [], "limits", issues);
    if (!safeNonNegativeInteger(definition.limits.maxBodies) || definition.limits.maxBodies < 1 || definition.limits.maxBodies > MAX_PERSISTED_SIMULATION_BODIES) {
      issues.push({ path: "limits.maxBodies", message: `must be an integer in [1, ${MAX_PERSISTED_SIMULATION_BODIES}]` });
    } else maxBodies = definition.limits.maxBodies;
    if (!safeNonNegativeInteger(definition.limits.maxEventHistory) || definition.limits.maxEventHistory < 1 || definition.limits.maxEventHistory > MAX_PERSISTED_EVENT_HISTORY) {
      issues.push({ path: "limits.maxEventHistory", message: `must be an integer in [1, ${MAX_PERSISTED_EVENT_HISTORY}]` });
    }
  }

  if (!Array.isArray(definition.bodies) || definition.bodies.length > MAX_PERSISTED_SIMULATION_BODIES) {
    issues.push({ path: "bodies", message: "must be a bounded array" });
  } else {
    if (maxBodies !== null && definition.bodies.length > maxBodies) issues.push({ path: "bodies", message: "exceeds the configured body limit" });
    const ids = new Set<string>();
    definition.bodies.forEach((body, index) => {
      issues.push(...validateSimulationBody(body, `bodies[${index}]`));
      if (record(body) && typeof body.id === "string") {
        if (ids.has(body.id)) issues.push({ path: `bodies[${index}].id`, message: "must be unique" });
        ids.add(body.id);
      }
    });
  }
  validateForceModel(definition.forceModel, "forceModel", issues);
  validateCollisionPolicy(definition.collisionPolicy, "collisionPolicy", issues);
  validateIntegrator(definition.integrator, "integrator", issues);

  if (!record(definition.runtime)) {
    issues.push({ path: "runtime", message: "must be an object" });
  } else {
    exactKeys(definition.runtime, ["timestep", "substeps", "maxStepsPerFrame", "maxCatchUpSeconds", "accuracyMode"], [], "runtime", issues);
    if (!finitePositive(definition.runtime.timestep) || definition.runtime.timestep > MAX_PERSISTED_TIMESTEP) issues.push({ path: "runtime.timestep", message: `must be finite and in (0, ${MAX_PERSISTED_TIMESTEP}]` });
    if (!safeNonNegativeInteger(definition.runtime.substeps) || definition.runtime.substeps < 1 || definition.runtime.substeps > MAX_PERSISTED_SUBSTEPS) issues.push({ path: "runtime.substeps", message: `must be an integer in [1, ${MAX_PERSISTED_SUBSTEPS}]` });
    if (!safeNonNegativeInteger(definition.runtime.maxStepsPerFrame) || definition.runtime.maxStepsPerFrame < 1 || definition.runtime.maxStepsPerFrame > MAX_PERSISTED_STEPS_PER_FRAME) issues.push({ path: "runtime.maxStepsPerFrame", message: `must be an integer in [1, ${MAX_PERSISTED_STEPS_PER_FRAME}]` });
    if (!finitePositive(definition.runtime.maxCatchUpSeconds) || definition.runtime.maxCatchUpSeconds > MAX_PERSISTED_CATCH_UP_SECONDS) issues.push({ path: "runtime.maxCatchUpSeconds", message: `must be finite and in (0, ${MAX_PERSISTED_CATCH_UP_SECONDS}]` });
    if (!["interactive", "precision", "large-system", "analysis"].includes(String(definition.runtime.accuracyMode))) issues.push({ path: "runtime.accuracyMode", message: "is not supported" });
  }

  if (!record(definition.events)) {
    issues.push({ path: "events", message: "must be an object" });
  } else {
    exactKeys(definition.events, ["escapeDistance", "captureDistance", "numericalDriftTolerance", "hysteresisRatio", "maxTrackedPairs"], [], "events", issues);
    if (!finitePositive(definition.events.escapeDistance)) issues.push({ path: "events.escapeDistance", message: "must be finite and greater than zero" });
    if (!finitePositive(definition.events.captureDistance)) issues.push({ path: "events.captureDistance", message: "must be finite and greater than zero" });
    if (!finiteNonNegative(definition.events.numericalDriftTolerance)) issues.push({ path: "events.numericalDriftTolerance", message: "must be finite and non-negative" });
    if (!finite(definition.events.hysteresisRatio) || definition.events.hysteresisRatio <= 0 || definition.events.hysteresisRatio >= 1) issues.push({ path: "events.hysteresisRatio", message: "must be greater than zero and less than one" });
    if (!safeNonNegativeInteger(definition.events.maxTrackedPairs) || definition.events.maxTrackedPairs < 1 || definition.events.maxTrackedPairs > MAX_PERSISTED_EVENT_PAIRS) issues.push({ path: "events.maxTrackedPairs", message: `must be an integer in [1, ${MAX_PERSISTED_EVENT_PAIRS}]` });
  }

  if (!record(definition.trails)) {
    issues.push({ path: "trails", message: "must be an object" });
  } else {
    exactKeys(definition.trails, ["capacity", "sampleEverySteps"], [], "trails", issues);
    if (!safeNonNegativeInteger(definition.trails.capacity) || definition.trails.capacity < 1 || definition.trails.capacity > MAX_PERSISTED_TRAIL_CAPACITY) issues.push({ path: "trails.capacity", message: `must be an integer in [1, ${MAX_PERSISTED_TRAIL_CAPACITY}]` });
    if (!safeNonNegativeInteger(definition.trails.sampleEverySteps) || definition.trails.sampleEverySteps < 1) issues.push({ path: "trails.sampleEverySteps", message: "must be a positive safe integer" });
  }
  return issues;
}

function validateConservation(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["kineticEnergy", "potentialEnergy", "totalEnergy", "linearMomentum", "angularMomentum", "centerOfMass", "potentialReference"], [], path, issues);
  for (const key of ["kineticEnergy", "potentialEnergy", "totalEnergy", "angularMomentum"] as const) {
    if (!finite(value[key])) issues.push({ path: `${path}.${key}`, message: "must be finite" });
  }
  validateVec2(value.linearMomentum, `${path}.linearMomentum`, issues);
  validateVec2(value.centerOfMass, `${path}.centerOfMass`, issues);
  if (value.potentialReference !== "zero-at-infinity" && value.potentialReference !== "arbitrary") issues.push({ path: `${path}.potentialReference`, message: "is not supported" });
}

function validateMetrics(value: unknown, path: string, issues: SimulationValidationIssue[]): void {
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["conservation", "baseline", "energyDrift", "momentumDrift", "angularMomentumDrift", "conservationExpected"], [], path, issues);
  validateConservation(value.conservation, `${path}.conservation`, issues);
  validateConservation(value.baseline, `${path}.baseline`, issues);
  for (const key of ["energyDrift", "momentumDrift", "angularMomentumDrift"] as const) {
    if (!finiteNonNegative(value[key])) issues.push({ path: `${path}.${key}`, message: "must be finite and non-negative" });
  }
  if (typeof value.conservationExpected !== "boolean") issues.push({ path: `${path}.conservationExpected`, message: "must be boolean" });
}

function validateIdSet(value: unknown, path: string, bodyIds: ReadonlySet<string>, issues: SimulationValidationIssue[]): void {
  if (!Array.isArray(value) || value.length > MAX_PERSISTED_SIMULATION_BODIES) {
    issues.push({ path, message: "must be a bounded array" });
    return;
  }
  const seen = new Set<string>();
  value.forEach((id, index) => {
    if (!identifier(id)) issues.push({ path: `${path}[${index}]`, message: "must be a bounded portable identifier" });
    else {
      if (seen.has(id)) issues.push({ path: `${path}[${index}]`, message: "must be unique" });
      if (!bodyIds.has(id)) issues.push({ path: `${path}[${index}]`, message: "must refer to a live body" });
      seen.add(id);
    }
  });
}

function validateDetector(value: unknown, bodyIds: ReadonlySet<string>, maximumPairs: number, issues: SimulationValidationIssue[]): void {
  const path = "snapshot.eventDetectorState";
  if (!record(value)) {
    issues.push({ path, message: "must be an object" });
    return;
  }
  exactKeys(value, ["pairs", "escapedBodyIds", "capturedBodyIds", "toleranceExceeded"], [], path, issues);
  if (typeof value.toleranceExceeded !== "boolean") issues.push({ path: `${path}.toleranceExceeded`, message: "must be boolean" });
  validateIdSet(value.escapedBodyIds, `${path}.escapedBodyIds`, bodyIds, issues);
  validateIdSet(value.capturedBodyIds, `${path}.capturedBodyIds`, bodyIds, issues);
  if (!record(value.pairs) || Object.keys(value.pairs).length > maximumPairs) {
    issues.push({ path: `${path}.pairs`, message: "must be a bounded pair-history record" });
    return;
  }
  for (const [key, history] of Object.entries(value.pairs)) {
    const pairPath = `${path}.pairs[${JSON.stringify(key)}]`;
    const ids = key.split("\u0000");
    if (ids.length !== 2 || ids[0] === ids[1] || ids.some((id) => !bodyIds.has(id)) || [...ids].sort().join("\u0000") !== key) {
      issues.push({ path: pairPath, message: "must identify two distinct live bodies in stable order" });
    }
    if (!record(history)) {
      issues.push({ path: pairPath, message: "must be an object" });
      continue;
    }
    exactKeys(history, ["distance", "radialVelocity"], [], pairPath, issues);
    if (!finiteNonNegative(history.distance)) issues.push({ path: `${pairPath}.distance`, message: "must be finite and non-negative" });
    if (!finite(history.radialVelocity)) issues.push({ path: `${pairPath}.radialVelocity`, message: "must be finite" });
  }
}

function validateTrails(value: unknown, bodyIds: ReadonlySet<string>, expectedCapacity: number | null, snapshotTime: number | null, issues: SimulationValidationIssue[]): void {
  const path = "snapshot.trails";
  if (!record(value) || Object.keys(value).length > MAX_PERSISTED_SIMULATION_BODIES) {
    issues.push({ path, message: "must be a bounded body-trail record" });
    return;
  }
  const keys = Object.keys(value);
  if (keys.length !== bodyIds.size || keys.some((id) => !bodyIds.has(id))) issues.push({ path, message: "keys must correspond exactly to live bodies" });
  for (const [bodyId, trail] of Object.entries(value)) {
    const trailPath = `${path}[${JSON.stringify(bodyId)}]`;
    if (!record(trail)) {
      issues.push({ path: trailPath, message: "must be an object" });
      continue;
    }
    exactKeys(trail, ["capacity", "head", "size", "points"], [], trailPath, issues);
    const capacity = safeNonNegativeInteger(trail.capacity) && trail.capacity >= 1 && trail.capacity <= MAX_PERSISTED_TRAIL_CAPACITY ? trail.capacity : null;
    if (capacity === null) issues.push({ path: `${trailPath}.capacity`, message: `must be an integer in [1, ${MAX_PERSISTED_TRAIL_CAPACITY}]` });
    if (capacity !== null && expectedCapacity !== null && capacity !== expectedCapacity) issues.push({ path: `${trailPath}.capacity`, message: "must agree with the simulation trail definition" });
    if (capacity === null || !safeNonNegativeInteger(trail.head) || trail.head >= capacity) issues.push({ path: `${trailPath}.head`, message: "must be a valid ring-buffer index" });
    if (capacity === null || !safeNonNegativeInteger(trail.size) || trail.size > capacity) issues.push({ path: `${trailPath}.size`, message: "must fit the ring-buffer capacity" });
    if (!Array.isArray(trail.points) || capacity === null || trail.points.length !== capacity) {
      issues.push({ path: `${trailPath}.points`, message: "length must agree with trail capacity" });
      continue;
    }
    let nonNull = 0;
    trail.points.forEach((point, index) => {
      if (point === null) return;
      nonNull += 1;
      const pointPath = `${trailPath}.points[${index}]`;
      if (!record(point)) {
        issues.push({ path: pointPath, message: "must be null or a trail-point object" });
        return;
      }
      exactKeys(point, ["time", "position"], [], pointPath, issues);
      if (!finiteNonNegative(point.time)) issues.push({ path: `${pointPath}.time`, message: "must be finite and non-negative" });
      if (finite(point.time) && snapshotTime !== null && point.time > snapshotTime) issues.push({ path: `${pointPath}.time`, message: "cannot exceed snapshot time" });
      validateVec2(point.position, `${pointPath}.position`, issues);
    });
    if (safeNonNegativeInteger(trail.size) && nonNull !== trail.size) issues.push({ path: `${trailPath}.size`, message: "must equal the non-null trail-point count" });
    if (capacity !== null && safeNonNegativeInteger(trail.size) && safeNonNegativeInteger(trail.head) && trail.head < capacity) {
      const size = trail.size;
      if (size < capacity && trail.head !== size) {
        issues.push({ path: `${trailPath}.head`, message: "must equal size until the ring buffer reaches capacity" });
      }
      if (size < capacity && trail.points.some((point, index) => index < size ? point === null : point !== null)) {
        issues.push({ path: `${trailPath}.points`, message: "must use an occupied prefix followed by null slots until capacity is reached" });
      }
      const first = size === capacity ? trail.head : 0;
      let previous = -Infinity;
      for (let offset = 0; offset < size; offset += 1) {
        const point = trail.points[(first + offset) % capacity];
        if (!record(point) || !finite(point.time)) continue;
        if (point.time < previous) issues.push({ path: trailPath, message: "chronological trail samples cannot move backward" });
        previous = point.time;
      }
    }
  }
}

function validateActiveFiniteBurnState(
  value: unknown,
  bodiesById: ReadonlyMap<string, UnknownRecord>,
  snapshotStep: number | null,
  issues: SimulationValidationIssue[],
): void {
  const path = "snapshot.activeFiniteBurns";
  if (!Array.isArray(value) || value.length > MAX_ACTIVE_FINITE_BURNS) {
    issues.push({ path, message: `must be an array containing at most ${MAX_ACTIVE_FINITE_BURNS} burns` });
    return;
  }
  const burnIds = new Set<string>();
  const bodyIds = new Set<string>();
  let previousOrderKey: string | null = null;
  value.forEach((burn, index) => {
    const burnPath = `${path}[${index}]`;
    issues.push(...validateActiveFiniteBurn(burn, burnPath));
    if (!record(burn)) return;
    if (typeof burn.bodyId === "string" && typeof burn.id === "string") {
      const orderKey = `${burn.bodyId}\u0000${burn.id}`;
      if (previousOrderKey !== null && orderKey <= previousOrderKey) {
        issues.push({ path: burnPath, message: "must use stable body-id and burn-id ordering" });
      }
      previousOrderKey = orderKey;
    }
    if (typeof burn.id === "string") {
      if (burnIds.has(burn.id)) issues.push({ path: `${burnPath}.id`, message: "must be unique" });
      burnIds.add(burn.id);
    }
    if (typeof burn.bodyId === "string") {
      if (bodyIds.has(burn.bodyId)) {
        issues.push({ path: `${burnPath}.bodyId`, message: "cannot have more than one active burn" });
      }
      bodyIds.add(burn.bodyId);
      const body = bodiesById.get(burn.bodyId);
      if (!body) {
        issues.push({ path: `${burnPath}.bodyId`, message: "must refer to a live body" });
      } else {
        if (body.fixed === true) {
          issues.push({ path: `${burnPath}.bodyId`, message: "cannot refer to a fixed body" });
        }
        if (record(body.thrust) && finite(body.thrust.x) && finite(body.thrust.y) &&
          (body.thrust.x !== 0 || body.thrust.y !== 0)) {
          issues.push({ path: `${burnPath}.bodyId`, message: "cannot also use body-level continuous thrust" });
        }
        if (finite(body.mass) && finite(burn.minimumMass) && body.mass <= burn.minimumMass) {
          issues.push({ path: `${burnPath}.minimumMass`, message: "must be below the current live body mass" });
        }
      }
    }
    if (snapshotStep !== null && safeNonNegativeInteger(burn.startStep) &&
      safeNonNegativeInteger(burn.endStepExclusive) &&
      (burn.startStep > snapshotStep || snapshotStep >= burn.endStepExclusive)) {
      issues.push({ path: burnPath, message: "must be active at the snapshot core step" });
    }
  });
}

export function validateSimulationSnapshot(
  snapshot: unknown,
  definition?: unknown,
): readonly SimulationValidationIssue[] {
  const issues: SimulationValidationIssue[] = [];
  if (!record(snapshot)) return [{ path: "snapshot", message: "must be an object" }];
  exactKeys(snapshot, ["schemaVersion", "time", "step", "bodies", "selectedBodyIds", "metrics", "eventDetectorState", "trails", "activeFiniteBurns"], [], "snapshot", issues);
  if (snapshot.schemaVersion !== SIMULATION_SCHEMA_VERSION) issues.push({ path: "snapshot.schemaVersion", message: "is not supported" });
  if (!finiteNonNegative(snapshot.time)) issues.push({ path: "snapshot.time", message: "must be finite and non-negative" });
  if (!safeNonNegativeInteger(snapshot.step)) issues.push({ path: "snapshot.step", message: "must be a non-negative safe integer" });
  const definitionRecord = record(definition) ? definition : null;
  const configuredBodyLimit = definitionRecord && record(definitionRecord.limits) && safeNonNegativeInteger(definitionRecord.limits.maxBodies) ? definitionRecord.limits.maxBodies : MAX_PERSISTED_SIMULATION_BODIES;
  const bodyIds = new Set<string>();
  const bodiesById = new Map<string, UnknownRecord>();
  if (!Array.isArray(snapshot.bodies) || snapshot.bodies.length > Math.min(configuredBodyLimit, MAX_PERSISTED_SIMULATION_BODIES)) {
    issues.push({ path: "snapshot.bodies", message: "must be a bounded array" });
  } else {
    snapshot.bodies.forEach((body, index) => {
      issues.push(...validateSimulationBody(body, `snapshot.bodies[${index}]`));
      if (record(body) && typeof body.id === "string") {
        if (bodyIds.has(body.id)) issues.push({ path: `snapshot.bodies[${index}].id`, message: "must be unique" });
        bodyIds.add(body.id);
        bodiesById.set(body.id, body);
      }
    });
  }
  if (definitionRecord && Array.isArray(definitionRecord.bodies)) {
    const definitionIds = new Set(definitionRecord.bodies.flatMap((body) => record(body) && typeof body.id === "string" ? [body.id] : []));
    if (definitionIds.size !== bodyIds.size || [...definitionIds].some((id) => !bodyIds.has(id))) issues.push({ path: "snapshot.bodies", message: "body IDs must agree with the associated definition" });
  }
  validateIdSet(snapshot.selectedBodyIds, "snapshot.selectedBodyIds", bodyIds, issues);
  validateMetrics(snapshot.metrics, "snapshot.metrics", issues);
  const maximumPairs = definitionRecord && record(definitionRecord.events) && safeNonNegativeInteger(definitionRecord.events.maxTrackedPairs) ? Math.min(definitionRecord.events.maxTrackedPairs, MAX_PERSISTED_EVENT_PAIRS) : MAX_PERSISTED_EVENT_PAIRS;
  validateDetector(snapshot.eventDetectorState, bodyIds, maximumPairs, issues);
  const expectedCapacity = definitionRecord && record(definitionRecord.trails) && safeNonNegativeInteger(definitionRecord.trails.capacity) ? definitionRecord.trails.capacity : null;
  validateTrails(snapshot.trails, bodyIds, expectedCapacity, finiteNonNegative(snapshot.time) ? snapshot.time : null, issues);
  validateActiveFiniteBurnState(
    snapshot.activeFiniteBurns,
    bodiesById,
    safeNonNegativeInteger(snapshot.step) ? snapshot.step : null,
    issues,
  );
  return issues;
}

export function assertValidSimulationDefinition(definition: SimulationDefinition): void {
  const issues = validateSimulationDefinition(definition);
  if (issues.length > 0) throw new SimulationValidationError(issues);
}
