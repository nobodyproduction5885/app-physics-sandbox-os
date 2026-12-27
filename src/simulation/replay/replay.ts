import {
  advanceSimulation,
  applySimulationCommand,
  createSimulationSnapshot,
} from "../core/simulation";
import type {
  RecordedSimulationCommand,
  ReplayCheckpoint,
  SimulationDefinition,
  SimulationEvent,
  SimulationSnapshot,
} from "../core/contracts";

export interface ReplayResult {
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly events: readonly SimulationEvent[];
  readonly hash: string;
  readonly appliedCommandIds: readonly string[];
}

export interface ReplayVerification {
  readonly matched: boolean;
  readonly expectedHash: string;
  readonly actualHash: string;
  readonly replay: ReplayResult;
}

type CanonicalValue =
  | null
  | boolean
  | number
  | string
  | readonly CanonicalValue[]
  | { readonly [key: string]: CanonicalValue };

function canonicalize(value: unknown): CanonicalValue {
  if (value === null) return null;
  if (typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Cannot hash a non-finite simulation value.");
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const result: Record<string, CanonicalValue> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) result[key] = canonicalize(record[key]);
    }
    return result;
  }
  throw new Error(`Cannot canonically hash value of type '${typeof value}'.`);
}

export function stableStringify(value: unknown): string {
  return JSON.stringify(canonicalize(value));
}

/** FNV-1a 32-bit: compact, deterministic, and sufficient for replay checks. */
export function fnv1a32(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function hashCanonical(value: unknown): string {
  return `fnv1a32:${fnv1a32(stableStringify(value))}`;
}

function canonicalSnapshot(snapshot: SimulationSnapshot): SimulationSnapshot {
  return {
    ...snapshot,
    bodies: [...snapshot.bodies].sort((left, right) => left.id.localeCompare(right.id)),
    selectedBodyIds: [...snapshot.selectedBodyIds].sort(),
    eventDetectorState: {
      ...snapshot.eventDetectorState,
      escapedBodyIds: [...snapshot.eventDetectorState.escapedBodyIds].sort(),
      capturedBodyIds: [...snapshot.eventDetectorState.capturedBodyIds].sort(),
    },
  };
}

export function hashSimulationSnapshot(snapshot: SimulationSnapshot): string {
  return hashCanonical(canonicalSnapshot(snapshot));
}

export function createReplayCheckpoint(
  id: string,
  label: string,
  snapshot: SimulationSnapshot,
): ReplayCheckpoint {
  if (!id.trim()) throw new Error("Checkpoint ID must be non-empty.");
  return { id, label, snapshot: canonicalSnapshot(snapshot), replayHash: hashSimulationSnapshot(snapshot) };
}

function orderedCommands(
  commands: readonly RecordedSimulationCommand[],
): readonly RecordedSimulationCommand[] {
  const seen = new Set<string>();
  for (const entry of commands) {
    if (!Number.isInteger(entry.atStep) || entry.atStep < 0) {
      throw new Error(`Command '${entry.command.id}' has an invalid atStep.`);
    }
    if (seen.has(entry.command.id)) {
      throw new Error(`Duplicate deterministic command ID '${entry.command.id}'.`);
    }
    seen.add(entry.command.id);
  }
  return [...commands].sort(
    (left, right) => left.atStep - right.atStep || left.command.id.localeCompare(right.command.id),
  );
}

/**
 * Replays a command log from an initial state. A command's atStep must match
 * the snapshot's current numerical step (normally its pre-frame value).
 */
export function replaySimulation(
  initialDefinition: SimulationDefinition,
  commands: readonly RecordedSimulationCommand[],
  logicalSteps: number,
  initialSnapshot: SimulationSnapshot = createSimulationSnapshot(initialDefinition),
): ReplayResult {
  if (!Number.isInteger(logicalSteps) || logicalSteps < 0) {
    throw new Error("logicalSteps must be a non-negative integer.");
  }
  const log = orderedCommands(commands);
  let commandIndex = 0;
  let definition = initialDefinition;
  let snapshot = initialSnapshot;
  const events: SimulationEvent[] = [];
  const appliedCommandIds: string[] = [];
  for (let logicalStep = 0; logicalStep < logicalSteps; logicalStep += 1) {
    while (log[commandIndex]?.atStep === snapshot.step) {
      const result = applySimulationCommand(definition, snapshot, log[commandIndex].command);
      definition = result.definition;
      snapshot = result.snapshot;
      events.push(...result.events);
      appliedCommandIds.push(log[commandIndex].command.id);
      commandIndex += 1;
    }
    const result = advanceSimulation(snapshot, definition, 1);
    snapshot = result.snapshot;
    events.push(...result.events);
  }
  while (log[commandIndex]?.atStep === snapshot.step) {
    const result = applySimulationCommand(definition, snapshot, log[commandIndex].command);
    definition = result.definition;
    snapshot = result.snapshot;
    events.push(...result.events);
    appliedCommandIds.push(log[commandIndex].command.id);
    commandIndex += 1;
  }
  if (commandIndex !== log.length) {
    throw new Error(
      `Replay ended at step ${snapshot.step} before command '${log[commandIndex].command.id}' at step ${log[commandIndex].atStep}.`,
    );
  }
  return {
    definition,
    snapshot,
    events: events.slice(-definition.limits.maxEventHistory),
    hash: hashSimulationSnapshot(snapshot),
    appliedCommandIds,
  };
}

export function verifyReplay(
  expectedHash: string,
  initialDefinition: SimulationDefinition,
  commands: readonly RecordedSimulationCommand[],
  logicalSteps: number,
  initialSnapshot?: SimulationSnapshot,
): ReplayVerification {
  const replay = replaySimulation(initialDefinition, commands, logicalSteps, initialSnapshot);
  return {
    matched: replay.hash === expectedHash,
    expectedHash,
    actualHash: replay.hash,
    replay,
  };
}
