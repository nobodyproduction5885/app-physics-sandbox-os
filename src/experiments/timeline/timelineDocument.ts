import type {
  ActiveFiniteBurn,
  SimulationBody,
  SimulationCommand,
  SimulationEvent
} from "../../simulation/core";
import { PROPULSION_RELATIVE_TOLERANCE } from "../../simulation/core";
import {
  RK4_DEFINITION,
  VELOCITY_VERLET_DEFINITION
} from "../../simulation/integrators";

type TimelineCollisionPolicy = Extract<
  SimulationCommand,
  { type: "set-collision-policy" }
>["policy"];
type TimelineForceModel = Extract<
  SimulationCommand,
  { type: "set-force-model" }
>["forceModel"];
type TimelineIntegrator = Extract<
  SimulationCommand,
  { type: "set-integrator" }
>["integrator"];

export const TIMELINE_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const TIMELINE_REPLAY_HASH_VERSION = "orbital-lab.replay/2" as const;
export const MAX_TIMELINE_COMMANDS = 10_000;
export const MAX_TIMELINE_EVENTS = 5_000;
export const MAX_TIMELINE_CHECKPOINTS = 100;
export const MAX_TIMELINE_SERIALIZED_BYTES = 2_000_000;

export type TimelineCategory =
  | "body"
  | "model"
  | "selection"
  | "maneuver"
  | "physics-event"
  | "challenge";

interface TimelineEntryBase {
  id: string;
  sequence: number;
  simulationTime: number;
  coreStep: number;
  logicalStep: number;
  bodyIds: string[];
  summary: string;
  sourceVersion: string;
}

export interface TimelineCommandEntry extends TimelineEntryBase {
  kind: "command";
  category: Exclude<TimelineCategory, "physics-event" | "challenge">;
  command: SimulationCommand;
}

export interface TimelineEventEntry extends TimelineEntryBase {
  kind: "event";
  category: "physics-event" | "challenge";
  event: SimulationEvent;
}

export type TimelineEntry = TimelineCommandEntry | TimelineEventEntry;

export interface TimelineCheckpoint {
  id: string;
  name: string;
  entryId: string | null;
  simulationTime: number;
  coreStep: number;
  logicalStep: number;
  replayHashVersion: typeof TIMELINE_REPLAY_HASH_VERSION;
  replayHash: string;
  createdAt: string;
}

export interface TimelineDocument {
  schemaVersion: typeof TIMELINE_DOCUMENT_SCHEMA_VERSION;
  id: string;
  sourceExperimentId: string;
  createdAt: string;
  entries: TimelineEntry[];
  checkpoints: TimelineCheckpoint[];
}

export type TimelineValidationResult =
  | { ok: true; value: TimelineDocument }
  | { ok: false; error: string };

export function createTimelineDocument(input: {
  id: string;
  sourceExperimentId: string;
  createdAt?: string;
}): TimelineDocument {
  const document: TimelineDocument = {
    schemaVersion: TIMELINE_DOCUMENT_SCHEMA_VERSION,
    id: input.id,
    sourceExperimentId: input.sourceExperimentId,
    createdAt: input.createdAt ?? new Date().toISOString(),
    entries: [],
    checkpoints: []
  };
  return validateOrThrow(document);
}

export function cloneTimelineDocument(document: TimelineDocument): TimelineDocument {
  return {
    ...document,
    entries: document.entries.map(cloneTimelineEntry),
    checkpoints: document.checkpoints.map((checkpoint) => ({ ...checkpoint }))
  };
}

