import {
  advanceSimulationMicrosteps,
  applySimulationCommand,
  type SimulationDefinition,
  type SimulationEvent,
  type SimulationSnapshot
} from "../../simulation/core";
import { hashCanonical } from "../../simulation/replay";
import {
  TIMELINE_REPLAY_HASH_VERSION,
  validateTimelineDocument,
  type TimelineCheckpoint,
  type TimelineCommandEntry,
  type TimelineDocument,
  type TimelineEntry
} from "./timelineDocument";

export const REPLAY_TOLERANCE_PROFILE = Object.freeze({
  id: "orbital-lab.tolerance/exact-double-v1",
  timeAbsolute: 1e-12,
  positionAbsolute: 1e-10,
  velocityAbsolute: 1e-10,
  metricAbsolute: 1e-10
});

export interface TimelineReplayTarget {
  coreStep: number;
  sequence?: number;
}

export interface TimelineReplayResult {
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
  events: SimulationEvent[];
  appliedCommandIds: string[];
  replayHashVersion: typeof TIMELINE_REPLAY_HASH_VERSION;
  replayHash: string;
  target: TimelineReplayTarget;
}

export interface ReplayToleranceReport {
  profileId: typeof REPLAY_TOLERANCE_PROFILE.id;
  maxTimeDifference: number;
  maxPositionDifference: number;
  maxVelocityDifference: number;
  maxMetricDifference: number;
  coreStepMatched: boolean;
  activeBurnStateMatched: boolean;
  withinTolerance: boolean;
}

export interface TimelineReplayVerification {
  matched: boolean;
  expectedHash: string;
  actualHash: string;
  tolerance: ReplayToleranceReport;
  replay: TimelineReplayResult;
}

export interface TimelineReplayProgress {
  coreStep: number;
  targetCoreStep: number;
  appliedCommands: number;
}

export function replayTimeline(
  initialDefinition: SimulationDefinition,
  initialSnapshot: SimulationSnapshot,
  document: TimelineDocument,
  target: TimelineReplayTarget,
  options: {
    signal?: AbortSignal;
    onProgress?: (progress: TimelineReplayProgress) => void;
    progressInterval?: number;
  } = {}
): TimelineReplayResult {
  const validation = validateTimelineDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  if (!Number.isSafeInteger(target.coreStep) || target.coreStep < initialSnapshot.step) {
    throw new Error("Timeline replay target core step is invalid.");
  }
  if (target.sequence !== undefined &&
    (!Number.isSafeInteger(target.sequence) || target.sequence < 0)) {
    throw new Error("Timeline replay target sequence is invalid.");
  }

  const commands = validation.value.entries
    .filter((entry): entry is TimelineCommandEntry => entry.kind === "command")
    .filter((entry) => isAtOrBeforeTarget(entry, target));
  let definition = initialDefinition;
  let snapshot = initialSnapshot;
  let commandIndex = 0;
  const events: SimulationEvent[] = [];
  const appliedCommandIds: string[] = [];
  const progressInterval = normalizeProgressInterval(options.progressInterval);
  let nextProgressStep = snapshot.step;

  while (snapshot.step <= target.coreStep) {
    throwIfAborted(options.signal);
    if (options.onProgress && snapshot.step >= nextProgressStep) {
      options.onProgress({
        coreStep: snapshot.step,
        targetCoreStep: target.coreStep,
        appliedCommands: appliedCommandIds.length
      });
      nextProgressStep = snapshot.step + progressInterval;
    }
    while (commands[commandIndex]?.coreStep === snapshot.step) {
      const entry = commands[commandIndex];
      assertEntryTime(entry, snapshot.time);
      const application = applySimulationCommand(definition, snapshot, entry.command);
      definition = application.definition;
      snapshot = application.snapshot;
      events.push(...application.events);
      appliedCommandIds.push(entry.command.id);
      commandIndex += 1;
    }
    if (snapshot.step === target.coreStep) break;
    if (commands[commandIndex] && commands[commandIndex].coreStep < snapshot.step) {
      throw new Error(`Timeline command '${commands[commandIndex].id}' is behind the replay cursor.`);
    }
    const advanced = advanceSimulationMicrosteps(snapshot, definition, 1);
    if (advanced.snapshot.step <= snapshot.step) {
      throw new Error("Timeline replay could not advance the deterministic core cursor.");
    }
    snapshot = advanced.snapshot;
    events.push(...advanced.events);
  }

  if (commandIndex !== commands.length) {
    throw new Error(`Timeline replay stopped before command '${commands[commandIndex].id}'.`);
  }
  const replayHash = hashTimelineReplay(definition, snapshot);
  options.onProgress?.({
    coreStep: snapshot.step,
    targetCoreStep: target.coreStep,
    appliedCommands: appliedCommandIds.length
  });
  return {
    definition,
    snapshot,
    events: events.slice(-definition.limits.maxEventHistory),
    appliedCommandIds,
    replayHashVersion: TIMELINE_REPLAY_HASH_VERSION,
    replayHash,
    target: { ...target }
  };
}

