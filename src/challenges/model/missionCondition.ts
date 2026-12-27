import type {
  ChallengeComparator,
  ChallengeMetric
} from "./challengeDefinition";
import type {
  ExperimentBody,
  ExperimentEvent,
  ExperimentEventType
} from "../../experiments/model/experimentDocument";

export const MISSION_CONDITION_SCHEMA_VERSION = 1 as const;

interface MissionConditionBase {
  schemaVersion: typeof MISSION_CONDITION_SCHEMA_VERSION;
  id: string;
  comparator: ChallengeComparator;
  value: number;
  description: string;
}

export type MissionCondition =
  | (MissionConditionBase & {
      type: "legacy-metric";
      metric: ChallengeMetric;
    })
  | (MissionConditionBase & {
      type: "elapsed-time";
    })
  | (MissionConditionBase & {
      type: "body-count";
    })
  | (MissionConditionBase & {
      type: "event-count";
      eventType: ExperimentEventType | "any";
    })
  | (MissionConditionBase & {
      type: "body-distance";
      firstBodyId: string;
      secondBodyId: string;
    })
  | (MissionConditionBase & {
      type: "body-speed";
      bodyId: string;
    })
  | (MissionConditionBase & {
      type: "body-position";
      bodyId: string;
      axis: "x" | "y";
    })
  | (MissionConditionBase & {
      type: "body-velocity";
      bodyId: string;
      axis: "x" | "y";
    });

export interface MissionEvaluationContext {
  metrics: Readonly<Partial<Record<ChallengeMetric, number>>>;
  elapsedTime: number;
  bodies: readonly ExperimentBody[];
  events: readonly ExperimentEvent[];
}

export interface EvaluatedMissionCondition {
  condition: MissionCondition;
  actualValue: number | null;
  met: boolean;
  unavailableReason: string | null;
}

export type MissionConditionValidationResult =
  | { ok: true; value: MissionCondition }
  | { ok: false; error: string };

const COMPARATORS: readonly ChallengeComparator[] = ["<", "<=", ">", ">=", "="];

const CHALLENGE_METRICS: readonly ChallengeMetric[] = [
  "fuel-used",
  "completion-time",
  "stability-duration",
  "final-orbit-error",
  "collision-count",
  "intervention-count",
  "numerical-accuracy",
  "periapsis-error",
  "apoapsis-error",
  "escape-achieved",
  "capture-achieved",
  "rendezvous-distance",
  "relative-speed",
  "protected-body-collisions",
  "energy-drift"
];

const EVENT_TYPES: readonly ExperimentEventType[] = [
  "collision",
  "merge",
  "closest-approach",
  "periapsis",
  "apoapsis",
  "escape",
  "capture",
  "body-created",
  "body-deleted",
  "impulse",
  "challenge-success",
  "challenge-failure",
  "simulation-instability",
  "numerical-tolerance-violation"
];

export function cloneMissionCondition(condition: MissionCondition): MissionCondition {
  switch (condition.type) {
    case "legacy-metric":
      return { ...condition };
    case "elapsed-time":
    case "body-count":
      return { ...condition };
    case "event-count":
      return { ...condition };
    case "body-distance":
      return { ...condition };
    case "body-speed":
      return { ...condition };
    case "body-position":
    case "body-velocity":
      return { ...condition };
  }
}

export function evaluateMissionCondition(
  condition: MissionCondition,
  context: MissionEvaluationContext
): EvaluatedMissionCondition {
  const resolution = resolveMissionConditionValue(condition, context);
  return {
    condition: cloneMissionCondition(condition),
    actualValue: resolution.value,
    met:
      resolution.value === null
        ? false
        : compareMissionValues(resolution.value, condition.comparator, condition.value),
    unavailableReason: resolution.reason
  };
}

