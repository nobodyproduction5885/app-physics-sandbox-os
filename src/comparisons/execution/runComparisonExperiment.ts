import {
  MAX_EXPERIMENT_EVENT_COUNT,
  MAX_EXPERIMENT_MEASUREMENT_COUNT,
  cloneExperimentDocument,
  cloneExperimentUniverse,
  type ExperimentDocument,
  type ExperimentEvent,
  type ExperimentMeasurement
} from "../../experiments/model/experimentDocument";
import {
  advanceSimulation,
  calculateSimulationMetrics,
  type SimulationBody,
  type SimulationEvent,
  type SimulationSnapshot
} from "../../simulation/core";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot,
  highestRetainedCoreEventStep,
  toLiveBodies
} from "../../simulation/liveAdapter";
import type { ComparisonDocument } from "../model/comparisonDocument";

export const COMPARISON_MEASUREMENT_IDS = {
  closestApproach: "comparison-closest-approach",
  totalMechanicalEnergy: "comparison-total-mechanical-energy",
  energyDrift: "comparison-energy-drift"
} as const;

export interface ComparisonRunResult {
  document: ExperimentDocument;
  emittedEvents: readonly ExperimentEvent[];
  completedSteps: number;
  requestedSteps: number;
}

/**
 * Result of advancing both comparison arms through the same number of fixed
 * simulation steps. The two documents only move forward when both arms can
 * complete the next logical step, keeping comparison playback in lockstep.
 */
export interface SynchronizedComparisonRunResult {
  comparison: ComparisonDocument;
  control: ComparisonRunResult;
  variant: ComparisonRunResult;
  completedSteps: number;
  requestedSteps: number;
}

interface ComparisonRunContext {
  next: ExperimentDocument;
  source: ExperimentDocument["currentUniverse"];
  definition: ReturnType<typeof createLiveSimulationDefinition>;
  snapshot: SimulationSnapshot;
  closestApproach: number | null;
  simulationEvents: SimulationEvent[];
  completedSteps: number;
  requestedSteps: number;
}

/**
 * Runs a comparison arm through the production deterministic core. The
 * snapshot persists for the whole request, so detector history and
 * conservation baselines are not reset between logical steps.
 */
export function runComparisonExperiment(
  document: ExperimentDocument,
  requestedSteps: number,
  updatedAt = new Date().toISOString()
): ComparisonRunResult {
  const context = createRunContext(document, requestedSteps);
  while (context.completedSteps < context.requestedSteps) {
    const result = prepareContextStep(context);
    if (!result) break;
    applyContextStep(context, result);
  }
  return finalizeRunContext(context, updatedAt);
}

/**
 * Advances Control and Variant atomically. This is intentionally a bounded
 * transport primitive rather than a timeline: callers choose the batch size
 * and render the returned document/evidence after each completed batch.
 */
export function runSynchronizedComparisonExperiment(
  comparison: ComparisonDocument,
  requestedSteps: number,
  updatedAt = new Date().toISOString()
): SynchronizedComparisonRunResult {
  const controlContext = createRunContext(comparison.control.experiment, requestedSteps);
  const variantContext = createRunContext(comparison.variant.experiment, requestedSteps);

  while (
    controlContext.completedSteps < controlContext.requestedSteps &&
    variantContext.completedSteps < variantContext.requestedSteps
  ) {
    const controlStep = prepareContextStep(controlContext);
    const variantStep = prepareContextStep(variantContext);
    if (!controlStep || !variantStep) break;
    applyContextStep(controlContext, controlStep);
    applyContextStep(variantContext, variantStep);
  }

  const control = finalizeRunContext(controlContext, updatedAt);
  const variant = finalizeRunContext(variantContext, updatedAt);
  const completedSteps = Math.min(control.completedSteps, variant.completedSteps);
  const safeSteps = Math.min(control.requestedSteps, variant.requestedSteps);

  return {
    comparison: {
      ...comparison,
      updatedAt,
      control: { ...comparison.control, experiment: control.document },
      variant: { ...comparison.variant, experiment: variant.document }
    },
    control,
    variant,
    completedSteps,
    requestedSteps: safeSteps
  };
}