export function hashTimelineReplay(
  definition: SimulationDefinition,
  snapshot: SimulationSnapshot
): string {
  const { activeFiniteBurns, ...snapshotWithoutPropulsionState } = snapshot;
  return hashCanonical({
    replayHashVersion: TIMELINE_REPLAY_HASH_VERSION,
    definition: {
      ...definition,
      // Schema v2 is an additive propulsion extension. Keeping the legacy
      // schema marker preserves every v1/no-burn checkpoint hash.
      schemaVersion: 1,
      // Definition.bodies is the construction baseline in the pure core;
      // command replay evolves snapshot.bodies. Hash the final declaration
      // from the snapshot so live and replay paths describe the same state.
      bodies: [...snapshot.bodies].sort((left, right) => left.id.localeCompare(right.id))
    },
    snapshot: {
      ...snapshotWithoutPropulsionState,
      schemaVersion: 1,
      bodies: [...snapshot.bodies].sort((left, right) => left.id.localeCompare(right.id)),
      selectedBodyIds: [...snapshot.selectedBodyIds].sort(),
      eventDetectorState: {
        ...snapshot.eventDetectorState,
        escapedBodyIds: [...snapshot.eventDetectorState.escapedBodyIds].sort(),
        capturedBodyIds: [...snapshot.eventDetectorState.capturedBodyIds].sort()
      },
      ...(activeFiniteBurns.length === 0
        ? {}
        : {
            activeFiniteBurns: [...activeFiniteBurns]
              .sort((left, right) => left.bodyId.localeCompare(right.bodyId) ||
                left.id.localeCompare(right.id))
              .map((burn) => ({ ...burn, inertialThrust: { ...burn.inertialThrust } }))
          })
    }
  });
}

export function createTimelineCheckpoint(
  input: {
    id: string;
    name: string;
    entryId: string | null;
    logicalStep: number;
    definition: SimulationDefinition;
    snapshot: SimulationSnapshot;
    createdAt?: string;
  }
): TimelineCheckpoint {
  return {
    id: input.id,
    name: input.name,
    entryId: input.entryId,
    simulationTime: input.snapshot.time,
    coreStep: input.snapshot.step,
    logicalStep: input.logicalStep,
    replayHashVersion: TIMELINE_REPLAY_HASH_VERSION,
    replayHash: hashTimelineReplay(input.definition, input.snapshot),
    createdAt: input.createdAt ?? new Date().toISOString()
  };
}

export function verifyTimelineCheckpoint(
  initialDefinition: SimulationDefinition,
  initialSnapshot: SimulationSnapshot,
  document: TimelineDocument,
  checkpoint: TimelineCheckpoint,
  expectedSnapshot?: SimulationSnapshot,
  options: { signal?: AbortSignal } = {}
): TimelineReplayVerification {
  const entry = checkpoint.entryId === null
    ? undefined
    : document.entries.find((candidate) => candidate.id === checkpoint.entryId);
  const replay = replayTimeline(
    initialDefinition,
    initialSnapshot,
    document,
    {
      coreStep: checkpoint.coreStep,
      ...(entry ? { sequence: entry.sequence } : {})
    },
    options
  );
  const tolerance = compareReplaySnapshots(expectedSnapshot ?? replay.snapshot, replay.snapshot);
  return {
    matched: replay.replayHash === checkpoint.replayHash,
    expectedHash: checkpoint.replayHash,
    actualHash: replay.replayHash,
    tolerance,
    replay
  };
}

