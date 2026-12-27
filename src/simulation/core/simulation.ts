import {
  calculateConservationDrift,
  calculateConservationMetrics,
  isFiniteConservationMetrics,
} from "../../mathematics/conservation";
import { add, magnitude, scale } from "../../mathematics/vectors";
import { resolveCollisions } from "../collisions/policies";
import {
  createEmptyEventDetectorState,
  detectSimulationEvents,
  stableEventId,
} from "../events";
import { hasDrag, computeAccelerations } from "../forces/gravity";
import { getIntegrator } from "../integrators";
import type {
  ActiveFiniteBurn,
  CommandApplicationResult,
  SimulationBody,
  SimulationCommand,
  SimulationDefinition,
  SimulationEvent,
  SimulationMetrics,
  SimulationSnapshot,
  SimulationStepResult,
} from "./contracts";
import {
  PROPULSION_RELATIVE_TOLERANCE,
  SIMULATION_SCHEMA_VERSION,
} from "./contracts";
import { appendTrails, initializeTrails } from "./trails";
import {
  assertValidSimulationDefinition,
  SimulationValidationError,
  validateActiveFiniteBurn,
  validateSimulationBody,
} from "./validation";

const COMMAND_SOURCE = "orbital-lab.commands/1" as const;
const CONSERVATION_EPSILON = 1e-12;

export interface SimulationSnapshotSeed {
  readonly time?: number;
  /** Core microstep count, not the UI's outer logical-step count. */
  readonly step?: number;
}

function compareBodiesById(left: SimulationBody, right: SimulationBody): number {
  return left.id.localeCompare(right.id);
}

function cloneBody(body: SimulationBody): SimulationBody {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {}),
  };
}

function stableBodies(bodies: readonly SimulationBody[]): readonly SimulationBody[] {
  return bodies.map(cloneBody).sort(compareBodiesById);
}

function collisionPolicyConservesEnergy(
  definition: SimulationDefinition,
  bodies: readonly SimulationBody[],
): boolean {
  const policy = definition.collisionPolicy;
  if (policy.type === "pass-through") return true;
  if (policy.type !== "elastic") return false;
  if (policy.restitution !== undefined) {
    return Math.abs(policy.restitution - 1) <= CONSERVATION_EPSILON;
  }
  return bodies.every(
    (body) => Math.abs((body.restitution ?? 1) - 1) <= CONSERVATION_EPSILON,
  );
}

function isConservative(definition: SimulationDefinition, bodies: readonly SimulationBody[]): boolean {
  return (
    !hasDrag(definition.forceModel) &&
    collisionPolicyConservesEnergy(definition, bodies) &&
    bodies.every(
      (body) =>
        !body.fixed &&
        (!body.thrust || magnitude(body.thrust) === 0),
    )
  );
}

export function calculateSimulationMetrics(
  bodies: readonly SimulationBody[],
  definition: SimulationDefinition,
  baseline = calculateConservationMetrics(bodies, definition.forceModel.gravity),
  hasActiveFiniteBurn = false,
): SimulationMetrics {
  const conservation = calculateConservationMetrics(bodies, definition.forceModel.gravity);
  const drift = calculateConservationDrift(baseline, conservation);
  return {
    conservation,
    baseline,
    energyDrift: drift.energy,
    momentumDrift: drift.momentum,
    angularMomentumDrift: drift.angularMomentum,
    conservationExpected: !hasActiveFiniteBurn && isConservative(definition, bodies),
  };
}