export function appendTimelineEntries(
  document: TimelineDocument,
  incoming: readonly TimelineEntry[]
): TimelineDocument {
  const current = validateOrThrow(document);
  if (incoming.length === 0) return current;

  const combined = [...current.entries, ...incoming.map(cloneTimelineEntry)];
  const commands = combined.filter(
    (entry): entry is TimelineCommandEntry => entry.kind === "command"
  );
  if (commands.length > MAX_TIMELINE_COMMANDS) {
    throw new Error(`Timeline cannot exceed ${MAX_TIMELINE_COMMANDS} commands.`);
  }

  const boundedEvents = combined
    .filter((entry): entry is TimelineEventEntry => entry.kind === "event")
    .slice(-MAX_TIMELINE_EVENTS);
  let retainedEventIds = new Set(boundedEvents.map((entry) => entry.id));
  let retained = combined.filter(
    (entry) => entry.kind === "command" || retainedEventIds.has(entry.id)
  );
  if (timelineByteLength(current, retained) > MAX_TIMELINE_SERIALIZED_BYTES) {
    let lower = 0;
    let upper = boundedEvents.length;
    while (lower < upper) {
      const dropped = Math.floor((lower + upper) / 2);
      const candidateIds = new Set(boundedEvents.slice(dropped).map((entry) => entry.id));
      const candidate = combined.filter(
        (entry) => entry.kind === "command" || candidateIds.has(entry.id)
      );
      if (timelineByteLength(current, candidate) <= MAX_TIMELINE_SERIALIZED_BYTES) {
        upper = dropped;
      } else {
        lower = dropped + 1;
      }
    }
    retainedEventIds = new Set(boundedEvents.slice(lower).map((entry) => entry.id));
    retained = combined.filter(
      (entry) => entry.kind === "command" || retainedEventIds.has(entry.id)
    );
  }
  return validateOrThrow({ ...current, entries: retained });
}

export function addTimelineCheckpoint(
  document: TimelineDocument,
  checkpoint: TimelineCheckpoint
): TimelineDocument {
  const current = validateOrThrow(document);
  if (current.checkpoints.length >= MAX_TIMELINE_CHECKPOINTS) {
    throw new Error(`Timeline cannot exceed ${MAX_TIMELINE_CHECKPOINTS} checkpoints.`);
  }
  return validateOrThrow({
    ...current,
    checkpoints: [...current.checkpoints, { ...checkpoint }]
  });
}

export function renameTimelineCheckpoint(
  document: TimelineDocument,
  checkpointId: string,
  name: string
): TimelineDocument {
  if (!isText(name, 160, false)) throw new Error("Checkpoint name is invalid.");
  if (!document.checkpoints.some((checkpoint) => checkpoint.id === checkpointId)) {
    throw new Error(`Unknown timeline checkpoint '${checkpointId}'.`);
  }
  return validateOrThrow({
    ...document,
    checkpoints: document.checkpoints.map((checkpoint) =>
      checkpoint.id === checkpointId ? { ...checkpoint, name } : { ...checkpoint }
    )
  });
}

export function deleteTimelineCheckpoint(
  document: TimelineDocument,
  checkpointId: string
): TimelineDocument {
  if (!document.checkpoints.some((checkpoint) => checkpoint.id === checkpointId)) {
    throw new Error(`Unknown timeline checkpoint '${checkpointId}'.`);
  }
  return validateOrThrow({
    ...document,
    checkpoints: document.checkpoints
      .filter((checkpoint) => checkpoint.id !== checkpointId)
      .map((checkpoint) => ({ ...checkpoint }))
  });
}

export function serializeTimelineDocument(document: TimelineDocument): string {
  const validated = validateOrThrow(document);
  const text = JSON.stringify(validated, null, 2);
  if (byteLength(text) > MAX_TIMELINE_SERIALIZED_BYTES) {
    throw new Error(`Timeline exceeds ${MAX_TIMELINE_SERIALIZED_BYTES} serialized bytes.`);
  }
  return text;
}