export function validateMissionCondition(
  value: unknown
): MissionConditionValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Mission condition must be an object." };
  if (value.schemaVersion !== MISSION_CONDITION_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Mission condition schemaVersion must be ${MISSION_CONDITION_SCHEMA_VERSION}.`
    };
  }

  const base = parseBase(value);
  if (!base.ok) return base;

  switch (value.type) {
    case "legacy-metric": {
      if (!isChallengeMetric(value.metric)) {
        return { ok: false, error: "Mission legacy metric is unsupported." };
      }
      return {
        ok: true,
        value: { ...base.value, type: "legacy-metric", metric: value.metric }
      };
    }
    case "elapsed-time":
      return { ok: true, value: { ...base.value, type: "elapsed-time" } };
    case "body-count":
      return { ok: true, value: { ...base.value, type: "body-count" } };
    case "event-count": {
      if (value.eventType !== "any" && !isExperimentEventType(value.eventType)) {
        return { ok: false, error: "Mission event-count condition has an invalid event type." };
      }
      return {
        ok: true,
        value: { ...base.value, type: "event-count", eventType: value.eventType }
      };
    }
    case "body-distance": {
      if (!isIdentifier(value.firstBodyId) || !isIdentifier(value.secondBodyId)) {
        return { ok: false, error: "Mission body-distance condition has invalid body ids." };
      }
      if (value.firstBodyId === value.secondBodyId) {
        return { ok: false, error: "Mission body-distance condition requires two bodies." };
      }
      return {
        ok: true,
        value: {
          ...base.value,
          type: "body-distance",
          firstBodyId: value.firstBodyId,
          secondBodyId: value.secondBodyId
        }
      };
    }
    case "body-speed": {
      if (!isIdentifier(value.bodyId)) {
        return { ok: false, error: "Mission body-speed condition has an invalid body id." };
      }
      return {
        ok: true,
        value: { ...base.value, type: "body-speed", bodyId: value.bodyId }
      };
    }
    case "body-position":
    case "body-velocity": {
      if (!isIdentifier(value.bodyId) || (value.axis !== "x" && value.axis !== "y")) {
        return { ok: false, error: `Mission ${value.type} condition is invalid.` };
      }
      return {
        ok: true,
        value: {
          ...base.value,
          type: value.type,
          bodyId: value.bodyId,
          axis: value.axis
        }
      };
    }
    default:
      return { ok: false, error: "Mission condition type is unsupported." };
  }
}

export function compareMissionValues(
  actual: number,
  comparator: ChallengeComparator,
  expected: number
): boolean {
  const tolerance = Math.max(1e-12, Math.abs(expected) * 1e-12);
  switch (comparator) {
    case "<":
      return actual < expected;
    case "<=":
      return actual <= expected + tolerance;
    case ">":
      return actual > expected;
    case ">=":
      return actual >= expected - tolerance;
    case "=":
      return Math.abs(actual - expected) <= tolerance;
  }
}

function resolveMissionConditionValue(
  condition: MissionCondition,
  context: MissionEvaluationContext
): { value: number | null; reason: string | null } {
  switch (condition.type) {
    case "legacy-metric": {
      const metric = context.metrics[condition.metric];
      return finiteOrUnavailable(metric, `Metric '${condition.metric}' is unavailable.`);
    }
    case "elapsed-time":
      return finiteOrUnavailable(context.elapsedTime, "Elapsed time is unavailable.");
    case "body-count":
      return { value: context.bodies.length, reason: null };
    case "event-count":
      return {
        value:
          condition.eventType === "any"
            ? context.events.length
            : context.events.filter((event) => event.type === condition.eventType).length,
        reason: null
      };
    case "body-distance": {
      const first = bodyById(context.bodies, condition.firstBodyId);
      const second = bodyById(context.bodies, condition.secondBodyId);
      if (!first || !second) {
        return { value: null, reason: "One or both referenced bodies are unavailable." };
      }
      return {
        value: Math.hypot(
          first.position.x - second.position.x,
          first.position.y - second.position.y
        ),
        reason: null
      };
    }
    case "body-speed": {
      const body = bodyById(context.bodies, condition.bodyId);
      return body
        ? { value: Math.hypot(body.velocity.x, body.velocity.y), reason: null }
        : { value: null, reason: `Body '${condition.bodyId}' is unavailable.` };
    }
    case "body-position": {
      const body = bodyById(context.bodies, condition.bodyId);
      return body
        ? finiteOrUnavailable(
            body.position[condition.axis],
            `Body '${condition.bodyId}' position is unavailable.`
          )
        : { value: null, reason: `Body '${condition.bodyId}' is unavailable.` };
    }
    case "body-velocity": {
      const body = bodyById(context.bodies, condition.bodyId);
      return body
        ? finiteOrUnavailable(
            body.velocity[condition.axis],
            `Body '${condition.bodyId}' velocity is unavailable.`
          )
        : { value: null, reason: `Body '${condition.bodyId}' is unavailable.` };
    }
  }
}

function parseBase(
  value: Record<string, unknown>
):
  | {
      ok: true;
      value: MissionConditionBase;
    }
  | { ok: false; error: string } {
  if (!isIdentifier(value.id)) {
    return { ok: false, error: "Mission condition id is invalid." };
  }
  if (!isComparator(value.comparator)) {
    return { ok: false, error: "Mission condition comparator is invalid." };
  }
  if (!isFiniteNumber(value.value)) {
    return { ok: false, error: "Mission condition value must be finite." };
  }
  if (!isText(value.description, 500)) {
    return { ok: false, error: "Mission condition description is invalid." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: MISSION_CONDITION_SCHEMA_VERSION,
      id: value.id,
      comparator: value.comparator,
      value: value.value,
      description: value.description
    }
  };
}

function finiteOrUnavailable(
  value: number | undefined,
  reason: string
): { value: number | null; reason: string | null } {
  return typeof value === "number" && Number.isFinite(value)
    ? { value, reason: null }
    : { value: null, reason };
}

function bodyById(
  bodies: readonly ExperimentBody[],
  id: string
): ExperimentBody | undefined {
  return bodies.find((body) => body.id === id);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value)
  );
}

function isText(value: unknown, maximumLength: number): value is string {
  return typeof value === "string" && value.length <= maximumLength;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isComparator(value: unknown): value is ChallengeComparator {
  return typeof value === "string" && COMPARATORS.includes(value as ChallengeComparator);
}

function isChallengeMetric(value: unknown): value is ChallengeMetric {
  return typeof value === "string" && CHALLENGE_METRICS.includes(value as ChallengeMetric);
}

function isExperimentEventType(value: unknown): value is ExperimentEventType {
  return typeof value === "string" && EVENT_TYPES.includes(value as ExperimentEventType);
}