export function createSimulationSnapshot(
  definition: SimulationDefinition,
  selectedBodyIds: readonly string[] = [],
  seed: SimulationSnapshotSeed = {},
): SimulationSnapshot {
  assertValidSimulationDefinition(definition);
  const time = seed.time ?? 0;
  const step = seed.step ?? 0;
  if (!Number.isFinite(time) || time < 0) {
    throw new SimulationValidationError([
      { path: "snapshot.time", message: "must be a finite non-negative number" },
    ]);
  }
  if (!Number.isSafeInteger(step) || step < 0) {
    throw new SimulationValidationError([
      { path: "snapshot.step", message: "must be a non-negative safe integer" },
    ]);
  }

  const bodies = stableBodies(definition.bodies);
  const metrics = calculateSimulationMetrics(bodies, definition);
  const bodyIds = new Set(bodies.map((body) => body.id));
  return {
    schemaVersion: SIMULATION_SCHEMA_VERSION,
    time,
    step,
    bodies,
    selectedBodyIds: [...new Set(selectedBodyIds)].filter((id) => bodyIds.has(id)).sort(),
    metrics,
    eventDetectorState: createEmptyEventDetectorState(),
    trails: initializeTrails(bodies, definition.trails.capacity, time),
    activeFiniteBurns: [],
  };
}

/**
 * Establishes a fresh analysis baseline at the current time/step after an
 * intentional physical or model intervention. Historical detector/trail state
 * is deliberately restarted at the intervention boundary while timestamps
 * remain monotonic.
 */
export function rebaseSimulationSnapshot(
  snapshot: SimulationSnapshot,
  definition: SimulationDefinition,
  bodies: readonly SimulationBody[] = snapshot.bodies,
  selectedBodyIds: readonly string[] = snapshot.selectedBodyIds,
): SimulationSnapshot {
  const rebasedDefinition = { ...definition, bodies: stableBodies(bodies) };
  return createSimulationSnapshot(rebasedDefinition, selectedBodyIds, {
    time: snapshot.time,
    step: snapshot.step,
  });
}

function eventFromCommand(
  command: SimulationCommand,
  snapshot: SimulationSnapshot,
  type: SimulationEvent["type"],
  involvedBodyIds: readonly string[],
  explanation: string,
  measurements: Readonly<Record<string, number>> = {},
): SimulationEvent {
  return {
    id: `command:v1:${command.id}:${type}`,
    type,
    simulationTime: snapshot.time,
    involvedBodyIds: [...involvedBodyIds].sort(),
    measurements,
    explanation,
    source: COMMAND_SOURCE,
  };
}

function replaceSnapshotBodies(
  snapshot: SimulationSnapshot,
  definition: SimulationDefinition,
  bodies: readonly SimulationBody[],
  selectedBodyIds = snapshot.selectedBodyIds,
): SimulationSnapshot {
  return rebaseSimulationSnapshot(snapshot, definition, bodies, selectedBodyIds);
}

function bodyOrThrow(snapshot: SimulationSnapshot, bodyId: string): SimulationBody {
  const body = snapshot.bodies.find((candidate) => candidate.id === bodyId);
  if (!body) throw new SimulationValidationError([{ path: "bodyId", message: `unknown body '${bodyId}'` }]);
  return body;
}

function assertPortableCommandIdentifier(value: string, path: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value)) {
    throw new SimulationValidationError([{ path, message: "must be a bounded portable identifier" }]);
  }
}

function assertNoActiveBurns(snapshot: SimulationSnapshot, path: string): void {
  if (snapshot.activeFiniteBurns.length > 0) {
    throw new SimulationValidationError([{
      path,
      message: "requires active finite burns to be stopped explicitly first",
    }]);
  }
}

function cloneActiveFiniteBurn(burn: ActiveFiniteBurn): ActiveFiniteBurn {
  return { ...burn, inertialThrust: { ...burn.inertialThrust } };
}

function replaceBodyInSnapshot(
  snapshot: SimulationSnapshot,
  definition: SimulationDefinition,
  body: SimulationBody,
): SimulationSnapshot {
  return replaceSnapshotBodies(
    snapshot,
    definition,
    snapshot.bodies.map((candidate) => (candidate.id === body.id ? body : candidate)),
  );
}

/**
 * Applies a serializable edit or runtime command. Body edits affect the
 * snapshot only: the original definition plus this command log remains the
 * authoritative replay source. Configuration commands return a new definition.
 * Intentional physical/model changes establish a fresh conservation baseline.
 */
