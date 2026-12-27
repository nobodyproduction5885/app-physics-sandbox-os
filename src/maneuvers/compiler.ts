import { hashCanonical } from "../simulation/replay/replay";
import {
  ACTIVE_FINITE_BURN_SCHEMA_VERSION,
  validateSimulationDefinition,
  validateSimulationSnapshot,
  type SimulationCommand,
  type SimulationDefinition,
  type SimulationSnapshot,
} from "../simulation/core";
import {
  availableDeltaVAtExhaustVelocity,
  propellantRequiredForDeltaVAtExhaustVelocity,
} from "../spacecraft/rocketEquation";
import { massFlowRateAtExhaustVelocity } from "../spacecraft/massFlow";
import type { ResolvedSpacecraftPropulsion } from "../spacecraft/validation";
import { scheduleFiniteBurn } from "./finiteBurn";
import { resolveManeuverVector } from "./frames";
import { MAX_MANEUVER_NODES, type ManeuverNode, validateManeuverNode } from "./maneuverNode";

export const MANEUVER_COMPILER_SCHEMA_VERSION = 1 as const;
export const MANEUVER_COMPILER_VERSION = "physics-sandbox.maneuver-compiler/1" as const;
export const MANEUVER_COMPILER_HASH_VERSION = "fnv1a32-canonical/1" as const;
export const MANEUVER_COMPILER_SCIENTIFIC_INPUT_HASH_VERSION =
  "physics-sandbox.maneuver-compiler-scientific-input/1" as const;

export interface CompiledManeuverCommand {
  readonly nodeId: string;
  readonly command: SimulationCommand;
  readonly coreStep: number;
  readonly simulationTime: number;
  readonly sequence: number;
}

export interface CompiledManeuverSchedule {
  readonly schemaVersion: typeof MANEUVER_COMPILER_SCHEMA_VERSION;
  readonly compilerVersion: typeof MANEUVER_COMPILER_VERSION;
  readonly hashVersion: typeof MANEUVER_COMPILER_HASH_VERSION;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  /** Verified commitment binding the mission definition identity to all scientific compiler inputs. */
  readonly scientificInputHash: string;
  readonly executionId: string;
  readonly commands: readonly CompiledManeuverCommand[];
  readonly ledger: readonly CompiledManeuverLedgerEntry[];
  readonly compilerHash: string;
}

export interface CompiledManeuverLedgerEntry {
  readonly nodeId: string;
  readonly kind: "impulse" | "finite-burn";
  readonly bodyId: string;
  readonly unitContextHash: string;
  readonly startCoreStep: number;
  readonly endCoreStepExclusive: number;
  readonly startSimulationTime: number;
  readonly endSimulationTime: number;
  readonly initialMass: number;
  readonly finalMass: number;
  readonly propellantUsed: number;
  readonly idealDeltaV: number;
}

export interface ManeuverCompilerScientificInputs {
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly definition: SimulationDefinition;
  readonly cursor: { readonly coreStep: number; readonly simulationTime: number };
  readonly maneuvers: readonly ManeuverNode[];
  readonly spacecraft: readonly ResolvedSpacecraftPropulsion[];
  /** Exact deterministic state at each node ignition, keyed by node id. */
  readonly ignitionSnapshots: Readonly<Record<string, SimulationSnapshot>>;
}

export interface ManeuverCompilerInput extends ManeuverCompilerScientificInputs {
  readonly executionId: string;
  /** Precomputed commitment from the reviewed mission inputs; compilation fails closed on drift. */
  readonly scientificInputHash: string;
}

export function hashManeuverCompilerScientificInputs(input: ManeuverCompilerScientificInputs): string {
  return hashCanonical({
    version: MANEUVER_COMPILER_SCIENTIFIC_INPUT_HASH_VERSION,
    missionPlanId: input.missionPlanId,
    missionDefinitionHash: input.missionDefinitionHash,
    definition: input.definition,
    cursor: input.cursor,
    maneuvers: [...input.maneuvers].sort(compareManeuverNodes),
    spacecraft: [...input.spacecraft].sort((left, right) =>
      left.spacecraftId.localeCompare(right.spacecraftId) || left.bodyId.localeCompare(right.bodyId)),
    ignitionSnapshots: input.ignitionSnapshots,
  });
}

