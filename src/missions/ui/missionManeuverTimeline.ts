import { EPOCH_NOT_APPLICABLE, SIMULATION_PLANE_FRAME } from "../../reference";
import { hashSimulationSnapshot } from "../../simulation/replay";
import { hashCanonical } from "../../simulation/replay";
import {
  ENGINE_DEFINITION_SCHEMA_VERSION,
  SPACECRAFT_DEFINITION_SCHEMA_VERSION,
  evaluateRocketEquation,
} from "../../spacecraft";
import {
  unitContextHash,
  unitQualifiedScalar,
} from "../../units";
import {
  MISSION_PLAN_SCHEMA_VERSION,
  hashMissionBaselineDefinition,
  hashMissionSourceIdentity,
  validateMissionPlanDocument,
  type MissionPlanDocument,
  type MissionSourceIdentity,
} from "../model";
import {
  hashMissionSchedule,
  validateMissionExecutionInput,
} from "../execution";
import {
  EARTH_MISSION_UNIT_CONTEXT,
  EARTH_TRANSFER_TIMESTEP_SECONDS,
  earthTransferDepartureTangentialSign,
  hashEarthTransferScientificDefinition,
  validatePlannedEarthTransferMission,
  type PlannedEarthTransferMission,
} from "./missionControlWorkflow";

export const EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION = 1 as const;
export const EARTH_MANEUVER_TIMELINE_COMPILER_VERSION = "mission-control.timeline-editor/1" as const;
export const MAX_EARTH_MANEUVER_TIMELINE_NODES = 16;
export const MAX_EARTH_MANEUVER_HISTORY = 64;
export const EARTH_MANEUVER_PREVIEW_DV_PIXELS_PER_KILOMETRE_PER_SECOND = 12;
export const MAX_EARTH_MANEUVER_PREVIEW_DV_KILOMETRES_PER_SECOND = 10;

export type EarthManeuverRole = "departure" | "arrival";

export interface EarthManeuverTimelineNode {
  readonly id: string;
  readonly role: EarthManeuverRole;
  readonly label: string;
  readonly sequence: number;
  readonly simulationTimeSeconds: number;
  readonly tangentialDeltaVKilometresPerSecond: number;
}

export interface EarthManeuverTimelineDocument {
  readonly schemaVersion: typeof EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION;
  readonly id: string;
  readonly sourceMissionPlanId: string;
  readonly sourceMissionDefinitionHash: string;
  readonly revision: number;
  readonly nodes: readonly EarthManeuverTimelineNode[];
}

export type EarthManeuverTimelineCommand =
  | { readonly type: "add"; readonly node: Omit<EarthManeuverTimelineNode, "sequence">; readonly index?: number }
  | { readonly type: "update"; readonly nodeId: string; readonly label: string; readonly simulationTimeSeconds: number; readonly tangentialDeltaVKilometresPerSecond: number }
  | { readonly type: "delete"; readonly nodeId: string }
  | { readonly type: "move"; readonly nodeId: string; readonly direction: "earlier" | "later" };

export interface EarthManeuverTimelineHistory {
  readonly past: readonly EarthManeuverTimelineDocument[];
  readonly present: EarthManeuverTimelineDocument;
  readonly future: readonly EarthManeuverTimelineDocument[];
}

export type EarthManeuverTimelineValidation =
  | { readonly ok: true; readonly value: EarthManeuverTimelineDocument }
  | { readonly ok: false; readonly error: string };

export type QualifiedEarthManeuverTimeline =
  | { readonly ok: true; readonly value: PlannedEarthTransferMission }
  | { readonly ok: false; readonly error: string };

export interface EarthTransferPreviewGeometry {
  readonly viewBox: "0 0 320 180";
  readonly primary: { readonly x: number; readonly y: number; readonly radius: number };
  readonly initialOrbitRadius: number;
  readonly targetOrbitRadius: number;
  readonly transferPath: string;
  readonly departure: { readonly x: number; readonly y: number };
  readonly arrival: { readonly x: number; readonly y: number };
}

export interface EarthManeuverPreviewVectorGeometry {
  readonly node: { readonly x: number; readonly y: number };
  readonly handle: { readonly x: number; readonly y: number };
}