export function applySimulationCommand(
  definition: SimulationDefinition,
  snapshot: SimulationSnapshot,
  command: SimulationCommand,
): CommandApplicationResult {
  if (!command.id.trim()) {
    throw new SimulationValidationError([{ path: "command.id", message: "must be non-empty" }]);
  }

  let nextDefinition = definition;
  let nextSnapshot = snapshot;
  let events: readonly SimulationEvent[] = [];
  switch (command.type) {
    case "create-body": {
      assertNoActiveBurns(snapshot, "command.type");
      const issues = validateSimulationBody(command.body, "command.body");
      if (issues.length > 0) throw new SimulationValidationError(issues);
      if (snapshot.bodies.some((body) => body.id === command.body.id)) {
        throw new SimulationValidationError([{ path: "command.body.id", message: "already exists" }]);
      }
      if (snapshot.bodies.length >= definition.limits.maxBodies) {
        throw new SimulationValidationError([{ path: "command.body", message: "would exceed the body limit" }]);
      }
      nextSnapshot = replaceSnapshotBodies(snapshot, definition, [...snapshot.bodies, command.body]);
      events = [
        eventFromCommand(command, nextSnapshot, "body-creation", [command.body.id], "Body created; analysis baseline reset at the intervention time."),
      ];
      break;
    }
    case "delete-body": {
      assertNoActiveBurns(snapshot, "command.type");
      bodyOrThrow(snapshot, command.bodyId);
      nextSnapshot = replaceSnapshotBodies(
        snapshot,
        definition,
        snapshot.bodies.filter((body) => body.id !== command.bodyId),
      );
      events = [
        eventFromCommand(command, nextSnapshot, "body-deletion", [command.bodyId], "Body deleted; analysis baseline reset at the intervention time."),
      ];
      break;
    }
    case "replace-body": {
      assertNoActiveBurns(snapshot, "command.type");
      const issues = validateSimulationBody(command.body, "command.body");
      if (issues.length > 0) throw new SimulationValidationError(issues);
      bodyOrThrow(snapshot, command.body.id);
      nextSnapshot = replaceBodyInSnapshot(snapshot, definition, command.body);
      break;
    }
    case "set-body-fixed": {
      assertNoActiveBurns(snapshot, "command.type");
      const body = bodyOrThrow(snapshot, command.bodyId);
      nextSnapshot = replaceBodyInSnapshot(snapshot, definition, { ...body, fixed: command.fixed });
      break;
    }
    case "set-body-thrust": {
      assertNoActiveBurns(snapshot, "command.type");
      const body = bodyOrThrow(snapshot, command.bodyId);
      if (command.thrust && (!Number.isFinite(command.thrust.x) || !Number.isFinite(command.thrust.y))) {
        throw new SimulationValidationError([{ path: "command.thrust", message: "must contain finite coordinates" }]);
      }
      nextSnapshot = replaceBodyInSnapshot(snapshot, definition, {
        ...body,
        ...(command.thrust ? { thrust: { ...command.thrust } } : { thrust: undefined }),
      });
      break;
    }
    case "apply-impulse": {
      assertNoActiveBurns(snapshot, "command.type");
      const body = bodyOrThrow(snapshot, command.bodyId);
      if (!Number.isFinite(command.impulse.x) || !Number.isFinite(command.impulse.y)) {
        throw new SimulationValidationError([{ path: "command.impulse", message: "must contain finite coordinates" }]);
      }
      if (body.fixed) {
        throw new SimulationValidationError([{ path: "command.bodyId", message: "cannot impulse a fixed body" }]);
      }
      const nextBody = {
        ...body,
        velocity: add(body.velocity, scale(command.impulse, 1 / body.mass)),
      };
      nextSnapshot = replaceBodyInSnapshot(snapshot, definition, nextBody);
      events = [
        eventFromCommand(
          command,
          nextSnapshot,
          "impulse",
          [body.id],
          "Instantaneous impulse applied; a fresh analysis baseline begins at this intervention.",
          { magnitude: magnitude(command.impulse) },
        ),
      ];
      break;
    }
    case "apply-propulsive-impulse": {
      assertNoActiveBurns(snapshot, "command.type");
      assertPortableCommandIdentifier(command.maneuverId, "command.maneuverId");
      assertPortableCommandIdentifier(command.executionId, "command.executionId");
      const body = bodyOrThrow(snapshot, command.bodyId);
      if (!Number.isFinite(command.deltaVelocity.x) || !Number.isFinite(command.deltaVelocity.y)) {
        throw new SimulationValidationError([{
          path: "command.deltaVelocity",
          message: "must contain finite coordinates",
        }]);
      }
      if (body.fixed) {
        throw new SimulationValidationError([{
          path: "command.bodyId",
          message: "cannot propel a fixed body",
        }]);
      }
      if (!Number.isFinite(command.postBurnMass) || command.postBurnMass <= 0 ||
        command.postBurnMass > body.mass) {
        throw new SimulationValidationError([{
          path: "command.postBurnMass",
          message: "must be finite, greater than zero, and no greater than current mass",
        }]);
      }
      if (!Number.isFinite(command.effectiveExhaustVelocity) || command.effectiveExhaustVelocity <= 0) {
        throw new SimulationValidationError([{
          path: "command.effectiveExhaustVelocity",
          message: "must be finite and greater than zero",
        }]);
      }
      if (!Number.isFinite(command.minimumMass) || command.minimumMass <= 0 ||
        command.minimumMass > command.postBurnMass) {
        throw new SimulationValidationError([{
          path: "command.minimumMass",
          message: "must be finite, greater than zero, and no greater than postBurnMass",
        }]);
      }
      const deltaVelocityMagnitude = magnitude(command.deltaVelocity);
      const expectedPostBurnMass = body.mass * Math.exp(
        -deltaVelocityMagnitude / command.effectiveExhaustVelocity,
      );
      if (!relativeAgreement(
        command.postBurnMass,
        expectedPostBurnMass,
        PROPULSION_RELATIVE_TOLERANCE,
      )) {
        throw new SimulationValidationError([{
          path: "command.postBurnMass",
          message: "must agree with the declared effective exhaust velocity and ideal rocket equation",
        }]);
      }
      const propellantUsed = body.mass - command.postBurnMass;
      nextSnapshot = replaceBodyInSnapshot(snapshot, definition, {
        ...body,
        mass: command.postBurnMass,
        velocity: add(body.velocity, command.deltaVelocity),
      });
      events = [eventFromCommand(
        command,
        nextSnapshot,
        "impulse",
        [body.id],
        "Atomic propulsive impulse applied; velocity and propellant mass changed at one replay boundary.",
        {
          deltaVelocity: deltaVelocityMagnitude,
          propellantUsed,
          postBurnMass: command.postBurnMass,
          effectiveExhaustVelocity: command.effectiveExhaustVelocity,
        },
      )];
      break;
    }
    case "start-finite-burn": {
      const issues = validateActiveFiniteBurn(command.burn, "command.burn");
      if (issues.length > 0) throw new SimulationValidationError(issues);
      if (snapshot.activeFiniteBurns.some((burn) => burn.id === command.burn.id)) {
        throw new SimulationValidationError([{ path: "command.burn.id", message: "is already active" }]);
      }
      if (snapshot.activeFiniteBurns.some((burn) => burn.bodyId === command.burn.bodyId)) {
        throw new SimulationValidationError([{ path: "command.burn.bodyId", message: "already has an active burn" }]);
      }
      if (command.burn.startStep !== snapshot.step) {
        throw new SimulationValidationError([{
          path: "command.burn.startStep",
          message: "must equal the current snapshot core step",
        }]);
      }
      const body = bodyOrThrow(snapshot, command.burn.bodyId);
      if (body.fixed) {
        throw new SimulationValidationError([{ path: "command.burn.bodyId", message: "cannot propel a fixed body" }]);
      }
      if (body.thrust && magnitude(body.thrust) > 0) {
        throw new SimulationValidationError([{
          path: "command.burn.bodyId",
          message: "cannot combine a finite burn with body-level continuous thrust",
        }]);
      }
      if (command.burn.minimumMass >= body.mass) {
        throw new SimulationValidationError([{
          path: "command.burn.minimumMass",
          message: "must be below the current body mass",
        }]);
      }
      const burnMicrostepDuration = definition.runtime.timestep /
        definition.runtime.substeps;
      if (!Number.isFinite(command.burn.massFlowRate * burnMicrostepDuration) ||
        !Number.isFinite(command.burn.inertialThrust.x / body.mass) ||
        !Number.isFinite(command.burn.inertialThrust.y / body.mass)) {
        throw new SimulationValidationError([{
          path: "command.burn",
          message: "would produce a non-finite mass or acceleration in one core microstep",
        }]);
      }
      const rebased = rebaseSimulationSnapshot(snapshot, definition);
      const activeFiniteBurns = [
        ...snapshot.activeFiniteBurns.map(cloneActiveFiniteBurn),
        cloneActiveFiniteBurn(command.burn),
      ].sort((left, right) => left.bodyId.localeCompare(right.bodyId) || left.id.localeCompare(right.id));
      nextSnapshot = {
        ...rebased,
        metrics: calculateSimulationMetrics(rebased.bodies, definition, undefined, true),
        activeFiniteBurns,
      };
      events = [eventFromCommand(
        command,
        nextSnapshot,
        "finite-burn-start",
        [body.id],
        "Finite burn started with an inertially frozen thrust vector and deterministic mass flow.",
        {
          thrust: magnitude(command.burn.inertialThrust),
          effectiveExhaustVelocity: command.burn.effectiveExhaustVelocity,
          massFlowRate: command.burn.massFlowRate,
          plannedMicrosteps: command.burn.endStepExclusive - command.burn.startStep,
        },
      )];
      break;
    }
    case "stop-finite-burn": {
      assertPortableCommandIdentifier(command.burnId, "command.burnId");
      assertPortableCommandIdentifier(command.bodyId, "command.bodyId");
      assertPortableCommandIdentifier(command.maneuverId, "command.maneuverId");
      assertPortableCommandIdentifier(command.executionId, "command.executionId");
      const active = snapshot.activeFiniteBurns.find((burn) => burn.id === command.burnId);
      if (!active || active.bodyId !== command.bodyId ||
        active.maneuverId !== command.maneuverId || active.executionId !== command.executionId) {
        throw new SimulationValidationError([{
          path: "command.burnId",
          message: "does not identify the active burn with matching provenance",
        }]);
      }
      const rebased = rebaseSimulationSnapshot(snapshot, definition);
      const activeFiniteBurns = snapshot.activeFiniteBurns
        .filter((burn) => burn.id !== active.id)
        .map(cloneActiveFiniteBurn);
      nextSnapshot = {
        ...rebased,
        metrics: calculateSimulationMetrics(
          rebased.bodies,
          definition,
          undefined,
          activeFiniteBurns.length > 0,
        ),
        activeFiniteBurns,
      };
      events = [eventFromCommand(
        command,
        nextSnapshot,
        "finite-burn-cancelled",
        [command.bodyId],
        command.reason === "manual"
          ? "Finite burn stopped manually; a fresh analysis baseline begins at this boundary."
          : "Finite burn cancelled; a fresh analysis baseline begins at this boundary.",
      )];
      break;
    }
    case "set-selection": {
      nextSnapshot = {
        ...snapshot,
        selectedBodyIds: [...new Set(command.bodyIds)]
          .filter((id) => snapshot.bodies.some((body) => body.id === id))
          .sort(),
      };
      break;
    }
    case "set-collision-policy": {
      assertNoActiveBurns(snapshot, "command.type");
      nextDefinition = { ...definition, collisionPolicy: command.policy };
      assertValidSimulationDefinition(nextDefinition);
      nextSnapshot = rebaseSimulationSnapshot(snapshot, nextDefinition);
      break;
    }
    case "set-force-model": {
      assertNoActiveBurns(snapshot, "command.type");
      nextDefinition = { ...definition, forceModel: command.forceModel };
      assertValidSimulationDefinition(nextDefinition);
      nextSnapshot = rebaseSimulationSnapshot(snapshot, nextDefinition);
      break;
    }
    case "set-integrator": {
      assertNoActiveBurns(snapshot, "command.type");
      nextDefinition = { ...definition, integrator: command.integrator };
      assertValidSimulationDefinition(nextDefinition);
      nextSnapshot = rebaseSimulationSnapshot(snapshot, nextDefinition);
      break;
    }
    case "set-timestep": {
      assertNoActiveBurns(snapshot, "command.type");
      nextDefinition = {
        ...definition,
        runtime: { ...definition.runtime, timestep: command.timestep },
      };
      assertValidSimulationDefinition(nextDefinition);
      nextSnapshot = rebaseSimulationSnapshot(snapshot, nextDefinition);
      break;
    }
    default: {
      const exhaustive: never = command;
      throw new Error(`Unsupported simulation command: ${String(exhaustive)}`);
    }
  }
  return { definition: nextDefinition, snapshot: nextSnapshot, events };
}