export function compileManeuverSchedule(input: ManeuverCompilerInput): CompiledManeuverSchedule {
  if (!portable(input.missionPlanId)) throw new Error("Mission plan ID is invalid.");
  if (!hash(input.missionDefinitionHash)) throw new Error("Mission definition hash is invalid.");
  if (!portable(input.executionId)) throw new Error("Execution ID is invalid.");
  if (input.maneuvers.length > MAX_MANEUVER_NODES) {
    throw new Error(`Mission cannot compile more than ${MAX_MANEUVER_NODES} maneuver nodes.`);
  }
  if (validateSimulationDefinition(input.definition).length > 0) {
    throw new Error("Maneuver compiler simulation definition is invalid.");
  }
  if (!Number.isSafeInteger(input.cursor.coreStep) || input.cursor.coreStep < 0 ||
    !Number.isFinite(input.cursor.simulationTime) || input.cursor.simulationTime < 0) {
    throw new Error("Maneuver compiler cursor is invalid.");
  }
  const commandIds = new Set<string>();
  const spacecraftById = new Map(input.spacecraft.map((entry) => [entry.spacecraftId, entry]));
  if (spacecraftById.size !== input.spacecraft.length) throw new Error("Spacecraft IDs must be unique.");
  const ordered = input.maneuvers.map((candidate) => {
    const validation = validateManeuverNode(candidate);
    if (!validation.ok) throw new Error(validation.error);
    return validation.value;
  }).sort(compareManeuverNodes);
  assertCausalSchedule(ordered, input.cursor, input.definition.runtime.timestep / input.definition.runtime.substeps);
  if (!hash(input.scientificInputHash) ||
    input.scientificInputHash !== hashManeuverCompilerScientificInputs(input)) {
    throw new Error("Maneuver compiler scientific input hash does not match the mission-bound inputs.");
  }
  const commands: CompiledManeuverCommand[] = [];
  const ledger: CompiledManeuverLedgerEntry[] = [];
  const burnEndByBody = new Map<string, number>();
  for (const node of ordered) {
    const propulsion = spacecraftById.get(node.spacecraftId);
    if (!propulsion || propulsion.bodyId !== node.bodyId) {
      throw new Error(`Maneuver '${node.id}' does not reference a matching spacecraft/body binding.`);
    }
    validatePropulsion(propulsion);
    if (node.unitContextHash !== propulsion.unitContextHash) {
      throw new Error(`Maneuver '${node.id}' uses an incompatible unit context.`);
    }
    const snapshot = input.ignitionSnapshots[node.id];
    if (!snapshot || snapshot.step !== node.coreStep || !sameTime(snapshot.time, node.simulationTime)) {
      throw new Error(`Maneuver '${node.id}' requires an exact ignition snapshot at its declared core step and time.`);
    }
    if (validateSimulationSnapshot(snapshot, input.definition).length > 0) {
      throw new Error(`Maneuver '${node.id}' ignition snapshot is invalid for the supplied definition.`);
    }
    const body = snapshot.bodies.find((candidate) => candidate.id === node.bodyId);
    if (!body) throw new Error(`Maneuver '${node.id}' body is absent at ignition.`);
    if ((burnEndByBody.get(node.bodyId) ?? -1) > node.coreStep) {
      throw new Error(`Maneuver '${node.id}' overlaps an earlier finite burn on the same body.`);
    }
    const commandId = `${input.executionId}:maneuver:${node.id}`;
    if (!portable(commandId) || commandIds.has(commandId)) throw new Error("Compiled command identity is invalid or duplicated.");
    commandIds.add(commandId);
    if (node.kind === "impulse") {
      const resolved = resolveManeuverVector(node.frame, node.deltaVelocity, node.bodyId, snapshot);
      const exhaustVelocity = propulsion.specificImpulseSimulationTime * propulsion.standardGravity;
      const maximumDeltaV = availableDeltaVAtExhaustVelocity(
        { initialMassKilograms: body.mass, dryAndPayloadMassKilograms: propulsion.dryAndPayloadMass },
        exhaustVelocity,
      );
      if (resolved.magnitude > maximumDeltaV) {
        throw new Error(`Maneuver '${node.id}' is infeasible at ignition: requested delta-v exceeds the dry-and-payload mass floor.`);
      }
      const propellant = resolved.magnitude === maximumDeltaV
        ? body.mass - propulsion.dryAndPayloadMass
        : propellantRequiredForDeltaVAtExhaustVelocity(body.mass, resolved.magnitude, exhaustVelocity);
      const postBurnMass = resolved.magnitude === maximumDeltaV
        ? propulsion.dryAndPayloadMass
        : body.mass - propellant;
      commands.push({
        nodeId: node.id,
        coreStep: node.coreStep,
        simulationTime: node.simulationTime,
        sequence: node.sequence,
        command: {
          id: commandId,
          type: "apply-propulsive-impulse",
          bodyId: node.bodyId,
          deltaVelocity: resolved.inertialVector,
          postBurnMass,
          effectiveExhaustVelocity: exhaustVelocity,
          minimumMass: propulsion.dryAndPayloadMass,
          maneuverId: node.id,
          executionId: input.executionId,
        },
      });
      ledger.push({
        nodeId: node.id,
        kind: "impulse",
        bodyId: node.bodyId,
        unitContextHash: node.unitContextHash,
        startCoreStep: node.coreStep,
        endCoreStepExclusive: node.coreStep,
        startSimulationTime: node.simulationTime,
        endSimulationTime: node.simulationTime,
        initialMass: body.mass,
        finalMass: postBurnMass,
        propellantUsed: propellant,
        idealDeltaV: resolved.magnitude,
      });
      continue;
    }
    const resolved = resolveManeuverVector(node.frame, node.direction, node.bodyId, snapshot);
    if (node.throttle < propulsion.minimumThrottle) {
      throw new Error(`Maneuver '${node.id}' throttle is below the engine minimum.`);
    }
    if (node.duration > propulsion.maximumContinuousBurnDuration) {
      throw new Error(`Maneuver '${node.id}' exceeds the engine maximum continuous burn duration.`);
    }
    const schedule = scheduleFiniteBurn({
      duration: node.duration,
      startStep: node.coreStep,
      startTime: node.simulationTime,
      timestep: input.definition.runtime.timestep,
      substeps: input.definition.runtime.substeps,
    });
    const thrustMagnitude = propulsion.maximumThrust * node.throttle;
    const directionScale = thrustMagnitude / resolved.magnitude;
    const flow = massFlowRateAtExhaustVelocity(
      propulsion.maximumThrust,
      node.throttle,
      propulsion.specificImpulseSimulationTime * propulsion.standardGravity,
    );
    const required = flow * node.duration;
    if (body.mass - required < propulsion.dryAndPayloadMass) {
      throw new Error(`Maneuver '${node.id}' would cross the dry-and-payload mass floor.`);
    }
    const burnId = `${input.executionId}:burn:${node.id}`;
    if (!portable(burnId)) throw new Error("Compiled burn identity is invalid.");
    commands.push({
      nodeId: node.id,
      coreStep: node.coreStep,
      simulationTime: node.simulationTime,
      sequence: node.sequence,
      command: {
        id: commandId,
        type: "start-finite-burn",
        burn: {
          schemaVersion: ACTIVE_FINITE_BURN_SCHEMA_VERSION,
          id: burnId,
          maneuverId: node.id,
          executionId: input.executionId,
          bodyId: node.bodyId,
          inertialThrust: {
            x: resolved.inertialVector.x * directionScale,
            y: resolved.inertialVector.y * directionScale,
          },
          effectiveExhaustVelocity: propulsion.specificImpulseSimulationTime * propulsion.standardGravity,
          massFlowRate: flow,
          minimumMass: propulsion.dryAndPayloadMass,
          startStep: node.coreStep,
          endStepExclusive: schedule.endStepExclusive,
        },
      },
    });
    const finalMass = body.mass - required;
    const exhaustVelocity = propulsion.specificImpulseSimulationTime * propulsion.standardGravity;
    ledger.push({
      nodeId: node.id,
      kind: "finite-burn",
      bodyId: node.bodyId,
      unitContextHash: node.unitContextHash,
      startCoreStep: node.coreStep,
      endCoreStepExclusive: schedule.endStepExclusive,
      startSimulationTime: node.simulationTime,
      endSimulationTime: schedule.endTime,
      initialMass: body.mass,
      finalMass,
      propellantUsed: required,
      idealDeltaV: exhaustVelocity * Math.log(body.mass / finalMass),
    });
    burnEndByBody.set(node.bodyId, schedule.endStepExclusive);
  }
  assertStableOrder(commands);
  const base = {
    schemaVersion: MANEUVER_COMPILER_SCHEMA_VERSION,
    compilerVersion: MANEUVER_COMPILER_VERSION,
    hashVersion: MANEUVER_COMPILER_HASH_VERSION,
    missionPlanId: input.missionPlanId,
    missionDefinitionHash: input.missionDefinitionHash,
    scientificInputHash: input.scientificInputHash,
    executionId: input.executionId,
    commands,
    ledger,
  } as const;
  return { ...base, compilerHash: hashCanonical(base) };
}

