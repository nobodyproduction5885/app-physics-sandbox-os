import { dot, magnitude, normalize, subtract } from "../../mathematics/vectors";
import type { CollisionRecord } from "../collisions/policies";
import type {
  EventDetectionDefinition,
  EventDetectorState,
  PairHistory,
  SimulationBody,
  SimulationEvent,
  SimulationEventType,
  SimulationMetrics,
} from "../core/contracts";
import type { ForceModelDefinition } from "../forces/gravity";

export const EVENT_DETECTOR_VERSION = "orbital-lab.events/1" as const;

export interface EventDetectionInput {
  readonly previousBodies: readonly SimulationBody[];
  readonly nextBodies: readonly SimulationBody[];
  readonly time: number;
  readonly step: number;
  readonly state: EventDetectorState;
  readonly configuration: EventDetectionDefinition;
  readonly forceModel: ForceModelDefinition;
  readonly metrics: SimulationMetrics;
  readonly collisions?: readonly CollisionRecord[];
  readonly unstable?: boolean;
}

export interface EventDetectionResult {
  readonly events: readonly SimulationEvent[];
  readonly state: EventDetectorState;
}

function orderedBodies(bodies: readonly SimulationBody[]): readonly SimulationBody[] {
  return [...bodies].sort((left, right) => left.id.localeCompare(right.id));
}

function pairId(leftId: string, rightId: string): string {
  return [leftId, rightId].sort().join("\u0000");
}

export function createEmptyEventDetectorState(): EventDetectorState {
  return {
    pairs: {},
    escapedBodyIds: [],
    capturedBodyIds: [],
    toleranceExceeded: false,
  };
}

export function stableEventId(
  type: SimulationEventType,
  step: number,
  involvedBodyIds: readonly string[],
): string {
  // Persisted experiment documents accept only portable identifier characters.
  // Length-prefixing preserves a deterministic, collision-free representation
  // without commas (which made live event IDs fail strict document validation).
  const participants = [...involvedBodyIds]
    .sort()
    .map((id) => `${id.length}-${id}`)
    .join("-");
  return `event:v2:${step}:${type}:${participants}`;
}

function detectorEvent(
  type: SimulationEventType,
  time: number,
  step: number,
  involvedBodyIds: readonly string[],
  measurements: Readonly<Record<string, number>>,
  explanation: string,
): SimulationEvent {
  return {
    id: stableEventId(type, step, involvedBodyIds),
    type,
    simulationTime: time,
    involvedBodyIds: [...involvedBodyIds].sort(),
    measurements,
    explanation,
    source: EVENT_DETECTOR_VERSION,
  };
}

function pairHistory(left: SimulationBody, right: SimulationBody): PairHistory {
  const relativePosition = subtract(right.position, left.position);
  const separation = magnitude(relativePosition);
  const relativeVelocity = subtract(right.velocity, left.velocity);
  return {
    distance: separation,
    radialVelocity:
      separation > 0 ? dot(relativeVelocity, normalize(relativePosition)) : 0,
  };
}

function collisionEvents(
  collisions: readonly CollisionRecord[],
  time: number,
  step: number,
): readonly SimulationEvent[] {
  const events: SimulationEvent[] = [];
  for (const collision of collisions) {
    events.push(
      detectorEvent(
        "collision",
        time,
        step,
        collision.bodyIds,
        {
          relativeSpeed: collision.relativeSpeed,
          separation: collision.separation,
        },
        `Collision resolved with the ${collision.policy} policy (${collision.action}).`,
      ),
    );
    if (collision.action === "merged" || collision.action === "absorbed") {
      events.push(
        detectorEvent(
          "merge",
          time,
          step,
          collision.bodyIds,
          { relativeSpeed: collision.relativeSpeed },
          collision.action === "absorbed"
            ? `Body was absorbed by '${collision.survivorId}'.`
            : `Bodies merged into '${collision.survivorId}'.`,
        ),
      );
    }
  }
  return events;
}

function primaryBody(bodies: readonly SimulationBody[]): SimulationBody | undefined {
  return [...bodies].sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id))[0];
}

function isNewtonianForEscape(forceModel: ForceModelDefinition): boolean {
  return (
    forceModel.gravity.exponent === 2 &&
    forceModel.gravity.softening === 0 &&
    (!forceModel.drag || forceModel.drag.coefficient === 0)
  );
}

function relativeSpecificEnergy(
  primary: SimulationBody,
  body: SimulationBody,
  forceModel: ForceModelDefinition,
): number {
  const position = subtract(body.position, primary.position);
  const velocity = subtract(body.velocity, primary.velocity);
  const separation = magnitude(position);
  return (
    dot(velocity, velocity) / 2 -
    (forceModel.gravity.strength * (primary.mass + body.mass)) / separation
  );
}

function sortedUnique(values: Iterable<string>): readonly string[] {
  return [...new Set(values)].sort();
}

/**
 * Emits transition events only once per threshold crossing. Pair history and
 * threshold state are explicitly returned, so snapshots/replay stay pure.
 */