function stateIsFinite(bodies: readonly SimulationBody[], metrics: SimulationMetrics): boolean {
  return (
    bodies.every((body) => validateSimulationBody(body).length === 0) &&
    isFiniteConservationMetrics(metrics.conservation)
  );
}

interface BurnMicrostepPreparation {
  readonly bodies: readonly SimulationBody[];
  readonly finalMassByBodyId: ReadonlyMap<string, number>;
  readonly propellantByBurnId: ReadonlyMap<string, number>;
}

function bodyWithThrust(body: SimulationBody, thrust: SimulationBody["thrust"]): SimulationBody {
  const { thrust: discardedThrust, ...withoutThrust } = body;
  void discardedThrust;
  return thrust
    ? { ...withoutThrust, thrust: { ...thrust } }
    : withoutThrust;
}

function prepareBurnMicrostep(
  bodies: readonly SimulationBody[],
  burns: readonly ActiveFiniteBurn[],
  duration: number,
): BurnMicrostepPreparation {
  const burnByBodyId = new Map(burns.map((burn) => [burn.bodyId, burn]));
  const finalMassByBodyId = new Map<string, number>();
  const propellantByBurnId = new Map<string, number>();
  const prepared = bodies.map((body) => {
    const burn = burnByBodyId.get(body.id);
    if (!burn) return cloneBody(body);
    const availablePropellant = Math.max(0, body.mass - burn.minimumMass);
    const fullStepPropellant = burn.massFlowRate * duration;
    const used = Math.min(availablePropellant, fullStepPropellant);
    const activeFraction = fullStepPropellant > 0 ? used / fullStepPropellant : 0;
    const finalMass = body.mass - used;
    const midpointMass = (body.mass + finalMass) / 2;
    finalMassByBodyId.set(body.id, finalMass);
    propellantByBurnId.set(burn.id, used);
    return {
      ...bodyWithThrust(body, scale(burn.inertialThrust, activeFraction)),
      mass: midpointMass,
    };
  });
  return { bodies: prepared, finalMassByBodyId, propellantByBurnId };
}

