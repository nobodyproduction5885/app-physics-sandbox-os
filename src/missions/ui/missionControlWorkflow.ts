import { calculateHohmannTransfer, type HohmannTransfer } from "../../mathematics/transfer";
import { findReferenceBody, BUILT_IN_REFERENCE_CATALOG } from "../../reference";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition,
} from "../../simulation/core";
import { hashCanonical } from "../../simulation/replay";
import {
  ENGINE_DEFINITION_SCHEMA_VERSION,
  SPACECRAFT_DEFINITION_SCHEMA_VERSION,
  evaluateRocketEquation,
  resolveSpacecraftPropulsion,
  type EngineDefinition,
  type SpacecraftDefinition,
  type RocketEquationEvidence
} from "../../spacecraft";
import {
  MANEUVER_NODE_SCHEMA_VERSION,
  compileManeuverSchedule,
  hashManeuverCompilerScientificInputs,
  type CompiledManeuverSchedule,
  type FiniteBurnManeuverNode,
} from "../../maneuvers";
import {
  SI_DISPLAY_PROFILE,
  UNIT_CONTEXT_SCHEMA_VERSION,
  UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
  createCustomUnitSystem,
  unitContextHash,
  unitQualifiedScalar,
  type UnitContext,
} from "../../units";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  executeMission,
  hashMissionSchedule,
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionTaskRunner,
  type MissionExecutionCheckpoint,
  type MissionExecutionInput,
  type MissionExecutedMeasurement,
  type MissionExecutionProgress,
  type MissionExecutionResult
} from "../execution";
import {
  MISSION_UNCERTAINTY_SCHEMA_VERSION,
  MISSION_UNCERTAINTY_SEED_ALGORITHM,
  runMissionUncertainty,
  type MissionUncertaintyResult,
  type MissionUncertaintySample
} from "../uncertainty";
import {
  MISSION_OPTIMIZATION_ALGORITHM_VERSION,
  MISSION_OPTIMIZATION_SCHEMA_VERSION,
  promoteMissionOptimizationCandidate as promoteOptimizationCandidate,
  runMissionOptimization,
  type MissionCandidatePromotionEvidence,
  type MissionOptimizationDefinition,
  type MissionOptimizationCandidate,
  type MissionOptimizationResult
} from "../optimization";

export const EARTH_TRANSFER_WORKFLOW_VERSION = "mission-control.earth-hohmann/1" as const;
export const EARTH_TRANSFER_TIMESTEP_SECONDS = 20;
export const EARTH_TRANSFER_SCIENTIFIC_DEFINITION_VERSION = "mission-control.earth-transfer-scientific-definition/2" as const;
export const EARTH_FINITE_BURN_WORKFLOW_VERSION = "mission-control.earth-finite-burn/1" as const;
export const EARTH_FINITE_BURN_MINIMUM_THROTTLE = 0.1;
export const EARTH_FINITE_BURN_MAXIMUM_DURATION_SECONDS = 300;
export const EARTH_MISSION_UNIT_CONTEXT: UnitContext = Object.freeze({
  schemaVersion: UNIT_CONTEXT_SCHEMA_VERSION,
  id: "mission-control.kilometre-kilogram-second-context-v1",
  system: createCustomUnitSystem({
    id: "mission-control.kilometre-kilogram-second-v1",
    label: "Mission Control kilometre-kilogram-second",
    calibration: {
      kind: "si-scaled",
      lengthMetersPerUnit: 1_000,
      massKilogramsPerUnit: 1,
      timeSecondsPerUnit: 1,
    },
    provenance: {
      schemaVersion: UNIT_SYSTEM_PROVENANCE_SCHEMA_VERSION,
      kind: "custom",
      source: "Physics Sandbox OS Mission Control Earth workflow",
      sourceVersion: EARTH_TRANSFER_WORKFLOW_VERSION,
      citation: null,
      limitations: ["The numerical core uses kilometres, kilograms, and seconds; display conversion remains explicit."],
    },
  }),
  display: SI_DISPLAY_PROFILE,
  customUnits: Object.freeze([]),
});

export interface EarthTransferMissionInput {
  readonly initialRadiusKilometres: number;
  readonly targetRadiusKilometres: number;
  readonly wetMassKilograms: number;
  readonly dryAndPayloadMassKilograms: number;
  readonly specificImpulseSeconds: number;
}

/**
 * Returns the inertial tangential sign at the +x departure point for the
 * counter-clockwise circular baseline used by the mounted Earth workflow.
 * Raising transfers burn prograde (+y); lowering transfers burn retrograde
 * (-y). The arrival impulse has the opposite inertial sign at the -x apsis.
 */
export function earthTransferDepartureTangentialSign(
  input: Pick<EarthTransferMissionInput, "initialRadiusKilometres" | "targetRadiusKilometres">,
): 1 | -1 {
  if (!Number.isFinite(input.initialRadiusKilometres) ||
      !Number.isFinite(input.targetRadiusKilometres) ||
      input.initialRadiusKilometres === input.targetRadiusKilometres) {
    throw new Error("Earth Hohmann transfer requires distinct finite initial and target radii.");
  }
  return input.targetRadiusKilometres > input.initialRadiusKilometres ? 1 : -1;
}

export interface PlannedEarthTransferMission {
  readonly workflowVersion: typeof EARTH_TRANSFER_WORKFLOW_VERSION;
  readonly input: EarthTransferMissionInput;
  readonly transfer: HohmannTransfer;
  readonly firstBurn: RocketEquationEvidence;
  readonly secondBurn: RocketEquationEvidence;
  readonly scheduledArrivalTimeSeconds: number;
  readonly timingDiscretizationSeconds: number;
  readonly executionInput: MissionExecutionInput;
  readonly assumptions: readonly string[];
}

export interface EarthTransferMissionEvidence {
  readonly execution: MissionExecutionResult;
  readonly finalRadiusKilometres: number | null;
  readonly radiusErrorKilometres: number | null;
  readonly finalMassKilograms: number | null;
  readonly propellantUsedKilograms: number | null;
}

export interface EarthFiniteBurnInput {
  readonly maximumThrustNewtons: number;
  readonly throttle: number;
  readonly durationSeconds: number;
}

export interface PlannedEarthFiniteBurnMission {
  readonly workflowVersion: typeof EARTH_FINITE_BURN_WORKFLOW_VERSION;
  readonly transferInput: EarthTransferMissionInput;
  readonly burnInput: EarthFiniteBurnInput;
  readonly engine: EngineDefinition;
  readonly spacecraft: SpacecraftDefinition;
  readonly maneuver: FiniteBurnManeuverNode;
  readonly compiled: CompiledManeuverSchedule;
  readonly executionInput: MissionExecutionInput;
  readonly predictedPath: readonly string[];
  readonly assumptions: readonly string[];
}

export interface EarthFiniteBurnMissionEvidence {
  readonly execution: MissionExecutionResult;
  readonly finalMassKilograms: number | null;
  readonly propellantUsedKilograms: number | null;
  readonly idealDeltaVKilometresPerSecond: number | null;
  readonly replayVerified: boolean;
  readonly finalCheckpointHash: string | null;
}

export interface EarthTransferMissionBranch {
  readonly id: string;
  readonly kind: "retained-execution" | "optimization-candidate";
  readonly sourceMissionPlanId: string;
  readonly sourceMissionDefinitionHash: string;
  readonly sourceResultId: string;
  readonly sourceResultHash: string;
  readonly candidateId: string | null;
  readonly plan: PlannedEarthTransferMission;
  readonly promotionEvidence: MissionCandidatePromotionEvidence | null;
  readonly provenanceHash: string;
}

export interface EarthTransferStudyOptions {
  readonly workerCount: number;
  readonly uncertaintySampleCount?: number;
  readonly signal?: AbortSignal;
  readonly runner?: MissionTaskRunner;
  readonly now?: () => string;
  readonly runId?: string;
  readonly resumeUncertainty?: MissionUncertaintyResult;
  readonly resumeOptimization?: MissionOptimizationResult;
  readonly optimizationDefinition?: MissionOptimizationDefinition;
}