function compareManeuverNodes(left: ManeuverNode, right: ManeuverNode): number {
  return left.coreStep - right.coreStep || left.sequence - right.sequence || left.id.localeCompare(right.id);
}

function assertCausalSchedule(
  nodes: readonly ManeuverNode[],
  cursor: ManeuverCompilerInput["cursor"],
  microstepDuration: number,
): void {
  const ids = new Set<string>();
  let previous: ManeuverNode | undefined;
  for (const node of nodes) {
    if (ids.has(node.id)) throw new Error(`Duplicate maneuver node ID '${node.id}'.`);
    ids.add(node.id);
    if (node.coreStep < cursor.coreStep || node.simulationTime < cursor.simulationTime) {
      throw new Error(`Maneuver '${node.id}' lies behind the execution cursor.`);
    }
    if (previous?.coreStep === node.coreStep) {
      throw new Error(
        `Maneuver '${node.id}' shares a core step with '${previous.id}'; its ignition state would be stale after the prior command.`,
      );
    }
    if (previous && node.sequence <= previous.sequence) {
      throw new Error("Maneuver nodes require globally unique, strictly increasing sequence values.");
    }
    const expectedTime = cursor.simulationTime + (node.coreStep - cursor.coreStep) * microstepDuration;
    if (!sameTime(node.simulationTime, expectedTime)) {
      throw new Error(`Maneuver '${node.id}' time is not causally aligned with the execution cursor and core-step duration.`);
    }
    previous = node;
  }
}