function finalizeBurnMicrostepBodies(
  integrated: readonly SimulationBody[],
  sourceBodies: readonly SimulationBody[],
  finalMassByBodyId: ReadonlyMap<string, number>,
): readonly SimulationBody[] {
  const sourceById = new Map(sourceBodies.map((body) => [body.id, body]));
  return integrated.map((body) => {
    const source = sourceById.get(body.id);
    return {
      ...bodyWithThrust(body, source?.thrust),
      mass: finalMassByBodyId.get(body.id) ?? body.mass,
    };
  });
}

function eventFromFiniteBurn(
  burn: ActiveFiniteBurn,
  type: Extract<SimulationEvent["type"],
    "finite-burn-complete" | "finite-burn-exhausted" | "finite-burn-terminated">,
  time: number,
  step: number,
  explanation: string,
  propellantUsed: number,
): SimulationEvent {
  return {
    id: stableEventId(type, step, [burn.bodyId]),
    type,
    simulationTime: time,
    involvedBodyIds: [burn.bodyId],
    measurements: { massConsumedThisMicrostep: propellantUsed },
    explanation,
    source: "orbital-lab.events/1",
  };
}

/**
 * Advances `logicalSteps` fixed timesteps. Each logical timestep may be split
 * into smaller deterministic substeps; snapshot.step counts those microsteps
 * so command-log placement and event IDs remain unambiguous.
 */