export type EarthTransferPlanValidation =
  | { readonly ok: true; readonly value: PlannedEarthTransferMission }
  | { readonly ok: false; readonly error: string };

/**
 * Hashes the complete scientific meaning of a qualified Earth-transfer plan while
 * excluding replaceable document/run identities. Command IDs and execution IDs
 * are provenance locators, not physical inputs; node identity and all command
 * physics remain bound.
 */
export function hashEarthTransferScientificDefinition(plan: PlannedEarthTransferMission): string {
  return hashCanonical({
    version: EARTH_TRANSFER_SCIENTIFIC_DEFINITION_VERSION,
    workflowVersion: plan.workflowVersion,
    input: plan.input,
    transfer: plan.transfer,
    firstBurn: plan.firstBurn,
    secondBurn: plan.secondBurn,
    scheduledArrivalTimeSeconds: plan.scheduledArrivalTimeSeconds,
    timingDiscretizationSeconds: plan.timingDiscretizationSeconds,
    assumptions: plan.assumptions,
    execution: {
      sourceHash: plan.executionInput.sourceHash,
      unitSystemHash: plan.executionInput.unitSystemHash,
      compilerVersion: plan.executionInput.compilerVersion,
      initialDefinition: plan.executionInput.initialDefinition,
      initialSnapshot: plan.executionInput.initialSnapshot,
      initialLogicalStep: plan.executionInput.initialLogicalStep,
      targetCoreStep: plan.executionInput.targetCoreStep,
      commands: plan.executionInput.commands.map((scheduled) => ({
        nodeId: scheduled.nodeId,
        coreStep: scheduled.coreStep,
        simulationTime: scheduled.simulationTime,
        sequence: scheduled.sequence,
        command: scheduled.command.type === "apply-propulsive-impulse"
          ? {
              type: scheduled.command.type,
              bodyId: scheduled.command.bodyId,
              deltaVelocity: scheduled.command.deltaVelocity,
              postBurnMass: scheduled.command.postBurnMass,
              effectiveExhaustVelocity: scheduled.command.effectiveExhaustVelocity,
              minimumMass: scheduled.command.minimumMass,
              maneuverId: scheduled.command.maneuverId,
            }
          : scheduled.command,
      })),
      predictions: plan.executionInput.predictions,
      constraints: plan.executionInput.constraints,
    },
  });
}

/** Revalidates every derived field that gives the mounted Earth workflow scientific meaning. */
export function validatePlannedEarthTransferMission(value: unknown): EarthTransferPlanValidation {
  if (!plainRecord(value) || !hasExactObjectKeys(value, [
    "workflowVersion", "input", "transfer", "firstBurn", "secondBurn", "scheduledArrivalTimeSeconds",
    "timingDiscretizationSeconds", "executionInput", "assumptions",
  ]) || value.workflowVersion !== EARTH_TRANSFER_WORKFLOW_VERSION ||
      !plainRecord(value.input) || !hasExactObjectKeys(value.input, [
        "initialRadiusKilometres", "targetRadiusKilometres", "wetMassKilograms",
        "dryAndPayloadMassKilograms", "specificImpulseSeconds",
      ]) || !Array.isArray(value.assumptions) || value.assumptions.length > 16 ||
      !value.assumptions.every((item) => typeof item === "string" && item.length > 0 && item.length <= 500)) {
    return invalidEarthPlan("Earth transfer plan envelope, input keys, or assumptions are invalid.");
  }
  const plan = value as unknown as PlannedEarthTransferMission;
  const execution = validateMissionExecutionInput(plan.executionInput);
  if (!execution.ok) return invalidEarthPlan(`Earth transfer execution input is invalid: ${execution.error}`);
  if (execution.value.compilerVersion !== "mission-control.ui-schedule/1" &&
      execution.value.compilerVersion !== "mission-control.timeline-editor/1") {
    return invalidEarthPlan("Earth transfer plan uses an unsupported schedule compiler.");
  }
  let baseline: PlannedEarthTransferMission;
  try {
    baseline = planEarthTransferMission(
      plan.input,
      execution.value.executionId,
      execution.value.missionPlanId,
    );
  } catch (error) {
    return invalidEarthPlan(error instanceof Error ? error.message : "Earth transfer input is invalid.");
  }
  if (hashCanonical(execution.value.initialDefinition) !== hashCanonical(baseline.executionInput.initialDefinition) ||
      hashCanonical(execution.value.initialSnapshot) !== hashCanonical(baseline.executionInput.initialSnapshot) ||
      execution.value.initialLogicalStep !== baseline.executionInput.initialLogicalStep ||
      execution.value.sourceHash !== baseline.executionInput.sourceHash ||
      execution.value.unitSystemHash !== baseline.executionInput.unitSystemHash) {
    return invalidEarthPlan("Earth transfer input, baseline simulation, source, or unit authority is stale or contradictory.");
  }
  if (!plainRecord(plan.transfer) || !hasExactObjectKeys(plan.transfer as unknown as Record<string, unknown>, [
    "initialRadius", "targetRadius", "firstBurnDeltaV", "secondBurnDeltaV", "totalDeltaV", "transferTime",
  ]) || plan.transfer.initialRadius !== baseline.transfer.initialRadius ||
      plan.transfer.targetRadius !== baseline.transfer.targetRadius ||
      plan.transfer.transferTime !== baseline.transfer.transferTime) {
    return invalidEarthPlan("Earth transfer geometry is stale or does not match its qualified input.");
  }
  const commands = execution.value.commands;
  if (commands.length !== 2 || commands.some((scheduled) => scheduled.command.type !== "apply-propulsive-impulse")) {
    return invalidEarthPlan("Earth transfer plan requires exactly two authoritative propulsive impulses.");
  }
  const [departure, arrival] = commands;
  const departureCommand = departure.command;
  const arrivalCommand = arrival.command;
  if (departureCommand.type !== "apply-propulsive-impulse" || arrivalCommand.type !== "apply-propulsive-impulse") {
    return invalidEarthPlan("Earth transfer plan requires propulsive impulse commands.");
  }
  const departureTangentialSign = earthTransferDepartureTangentialSign(plan.input);
  if (departure.sequence !== 0 || departure.coreStep !== 0 || departure.simulationTime !== 0 ||
      arrival.sequence !== 1 || arrival.coreStep !== execution.value.targetCoreStep ||
      arrival.simulationTime !== arrival.coreStep * EARTH_TRANSFER_TIMESTEP_SECONDS ||
      arrival.simulationTime <= 0 || departure.nodeId !== departureCommand.maneuverId ||
      arrival.nodeId !== arrivalCommand.maneuverId || departureCommand.bodyId !== "spacecraft" ||
      arrivalCommand.bodyId !== "spacecraft" || departureCommand.executionId !== execution.value.executionId ||
      arrivalCommand.executionId !== execution.value.executionId || departureCommand.deltaVelocity.x !== 0 ||
      departureCommand.deltaVelocity.y * departureTangentialSign <= 0 ||
      arrivalCommand.deltaVelocity.x !== 0 ||
      arrivalCommand.deltaVelocity.y * departureTangentialSign >= 0) {
    return invalidEarthPlan("Earth transfer command order, time, identity, body, or direction is contradictory.");
  }
  const departureDeltaV = Math.abs(departureCommand.deltaVelocity.y);
  const arrivalDeltaV = Math.abs(arrivalCommand.deltaVelocity.y);
  const firstBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: plan.input.wetMassKilograms,
      dryAndPayloadMassKilograms: plan.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: departureDeltaV * 1_000,
    specificImpulseSeconds: plan.input.specificImpulseSeconds,
  });
  if (firstBurn.status !== "available" || firstBurn.finalMassKilograms === null) {
    return invalidEarthPlan("Earth transfer departure mass ledger is infeasible.");
  }
  const secondBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: firstBurn.finalMassKilograms,
      dryAndPayloadMassKilograms: plan.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: arrivalDeltaV * 1_000,
    specificImpulseSeconds: plan.input.specificImpulseSeconds,
  });
  if (secondBurn.status !== "available" || secondBurn.finalMassKilograms === null) {
    return invalidEarthPlan("Earth transfer arrival mass ledger is infeasible.");
  }
  const exhaustVelocity = plan.input.specificImpulseSeconds * 9.80665 / 1_000;
  if (hashCanonical(plan.firstBurn) !== hashCanonical(firstBurn) ||
      hashCanonical(plan.secondBurn) !== hashCanonical(secondBurn) ||
      departureCommand.postBurnMass !== firstBurn.finalMassKilograms ||
      arrivalCommand.postBurnMass !== secondBurn.finalMassKilograms ||
      departureCommand.minimumMass !== plan.input.dryAndPayloadMassKilograms ||
      arrivalCommand.minimumMass !== plan.input.dryAndPayloadMassKilograms ||
      departureCommand.effectiveExhaustVelocity !== exhaustVelocity ||
      arrivalCommand.effectiveExhaustVelocity !== exhaustVelocity) {
    return invalidEarthPlan("Earth transfer burn evidence, command mass, or propulsion authority is stale.");
  }
  const expectedTransfer = {
    ...baseline.transfer,
    firstBurnDeltaV: departureDeltaV,
    secondBurnDeltaV: arrivalDeltaV,
    totalDeltaV: departureDeltaV + arrivalDeltaV,
  };
  if (hashCanonical(plan.transfer) !== hashCanonical(expectedTransfer) ||
      plan.scheduledArrivalTimeSeconds !== arrival.simulationTime ||
      plan.timingDiscretizationSeconds !== arrival.simulationTime - baseline.transfer.transferTime) {
    return invalidEarthPlan("Earth transfer burn or arrival-time evidence does not match its schedule.");
  }
  const expectedPredictions = missionPredictions(
    plan.input,
    expectedTransfer,
    secondBurn.finalMassKilograms,
    arrival.simulationTime,
  );
  if (hashCanonical(execution.value.predictions) !== hashCanonical(expectedPredictions) ||
      hashCanonical(execution.value.constraints) !== hashCanonical(missionConstraints(plan.input))) {
    return invalidEarthPlan("Earth transfer predictions or constraints are stale relative to the qualified schedule.");
  }
  const normalizedPlan = clonePlain({ ...plan, executionInput: execution.value });
  if (execution.value.missionDefinitionHash !== hashEarthTransferScientificDefinition(normalizedPlan)) {
    return invalidEarthPlan("Earth transfer missionDefinitionHash is stale relative to its authoritative scientific inputs.");
  }
  return { ok: true, value: normalizedPlan };
}