export function validateTimelineDocument(value: unknown): TimelineValidationResult {
  if (!isRecord(value) || value.schemaVersion !== TIMELINE_DOCUMENT_SCHEMA_VERSION) {
    return { ok: false, error: `Timeline schemaVersion must be ${TIMELINE_DOCUMENT_SCHEMA_VERSION}.` };
  }
  if (!isIdentifier(value.id) || !isIdentifier(value.sourceExperimentId) || !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Timeline identity metadata is invalid." };
  }
  if (!Array.isArray(value.entries) || !Array.isArray(value.checkpoints)) {
    return { ok: false, error: "Timeline entries and checkpoints must be arrays." };
  }
  if (value.entries.length > MAX_TIMELINE_COMMANDS + MAX_TIMELINE_EVENTS ||
    value.checkpoints.length > MAX_TIMELINE_CHECKPOINTS) {
    return { ok: false, error: "Timeline retention bounds were exceeded." };
  }

  const entries: TimelineEntry[] = [];
  const entryIds = new Set<string>();
  let previousSequence = -1;
  let previousCoreStep = -1;
  let previousTime = -1;
  let commandCount = 0;
  let eventCount = 0;
  for (const candidate of value.entries) {
    const parsed = parseTimelineEntry(candidate);
    if (!parsed.ok) return parsed;
    const entry = parsed.value;
    if (entryIds.has(entry.id)) return { ok: false, error: `Duplicate timeline entry id '${entry.id}'.` };
    if (entry.sequence <= previousSequence || entry.coreStep < previousCoreStep ||
      entry.simulationTime < previousTime) {
      return { ok: false, error: "Timeline entries must be monotonic by sequence, core step, and time." };
    }
    entryIds.add(entry.id);
    previousSequence = entry.sequence;
    previousCoreStep = entry.coreStep;
    previousTime = entry.simulationTime;
    if (entry.kind === "command") commandCount += 1;
    else eventCount += 1;
    entries.push(entry);
  }
  if (commandCount > MAX_TIMELINE_COMMANDS || eventCount > MAX_TIMELINE_EVENTS) {
    return { ok: false, error: "Timeline command or event bounds were exceeded." };
  }

  const checkpoints: TimelineCheckpoint[] = [];
  const checkpointIds = new Set<string>();
  for (const candidate of value.checkpoints) {
    const parsed = parseCheckpoint(candidate, entryIds);
    if (!parsed.ok) return parsed;
    if (checkpointIds.has(parsed.value.id)) {
      return { ok: false, error: `Duplicate timeline checkpoint id '${parsed.value.id}'.` };
    }
    checkpointIds.add(parsed.value.id);
    checkpoints.push(parsed.value);
  }

  const result: TimelineDocument = {
    schemaVersion: TIMELINE_DOCUMENT_SCHEMA_VERSION,
    id: value.id,
    sourceExperimentId: value.sourceExperimentId,
    createdAt: value.createdAt,
    entries,
    checkpoints
  };
  if (byteLength(JSON.stringify(result)) > MAX_TIMELINE_SERIALIZED_BYTES) {
    return { ok: false, error: `Timeline exceeds ${MAX_TIMELINE_SERIALIZED_BYTES} serialized bytes.` };
  }
  return { ok: true, value: result };
}