export function compareReplaySnapshots(
  expected: SimulationSnapshot,
  actual: SimulationSnapshot
): ReplayToleranceReport {
  const actualById = new Map(actual.bodies.map((body) => [body.id, body]));
  let maxPositionDifference = 0;
  let maxVelocityDifference = 0;
  for (const body of expected.bodies) {
    const candidate = actualById.get(body.id);
    if (!candidate) {
      maxPositionDifference = Number.POSITIVE_INFINITY;
      maxVelocityDifference = Number.POSITIVE_INFINITY;
      break;
    }
    maxPositionDifference = Math.max(
      maxPositionDifference,
      Math.hypot(body.position.x - candidate.position.x, body.position.y - candidate.position.y)
    );
    maxVelocityDifference = Math.max(
      maxVelocityDifference,
      Math.hypot(body.velocity.x - candidate.velocity.x, body.velocity.y - candidate.velocity.y)
    );
  }
  const expectedMetrics = expected.metrics.conservation;
  const actualMetrics = actual.metrics.conservation;
  const maxMetricDifference = Math.max(
    Math.abs(expectedMetrics.totalEnergy - actualMetrics.totalEnergy),
    Math.abs(expectedMetrics.linearMomentum.x - actualMetrics.linearMomentum.x),
    Math.abs(expectedMetrics.linearMomentum.y - actualMetrics.linearMomentum.y),
    Math.abs(expectedMetrics.angularMomentum - actualMetrics.angularMomentum)
  );
  const maxTimeDifference = Math.abs(expected.time - actual.time);
  const coreStepMatched = expected.step === actual.step;
  const activeBurnStateMatched = hashCanonical(expected.activeFiniteBurns) ===
    hashCanonical(actual.activeFiniteBurns);
  const withinTolerance = expected.bodies.length === actual.bodies.length &&
    coreStepMatched && activeBurnStateMatched &&
    maxTimeDifference <= REPLAY_TOLERANCE_PROFILE.timeAbsolute &&
    maxPositionDifference <= REPLAY_TOLERANCE_PROFILE.positionAbsolute &&
    maxVelocityDifference <= REPLAY_TOLERANCE_PROFILE.velocityAbsolute &&
    maxMetricDifference <= REPLAY_TOLERANCE_PROFILE.metricAbsolute;
  return {
    profileId: REPLAY_TOLERANCE_PROFILE.id,
    maxTimeDifference,
    maxPositionDifference,
    maxVelocityDifference,
    maxMetricDifference,
    coreStepMatched,
    activeBurnStateMatched,
    withinTolerance
  };
}

export function targetForTimelineEntry(entry: TimelineEntry): TimelineReplayTarget {
  return { coreStep: entry.coreStep, sequence: entry.sequence };
}

function isAtOrBeforeTarget(entry: TimelineCommandEntry, target: TimelineReplayTarget): boolean {
  if (entry.coreStep !== target.coreStep) return entry.coreStep < target.coreStep;
  return target.sequence === undefined || entry.sequence <= target.sequence;
}

function normalizeProgressInterval(value: number | undefined): number {
  return value === undefined || !Number.isSafeInteger(value) || value <= 0
    ? 1_024
    : Math.min(value, 1_000_000);
}

function assertEntryTime(entry: TimelineCommandEntry, actualTime: number): void {
  const tolerance = Math.max(1e-12, Math.abs(entry.simulationTime) * Number.EPSILON * 32);
  if (Math.abs(entry.simulationTime - actualTime) > tolerance) {
    throw new Error(`Timeline command '${entry.id}' time does not match the replay cursor.`);
  }
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new DOMException("Timeline replay cancelled.", "AbortError");
}