/** Restores each arm to its own declared initial state and clears run-only evidence. */
export function resetSynchronizedComparisonExperiment(
  comparison: ComparisonDocument,
  updatedAt = new Date().toISOString()
): ComparisonDocument {
  return {
    ...comparison,
    updatedAt,
    control: {
      ...comparison.control,
      experiment: resetComparisonExperiment(comparison.control.experiment, updatedAt)
    },
    variant: {
      ...comparison.variant,
      experiment: resetComparisonExperiment(comparison.variant.experiment, updatedAt)
    }
  };
}

/** Resets one arm without discarding its hypothesis, declared inputs, or checkpoints. */
export function resetComparisonExperiment(
  document: ExperimentDocument,
  updatedAt = new Date().toISOString()
): ExperimentDocument {
  const next = cloneExperimentDocument(document);
  next.currentUniverse = cloneExperimentUniverse(next.initialUniverse);
  next.simulation = {
    ...next.simulation,
    runDuration: next.currentUniverse.simulationTime
  };
  next.measurements = [];
  next.events = [];
  next.updatedAt = updatedAt;
  return next;
}

function createRunContext(
  document: ExperimentDocument,
  requestedSteps: number
): ComparisonRunContext {
  const next = cloneExperimentDocument(document);
  const source = next.currentUniverse;
  const safeSteps = Number.isFinite(requestedSteps)
    ? Math.max(0, Math.floor(requestedSteps))
    : 0;
  const definition = createLiveSimulationDefinition(
    source.bodies,
    source.params,
    `comparison-arm-${next.id}`
  );
  const seededSnapshot = createSeededLiveSimulationSnapshot(definition, {
    simulationTime: source.simulationTime,
    logicalStepCount: source.stepCount,
    selectedBodyId: null,
    minimumCoreStep: highestRetainedCoreEventStep(next.events)
  });
  const snapshot: SimulationSnapshot = {
    ...seededSnapshot,
    metrics: calculateSimulationMetrics(
      seededSnapshot.bodies,
      definition,
      originalConservationBaseline(next)
    )
  };
  return {
    next,
    source,
    definition,
    snapshot,
    closestApproach: minimumPairSeparation(snapshot.bodies),
    simulationEvents: [],
    completedSteps: 0,
    requestedSteps: safeSteps
  };
}

/**
 * Comparison documents persist their declared initial universe, so it is the
 * durable source of truth for numerical-drift baselines across bounded UI
 * batches and reloads. Recomputing this value is deterministic and avoids
 * treating every playback tick as an intentional physical intervention.
 */
function originalConservationBaseline(
  document: ExperimentDocument
): SimulationSnapshot["metrics"]["baseline"] {
  const initial = document.initialUniverse;
  const definition = createLiveSimulationDefinition(
    initial.bodies,
    initial.params,
    `comparison-arm-${document.id}:conservation-baseline`
  );
  return calculateSimulationMetrics(definition.bodies, definition).conservation;
}

function prepareContextStep(
  context: ComparisonRunContext
): ReturnType<typeof advanceSimulation> | null {
  const result = advanceSimulation(context.snapshot, context.definition, 1);
  return result.snapshot.step > context.snapshot.step ? result : null;
}

function applyContextStep(
  context: ComparisonRunContext,
  result: ReturnType<typeof advanceSimulation>
): void {
  context.simulationEvents.push(...result.events);
  context.snapshot = result.snapshot;
  context.completedSteps += 1;
  context.closestApproach = minimumFinite(
    context.closestApproach,
    minimumPairSeparation(context.snapshot.bodies)
  );
}

function finalizeRunContext(
  context: ComparisonRunContext,
  updatedAt: string
): ComparisonRunResult {
  const emittedEvents = context.simulationEvents.map(toExperimentEvent);
  const totalMechanicalEnergy =
    context.snapshot.metrics.conservation.kineticEnergy +
    context.snapshot.metrics.conservation.potentialEnergy;
  const measurements = createRunMeasurements(
    context.snapshot,
    context.closestApproach,
    totalMechanicalEnergy
  );

  context.next.currentUniverse = {
    ...context.source,
    params: { ...context.source.params },
    bodies: toLiveBodies(context.snapshot.bodies, context.source.bodies),
    simulationTime: context.snapshot.time,
    stepCount: context.source.stepCount + context.completedSteps
  };
  context.next.simulation = {
    ...context.next.simulation,
    runDuration: context.snapshot.time
  };
  context.next.events = retainEvents(context.next.events, emittedEvents);
  context.next.measurements = retainMeasurements(context.next.measurements, measurements);
  context.next.updatedAt = updatedAt;

  return {
    document: context.next,
    emittedEvents,
    completedSteps: context.completedSteps,
    requestedSteps: context.requestedSteps
  };
}