function parseTimelineEntry(
  value: unknown
): { ok: true; value: TimelineEntry } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.id) ||
    !safeIntegerBetween(value.sequence, 0, Number.MAX_SAFE_INTEGER) ||
    !finiteBetween(value.simulationTime, 0, 1e15) ||
    !safeIntegerBetween(value.coreStep, 0, Number.MAX_SAFE_INTEGER) ||
    !safeIntegerBetween(value.logicalStep, 0, Number.MAX_SAFE_INTEGER) ||
    !Array.isArray(value.bodyIds) || value.bodyIds.length > 5_000 ||
    !value.bodyIds.every(isIdentifier) || new Set(value.bodyIds).size !== value.bodyIds.length ||
    !isText(value.summary, 500, false) || !isText(value.sourceVersion, 160, false)) {
    return { ok: false, error: "Timeline contains an invalid entry." };
  }
  const bodyIds = [...value.bodyIds].sort();
  if (value.kind === "command") {
    if (!isCommandCategory(value.category)) {
      return { ok: false, error: "Timeline command category is invalid." };
    }
    const command = parseSimulationCommand(value.command);
    if (!command.ok) return command;
    if (!sameStringSet(bodyIds, commandBodyIds(command.value))) {
      return { ok: false, error: `Timeline command '${value.id}' body ids do not match its payload.` };
    }
    return {
      ok: true,
      value: {
        id: value.id,
        kind: "command",
        category: value.category,
        sequence: value.sequence,
        simulationTime: value.simulationTime,
        coreStep: value.coreStep,
        logicalStep: value.logicalStep,
        bodyIds,
        summary: value.summary,
        sourceVersion: value.sourceVersion,
        command: command.value
      }
    };
  }
  if (value.kind === "event") {
    if (value.category !== "physics-event" && value.category !== "challenge") {
      return { ok: false, error: "Timeline event category is invalid." };
    }
    const event = parseSimulationEvent(value.event);
    if (!event.ok) return event;
    if (event.value.simulationTime !== value.simulationTime ||
      !sameStringSet(bodyIds, event.value.involvedBodyIds)) {
      return { ok: false, error: `Timeline event '${value.id}' metadata does not match its payload.` };
    }
    return {
      ok: true,
      value: {
        id: value.id,
        kind: "event",
        category: value.category,
        sequence: value.sequence,
        simulationTime: value.simulationTime,
        coreStep: value.coreStep,
        logicalStep: value.logicalStep,
        bodyIds,
        summary: value.summary,
        sourceVersion: value.sourceVersion,
        event: event.value
      }
    };
  }
  return { ok: false, error: "Timeline entry kind is unsupported." };
}

function parseCheckpoint(
  value: unknown,
  entryIds: ReadonlySet<string>
): { ok: true; value: TimelineCheckpoint } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.id) || !isText(value.name, 160, false) ||
    (value.entryId !== null && (!isIdentifier(value.entryId) || !entryIds.has(value.entryId))) ||
    !finiteBetween(value.simulationTime, 0, 1e15) ||
    !safeIntegerBetween(value.coreStep, 0, Number.MAX_SAFE_INTEGER) ||
    !safeIntegerBetween(value.logicalStep, 0, Number.MAX_SAFE_INTEGER) ||
    value.replayHashVersion !== TIMELINE_REPLAY_HASH_VERSION || !isReplayHash(value.replayHash) ||
    !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Timeline contains an invalid checkpoint." };
  }
  return {
    ok: true,
    value: {
      id: value.id,
      name: value.name,
      entryId: value.entryId,
      simulationTime: value.simulationTime,
      coreStep: value.coreStep,
      logicalStep: value.logicalStep,
      replayHashVersion: TIMELINE_REPLAY_HASH_VERSION,
      replayHash: value.replayHash,
      createdAt: value.createdAt
    }
  };
}