export function advanceSimulation(
  sourceSnapshot: SimulationSnapshot,
  definition: SimulationDefinition,
  logicalSteps = 1,
): SimulationStepResult {
  if (!Number.isInteger(logicalSteps) || logicalSteps < 0) {
    throw new SimulationValidationError([{ path: "logicalSteps", message: "must be a non-negative integer" }]);
  }
  const microsteps = logicalSteps * definition.runtime.substeps;
  if (!Number.isSafeInteger(microsteps)) {
    throw new SimulationValidationError([{ path: "logicalSteps", message: "produces an unsafe microstep count" }]);
  }
  return advanceSimulationMicrosteps(sourceSnapshot, definition, microsteps);
}

/**
 * Advances an exact number of core microsteps. Timeline navigation uses this
 * primitive to stop at an event's recorded core step even when it occurred
 * inside a subdivided logical timestep.
 */
export function advanceSimulationMicrosteps(
  sourceSnapshot: SimulationSnapshot,
  definition: SimulationDefinition,
  microsteps = 1,
): SimulationStepResult {
  assertValidSimulationDefinition(definition);
  if (!Number.isSafeInteger(microsteps) || microsteps < 0) {
    throw new SimulationValidationError([{ path: "microsteps", message: "must be a non-negative safe integer" }]);
  }
  let snapshot: SimulationSnapshot = {
    ...sourceSnapshot,
    bodies: stableBodies(sourceSnapshot.bodies),
  };
  const allEvents: SimulationEvent[] = [];
  const integrator = getIntegrator(definition.integrator);
  const substepDuration = definition.runtime.timestep / definition.runtime.substeps;

  for (let microstep = 0; microstep < microsteps; microstep += 1) {
      const previousBodies = snapshot.bodies;
      const burnPreparation = prepareBurnMicrostep(
        previousBodies,
        snapshot.activeFiniteBurns,
        substepDuration,
      );
      const integratedWithBurnState = integrator.advance(burnPreparation.bodies, substepDuration, (bodies) =>
        computeAccelerations(bodies, definition.forceModel),
      );
      const integrated = finalizeBurnMicrostepBodies(
        integratedWithBurnState,
        previousBodies,
        burnPreparation.finalMassByBodyId,
      );
      const collisionResult = resolveCollisions(
        integrated,
        definition.collisionPolicy,
        snapshot.selectedBodyIds,
      );
      const nextTime = snapshot.time + substepDuration;
      const nextStep = snapshot.step + 1;
      if (!Number.isSafeInteger(nextStep)) {
        throw new SimulationValidationError([{
          path: "snapshot.step",
          message: "cannot advance beyond the safe core-step range",
        }]);
      }
      const liveBodiesById = new Map(collisionResult.bodies.map((body) => [body.id, body]));
      const burnEvents: SimulationEvent[] = [];
      const nextActiveFiniteBurns: ActiveFiniteBurn[] = [];
      for (const burn of snapshot.activeFiniteBurns) {
        const liveBody = liveBodiesById.get(burn.bodyId);
        const used = burnPreparation.propellantByBurnId.get(burn.id) ?? 0;
        const materiallyInvalidated = collisionResult.collisions.some((collision) =>
          (collision.action === "merged" || collision.action === "absorbed") &&
          collision.bodyIds.includes(burn.bodyId));
        if (!liveBody || materiallyInvalidated) {
          burnEvents.push(eventFromFiniteBurn(
            burn,
            "finite-burn-terminated",
            nextTime,
            nextStep,
            "Finite burn terminated because a collision changed or removed its spacecraft body.",
            used,
          ));
        } else if (liveBody.mass <= burn.minimumMass + Number.EPSILON * 16 *
          Math.max(Math.abs(liveBody.mass), Math.abs(burn.minimumMass))) {
          burnEvents.push(eventFromFiniteBurn(
            burn,
            "finite-burn-exhausted",
            nextTime,
            nextStep,
            "Finite burn reached its dry-plus-payload mass floor and stopped.",
            used,
          ));
        } else if (nextStep >= burn.endStepExclusive) {
          burnEvents.push(eventFromFiniteBurn(
            burn,
            "finite-burn-complete",
            nextTime,
            nextStep,
            "Finite burn completed at its exclusive core-step boundary.",
            used,
          ));
        } else {
          nextActiveFiniteBurns.push(burn);
        }
      }
      const propulsionBoundaryReached =
        nextActiveFiniteBurns.length !== snapshot.activeFiniteBurns.length;
      const metrics = calculateSimulationMetrics(
        collisionResult.bodies,
        definition,
        propulsionBoundaryReached ? undefined : snapshot.metrics.baseline,
        nextActiveFiniteBurns.length > 0,
      );
      const unstable = !stateIsFinite(collisionResult.bodies, metrics);
      if (unstable) {
        const detection = detectSimulationEvents({
          previousBodies,
          nextBodies: previousBodies,
          time: snapshot.time,
          step: nextStep,
          state: snapshot.eventDetectorState,
          configuration: definition.events,
          forceModel: definition.forceModel,
          metrics: snapshot.metrics,
          unstable: true,
        });
        allEvents.push(...detection.events);
        return { snapshot: { ...snapshot, eventDetectorState: detection.state }, events: allEvents };
      }
      const sampledTrails =
        nextStep % definition.trails.sampleEverySteps === 0
          ? appendTrails(snapshot.trails, collisionResult.bodies, definition.trails.capacity, nextTime)
          : snapshot.trails;
      const detection = detectSimulationEvents({
        previousBodies,
        nextBodies: collisionResult.bodies,
        time: nextTime,
        step: nextStep,
        state: snapshot.eventDetectorState,
        configuration: definition.events,
        forceModel: definition.forceModel,
        metrics,
        collisions: collisionResult.collisions,
      });
      allEvents.push(...[...detection.events, ...burnEvents].sort((left, right) =>
        left.id.localeCompare(right.id)));
    snapshot = {
        schemaVersion: SIMULATION_SCHEMA_VERSION,
        time: nextTime,
        step: nextStep,
        bodies: collisionResult.bodies,
        selectedBodyIds: collisionResult.selectedBodyIds,
        metrics,
        eventDetectorState: detection.state,
        trails: sampledTrails,
        activeFiniteBurns: nextActiveFiniteBurns.map(cloneActiveFiniteBurn),
    };
  }
  return { snapshot, events: allEvents };
}

function relativeAgreement(left: number, right: number, tolerance: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  const scale = Math.max(Math.abs(left), Math.abs(right));
  return Math.abs(left - right) <= tolerance * scale;
}

/** A deterministic signature used by callers that need a quick finite-state check. */
export function simulationStateSignature(snapshot: SimulationSnapshot): string {
  return stableEventId(
    "simulation-instability",
    snapshot.step,
    snapshot.bodies.map((body) => body.id),
  );
}