function validatePropulsion(value: ResolvedSpacecraftPropulsion): void {
  if (!portable(value.spacecraftId) || !portable(value.bodyId) || !hash(value.unitContextHash)) {
    throw new Error("Resolved spacecraft identity is invalid.");
  }
  for (const [scalar, label] of [
    [value.dryAndPayloadMass, "dry-and-payload mass"],
    [value.maximumThrust, "maximum thrust"],
    [value.specificImpulseSimulationTime, "specific impulse"],
    [value.standardGravity, "standard gravity"],
    [value.maximumContinuousBurnDuration, "maximum continuous burn duration"],
  ] as const) {
    if (!Number.isFinite(scalar) || scalar <= 0) throw new Error(`Resolved spacecraft ${label} must be finite and positive.`);
  }
  if (!Number.isFinite(value.minimumThrottle) || value.minimumThrottle <= 0 || value.minimumThrottle > 1) {
    throw new Error("Resolved spacecraft minimum throttle must be in the interval (0, 1].");
  }
}

function assertStableOrder(commands: readonly CompiledManeuverCommand[]): void {
  for (let index = 1; index < commands.length; index += 1) {
    const previous = commands[index - 1];
    const current = commands[index];
    if (current.coreStep < previous.coreStep || current.sequence <= previous.sequence) {
      throw new Error("Compiled maneuver commands require globally unique, strictly increasing sequence values.");
    }
    if (current.simulationTime < previous.simulationTime) {
      throw new Error("Compiled maneuver simulation times must not move backward.");
    }
  }
}

function sameTime(left: number, right: number): boolean {
  return Number.isFinite(left) && Number.isFinite(right) &&
    Math.abs(left - right) <= Number.EPSILON * 16 * Math.max(1, Math.abs(left), Math.abs(right));
}

function portable(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function hash(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}