export function planEarthTransferMission(
  input: EarthTransferMissionInput,
  executionId = "mission-execution:earth-hohmann",
  missionPlanId = "mission-plan:earth-hohmann",
): PlannedEarthTransferMission {
  validateInput(input);
  const earth = findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth");
  const muSi = earth?.gravitationalParameter.quantity.value;
  const earthMass = earth?.mass?.quantity.value;
  if (!earth || !Number.isFinite(muSi) || !Number.isFinite(earthMass) || !muSi || !earthMass) {
    throw new Error("The immutable offline Earth reference is unavailable.");
  }
  const muKilometres = muSi / 1_000_000_000;
  const transfer = calculateHohmannTransfer(
    muKilometres,
    input.initialRadiusKilometres,
    input.targetRadiusKilometres
  );
  const departureTangentialSign = earthTransferDepartureTangentialSign(input);
  const firstBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: input.wetMassKilograms,
      dryAndPayloadMassKilograms: input.dryAndPayloadMassKilograms
    },
    requestedDeltaVMetresPerSecond: transfer.firstBurnDeltaV * 1_000,
    specificImpulseSeconds: input.specificImpulseSeconds
  });
  if (firstBurn.status !== "available" || firstBurn.finalMassKilograms === null) {
    throw new Error("The first Hohmann burn exceeds the available ideal delta-v.");
  }
  const secondBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: firstBurn.finalMassKilograms,
      dryAndPayloadMassKilograms: input.dryAndPayloadMassKilograms
    },
    requestedDeltaVMetresPerSecond: transfer.secondBurnDeltaV * 1_000,
    specificImpulseSeconds: input.specificImpulseSeconds
  });
  if (secondBurn.status !== "available" || secondBurn.finalMassKilograms === null) {
    throw new Error("The second Hohmann burn exceeds the remaining ideal delta-v.");
  }

  const gravitationalStrength = muKilometres / earthMass;
  const circularSpeed = Math.sqrt(muKilometres / input.initialRadiusKilometres);
  const definition: SimulationDefinition = {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "mission-control:earth-hohmann-definition",
    bodies: [
      {
        id: "earth",
        mass: earthMass,
        radius: 6_378.1,
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        fixed: true
      },
      {
        id: "spacecraft",
        mass: input.wetMassKilograms,
        radius: 0.001,
        position: { x: input.initialRadiusKilometres, y: 0 },
        velocity: { x: 0, y: circularSpeed }
      }
    ],
    forceModel: {
      gravity: {
        kind: "gravity",
        strength: gravitationalStrength,
        exponent: 2,
        softening: 0
      }
    },
    collisionPolicy: { type: "pass-through" },
    runtime: {
      ...DEFAULT_SIMULATION_DEFINITION.runtime,
      timestep: EARTH_TRANSFER_TIMESTEP_SECONDS,
      substeps: 1,
      accuracyMode: "analysis"
    }
  };
  const snapshot = createSimulationSnapshot(definition);
  const targetCoreStep = Math.max(1, Math.round(transfer.transferTime / EARTH_TRANSFER_TIMESTEP_SECONDS));
  const scheduledArrivalTimeSeconds = targetCoreStep * EARTH_TRANSFER_TIMESTEP_SECONDS;
  const sourceHash = hashCanonical({
    version: "mission-control.ui-source/1",
    referenceCatalog: BUILT_IN_REFERENCE_CATALOG,
  });
  const effectiveExhaustVelocity = input.specificImpulseSeconds * 9.80665 / 1_000;
  const commands: MissionExecutionInput["commands"] = [
    {
      nodeId: "maneuver:departure",
      coreStep: 0,
      simulationTime: 0,
      sequence: 0,
      command: {
        id: `${executionId}:departure`,
        type: "apply-propulsive-impulse",
        bodyId: "spacecraft",
        deltaVelocity: { x: 0, y: departureTangentialSign * transfer.firstBurnDeltaV },
        postBurnMass: firstBurn.finalMassKilograms,
        effectiveExhaustVelocity,
        minimumMass: input.dryAndPayloadMassKilograms,
        maneuverId: "maneuver:departure",
        executionId
      }
    },
    {
      nodeId: "maneuver:arrival",
      coreStep: targetCoreStep,
      simulationTime: scheduledArrivalTimeSeconds,
      sequence: 1,
      command: {
        id: `${executionId}:arrival`,
        type: "apply-propulsive-impulse",
        bodyId: "spacecraft",
        deltaVelocity: { x: 0, y: -departureTangentialSign * transfer.secondBurnDeltaV },
        postBurnMass: secondBurn.finalMassKilograms,
        effectiveExhaustVelocity,
        minimumMass: input.dryAndPayloadMassKilograms,
        maneuverId: "maneuver:arrival",
        executionId
      }
    }
  ];
  const scheduleHash = hashMissionSchedule(commands);
  const plan: PlannedEarthTransferMission = {
    workflowVersion: EARTH_TRANSFER_WORKFLOW_VERSION,
    input: { ...input },
    transfer,
    firstBurn,
    secondBurn,
    scheduledArrivalTimeSeconds,
    timingDiscretizationSeconds: scheduledArrivalTimeSeconds - transfer.transferTime,
    executionInput: {
      schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
      executionId,
      missionPlanId,
      missionDefinitionHash: "fnv1a32:pending",
      sourceHash,
      unitSystemHash: unitContextHash(EARTH_MISSION_UNIT_CONTEXT),
      compilerVersion: "mission-control.ui-schedule/1",
      scheduleHash,
      initialDefinition: definition,
      initialSnapshot: snapshot,
      initialLogicalStep: 0,
      targetCoreStep,
      commands,
      predictions: missionPredictions(
        input,
        transfer,
        secondBurn.finalMassKilograms,
        scheduledArrivalTimeSeconds,
      ),
      constraints: missionConstraints(input)
    },
    assumptions: [
      "Planar two-body Hohmann estimate around the static offline Earth reference.",
      "Impulses are instantaneous and use the ideal rocket equation; steering, gravity, and drag losses are excluded.",
      "The arrival burn direction is frozen from the ideal half-ellipse geometry.",
      `Numerical execution uses a ${EARTH_TRANSFER_TIMESTEP_SECONDS} s fixed microstep and reports its timing discretization.`
    ]
  };
  const missionDefinitionHash = hashEarthTransferScientificDefinition(plan);
  const execution = validateMissionExecutionInput({
    ...plan.executionInput,
    missionDefinitionHash,
  });
  if (!execution.ok) throw new Error(`Earth transfer plan is invalid: ${execution.error}`);
  return { ...plan, executionInput: execution.value };
}

