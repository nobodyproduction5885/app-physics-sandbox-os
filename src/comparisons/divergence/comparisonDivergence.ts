import type {
  ExperimentBody,
  ExperimentEvent
} from "../../experiments/model/experimentDocument";

export type FinalStateClassification =
  | "stable"
  | "collision"
  | "escape"
  | "capture"
  | "unstable"
  | "numerical-failure"
  | "inconclusive";

export interface ComparisonMetricsSnapshot {
  closestApproach?: number | null;
  energyDrift?: number | null;
  finalClassification?: FinalStateClassification;
}

export interface ComparisonStateSnapshot {
  bodies: readonly ExperimentBody[];
  events: readonly ExperimentEvent[];
  metrics?: ComparisonMetricsSnapshot;
}

export interface BodyDivergence {
  bodyId: string;
  positional: number;
  velocity: number;
}

export interface EventTimeDifference {
  eventKey: string;
  controlTime: number | null;
  variantTime: number | null;
  difference: number | null;
}

export interface ComparisonDivergence {
  selectedBody: BodyDivergence | null;
  bodies: BodyDivergence[];
  rootMeanSquarePosition: number | null;
  rootMeanSquareVelocity: number | null;
  eventTimeDifferences: EventTimeDifference[];
  closestApproachDifference: number | null;
  energyDriftDifference: number | null;
  controlClassification: FinalStateClassification;
  variantClassification: FinalStateClassification;
}

export function calculateComparisonDivergence(
  control: ComparisonStateSnapshot,
  variant: ComparisonStateSnapshot,
  selectedBodyId?: string
): ComparisonDivergence {
  const bodyDivergence = calculateBodyDivergence(control.bodies, variant.bodies);
  const selectedBody = selectedBodyId
    ? bodyDivergence.find((entry) => entry.bodyId === selectedBodyId) ?? null
    : null;
  return {
    selectedBody,
    bodies: bodyDivergence,
    rootMeanSquarePosition: rootMeanSquare(bodyDivergence.map((entry) => entry.positional)),
    rootMeanSquareVelocity: rootMeanSquare(bodyDivergence.map((entry) => entry.velocity)),
    eventTimeDifferences: compareEventTimes(control.events, variant.events),
    closestApproachDifference: numericDifference(
      control.metrics?.closestApproach,
      variant.metrics?.closestApproach
    ),
    energyDriftDifference: numericDifference(
      control.metrics?.energyDrift,
      variant.metrics?.energyDrift
    ),
    controlClassification: classifyFinalState(control),
    variantClassification: classifyFinalState(variant)
  };
}

export function calculateBodyDivergence(
  controlBodies: readonly ExperimentBody[],
  variantBodies: readonly ExperimentBody[]
): BodyDivergence[] {
  const variantById = new Map(variantBodies.map((body) => [body.id, body]));
  const divergence: BodyDivergence[] = [];
  for (const control of controlBodies) {
    const variant = variantById.get(control.id);
    if (!variant) continue;
    const positional = Math.hypot(
      control.position.x - variant.position.x,
      control.position.y - variant.position.y
    );
    const velocity = Math.hypot(
      control.velocity.x - variant.velocity.x,
      control.velocity.y - variant.velocity.y
    );
    if (Number.isFinite(positional) && Number.isFinite(velocity)) {
      divergence.push({ bodyId: control.id, positional, velocity });
    }
  }
  return divergence.sort((left, right) => left.bodyId.localeCompare(right.bodyId));
}

export function compareEventTimes(
  controlEvents: readonly ExperimentEvent[],
  variantEvents: readonly ExperimentEvent[]
): EventTimeDifference[] {
  const controlByKey = indexEvents(controlEvents);
  const variantByKey = indexEvents(variantEvents);
  const keys = [...new Set([...controlByKey.keys(), ...variantByKey.keys()])].sort();
  return keys.map((eventKey) => {
    const controlTime = controlByKey.get(eventKey) ?? null;
    const variantTime = variantByKey.get(eventKey) ?? null;
    return {
      eventKey,
      controlTime,
      variantTime,
      difference: controlTime === null || variantTime === null
        ? null
        : variantTime - controlTime
    };
  });
}

export function classifyFinalState(
  snapshot: ComparisonStateSnapshot
): FinalStateClassification {
  if (snapshot.metrics?.finalClassification) return snapshot.metrics.finalClassification;
  if (!snapshot.bodies.every(isFiniteBody)) return "numerical-failure";
  const types = new Set(snapshot.events.map((event) => event.type));
  if (types.has("numerical-tolerance-violation")) return "numerical-failure";
  if (types.has("simulation-instability")) return "unstable";
  if (types.has("capture")) return "capture";
  if (types.has("escape")) return "escape";
  if (types.has("collision") || types.has("merge")) return "collision";
  return snapshot.bodies.length > 0 ? "stable" : "inconclusive";
}

function indexEvents(events: readonly ExperimentEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  const indexed = new Map<string, number>();
  for (const event of [...events].sort((left, right) =>
    left.simulationTime - right.simulationTime || left.id.localeCompare(right.id)
  )) {
    const base = `${event.type}:${[...event.bodyIds].sort().join(",")}`;
    const ordinal = counts.get(base) ?? 0;
    counts.set(base, ordinal + 1);
    indexed.set(`${base}#${ordinal + 1}`, event.simulationTime);
  }
  return indexed;
}

function numericDifference(left: number | null | undefined, right: number | null | undefined): number | null {
  return typeof left === "number" && Number.isFinite(left) &&
    typeof right === "number" && Number.isFinite(right)
    ? right - left
    : null;
}

function rootMeanSquare(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sum = values.reduce((total, value) => total + value * value, 0);
  return Math.sqrt(sum / values.length);
}

function isFiniteBody(body: ExperimentBody): boolean {
  return Number.isFinite(body.position.x) && Number.isFinite(body.position.y) &&
    Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y) &&
    Number.isFinite(body.mass) && Number.isFinite(body.radius);
}