export function parseSimulationCommand(
  value: unknown
): { ok: true; value: SimulationCommand } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.id) || typeof value.type !== "string") {
    return { ok: false, error: "Timeline contains an invalid simulation command." };
  }
  if (!hasExactCommandShape(value)) {
    return { ok: false, error: "Timeline simulation command contains missing or unknown keys." };
  }
  switch (value.type) {
    case "create-body":
    case "replace-body": {
      const body = parseSimulationBody(value.body);
      return body.ok
        ? { ok: true, value: { id: value.id, type: value.type, body: body.value } }
        : body;
    }
    case "delete-body":
      return isIdentifier(value.bodyId)
        ? { ok: true, value: { id: value.id, type: "delete-body", bodyId: value.bodyId } }
        : { ok: false, error: "Timeline delete-body command is invalid." };
    case "set-body-fixed":
      return isIdentifier(value.bodyId) && typeof value.fixed === "boolean"
        ? { ok: true, value: { id: value.id, type: "set-body-fixed", bodyId: value.bodyId, fixed: value.fixed } }
        : { ok: false, error: "Timeline set-body-fixed command is invalid." };
    case "set-body-thrust":
      return isIdentifier(value.bodyId) &&
        (value.thrust === undefined || isFiniteVec(value.thrust))
        ? {
            ok: true,
            value: {
              id: value.id,
              type: "set-body-thrust",
              bodyId: value.bodyId,
              ...(value.thrust === undefined ? {} : { thrust: { ...value.thrust } })
            }
          }
        : { ok: false, error: "Timeline set-body-thrust command is invalid." };
    case "apply-impulse":
      return isIdentifier(value.bodyId) && isFiniteVec(value.impulse)
        ? { ok: true, value: { id: value.id, type: "apply-impulse", bodyId: value.bodyId, impulse: { ...value.impulse } } }
        : { ok: false, error: "Timeline apply-impulse command is invalid." };
    case "apply-propulsive-impulse":
      return isIdentifier(value.bodyId) && isFiniteVec(value.deltaVelocity) &&
        finiteBetween(value.postBurnMass, Number.MIN_VALUE, 1e100) &&
        finiteBetween(value.effectiveExhaustVelocity, Number.MIN_VALUE, 1e100) &&
        finiteBetween(value.minimumMass, Number.MIN_VALUE, 1e100) &&
        Number(value.minimumMass) <= Number(value.postBurnMass) &&
        isIdentifier(value.maneuverId) && isIdentifier(value.executionId)
        ? {
            ok: true,
            value: {
              id: value.id,
              type: "apply-propulsive-impulse",
              bodyId: value.bodyId,
              deltaVelocity: { ...value.deltaVelocity },
              postBurnMass: value.postBurnMass,
              effectiveExhaustVelocity: value.effectiveExhaustVelocity,
              minimumMass: value.minimumMass,
              maneuverId: value.maneuverId,
              executionId: value.executionId
            }
          }
        : { ok: false, error: "Timeline propulsive-impulse command is invalid." };
    case "start-finite-burn":
      return isActiveFiniteBurn(value.burn)
        ? { ok: true, value: { id: value.id, type: "start-finite-burn", burn: clonePlain(value.burn) } }
        : { ok: false, error: "Timeline finite-burn start command is invalid." };
    case "stop-finite-burn":
      return isIdentifier(value.burnId) && isIdentifier(value.bodyId) &&
        isIdentifier(value.maneuverId) && isIdentifier(value.executionId) &&
        (value.reason === "cancelled" || value.reason === "manual")
        ? {
            ok: true,
            value: {
              id: value.id,
              type: "stop-finite-burn",
              burnId: value.burnId,
              bodyId: value.bodyId,
              maneuverId: value.maneuverId,
              executionId: value.executionId,
              reason: value.reason
            }
          }
        : { ok: false, error: "Timeline finite-burn stop command is invalid." };
    case "set-selection":
      return Array.isArray(value.bodyIds) && value.bodyIds.length <= 5_000 &&
        value.bodyIds.every(isIdentifier) && new Set(value.bodyIds).size === value.bodyIds.length
        ? { ok: true, value: { id: value.id, type: "set-selection", bodyIds: [...value.bodyIds].sort() } }
        : { ok: false, error: "Timeline set-selection command is invalid." };
    case "set-collision-policy":
      return isCollisionPolicy(value.policy)
        ? { ok: true, value: { id: value.id, type: "set-collision-policy", policy: clonePlain(value.policy) } }
        : { ok: false, error: "Timeline collision-policy command is invalid." };
    case "set-force-model":
      return isForceModel(value.forceModel)
        ? { ok: true, value: { id: value.id, type: "set-force-model", forceModel: clonePlain(value.forceModel) } }
        : { ok: false, error: "Timeline force-model command is invalid." };
    case "set-integrator":
      return isIntegrator(value.integrator)
        ? { ok: true, value: { id: value.id, type: "set-integrator", integrator: clonePlain(value.integrator) } }
        : { ok: false, error: "Timeline integrator command is invalid." };
    case "set-timestep":
      return finiteBetween(value.timestep, Number.MIN_VALUE, 1e9)
        ? { ok: true, value: { id: value.id, type: "set-timestep", timestep: value.timestep } }
        : { ok: false, error: "Timeline timestep command is invalid." };
    default:
      return { ok: false, error: `Unsupported timeline command '${value.type}'.` };
  }
}