export function planEarthFiniteBurnMission(
  transferInput: EarthTransferMissionInput,
  burnInput: EarthFiniteBurnInput,
  executionId = "mission-execution:earth-finite-burn",
  missionPlanId = "mission-plan:earth-finite-burn",
): PlannedEarthFiniteBurnMission {
  validateFiniteBurnInput(burnInput);
  const transferPlan = planEarthTransferMission(transferInput, `${executionId}:source`, missionPlanId);
  const definition = clonePlain(transferPlan.executionInput.initialDefinition);
  const snapshot = clonePlain(transferPlan.executionInput.initialSnapshot);
  const contextHash = unitContextHash(EARTH_MISSION_UNIT_CONTEXT);
  const engine: EngineDefinition = {
    schemaVersion: ENGINE_DEFINITION_SCHEMA_VERSION,
    id: "engine:earth-qualified-main",
    label: "Qualified constant-thrust educational engine",
    maximumThrust: unitQualifiedScalar(burnInput.maximumThrustNewtons, "force", "si.newton"),
    specificImpulse: unitQualifiedScalar(
      transferInput.specificImpulseSeconds,
      "specific-impulse",
      "si.second-specific-impulse",
    ),
    minimumThrottle: EARTH_FINITE_BURN_MINIMUM_THROTTLE,
    maximumContinuousBurnDuration: unitQualifiedScalar(
      EARTH_FINITE_BURN_MAXIMUM_DURATION_SECONDS,
      "time",
      "si.second",
    ),
  };
  const spacecraft: SpacecraftDefinition = {
    schemaVersion: SPACECRAFT_DEFINITION_SCHEMA_VERSION,
    id: "spacecraft:earth-transfer",
    bodyId: "spacecraft",
    label: "Earth transfer spacecraft",
    unitContextHash: contextHash,
    engineId: engine.id,
    dryMass: unitQualifiedScalar(transferInput.dryAndPayloadMassKilograms, "mass", "si.kilogram"),
    payloadMass: unitQualifiedScalar(0, "mass", "si.kilogram"),
    propellantMass: unitQualifiedScalar(
      transferInput.wetMassKilograms - transferInput.dryAndPayloadMassKilograms,
      "mass",
      "si.kilogram",
    ),
    wetMass: unitQualifiedScalar(transferInput.wetMassKilograms, "mass", "si.kilogram"),
    minimumReservePropellant: unitQualifiedScalar(0, "mass", "si.kilogram"),
  };
  const body = snapshot.bodies.find((candidate) => candidate.id === spacecraft.bodyId);
  const propulsion = resolveSpacecraftPropulsion(spacecraft, engine, EARTH_MISSION_UNIT_CONTEXT, body);
  if (!propulsion.ok) throw new Error(`Finite-burn propulsion is invalid: ${propulsion.error}`);
  const maneuver: FiniteBurnManeuverNode = {
    schemaVersion: MANEUVER_NODE_SCHEMA_VERSION,
    id: "maneuver:qualified-finite-departure",
    spacecraftId: spacecraft.id,
    bodyId: spacecraft.bodyId,
    sequence: 0,
    simulationTime: 0,
    coreStep: 0,
    unitContextHash: contextHash,
    frame: { kind: "local-orbital", primaryBodyId: "earth" },
    label: "Bounded prograde finite departure burn",
    kind: "finite-burn",
    direction: { x: 0, y: 1 },
    throttle: burnInput.throttle,
    duration: burnInput.durationSeconds,
  };
  const missionDefinitionHash = hashCanonical({
    version: EARTH_FINITE_BURN_WORKFLOW_VERSION,
    transferInput,
    burnInput,
    definition,
    engine,
    spacecraft,
    maneuver,
  });
  const scientificInputs = {
    missionPlanId,
    missionDefinitionHash,
    definition,
    cursor: { coreStep: snapshot.step, simulationTime: snapshot.time },
    maneuvers: [maneuver],
    spacecraft: [propulsion.value],
    ignitionSnapshots: { [maneuver.id]: snapshot },
  } as const;
  const compiled = compileManeuverSchedule({
    ...scientificInputs,
    executionId,
    scientificInputHash: hashManeuverCompilerScientificInputs(scientificInputs),
  });
  const ledger = compiled.ledger[0];
  const executionInput: MissionExecutionInput = {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId,
    missionPlanId,
    missionDefinitionHash,
    sourceHash: transferPlan.executionInput.sourceHash,
    unitSystemHash: contextHash,
    compilerVersion: compiled.compilerVersion,
    scheduleHash: hashMissionSchedule(compiled.commands),
    initialDefinition: definition,
    initialSnapshot: snapshot,
    initialLogicalStep: 0,
    targetCoreStep: ledger.endCoreStepExclusive,
    commands: compiled.commands,
    predictions: [
      prediction("prediction:finite-duration", "mission-duration", "si.second", "simulation-frame", [], burnInput.durationSeconds, "exact-discrete-state"),
      prediction("prediction:finite-delta-v", "total-delta-v", "si.kilometer-per-second", "spacecraft-inertial", ["spacecraft"], ledger.idealDeltaV, "analytical-estimate"),
      prediction("prediction:finite-final-mass", "final-mass", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], ledger.finalMass, "analytical-estimate"),
      prediction("prediction:finite-propellant", "propellant-used", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], ledger.propellantUsed, "analytical-estimate"),
    ],
    constraints: [
      {
        id: "constraint:finite-dry-mass-floor",
        metric: "final-mass",
        unitId: "si.kilogram",
        operator: "greater-than-or-equal",
        threshold: transferInput.dryAndPayloadMassKilograms,
      },
      {
        id: "constraint:finite-propellant-capacity",
        metric: "propellant-used",
        unitId: "si.kilogram",
        operator: "less-than-or-equal",
        threshold: transferInput.wetMassKilograms - transferInput.dryAndPayloadMassKilograms,
      },
    ],
  };
  const validation = validateMissionExecutionInput(executionInput);
  if (!validation.ok) throw new Error(`Finite-burn execution input is invalid: ${validation.error}`);
  return {
    workflowVersion: EARTH_FINITE_BURN_WORKFLOW_VERSION,
    transferInput: { ...transferInput },
    burnInput: { ...burnInput },
    engine: clonePlain(engine),
    spacecraft: clonePlain(spacecraft),
    maneuver: clonePlain(maneuver),
    compiled: clonePlain(compiled),
    executionInput: validation.value,
    predictedPath: [
      `Start on the ${transferInput.initialRadiusKilometres} km circular reference orbit.`,
      `Apply ${burnInput.maximumThrustNewtons * burnInput.throttle} N prograde for ${burnInput.durationSeconds} s over ${ledger.endCoreStepExclusive} core microsteps.`,
      "Numerically propagate the thrusting arc to the bounded burn endpoint; no Lambert target solution is claimed.",
    ],
    assumptions: [
      "Constant maximum thrust, throttle, and specific impulse during the bounded burn.",
      "The local-orbital prograde direction is resolved once from the exact ignition snapshot and then remains inertial.",
      "The ideal rocket-equation delta-v is prediction evidence; the core independently integrates thrust, gravity, and mass flow.",
    ],
  };
}