export function detectSimulationEvents(input: EventDetectionInput): EventDetectionResult {
  const events: SimulationEvent[] = [...collisionEvents(input.collisions ?? [], input.time, input.step)];
  const pairs: Record<string, PairHistory> = {};
  const bodies = orderedBodies(input.nextBodies);
  let tracked = 0;
  for (let leftIndex = 0; leftIndex < bodies.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < bodies.length; rightIndex += 1) {
      if (tracked >= input.configuration.maxTrackedPairs) break;
      const left = bodies[leftIndex];
      const right = bodies[rightIndex];
      const id = pairId(left.id, right.id);
      const current = pairHistory(left, right);
      const previous = input.state.pairs[id];
      pairs[id] = current;
      tracked += 1;
      if (!previous) continue;
      if (previous.radialVelocity < 0 && current.radialVelocity >= 0) {
        events.push(
          detectorEvent(
            "closest-approach",
            input.time,
            input.step,
            [left.id, right.id],
            { separation: current.distance },
            "Relative radial velocity changed from approaching to receding.",
          ),
          detectorEvent(
            "periapsis",
            input.time,
            input.step,
            [left.id, right.id],
            { separation: current.distance },
            "Detected a local minimum pair separation from sampled simulation states.",
          ),
        );
      } else if (previous.radialVelocity > 0 && current.radialVelocity <= 0) {
        events.push(
          detectorEvent(
            "apoapsis",
            input.time,
            input.step,
            [left.id, right.id],
            { separation: current.distance },
            "Detected a local maximum pair separation from sampled simulation states.",
          ),
        );
      }
    }
  }

  const escaped = new Set(input.state.escapedBodyIds);
  const captured = new Set(input.state.capturedBodyIds);
  const primary = primaryBody(bodies);
  if (primary) {
    for (const body of bodies) {
      if (body.id === primary.id) continue;
      const current = pairHistory(primary, body);
      const energy = isNewtonianForEscape(input.forceModel)
        ? relativeSpecificEnergy(primary, body, input.forceModel)
        : undefined;
      const escapedNow =
        current.distance >= input.configuration.escapeDistance &&
        current.radialVelocity > 0 &&
        (energy === undefined || energy > 0);
      if (escapedNow && !escaped.has(body.id)) {
        escaped.add(body.id);
        captured.delete(body.id);
        events.push(
          detectorEvent(
            "escape",
            input.time,
            input.step,
            [primary.id, body.id],
            {
              separation: current.distance,
              radialVelocity: current.radialVelocity,
              ...(energy === undefined ? {} : { specificEnergy: energy }),
            },
            energy === undefined
              ? "Body crossed the configured escape distance while receding."
              : "Body crossed the escape distance with positive Newtonian specific energy.",
          ),
        );
      }
      if (escaped.has(body.id) && current.distance < input.configuration.escapeDistance * input.configuration.hysteresisRatio) {
        escaped.delete(body.id);
      }

      const capturedNow =
        current.distance <= input.configuration.captureDistance &&
        current.radialVelocity <= 0 &&
        (energy === undefined || energy < 0);
      if (capturedNow && !captured.has(body.id)) {
        captured.add(body.id);
        events.push(
          detectorEvent(
            "capture",
            input.time,
            input.step,
            [primary.id, body.id],
            {
              separation: current.distance,
              radialVelocity: current.radialVelocity,
              ...(energy === undefined ? {} : { specificEnergy: energy }),
            },
            energy === undefined
              ? "Body entered the configured capture distance."
              : "Body entered the capture distance with negative Newtonian specific energy.",
          ),
        );
      }
      if (captured.has(body.id) && current.distance > input.configuration.captureDistance / input.configuration.hysteresisRatio) {
        captured.delete(body.id);
      }
    }
  }

  const worstDrift = Math.max(
    input.metrics.energyDrift,
    input.metrics.momentumDrift,
    input.metrics.angularMomentumDrift,
  );
  const toleranceExceeded =
    input.metrics.conservationExpected &&
    worstDrift > input.configuration.numericalDriftTolerance;
  if (toleranceExceeded && !input.state.toleranceExceeded) {
    events.push(
      detectorEvent(
        "numerical-tolerance-violation",
        input.time,
        input.step,
        [],
        {
          energyDrift: input.metrics.energyDrift,
          momentumDrift: input.metrics.momentumDrift,
          angularMomentumDrift: input.metrics.angularMomentumDrift,
        },
        "Conservation drift exceeded the configured numerical tolerance.",
      ),
    );
  }
  if (input.unstable) {
    events.push(
      detectorEvent(
        "simulation-instability",
        input.time,
        input.step,
        [],
        {},
        "The integrator produced a non-finite or invalid state.",
      ),
    );
  }

  events.sort((left, right) => left.id.localeCompare(right.id));
  return {
    events,
    state: {
      pairs,
      escapedBodyIds: sortedUnique(escaped),
      capturedBodyIds: sortedUnique(captured),
      toleranceExceeded,
    },
  };
}