function parseSimulationEvent(
  value: unknown
): { ok: true; value: SimulationEvent } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.id) || !isEventType(value.type) ||
    !finiteBetween(value.simulationTime, 0, 1e15) || !Array.isArray(value.involvedBodyIds) ||
    value.involvedBodyIds.length > 5_000 || !value.involvedBodyIds.every(isIdentifier) ||
    new Set(value.involvedBodyIds).size !== value.involvedBodyIds.length ||
    !isFiniteRecord(value.measurements, 256) || !isText(value.explanation, 2_000, false) ||
    (value.source !== "orbital-lab.events/1" && value.source !== "orbital-lab.commands/1")) {
    return { ok: false, error: "Timeline contains an invalid simulation event." };
  }
  return {
    ok: true,
    value: {
      id: value.id,
      type: value.type,
      simulationTime: value.simulationTime,
      involvedBodyIds: [...value.involvedBodyIds].sort(),
      measurements: { ...value.measurements },
      explanation: value.explanation,
      source: value.source
    }
  };
}

function parseSimulationBody(
  value: unknown
): { ok: true; value: SimulationBody } | { ok: false; error: string } {
  if (!isRecord(value) || !hasExactShape(
    value,
    ["id", "mass", "radius", "position", "velocity"],
    ["label", "fixed", "absorber", "restitution", "dragCoefficient", "thrust", "density"]
  ) || !isIdentifier(value.id) || !finiteBetween(value.mass, Number.MIN_VALUE, 1e100) ||
    !finiteBetween(value.radius, Number.MIN_VALUE, 1e100) || !isFiniteVec(value.position) ||
    !isFiniteVec(value.velocity) || (value.label !== undefined && !isText(value.label, 160, false)) ||
    (value.fixed !== undefined && typeof value.fixed !== "boolean") ||
    (value.absorber !== undefined && typeof value.absorber !== "boolean") ||
    (value.restitution !== undefined && !finiteBetween(value.restitution, 0, 1)) ||
    (value.dragCoefficient !== undefined && !finiteBetween(value.dragCoefficient, 0, 1e100)) ||
    (value.density !== undefined && !finiteBetween(value.density, Number.MIN_VALUE, 1e100)) ||
    (value.thrust !== undefined && !isFiniteVec(value.thrust))) {
    return { ok: false, error: "Timeline contains an invalid simulation body." };
  }
  return {
    ok: true,
    value: {
      id: value.id,
      mass: value.mass,
      radius: value.radius,
      position: { ...value.position },
      velocity: { ...value.velocity },
      ...(value.label === undefined ? {} : { label: value.label }),
      ...(value.fixed === undefined ? {} : { fixed: value.fixed }),
      ...(value.absorber === undefined ? {} : { absorber: value.absorber }),
      ...(value.restitution === undefined ? {} : { restitution: value.restitution }),
      ...(value.dragCoefficient === undefined ? {} : { dragCoefficient: value.dragCoefficient }),
      ...(value.density === undefined ? {} : { density: value.density }),
      ...(value.thrust === undefined ? {} : { thrust: { ...value.thrust } })
    }
  };
}

function cloneTimelineEntry(entry: TimelineEntry): TimelineEntry {
  return entry.kind === "command"
    ? { ...entry, bodyIds: [...entry.bodyIds], command: clonePlain(entry.command) }
    : {
        ...entry,
        bodyIds: [...entry.bodyIds],
        event: {
          ...entry.event,
          involvedBodyIds: [...entry.event.involvedBodyIds],
          measurements: { ...entry.event.measurements }
        }
      };
}