export async function executeEarthFiniteBurnMission(
  plan: PlannedEarthFiniteBurnMission,
  options: {
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: MissionExecutionProgress) => void;
    readonly now?: () => string;
  } = {},
): Promise<EarthFiniteBurnMissionEvidence> {
  let finalCheckpointHash: string | null = null;
  const execution = await executeMission(plan.executionInput, {
    signal: options.signal,
    onProgress: (progress) => {
      finalCheckpointHash = progress.checkpoint.hash;
      options.onProgress?.(progress);
    },
    now: options.now,
    collectMeasurements: (checkpoint) => collectEarthFiniteBurnMeasurements(plan, checkpoint),
  });
  const spacecraft = execution.snapshot.bodies.find((body) => body.id === "spacecraft");
  const finalMass = spacecraft?.mass ?? null;
  const propellantUsed = finalMass === null ? null : plan.transferInput.wetMassKilograms - finalMass;
  const idealDeltaV = finalMass === null
    ? null
    : executedIdealDeltaV(plan, finalMass);
  return {
    execution,
    finalMassKilograms: finalMass,
    propellantUsedKilograms: propellantUsed,
    idealDeltaVKilometresPerSecond: idealDeltaV,
    replayVerified: validateMissionExecutionResult(execution, plan.executionInput).ok,
    finalCheckpointHash,
  };
}

export function branchEarthTransferMissionFromExecution(
  sourcePlan: PlannedEarthTransferMission,
  sourceEvidence: EarthTransferMissionEvidence,
  newMissionPlanId: string,
): EarthTransferMissionBranch {
  if (!portableMissionId(newMissionPlanId)) throw new Error("Mission branch requires a distinct valid plan id.");
  const scientificSource = validatePlannedEarthTransferMission(sourcePlan);
  if (!scientificSource.ok) throw new Error(`Mission branch source plan is invalid: ${scientificSource.error}`);
  const source = scientificSource.value;
  if (newMissionPlanId === source.executionInput.missionPlanId) {
    throw new Error("Mission branch requires a distinct valid plan id.");
  }
  const validation = validateMissionExecutionResult(sourceEvidence.execution, source.executionInput);
  if (!validation.ok) throw new Error(`Mission branch source evidence is invalid: ${validation.error}`);
  const sourceBefore = hashCanonical(source);
  const executionId = `${newMissionPlanId}:execution`;
  const commands = source.executionInput.commands.map((scheduled, sequence) => ({
    ...clonePlain(scheduled),
    sequence,
    command: {
      ...clonePlain(scheduled.command),
      id: `${executionId}:command:${sequence}`,
      ...(scheduled.command.type === "apply-propulsive-impulse" ? { executionId } : {}),
    },
  }));
  const executionInput = {
    ...clonePlain(source.executionInput),
    executionId,
    missionPlanId: newMissionPlanId,
    scheduleHash: hashMissionSchedule(commands),
    commands,
  };
  const branchInput = validateMissionExecutionInput(executionInput);
  if (!branchInput.ok) throw new Error(`Mission branch schedule is invalid: ${branchInput.error}`);
  const plan: PlannedEarthTransferMission = {
    ...clonePlain(source),
    input: clonePlain(source.input),
    executionInput: branchInput.value,
  };
  const branchScientific = validatePlannedEarthTransferMission(plan);
  if (!branchScientific.ok) throw new Error(`Mission branch scientific inputs are invalid: ${branchScientific.error}`);
  if (hashCanonical(source) !== sourceBefore) throw new Error("Mission branching mutated its retained source.");
  const provenance = {
    version: "mission-control.retained-execution-branch/1",
    id: newMissionPlanId,
    sourceMissionPlanId: source.executionInput.missionPlanId,
    sourceMissionDefinitionHash: source.executionInput.missionDefinitionHash,
    sourceResultId: validation.value.id,
    sourceResultHash: validation.value.resultHash,
  } as const;
  return {
    id: newMissionPlanId,
    kind: "retained-execution",
    sourceMissionPlanId: provenance.sourceMissionPlanId,
    sourceMissionDefinitionHash: provenance.sourceMissionDefinitionHash,
    sourceResultId: provenance.sourceResultId,
    sourceResultHash: provenance.sourceResultHash,
    candidateId: null,
    plan: branchScientific.value,
    promotionEvidence: null,
    provenanceHash: hashCanonical(provenance),
  };
}

export async function executeEarthTransferMission(
  plan: PlannedEarthTransferMission,
  options: {
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: MissionExecutionProgress) => void;
    readonly resume?: MissionExecutionCheckpoint;
    readonly now?: () => string;
  } = {}
): Promise<EarthTransferMissionEvidence> {
  const execution = await executeMission(plan.executionInput, {
    signal: options.signal,
    onProgress: options.onProgress,
    resume: options.resume,
    now: options.now,
    collectMeasurements: (checkpoint) => collectEarthTransferMeasurements(plan, checkpoint)
  });
  const spacecraft = execution.snapshot.bodies.find((body) => body.id === "spacecraft");
  const earth = execution.snapshot.bodies.find((body) => body.id === "earth");
  const finalRadius = spacecraft && earth
    ? Math.hypot(spacecraft.position.x - earth.position.x, spacecraft.position.y - earth.position.y)
    : null;
  return {
    execution,
    finalRadiusKilometres: finalRadius,
    radiusErrorKilometres: finalRadius === null ? null : finalRadius - plan.input.targetRadiusKilometres,
    finalMassKilograms: spacecraft?.mass ?? null,
    propellantUsedKilograms: spacecraft
      ? plan.input.wetMassKilograms - spacecraft.mass
      : null
  };
}

function missionPredictions(
  input: EarthTransferMissionInput,
  transfer: HohmannTransfer,
  finalMassKilograms: number,
  scheduledArrivalTimeSeconds: number,
): MissionExecutionInput["predictions"] {
  const frameId = "earth-centered-inertial";
  const pair = ["earth", "spacecraft"];
  return [
    prediction("prediction:arrival-time", "mission-duration", "si.second", "simulation-frame", [], scheduledArrivalTimeSeconds, "numerical-estimate"),
    prediction("prediction:arrival-radius", "arrival-radius", "si.kilometer", frameId, pair, input.targetRadiusKilometres, "analytical-estimate"),
    prediction("prediction:periapsis", "periapsis-radius", "si.kilometer", frameId, pair, input.targetRadiusKilometres, "analytical-estimate"),
    prediction("prediction:apoapsis", "apoapsis-radius", "si.kilometer", frameId, pair, input.targetRadiusKilometres, "analytical-estimate"),
    prediction("prediction:total-delta-v", "total-delta-v", "si.kilometer-per-second", "spacecraft-inertial", ["spacecraft"], transfer.totalDeltaV, "analytical-estimate"),
    prediction("prediction:final-mass", "final-mass", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], finalMassKilograms, "analytical-estimate"),
    prediction("prediction:propellant", "propellant-used", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], input.wetMassKilograms - finalMassKilograms, "analytical-estimate"),
  ];
}

function prediction(
  id: string,
  metric: string,
  unitId: string,
  frameId: string,
  bodyIds: readonly string[],
  value: number,
  reliability: MissionExecutionInput["predictions"][number]["reliability"],
): MissionExecutionInput["predictions"][number] {
  return { id, metric, unitId, frameId, bodyIds, value, reliability };
}