export function createEarthManeuverPreviewVectorGeometry(
  node: { readonly x: number; readonly y: number },
  tangentialDeltaVKilometresPerSecond: number,
): EarthManeuverPreviewVectorGeometry {
  if (!Number.isFinite(node.x) || !Number.isFinite(node.y) ||
      !Number.isFinite(tangentialDeltaVKilometresPerSecond) || tangentialDeltaVKilometresPerSecond === 0) {
    throw new Error("Earth maneuver preview vectors require finite coordinates and non-zero tangential delta-v.");
  }
  return {
    node: { ...node },
    handle: {
      x: node.x,
      y: round(node.y - tangentialDeltaVKilometresPerSecond *
        EARTH_MANEUVER_PREVIEW_DV_PIXELS_PER_KILOMETRE_PER_SECOND),
    },
  };
}

export function earthManeuverTangentialDeltaVFromPreviewPointer(
  nodeY: number,
  pointerY: number,
  currentTangentialDeltaVKilometresPerSecond: number,
): number {
  if (!Number.isFinite(nodeY) || !Number.isFinite(pointerY) ||
      !Number.isFinite(currentTangentialDeltaVKilometresPerSecond) || currentTangentialDeltaVKilometresPerSecond === 0) {
    throw new Error("Earth maneuver preview pointer input must be finite and retain a qualified direction.");
  }
  const direction = Math.sign(currentTangentialDeltaVKilometresPerSecond);
  const requested = Math.abs((nodeY - pointerY) /
    EARTH_MANEUVER_PREVIEW_DV_PIXELS_PER_KILOMETRE_PER_SECOND);
  const magnitude = Math.min(
    MAX_EARTH_MANEUVER_PREVIEW_DV_KILOMETRES_PER_SECOND,
    Math.max(0.001, requested),
  );
  return Math.round(direction * magnitude * 1_000_000) / 1_000_000;
}

export function createEarthManeuverTimeline(
  plan: PlannedEarthTransferMission,
): EarthManeuverTimelineDocument {
  const commands = plan.executionInput.commands;
  if (commands.length !== 2 || commands.some((entry) => entry.command.type !== "apply-propulsive-impulse")) {
    throw new Error("The Earth timeline editor requires the qualified two-impulse source schedule.");
  }
  return requireTimeline({
    schemaVersion: EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION,
    id: `timeline:${plan.executionInput.missionPlanId}`,
    sourceMissionPlanId: plan.executionInput.missionPlanId,
    sourceMissionDefinitionHash: plan.executionInput.missionDefinitionHash,
    revision: 0,
    nodes: commands.map((entry, sequence) => ({
      id: entry.nodeId,
      role: sequence === 0 ? "departure" : "arrival",
      label: sequence === 0 ? "Departure impulse" : "Arrival circularization impulse",
      sequence,
      simulationTimeSeconds: entry.simulationTime,
      tangentialDeltaVKilometresPerSecond: entry.command.type === "apply-propulsive-impulse"
        ? entry.command.deltaVelocity.y
        : 0,
    })),
  });
}

export function validateEarthManeuverTimeline(value: unknown): EarthManeuverTimelineValidation {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "sourceMissionPlanId", "sourceMissionDefinitionHash", "revision", "nodes",
  ]) || value.schemaVersion !== EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION ||
      !identifier(value.id) || !identifier(value.sourceMissionPlanId) || !hash(value.sourceMissionDefinitionHash) ||
      !nonNegativeSafeInteger(value.revision) || !Array.isArray(value.nodes) ||
      value.nodes.length > MAX_EARTH_MANEUVER_TIMELINE_NODES) {
    return failure("Earth maneuver timeline envelope is invalid or contains unknown fields.");
  }
  const ids = new Set<string>();
  const nodes: EarthManeuverTimelineNode[] = [];
  for (let index = 0; index < value.nodes.length; index += 1) {
    const candidate = value.nodes[index];
    if (!record(candidate) || !exactKeys(candidate, [
      "id", "role", "label", "sequence", "simulationTimeSeconds", "tangentialDeltaVKilometresPerSecond",
    ]) || !identifier(candidate.id) || (candidate.role !== "departure" && candidate.role !== "arrival") ||
        !boundedText(candidate.label, 160) || candidate.sequence !== index ||
        !finiteNonNegative(candidate.simulationTimeSeconds) ||
        !finiteNonZero(candidate.tangentialDeltaVKilometresPerSecond)) {
      return failure(`Earth maneuver timeline node ${index} is invalid, out of order, or contains unknown fields.`);
    }
    if (ids.has(candidate.id)) return failure(`Earth maneuver timeline contains duplicate node id '${candidate.id}'.`);
    ids.add(candidate.id);
    nodes.push({
      id: candidate.id,
      role: candidate.role,
      label: candidate.label,
      sequence: candidate.sequence,
      simulationTimeSeconds: candidate.simulationTimeSeconds,
      tangentialDeltaVKilometresPerSecond: candidate.tangentialDeltaVKilometresPerSecond,
    });
  }
  return {
    ok: true,
    value: clonePlain({
      schemaVersion: EARTH_MANEUVER_TIMELINE_SCHEMA_VERSION,
      id: value.id,
      sourceMissionPlanId: value.sourceMissionPlanId,
      sourceMissionDefinitionHash: value.sourceMissionDefinitionHash,
      revision: value.revision,
      nodes,
    }),
  };
}