function toExperimentEvent(event: SimulationEvent): ExperimentEvent {
  return {
    id: event.id,
    type:
      event.type === "body-creation"
        ? "body-created"
        : event.type === "body-deletion"
          ? "body-deleted"
          : event.type,
    simulationTime: event.simulationTime,
    bodyIds: [...event.involvedBodyIds],
    measurements: { ...event.measurements },
    explanation: event.explanation,
    detectorVersion: event.source
  };
}

function createRunMeasurements(
  snapshot: SimulationSnapshot,
  closestApproach: number | null,
  totalMechanicalEnergy: number
): readonly ExperimentMeasurement[] {
  const key = snapshot.step;
  const energyDriftIsFinite = Number.isFinite(snapshot.metrics.energyDrift);
  return [
    {
      id: `${COMPARISON_MEASUREMENT_IDS.closestApproach}-${key}`,
      definitionId: COMPARISON_MEASUREMENT_IDS.closestApproach,
      time: snapshot.time,
      value: closestApproach,
      unit: "simulation-length",
      status: closestApproach === null ? "unavailable" : "available"
    },
    {
      id: `${COMPARISON_MEASUREMENT_IDS.totalMechanicalEnergy}-${key}`,
      definitionId: COMPARISON_MEASUREMENT_IDS.totalMechanicalEnergy,
      time: snapshot.time,
      value: Number.isFinite(totalMechanicalEnergy) ? totalMechanicalEnergy : null,
      unit: "simulation-energy",
      status: Number.isFinite(totalMechanicalEnergy) ? "available" : "unavailable"
    },
    {
      id: `${COMPARISON_MEASUREMENT_IDS.energyDrift}-${key}`,
      definitionId: COMPARISON_MEASUREMENT_IDS.energyDrift,
      time: snapshot.time,
      value: energyDriftIsFinite ? snapshot.metrics.energyDrift : null,
      unit: "fraction",
      status: !energyDriftIsFinite
        ? "unavailable"
        : snapshot.metrics.conservationExpected
          ? "available"
          : "outside-reliable-conditions"
    }
  ];
}

function retainEvents(
  existing: readonly ExperimentEvent[],
  emitted: readonly ExperimentEvent[]
): ExperimentEvent[] {
  const byId = new Map<string, ExperimentEvent>();
  for (const event of [...existing, ...emitted]) {
    byId.set(event.id, {
      ...event,
      bodyIds: [...event.bodyIds],
      measurements: { ...event.measurements }
    });
  }
  return [...byId.values()]
    .sort((left, right) => left.simulationTime - right.simulationTime || left.id.localeCompare(right.id))
    .slice(-MAX_EXPERIMENT_EVENT_COUNT);
}

function retainMeasurements(
  existing: readonly ExperimentMeasurement[],
  additions: readonly ExperimentMeasurement[]
): ExperimentMeasurement[] {
  const byId = new Map<string, ExperimentMeasurement>();
  for (const measurement of [...existing, ...additions]) {
    byId.set(measurement.id, { ...measurement });
  }
  return [...byId.values()]
    .sort((left, right) => left.time - right.time || left.id.localeCompare(right.id))
    .slice(-MAX_EXPERIMENT_MEASUREMENT_COUNT);
}

function minimumPairSeparation(bodies: readonly SimulationBody[]): number | null {
  let minimum = Number.POSITIVE_INFINITY;
  for (let left = 0; left < bodies.length; left += 1) {
    for (let right = left + 1; right < bodies.length; right += 1) {
      const separation = Math.hypot(
        bodies[left].position.x - bodies[right].position.x,
        bodies[left].position.y - bodies[right].position.y
      );
      if (Number.isFinite(separation)) minimum = Math.min(minimum, separation);
    }
  }
  return Number.isFinite(minimum) ? minimum : null;
}

function minimumFinite(left: number | null, right: number | null): number | null {
  if (left === null) return right;
  if (right === null) return left;
  return Math.min(left, right);
}