function missionConstraints(input: EarthTransferMissionInput): MissionExecutionInput["constraints"] {
  const radiusToleranceKilometres = 500;
  return [
    {
      id: "constraint:arrival-radius-minimum",
      metric: "arrival-radius",
      unitId: "si.kilometer",
      operator: "greater-than-or-equal",
      threshold: input.targetRadiusKilometres - radiusToleranceKilometres,
    },
    {
      id: "constraint:arrival-radius-maximum",
      metric: "arrival-radius",
      unitId: "si.kilometer",
      operator: "less-than-or-equal",
      threshold: input.targetRadiusKilometres + radiusToleranceKilometres,
    },
    {
      id: "constraint:dry-mass-floor",
      metric: "final-mass",
      unitId: "si.kilogram",
      operator: "greater-than-or-equal",
      threshold: input.dryAndPayloadMassKilograms,
    },
    {
      id: "constraint:propellant-capacity",
      metric: "propellant-used",
      unitId: "si.kilogram",
      operator: "less-than-or-equal",
      threshold: input.wetMassKilograms - input.dryAndPayloadMassKilograms,
    },
  ];
}

function collectEarthTransferMeasurements(
  plan: PlannedEarthTransferMission,
  checkpoint: MissionExecutionCheckpoint,
): readonly MissionExecutedMeasurement[] {
  const spacecraft = checkpoint.snapshot.bodies.find((body) => body.id === "spacecraft");
  const earth = checkpoint.snapshot.bodies.find((body) => body.id === "earth");
  const pair = ["earth", "spacecraft"] as const;
  const relativePosition = spacecraft && earth
    ? { x: spacecraft.position.x - earth.position.x, y: spacecraft.position.y - earth.position.y }
    : null;
  const relativeVelocity = spacecraft && earth
    ? { x: spacecraft.velocity.x - earth.velocity.x, y: spacecraft.velocity.y - earth.velocity.y }
    : null;
  const radius = relativePosition ? Math.hypot(relativePosition.x, relativePosition.y) : null;
  const gravitationalStrength = checkpoint.definition.forceModel.gravity.strength;
  const mu = earth ? gravitationalStrength * earth.mass : null;
  const apses = relativePosition && relativeVelocity && radius && mu && mu > 0
    ? osculatingApses(relativePosition, relativeVelocity, radius, mu)
    : null;
  const totalDeltaV = checkpoint.events
    .filter((event) => event.type === "impulse" && event.involvedBodyIds.includes("spacecraft"))
    .reduce((sum, event) => sum + (event.measurements.deltaVelocity ?? 0), 0);
  const finalMass = spacecraft?.mass ?? null;
  const propellantUsed = finalMass === null ? null : plan.input.wetMassKilograms - finalMass;
  return [
    measurement("mission-duration", "si.second", "simulation-frame", [], checkpoint.snapshot.time, "exact-discrete-state"),
    measurement("arrival-radius", "si.kilometer", "earth-centered-inertial", pair, radius, radius === null ? "unavailable" : "exact-discrete-state"),
    measurement("periapsis-radius", "si.kilometer", "earth-centered-inertial", pair, apses?.periapsis ?? null, apses ? "numerical-estimate" : "unavailable"),
    measurement("apoapsis-radius", "si.kilometer", "earth-centered-inertial", pair, apses?.apoapsis ?? null, apses ? "numerical-estimate" : "unavailable"),
    measurement("total-delta-v", "si.kilometer-per-second", "spacecraft-inertial", ["spacecraft"], totalDeltaV, "exact-discrete-state"),
    measurement("final-mass", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], finalMass, finalMass === null ? "unavailable" : "exact-discrete-state"),
    measurement("propellant-used", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], propellantUsed, propellantUsed === null ? "unavailable" : "exact-discrete-state"),
  ];
}

function collectEarthFiniteBurnMeasurements(
  plan: PlannedEarthFiniteBurnMission,
  checkpoint: MissionExecutionCheckpoint,
): readonly MissionExecutedMeasurement[] {
  const spacecraft = checkpoint.snapshot.bodies.find((body) => body.id === "spacecraft");
  const finalMass = spacecraft?.mass ?? null;
  const propellantUsed = finalMass === null ? null : plan.transferInput.wetMassKilograms - finalMass;
  return [
    measurement("mission-duration", "si.second", "simulation-frame", [], checkpoint.snapshot.time, "exact-discrete-state"),
    measurement(
      "total-delta-v",
      "si.kilometer-per-second",
      "spacecraft-inertial",
      ["spacecraft"],
      finalMass === null ? null : executedIdealDeltaV(plan, finalMass),
      finalMass === null ? "unavailable" : "analytical-estimate",
    ),
    measurement("final-mass", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], finalMass, finalMass === null ? "unavailable" : "exact-discrete-state"),
    measurement("propellant-used", "si.kilogram", "spacecraft-mass-state", ["spacecraft"], propellantUsed, propellantUsed === null ? "unavailable" : "exact-discrete-state"),
  ];
}

function measurement(
  metric: string,
  unitId: string,
  frameId: string,
  bodyIds: readonly string[],
  value: number | null,
  reliability: MissionExecutedMeasurement["reliability"],
): MissionExecutedMeasurement {
  return { metric, unitId, frameId, bodyIds, value, reliability };
}

function executedIdealDeltaV(plan: PlannedEarthFiniteBurnMission, finalMass: number): number {
  const effectiveExhaustVelocityKilometresPerSecond =
    plan.transferInput.specificImpulseSeconds * 9.80665 / 1_000;
  return effectiveExhaustVelocityKilometresPerSecond *
    Math.log(plan.transferInput.wetMassKilograms / finalMass);
}

function osculatingApses(
  position: { readonly x: number; readonly y: number },
  velocity: { readonly x: number; readonly y: number },
  radius: number,
  mu: number,
): { readonly periapsis: number; readonly apoapsis: number } | null {
  const speedSquared = velocity.x * velocity.x + velocity.y * velocity.y;
  const specificEnergy = speedSquared / 2 - mu / radius;
  if (!Number.isFinite(specificEnergy) || specificEnergy >= 0) return null;
  const angularMomentum = position.x * velocity.y - position.y * velocity.x;
  const eccentricitySquared = 1 + (2 * specificEnergy * angularMomentum * angularMomentum) / (mu * mu);
  if (!Number.isFinite(eccentricitySquared) || eccentricitySquared < -1e-12) return null;
  const semimajorAxis = -mu / (2 * specificEnergy);
  const eccentricity = Math.sqrt(Math.max(0, eccentricitySquared));
  const periapsis = semimajorAxis * (1 - eccentricity);
  const apoapsis = semimajorAxis * (1 + eccentricity);
  return Number.isFinite(periapsis) && Number.isFinite(apoapsis) && periapsis > 0 && apoapsis >= periapsis
    ? { periapsis, apoapsis }
    : null;
}

export async function runEarthTransferUncertainty(
  plan: PlannedEarthTransferMission,
  options: EarthTransferStudyOptions
): Promise<MissionUncertaintyResult> {
  const definition = {
    schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
    id: "uncertainty:earth-departure-burn",
    missionPlanId: plan.executionInput.missionPlanId,
    missionDefinitionHash: plan.executionInput.missionDefinitionHash,
    unitSystemHash: plan.executionInput.unitSystemHash,
    seed: "earth-transfer-seed-1",
    seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
    sampleCount: options.uncertaintySampleCount ?? 8,
    variables: [{
      id: "departure-delta-v",
      target: { kind: "maneuver" as const, nodeId: "maneuver:departure", component: "magnitude" as const },
      dimension: "velocity" as const,
      unitId: "si.kilometer-per-second",
      distribution: {
        kind: "uniform" as const,
        minimum: unitQualifiedScalar(plan.transfer.firstBurnDeltaV * 0.99, "velocity", "si.kilometer-per-second"),
        maximum: unitQualifiedScalar(plan.transfer.firstBurnDeltaV * 1.01, "velocity", "si.kilometer-per-second")
      }
    }],
    createdAt: (options.now ?? (() => new Date().toISOString()))()
  };
  const runId = options.runId ?? "earth-transfer";
  return runMissionUncertainty({
    resultId: `uncertainty-result:${runId}`,
    generationId: `generation:${runId}`,
    sessionId: `session:${runId}`,
    definition,
    baseInput: plan.executionInput,
    prepareInput: (base, sample) => perturbDepartureBurn(plan, base, sample, `${runId}:${sample.sampleId}`),
    runner: options.runner ?? directMissionRunner,
    workerCount: options.workerCount,
    timeoutMs: 60_000,
    signal: options.signal,
    resume: options.resumeUncertainty,
    now: options.now,
    collectMetrics: (result) => studyMetrics(plan, result)
  });
}