export function applyEarthManeuverTimelineCommand(
  document: EarthManeuverTimelineDocument,
  command: EarthManeuverTimelineCommand,
  expectedRevision: number,
): EarthManeuverTimelineDocument {
  const current = requireTimeline(document);
  if (current.revision !== expectedRevision) {
    throw new Error(`Earth maneuver timeline revision conflict: expected ${expectedRevision}, current ${current.revision}.`);
  }
  let nodes = [...current.nodes];
  if (command.type === "add") {
    if (nodes.length >= MAX_EARTH_MANEUVER_TIMELINE_NODES) {
      throw new Error(`Earth maneuver timeline cannot exceed ${MAX_EARTH_MANEUVER_TIMELINE_NODES} nodes.`);
    }
    if (nodes.some((node) => node.id === command.node.id)) throw new Error(`Maneuver node '${command.node.id}' already exists.`);
    const index = command.index ?? nodes.length;
    if (!Number.isSafeInteger(index) || index < 0 || index > nodes.length) throw new Error("Maneuver insertion index is invalid.");
    nodes.splice(index, 0, { ...clonePlain(command.node), sequence: index });
  } else {
    const index = nodes.findIndex((node) => node.id === command.nodeId);
    if (index < 0) throw new Error(`Maneuver node '${command.nodeId}' does not exist.`);
    if (command.type === "update") {
      nodes[index] = {
        ...nodes[index],
        label: command.label,
        simulationTimeSeconds: command.simulationTimeSeconds,
        tangentialDeltaVKilometresPerSecond: command.tangentialDeltaVKilometresPerSecond,
      };
    } else if (command.type === "delete") {
      nodes.splice(index, 1);
    } else {
      const nextIndex = command.direction === "earlier" ? index - 1 : index + 1;
      if (nextIndex < 0 || nextIndex >= nodes.length) return current;
      const [node] = nodes.splice(index, 1);
      nodes.splice(nextIndex, 0, node);
    }
  }
  nodes = nodes.map((node, sequence) => ({ ...node, sequence }));
  return requireTimeline({ ...current, revision: current.revision + 1, nodes });
}

export function createEarthManeuverTimelineHistory(
  document: EarthManeuverTimelineDocument,
): EarthManeuverTimelineHistory {
  return { past: [], present: requireTimeline(document), future: [] };
}

export function commitEarthManeuverTimeline(
  history: EarthManeuverTimelineHistory,
  command: EarthManeuverTimelineCommand,
): EarthManeuverTimelineHistory {
  const next = applyEarthManeuverTimelineCommand(history.present, command, history.present.revision);
  if (hashCanonical(next) === hashCanonical(history.present)) return cloneHistory(history);
  return {
    past: [...history.past, clonePlain(history.present)].slice(-MAX_EARTH_MANEUVER_HISTORY),
    present: next,
    future: [],
  };
}

export function undoEarthManeuverTimeline(history: EarthManeuverTimelineHistory): EarthManeuverTimelineHistory {
  if (history.past.length === 0) return cloneHistory(history);
  return {
    past: history.past.slice(0, -1).map(clonePlain),
    present: clonePlain(history.past.at(-1)!),
    future: [clonePlain(history.present), ...history.future.map(clonePlain)].slice(0, MAX_EARTH_MANEUVER_HISTORY),
  };
}