function commandBodyIds(command: SimulationCommand): string[] {
  switch (command.type) {
    case "create-body":
    case "replace-body":
      return [command.body.id];
    case "delete-body":
    case "set-body-fixed":
    case "set-body-thrust":
    case "apply-impulse":
    case "apply-propulsive-impulse":
    case "stop-finite-burn":
      return [command.bodyId];
    case "start-finite-burn":
      return [command.burn.bodyId];
    case "set-selection":
      return [...command.bodyIds].sort();
    case "set-collision-policy":
    case "set-force-model":
    case "set-integrator":
    case "set-timestep":
      return [];
  }
}

function validateOrThrow(document: TimelineDocument): TimelineDocument {
  const result = validateTimelineDocument(document);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function isCommandCategory(value: unknown): value is TimelineCommandEntry["category"] {
  return value === "body" || value === "model" || value === "selection" ||
    value === "maneuver";
}

function isEventType(value: unknown): value is SimulationEvent["type"] {
  return typeof value === "string" && [
    "collision", "merge", "closest-approach", "periapsis", "apoapsis", "escape",
    "capture", "body-creation", "body-deletion", "impulse", "finite-burn-start",
    "finite-burn-complete", "finite-burn-exhausted", "finite-burn-cancelled",
    "finite-burn-terminated", "challenge-success",
    "challenge-failure", "simulation-instability", "numerical-tolerance-violation"
  ].includes(value);
}

function isActiveFiniteBurn(value: unknown): value is ActiveFiniteBurn {
  return isRecord(value) && hasExactShape(value, [
    "schemaVersion", "id", "maneuverId", "executionId", "bodyId",
    "inertialThrust", "effectiveExhaustVelocity", "massFlowRate", "minimumMass", "startStep",
    "endStepExclusive"
  ], []) && value.schemaVersion === 1 &&
    isIdentifier(value.id) && isIdentifier(value.maneuverId) &&
    isIdentifier(value.executionId) && isIdentifier(value.bodyId) &&
    isFiniteVec(value.inertialThrust) &&
    finiteBetween(value.effectiveExhaustVelocity, Number.MIN_VALUE, 1e100) &&
    finiteBetween(value.massFlowRate, Number.MIN_VALUE, 1e100) &&
    relativeAgreement(
      Number(value.massFlowRate),
      Math.hypot(Number(value.inertialThrust.x), Number(value.inertialThrust.y)) /
        Number(value.effectiveExhaustVelocity),
      PROPULSION_RELATIVE_TOLERANCE
    ) &&
    finiteBetween(value.minimumMass, Number.MIN_VALUE, 1e100) &&
    Number.isSafeInteger(value.startStep) && Number(value.startStep) >= 0 &&
    Number.isSafeInteger(value.endStepExclusive) &&
    Number(value.endStepExclusive) > Number(value.startStep);
}

function isCollisionPolicy(value: unknown): value is TimelineCollisionPolicy {
  if (!isRecord(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "pass-through":
    case "inelastic":
    case "absorb":
      return Object.keys(value).every((key) => key === "type");
    case "merge":
      return hasExactShape(value, ["type", "survivor"], []) &&
        (value.survivor === "lowest-id" || value.survivor === "heaviest");
    case "elastic":
      return hasExactShape(value, ["type"], ["restitution"]) &&
        (value.restitution === undefined || finiteBetween(value.restitution, 0, 1));
    default:
      return false;
  }
}

function isForceModel(value: unknown): value is TimelineForceModel {
  if (!isRecord(value) || !hasExactShape(value, ["gravity"], ["drag"]) ||
    !isRecord(value.gravity) || !hasExactShape(
      value.gravity,
      ["kind", "strength", "exponent", "softening"],
      []
    ) || value.gravity.kind !== "gravity" ||
    !finiteBetween(value.gravity.strength, -1e100, 1e100) ||
    !finiteBetween(value.gravity.exponent, Number.MIN_VALUE, 100) ||
    !finiteBetween(value.gravity.softening, 0, 1e100)) return false;
  if (value.drag === undefined) return true;
  return isRecord(value.drag) && hasExactShape(
    value.drag,
    ["kind", "coefficient", "model"],
    []
  ) && value.drag.kind === "drag" &&
    (value.drag.model === "linear" || value.drag.model === "quadratic") &&
    finiteBetween(value.drag.coefficient, 0, 1e100);
}

function isIntegrator(value: unknown): value is TimelineIntegrator {
  if (!isRecord(value) || !hasExactShape(
    value,
    ["id", "label", "order", "symplectic", "description"],
    []
  )) return false;
  const supported = value.id === "velocity-verlet"
    ? VELOCITY_VERLET_DEFINITION
    : value.id === "rk4"
      ? RK4_DEFINITION
      : null;
  return supported !== null && value.label === supported.label &&
    value.order === supported.order && value.symplectic === supported.symplectic &&
    value.description === supported.description;
}

function isFiniteRecord(value: unknown, maximumCount: number): value is Record<string, number> {
  return isRecord(value) && Object.keys(value).length <= maximumCount &&
    Object.entries(value).every(([key, entry]) => isIdentifier(key) &&
      typeof entry === "number" && Number.isFinite(entry));
}

function sameStringSet(left: readonly string[], right: readonly string[]): boolean {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function isText(value: unknown, maximum: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximum && (allowEmpty || value.trim().length > 0);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isReplayHash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/.test(value);
}

function isFiniteVec(value: unknown): value is { x: number; y: number } {
  return isRecord(value) && hasExactShape(value, ["x", "y"], []) &&
    typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y);
}

function relativeAgreement(left: number, right: number, tolerance: number): boolean {
  return Number.isFinite(left) && Number.isFinite(right) &&
    Math.abs(left - right) <= tolerance * Math.max(1, Math.abs(left), Math.abs(right));
}

function hasExactCommandShape(value: Record<string, unknown>): boolean {
  switch (value.type) {
    case "create-body":
    case "replace-body":
      return hasExactShape(value, ["id", "type", "body"], []);
    case "delete-body":
      return hasExactShape(value, ["id", "type", "bodyId"], []);
    case "set-body-fixed":
      return hasExactShape(value, ["id", "type", "bodyId", "fixed"], []);
    case "set-body-thrust":
      return hasExactShape(value, ["id", "type", "bodyId"], ["thrust"]);
    case "apply-impulse":
      return hasExactShape(value, ["id", "type", "bodyId", "impulse"], []);
    case "apply-propulsive-impulse":
      return hasExactShape(value, [
        "id", "type", "bodyId", "deltaVelocity", "postBurnMass",
        "effectiveExhaustVelocity", "minimumMass", "maneuverId", "executionId"
      ], []);
    case "start-finite-burn":
      return hasExactShape(value, ["id", "type", "burn"], []);
    case "stop-finite-burn":
      return hasExactShape(value, [
        "id", "type", "burnId", "bodyId", "maneuverId", "executionId", "reason"
      ], []);
    case "set-selection":
      return hasExactShape(value, ["id", "type", "bodyIds"], []);
    case "set-collision-policy":
      return hasExactShape(value, ["id", "type", "policy"], []);
    case "set-force-model":
      return hasExactShape(value, ["id", "type", "forceModel"], []);
    case "set-integrator":
      return hasExactShape(value, ["id", "type", "integrator"], []);
    case "set-timestep":
      return hasExactShape(value, ["id", "type", "timestep"], []);
    default:
      return false;
  }
}

function hasExactShape(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[],
): boolean {
  const allowed = new Set([...required, ...optional]);
  return required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => allowed.has(key));
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function timelineByteLength(document: TimelineDocument, entries: readonly TimelineEntry[]): number {
  return byteLength(JSON.stringify({ ...document, entries }));
}