export async function runEarthTransferOptimization(
  plan: PlannedEarthTransferMission,
  options: EarthTransferStudyOptions
): Promise<MissionOptimizationResult> {
  const definition = options.optimizationDefinition ?? createEarthTransferOptimizationDefinition(
    plan,
    (options.now ?? (() => new Date().toISOString()))(),
  );
  const runId = options.runId ?? "earth-transfer";
  return runMissionOptimization({
    resultId: `optimization-result:${runId}`,
    generationId: `generation:${runId}`,
    sessionId: `session:${runId}`,
    definition,
    baseInput: plan.executionInput,
    prepareInput: (base, candidate) => perturbDepartureBurn(plan, base, candidate, `${runId}:${candidate.candidateId}`),
    runner: options.runner ?? directMissionRunner,
    workerCount: options.workerCount,
    timeoutMs: 60_000,
    signal: options.signal,
    resume: options.resumeOptimization,
    now: options.now,
    collectMetrics: (result) => studyMetrics(plan, result)
  });
}

export function createEarthTransferOptimizationDefinition(
  plan: PlannedEarthTransferMission,
  createdAt = new Date().toISOString(),
): MissionOptimizationDefinition {
  return {
    schemaVersion: MISSION_OPTIMIZATION_SCHEMA_VERSION,
    id: "optimization:earth-departure-burn",
    missionPlanId: plan.executionInput.missionPlanId,
    missionDefinitionHash: plan.executionInput.missionDefinitionHash,
    unitSystemHash: plan.executionInput.unitSystemHash,
    algorithm: "bounded-grid" as const,
    algorithmVersion: MISSION_OPTIMIZATION_ALGORITHM_VERSION,
    variables: [{
      id: "departure-delta-v",
      target: { kind: "maneuver" as const, nodeId: "maneuver:departure", component: "magnitude" as const },
      dimension: "velocity" as const,
      unitId: "si.kilometer-per-second",
      minimum: unitQualifiedScalar(plan.transfer.firstBurnDeltaV * 0.98, "velocity", "si.kilometer-per-second"),
      maximum: unitQualifiedScalar(plan.transfer.firstBurnDeltaV * 1.02, "velocity", "si.kilometer-per-second"),
      steps: 5
    }],
    objectives: [
      { id: "objective:radius-error", metric: "arrival-radius-error", dimension: "length" as const, unitId: "si.kilometer", direction: "minimize" as const },
      { id: "objective:propellant", metric: "propellant-used", dimension: "mass" as const, unitId: "si.kilogram", direction: "minimize" as const }
    ],
    constraints: [{
      id: "constraint:propellant",
      metric: "propellant-used",
      dimension: "mass" as const,
      unitId: "si.kilogram",
      operator: "less-than-or-equal" as const,
      threshold: unitQualifiedScalar(
        plan.input.wetMassKilograms - plan.input.dryAndPayloadMassKilograms,
        "mass",
        "si.kilogram"
      )
    }],
    maximumCandidates: 5,
    createdAt,
  };
}

interface EarthTransferPromotionPlan {
  readonly id: string;
  readonly revision: number;
  readonly definitionHash: string;
  readonly plan: PlannedEarthTransferMission;
}

export function promoteEarthTransferOptimizationCandidate(input: {
  readonly sourcePlan: PlannedEarthTransferMission;
  readonly definition: MissionOptimizationDefinition;
  readonly result: MissionOptimizationResult;
  readonly candidateId: string;
  readonly newMissionPlanId: string;
}): EarthTransferMissionBranch {
  const source: EarthTransferPromotionPlan = {
    id: input.sourcePlan.executionInput.missionPlanId,
    revision: 0,
    definitionHash: input.sourcePlan.executionInput.missionDefinitionHash,
    plan: clonePlain(input.sourcePlan),
  };
  const promoted = promoteOptimizationCandidate({
    sourcePlan: source,
    expectedSourceRevision: 0,
    newMissionPlanId: input.newMissionPlanId,
    definition: input.definition,
    result: input.result,
    candidateId: input.candidateId,
    adapter: {
      clone: clonePlain,
      validate: validateEarthTransferPromotionPlan,
      planId: (candidate) => candidate.id,
      revision: (candidate) => candidate.revision,
      definitionHash: (candidate) => candidate.definitionHash,
      unitSystemHash: input.sourcePlan.executionInput.unitSystemHash,
      applyDecisionVariables: (candidate, values, _expectedRevision, identity) => {
        const scalar = values["departure-delta-v"];
        if (!scalar || scalar.dimension !== "velocity" || scalar.unitId !== "si.kilometer-per-second") {
          throw new Error("Promoted candidate lacks its qualified departure delta-v.");
        }
        const promotedPlan = applyPromotedDeparture(
          candidate.plan,
          scalar.value,
          identity.newMissionPlanId,
          identity.candidateHash,
        );
        return {
          ...candidate,
          definitionHash: promotedPlan.executionInput.missionDefinitionHash,
          plan: promotedPlan,
        };
      },
      createIndependentBranch: (candidate, identity) => ({
        ...clonePlain(candidate),
        id: identity.newMissionPlanId,
      }),
    },
  });
  const provenance = {
    version: "mission-control.optimization-candidate-branch/1",
    id: promoted.plan.id,
    sourceResultId: input.result.id,
    sourceResultHash: input.result.resultHash,
    promotionEvidenceHash: promoted.evidence.evidenceHash,
  } as const;
  return {
    id: promoted.plan.id,
    kind: "optimization-candidate",
    sourceMissionPlanId: promoted.evidence.sourceMissionPlanId,
    sourceMissionDefinitionHash: promoted.evidence.sourceMissionDefinitionHash,
    sourceResultId: input.result.id,
    sourceResultHash: input.result.resultHash,
    candidateId: promoted.evidence.candidateId,
    plan: promoted.plan.plan,
    promotionEvidence: promoted.evidence,
    provenanceHash: hashCanonical(provenance),
  };
}

const directMissionRunner: MissionTaskRunner = ({ input, signal, resume, onProgress }) =>
  executeMission(input, { signal, resume, onProgress });

function perturbDepartureBurn(
  plan: PlannedEarthTransferMission,
  base: MissionExecutionInput,
  sample: MissionUncertaintySample | MissionOptimizationCandidate,
  identity: string
): MissionExecutionInput {
  const scalar = sample.values["departure-delta-v"];
  if (!scalar || scalar.dimension !== "velocity" || scalar.unitId !== "si.kilometer-per-second") {
    throw new Error("Study sample does not contain the qualified departure delta-v.");
  }
  const firstBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: plan.input.wetMassKilograms,
      dryAndPayloadMassKilograms: plan.input.dryAndPayloadMassKilograms
    },
    requestedDeltaVMetresPerSecond: scalar.value * 1_000,
    specificImpulseSeconds: plan.input.specificImpulseSeconds
  });
  if (firstBurn.status !== "available" || firstBurn.finalMassKilograms === null) {
    throw new Error("Perturbed departure burn is infeasible.");
  }
  const secondBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: firstBurn.finalMassKilograms,
      dryAndPayloadMassKilograms: plan.input.dryAndPayloadMassKilograms
    },
    requestedDeltaVMetresPerSecond: plan.transfer.secondBurnDeltaV * 1_000,
    specificImpulseSeconds: plan.input.specificImpulseSeconds
  });
  if (secondBurn.status !== "available" || secondBurn.finalMassKilograms === null) {
    throw new Error("Perturbed mission cannot retain enough propellant for arrival.");
  }
  const firstPostBurnMass = firstBurn.finalMassKilograms;
  const secondPostBurnMass = secondBurn.finalMassKilograms;
  const executionId = `${base.executionId}:${hashCanonical(identity).slice(-8)}`;
  const departureTangentialSign = earthTransferDepartureTangentialSign(plan.input);
  const commands: MissionExecutionInput["commands"] = base.commands.map((scheduled, index) => ({
    ...scheduled,
    command: index === 0 && scheduled.command.type === "apply-propulsive-impulse"
      ? {
          ...scheduled.command,
          id: `${executionId}:departure`,
          executionId,
          deltaVelocity: { x: 0, y: departureTangentialSign * scalar.value },
          postBurnMass: firstPostBurnMass
        }
      : index === 1 && scheduled.command.type === "apply-propulsive-impulse"
        ? {
            ...scheduled.command,
            id: `${executionId}:arrival`,
            executionId,
            postBurnMass: secondPostBurnMass
          }
        : scheduled.command
  }));
  return {
    ...base,
    executionId,
    scheduleHash: hashMissionSchedule(commands),
    commands
  };
}