export function redoEarthManeuverTimeline(history: EarthManeuverTimelineHistory): EarthManeuverTimelineHistory {
  if (history.future.length === 0) return cloneHistory(history);
  return {
    past: [...history.past.map(clonePlain), clonePlain(history.present)].slice(-MAX_EARTH_MANEUVER_HISTORY),
    present: clonePlain(history.future[0]),
    future: history.future.slice(1).map(clonePlain),
  };
}

export function qualifyEarthManeuverTimeline(
  sourcePlan: PlannedEarthTransferMission,
  timeline: EarthManeuverTimelineDocument,
  executionId = "mission-execution:earth-timeline-preview",
  missionPlanId = "mission-plan:earth-timeline-preview",
): QualifiedEarthManeuverTimeline {
  const parsed = validateEarthManeuverTimeline(timeline);
  if (!parsed.ok) return parsed;
  const sourceValidation = validatePlannedEarthTransferMission(sourcePlan);
  if (!sourceValidation.ok) return failure(`Earth maneuver timeline source plan is invalid: ${sourceValidation.error}`);
  const source = sourceValidation.value;
  if (parsed.value.sourceMissionPlanId !== source.executionInput.missionPlanId ||
      parsed.value.sourceMissionDefinitionHash !== source.executionInput.missionDefinitionHash) {
    return failure("Earth maneuver timeline source identity does not match the immutable source plan.");
  }
  if (parsed.value.nodes.length !== 2 || parsed.value.nodes[0]?.role !== "departure" || parsed.value.nodes[1]?.role !== "arrival") {
    return failure("Qualified Earth transfer execution requires exactly one departure followed by one arrival node.");
  }
  const [departure, arrival] = parsed.value.nodes;
  const departureTangentialSign = earthTransferDepartureTangentialSign(source.input);
  if (departure.simulationTimeSeconds !== 0 ||
      departure.tangentialDeltaVKilometresPerSecond * departureTangentialSign <= 0 ||
      arrival.simulationTimeSeconds <= 0 ||
      arrival.tangentialDeltaVKilometresPerSecond * departureTangentialSign >= 0) {
    return failure(
      "Departure and arrival impulses must use the qualified raising/lowering tangential directions at their apses.",
    );
  }
  const arrivalCoreStep = arrival.simulationTimeSeconds / EARTH_TRANSFER_TIMESTEP_SECONDS;
  if (!Number.isSafeInteger(arrivalCoreStep) || arrivalCoreStep <= 0) {
    return failure(`Arrival time must align to the ${EARTH_TRANSFER_TIMESTEP_SECONDS} s core microstep.`);
  }
  const firstBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: source.input.wetMassKilograms,
      dryAndPayloadMassKilograms: source.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: Math.abs(departure.tangentialDeltaVKilometresPerSecond) * 1_000,
    specificImpulseSeconds: source.input.specificImpulseSeconds,
  });
  if (firstBurn.status !== "available" || firstBurn.finalMassKilograms === null) {
    return failure("Edited departure impulse exceeds available ideal delta-v.");
  }
  const secondBurn = evaluateRocketEquation({
    masses: {
      initialMassKilograms: firstBurn.finalMassKilograms,
      dryAndPayloadMassKilograms: source.input.dryAndPayloadMassKilograms,
    },
    requestedDeltaVMetresPerSecond: Math.abs(arrival.tangentialDeltaVKilometresPerSecond) * 1_000,
    specificImpulseSeconds: source.input.specificImpulseSeconds,
  });
  if (secondBurn.status !== "available" || secondBurn.finalMassKilograms === null) {
    return failure("Edited arrival impulse exceeds remaining ideal delta-v.");
  }
  const firstFinalMass = firstBurn.finalMassKilograms;
  const secondFinalMass = secondBurn.finalMassKilograms;
  const exhaustVelocity = source.input.specificImpulseSeconds * 9.80665 / 1_000;
  const commands = parsed.value.nodes.map((node, sequence) => ({
    nodeId: node.id,
    coreStep: sequence === 0 ? 0 : arrivalCoreStep,
    simulationTime: node.simulationTimeSeconds,
    sequence,
    command: {
      id: `${executionId}:${node.id}`,
      type: "apply-propulsive-impulse" as const,
      bodyId: "spacecraft",
      deltaVelocity: { x: 0, y: node.tangentialDeltaVKilometresPerSecond },
      postBurnMass: sequence === 0 ? firstFinalMass : secondFinalMass,
      effectiveExhaustVelocity: exhaustVelocity,
      minimumMass: source.input.dryAndPayloadMassKilograms,
      maneuverId: node.id,
      executionId,
    },
  }));
  const totalDeltaV = parsed.value.nodes.reduce(
    (sum, node) => sum + Math.abs(node.tangentialDeltaVKilometresPerSecond),
    0,
  );
  const predictions = source.executionInput.predictions.map((item) => {
    if (item.metric === "mission-duration") return { ...item, value: arrival.simulationTimeSeconds };
    if (item.metric === "total-delta-v") return { ...item, value: totalDeltaV };
    if (item.metric === "final-mass") return { ...item, value: secondFinalMass };
    if (item.metric === "propellant-used") {
      return { ...item, value: source.input.wetMassKilograms - secondFinalMass };
    }
    return { ...item };
  });
  const transfer = {
    ...clonePlain(source.transfer),
    firstBurnDeltaV: Math.abs(departure.tangentialDeltaVKilometresPerSecond),
    secondBurnDeltaV: Math.abs(arrival.tangentialDeltaVKilometresPerSecond),
    totalDeltaV,
  };
  const provisionalExecutionInput = {
    ...clonePlain(source.executionInput),
    executionId,
    missionPlanId,
    missionDefinitionHash: "fnv1a32:pending",
    compilerVersion: EARTH_MANEUVER_TIMELINE_COMPILER_VERSION,
    scheduleHash: hashMissionSchedule(commands),
    targetCoreStep: arrivalCoreStep,
    commands,
    predictions,
  };
  const provisionalPlan: PlannedEarthTransferMission = {
    ...clonePlain(source),
    input: clonePlain(source.input),
    transfer,
    firstBurn,
    secondBurn,
    scheduledArrivalTimeSeconds: arrival.simulationTimeSeconds,
    timingDiscretizationSeconds: arrival.simulationTimeSeconds - source.transfer.transferTime,
    executionInput: provisionalExecutionInput,
    assumptions: [
      ...source.assumptions,
      "The bounded timeline editor changed only qualified two-impulse schedule inputs; execution remains in the authoritative deterministic core.",
    ],
  };
  const missionDefinitionHash = hashEarthTransferScientificDefinition(provisionalPlan);
  const validation = validateMissionExecutionInput({ ...provisionalExecutionInput, missionDefinitionHash });
  if (!validation.ok) return failure(`Edited Earth transfer schedule is invalid: ${validation.error}`);
  const candidate = { ...provisionalPlan, executionInput: validation.value };
  const candidateValidation = validatePlannedEarthTransferMission(candidate);
  return candidateValidation.ok
    ? { ok: true, value: candidateValidation.value }
    : failure(`Edited Earth transfer schedule is inconsistent: ${candidateValidation.error}`);
}

export function createEarthTransferPreviewGeometry(
  plan: PlannedEarthTransferMission,
): EarthTransferPreviewGeometry {
  const minimumRadius = Math.min(plan.input.initialRadiusKilometres, plan.input.targetRadiusKilometres);
  const maximumRadius = Math.max(plan.input.initialRadiusKilometres, plan.input.targetRadiusKilometres);
  const scale = maximumRadius === 0 ? 0 : 68 / maximumRadius;
  const initialOrbitRadius = round(Math.max(12, plan.input.initialRadiusKilometres * scale));
  const targetOrbitRadius = round(Math.max(12, plan.input.targetRadiusKilometres * scale));
  const primary = { x: 112, y: 90, radius: 7 } as const;
  const transferSemiMajor = round(Math.max(12, ((minimumRadius + maximumRadius) / 2) * scale));
  const transferMinor = round(Math.max(8, Math.sqrt(minimumRadius * maximumRadius) * scale));
  const outward = plan.input.targetRadiusKilometres >= plan.input.initialRadiusKilometres;
  const startX = round(primary.x + (outward ? initialOrbitRadius : -initialOrbitRadius));
  const endX = round(primary.x - (outward ? targetOrbitRadius : -targetOrbitRadius));
  return {
    viewBox: "0 0 320 180",
    primary,
    initialOrbitRadius,
    targetOrbitRadius,
    transferPath: `M ${startX} ${primary.y} A ${transferSemiMajor} ${transferMinor} 0 0 1 ${endX} ${primary.y}`,
    departure: { x: startX, y: primary.y },
    arrival: { x: endX, y: primary.y },
  };
}