function applyPromotedDeparture(
  sourcePlan: PlannedEarthTransferMission,
  departureDeltaV: number,
  missionPlanId: string,
  candidateHash: string,
): PlannedEarthTransferMission {
  const sample: MissionOptimizationCandidate = {
    candidateIndex: 0,
    candidateId: `promotion:${candidateHash.slice(-16)}`,
    candidateHash,
    values: {
      "departure-delta-v": unitQualifiedScalar(
        departureDeltaV,
        "velocity",
        "si.kilometer-per-second",
      ),
    },
  };
  const executionInput = perturbDepartureBurn(
    sourcePlan,
    sourcePlan.executionInput,
    sample,
    `${missionPlanId}:${candidateHash}`,
  );
  const firstBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: sourcePlan.input.wetMassKilograms,
      dryAndPayloadMassKilograms: sourcePlan.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: departureDeltaV * 1_000,
    specificImpulseSeconds: sourcePlan.input.specificImpulseSeconds,
  });
  if (firstBurn.status !== "available" || firstBurn.finalMassKilograms === null) {
    throw new Error("Promoted departure burn is infeasible.");
  }
  const secondBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: firstBurn.finalMassKilograms,
      dryAndPayloadMassKilograms: sourcePlan.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: sourcePlan.transfer.secondBurnDeltaV * 1_000,
    specificImpulseSeconds: sourcePlan.input.specificImpulseSeconds,
  });
  if (secondBurn.status !== "available" || secondBurn.finalMassKilograms === null) {
    throw new Error("Promoted mission cannot retain enough propellant for arrival.");
  }
  const transfer = {
    ...sourcePlan.transfer,
    firstBurnDeltaV: departureDeltaV,
    totalDeltaV: departureDeltaV + sourcePlan.transfer.secondBurnDeltaV,
  };
  const predictions = missionPredictions(
    sourcePlan.input,
    transfer,
    secondBurn.finalMassKilograms,
    sourcePlan.scheduledArrivalTimeSeconds,
  );
  const provisionalInput: MissionExecutionInput = {
    ...executionInput,
    missionPlanId,
    missionDefinitionHash: "fnv1a32:pending",
    predictions,
  };
  const provisionalPlan: PlannedEarthTransferMission = {
    ...clonePlain(sourcePlan),
    transfer,
    firstBurn,
    secondBurn,
    executionInput: provisionalInput,
    assumptions: [
      ...sourcePlan.assumptions,
      "The departure delta-v was promoted from an exact, completed, feasible bounded-grid candidate with retained execution and replay provenance.",
    ],
  };
  const missionDefinitionHash = hashEarthTransferScientificDefinition(provisionalPlan);
  const validation = validateMissionExecutionInput({ ...provisionalInput, missionDefinitionHash });
  if (!validation.ok) throw new Error(`Promoted mission execution input is invalid: ${validation.error}`);
  const candidate = { ...provisionalPlan, executionInput: validation.value };
  const scientificValidation = validatePlannedEarthTransferMission(candidate);
  if (!scientificValidation.ok) {
    throw new Error(`Promoted mission scientific inputs are invalid: ${scientificValidation.error}`);
  }
  return scientificValidation.value;
}

function validateEarthTransferPromotionPlan(value: unknown):
  | { readonly ok: true; readonly value: EarthTransferPromotionPlan }
  | { readonly ok: false; readonly error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "Earth transfer promotion plan must be an object." };
  }
  const candidate = value as Partial<EarthTransferPromotionPlan>;
  if (!candidate.id || !portableMissionId(candidate.id) || candidate.revision !== 0 ||
      typeof candidate.definitionHash !== "string" || !candidate.plan) {
    return { ok: false, error: "Earth transfer promotion plan identity is invalid." };
  }
  const execution = validateMissionExecutionInput(candidate.plan.executionInput);
  if (!execution.ok || execution.value.missionPlanId !== candidate.id ||
      execution.value.missionDefinitionHash !== candidate.definitionHash) {
    return { ok: false, error: "Earth transfer promotion plan does not match its authoritative execution input." };
  }
  return { ok: true, value: clonePlain(candidate as EarthTransferPromotionPlan) };
}

function studyMetrics(plan: PlannedEarthTransferMission, result: MissionExecutionResult) {
  const spacecraft = result.snapshot.bodies.find((body) => body.id === "spacecraft");
  const earth = result.snapshot.bodies.find((body) => body.id === "earth");
  const radius = spacecraft && earth
    ? Math.hypot(spacecraft.position.x - earth.position.x, spacecraft.position.y - earth.position.y)
    : null;
  return [
    {
      metric: "arrival-radius-error",
      dimension: "length" as const,
      unitId: "si.kilometer",
      value: radius === null ? null : Math.abs(radius - plan.input.targetRadiusKilometres),
      reliability: radius === null ? "unavailable" as const : "numerical-estimate" as const
    },
    {
      metric: "propellant-used",
      dimension: "mass" as const,
      unitId: "si.kilogram",
      value: spacecraft ? plan.input.wetMassKilograms - spacecraft.mass : null,
      reliability: spacecraft ? "exact-discrete-state" as const : "unavailable" as const
    }
  ];
}

function validateInput(input: EarthTransferMissionInput): void {
  for (const [value, label] of [
    [input.initialRadiusKilometres, "Initial radius"],
    [input.targetRadiusKilometres, "Target radius"],
    [input.wetMassKilograms, "Wet mass"],
    [input.dryAndPayloadMassKilograms, "Dry-and-payload mass"],
    [input.specificImpulseSeconds, "Specific impulse"]
  ] as const) {
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be finite and positive.`);
  }
  if (input.initialRadiusKilometres <= 6_378.1 || input.targetRadiusKilometres <= 6_378.1) {
    throw new Error("Earth transfer radii must remain above the nominal equatorial surface.");
  }
  if (input.initialRadiusKilometres === input.targetRadiusKilometres) {
    throw new Error("Earth Hohmann transfer requires distinct initial and target radii.");
  }
  if (input.dryAndPayloadMassKilograms >= input.wetMassKilograms) {
    throw new Error("Wet mass must exceed dry-and-payload mass.");
  }
}

function validateFiniteBurnInput(input: EarthFiniteBurnInput): void {
  if (!Number.isFinite(input.maximumThrustNewtons) || input.maximumThrustNewtons <= 0) {
    throw new Error("Finite-burn maximum thrust must be finite and positive.");
  }
  if (!Number.isFinite(input.throttle) || input.throttle < EARTH_FINITE_BURN_MINIMUM_THROTTLE || input.throttle > 1) {
    throw new Error(`Finite-burn throttle must be between ${EARTH_FINITE_BURN_MINIMUM_THROTTLE} and 1.`);
  }
  if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0 ||
      input.durationSeconds > EARTH_FINITE_BURN_MAXIMUM_DURATION_SECONDS) {
    throw new Error(`Finite-burn duration must be in (0, ${EARTH_FINITE_BURN_MAXIMUM_DURATION_SECONDS}] seconds.`);
  }
}

function portableMissionId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value);
}

function plainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactObjectKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function invalidEarthPlan(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