export function createEarthTransferMissionPlanDocument(
  plan: PlannedEarthTransferMission,
  timeline: EarthManeuverTimelineDocument,
  timestamp: string,
  title = "Qualified Earth transfer mission",
): MissionPlanDocument {
  const parsedTimeline = validateEarthManeuverTimeline(timeline);
  if (!parsedTimeline.ok) throw new Error(parsedTimeline.error);
  const qualified = qualifyEarthManeuverTimeline(
    plan,
    parsedTimeline.value,
    plan.executionInput.executionId,
    plan.executionInput.missionPlanId,
  );
  if (!qualified.ok) throw new Error(qualified.error);
  const qualifiedPlan = qualified.value;
  const contextHash = unitContextHash(EARTH_MISSION_UNIT_CONTEXT);
  const sourceWithoutHash = {
    experimentId: qualifiedPlan.executionInput.initialDefinition.id,
    studioId: null,
    lineageNodeId: null,
    experimentHash: hashCanonical({
      definition: qualifiedPlan.executionInput.initialDefinition,
      snapshot: qualifiedPlan.executionInput.initialSnapshot,
    }),
    studioHash: null,
    timelineHash: hashCanonical(parsedTimeline.value),
  };
  const source: MissionSourceIdentity = {
    ...sourceWithoutHash,
    sourceHash: hashMissionSourceIdentity(sourceWithoutHash),
  };
  const finalMass = qualifiedPlan.secondBurn.finalMassKilograms;
  if (finalMass === null) throw new Error("Qualified Earth mission lacks a finite final-mass prediction.");
  const totalDeltaV = parsedTimeline.value.nodes.reduce(
    (sum, node) => sum + Math.abs(node.tangentialDeltaVKilometresPerSecond),
    0,
  );
  const document: MissionPlanDocument = {
    schemaVersion: MISSION_PLAN_SCHEMA_VERSION,
    id: qualifiedPlan.executionInput.missionPlanId,
    title,
    revision: 0,
    createdAt: timestamp,
    updatedAt: timestamp,
    unitContext: EARTH_MISSION_UNIT_CONTEXT,
    unitContextHash: contextHash,
    source,
    reference: { frame: SIMULATION_PLANE_FRAME, epoch: EPOCH_NOT_APPLICABLE, provenance: null },
    baseline: {
      definition: clonePlain(qualifiedPlan.executionInput.initialDefinition),
      snapshot: clonePlain(qualifiedPlan.executionInput.initialSnapshot),
      logicalStep: qualifiedPlan.executionInput.initialLogicalStep,
      definitionHash: hashMissionBaselineDefinition(qualifiedPlan.executionInput.initialDefinition),
      snapshotHash: hashSimulationSnapshot(qualifiedPlan.executionInput.initialSnapshot),
    },
    engines: [{
      schemaVersion: ENGINE_DEFINITION_SCHEMA_VERSION,
      id: "engine:ideal-impulse-authority",
      label: "Ideal impulsive planning authority",
      maximumThrust: unitQualifiedScalar(1, "force", "si.newton"),
      specificImpulse: unitQualifiedScalar(
        qualifiedPlan.input.specificImpulseSeconds,
        "specific-impulse",
        "si.second-specific-impulse",
      ),
      minimumThrottle: 1,
      maximumContinuousBurnDuration: unitQualifiedScalar(1, "time", "si.second"),
    }],
    spacecraft: [{
      schemaVersion: SPACECRAFT_DEFINITION_SCHEMA_VERSION,
      id: "spacecraft:earth-transfer",
      bodyId: "spacecraft",
      label: "Earth transfer spacecraft",
      unitContextHash: contextHash,
      engineId: "engine:ideal-impulse-authority",
      dryMass: unitQualifiedScalar(qualifiedPlan.input.dryAndPayloadMassKilograms, "mass", "si.kilogram"),
      payloadMass: unitQualifiedScalar(0, "mass", "si.kilogram"),
      propellantMass: unitQualifiedScalar(
        qualifiedPlan.input.wetMassKilograms - qualifiedPlan.input.dryAndPayloadMassKilograms,
        "mass",
        "si.kilogram",
      ),
      wetMass: unitQualifiedScalar(qualifiedPlan.input.wetMassKilograms, "mass", "si.kilogram"),
      minimumReservePropellant: unitQualifiedScalar(0, "mass", "si.kilogram"),
    }],
    maneuvers: parsedTimeline.value.nodes.map((node) => ({
      schemaVersion: 1,
      id: node.id,
      spacecraftId: "spacecraft:earth-transfer",
      bodyId: "spacecraft",
      sequence: node.sequence,
      simulationTime: node.simulationTimeSeconds,
      coreStep: Math.round(node.simulationTimeSeconds / EARTH_TRANSFER_TIMESTEP_SECONDS),
      unitContextHash: contextHash,
      frame: { kind: "local-orbital", primaryBodyId: "earth" },
      label: node.label,
      kind: "impulse",
      deltaVelocity: { x: 0, y: node.tangentialDeltaVKilometresPerSecond },
    })),
    objectives: [{
      id: "objective:minimize-total-delta-v",
      kind: "minimize",
      metric: "total-delta-v",
      bodyIds: ["spacecraft"],
      target: null,
      weight: 1,
    }],
    constraints: [{
      id: "constraint:available-propellant",
      metric: "propellant-used",
      bodyIds: ["spacecraft"],
      operator: "less-than-or-equal",
      threshold: unitQualifiedScalar(
        qualifiedPlan.input.wetMassKilograms - qualifiedPlan.input.dryAndPayloadMassKilograms,
        "mass",
        "si.kilogram",
      ),
    }],
    predictions: [
      {
        id: "prediction:timeline-total-delta-v",
        maneuverId: null,
        metric: "total-delta-v",
        bodyIds: ["spacecraft"],
        value: unitQualifiedScalar(totalDeltaV, "velocity", "si.kilometer-per-second"),
        reliability: "analytical-estimate",
        modelVersion: EARTH_MANEUVER_TIMELINE_COMPILER_VERSION,
        assumptions: ["Ideal rocket equation and bounded two-impulse schedule."],
        failedAssumptions: [],
      },
      {
        id: "prediction:timeline-duration",
        maneuverId: null,
        metric: "mission-duration",
        bodyIds: ["spacecraft"],
        value: unitQualifiedScalar(qualifiedPlan.scheduledArrivalTimeSeconds, "time", "si.second"),
        reliability: "exact-discrete-state",
        modelVersion: EARTH_MANEUVER_TIMELINE_COMPILER_VERSION,
        assumptions: ["Arrival time lies on the disclosed fixed core microstep."],
        failedAssumptions: [],
      },
      {
        id: "prediction:timeline-final-mass",
        maneuverId: null,
        metric: "final-mass",
        bodyIds: ["spacecraft"],
        value: unitQualifiedScalar(finalMass, "mass", "si.kilogram"),
        reliability: "analytical-estimate",
        modelVersion: EARTH_MANEUVER_TIMELINE_COMPILER_VERSION,
        assumptions: ["Ideal rocket equation excludes steering, gravity, and drag losses."],
        failedAssumptions: [],
      },
    ],
    artifactRefs: { execution: [], uncertainty: [], optimization: [] },
    decisionProvenance: null,
  };
  const validation = validateMissionPlanDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function totalEarthTimelineDeltaV(timeline: EarthManeuverTimelineDocument): number {
  const parsed = requireTimeline(timeline);
  return parsed.nodes.reduce((sum, node) => sum + Math.abs(node.tangentialDeltaVKilometresPerSecond), 0);
}

function requireTimeline(value: unknown): EarthManeuverTimelineDocument {
  const parsed = validateEarthManeuverTimeline(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function cloneHistory(history: EarthManeuverTimelineHistory): EarthManeuverTimelineHistory {
  return {
    past: history.past.map(clonePlain),
    present: clonePlain(history.present),
    future: history.future.map(clonePlain),
  };
}

function record(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const required = [...expected].sort();
  return actual.length === required.length && actual.every((key, index) => key === required[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function hash(value: unknown): value is string {
  return identifier(value);
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function nonNegativeSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function finiteNonZero(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value !== 0;
}

function failure(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function round(value: number): number {
  return Math.round(value * 1_000) / 1_000;
}
