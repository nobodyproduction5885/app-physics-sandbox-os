import {
  EXPERIMENT_DOCUMENT_MODEL_VERSION,
  cloneExperimentUniverse,
  createExperimentDocument,
  type AccuracyMode,
  type CollisionPolicy,
  type ExperimentDocument,
  type ExperimentUniverseSnapshot,
  type IntegratorId
} from "../../experiments/model/experimentDocument";

export const CHALLENGE_SCHEMA_VERSION = 1 as const;

export type ChallengeTool =
  | "select"
  | "create-body"
  | "edit-body"
  | "delete-body"
  | "apply-impulse"
  | "continuous-thrust"
  | "change-integrator"
  | "change-timestep"
  | "change-gravity"
  | "compare";

export type ChallengeMetric =
  | "fuel-used"
  | "completion-time"
  | "stability-duration"
  | "final-orbit-error"
  | "collision-count"
  | "intervention-count"
  | "numerical-accuracy"
  | "periapsis-error"
  | "apoapsis-error"
  | "escape-achieved"
  | "capture-achieved"
  | "rendezvous-distance"
  | "relative-speed"
  | "protected-body-collisions"
  | "energy-drift";

export type ChallengeComparator = "<" | "<=" | ">" | ">=" | "=";

export interface ChallengeCondition {
  metric: ChallengeMetric;
  comparator: ChallengeComparator;
  value: number;
  description: string;
}

export interface ChallengeScoringDimension {
  metric: ChallengeMetric;
  weight: number;
  direction: "lower-is-better" | "higher-is-better";
  target: number;
  worst: number;
  label: string;
}

export interface ChallengeHint {
  id: string;
  afterAttempt: number;
  text: string;
}

export interface ChallengeStartingExperiment {
  title: string;
  description: string;
  universe: ExperimentUniverseSnapshot;
  integrator: IntegratorId;
  timestep: number;
  accuracyMode: AccuracyMode;
  collisionPolicy: CollisionPolicy;
  restitution: number;
  seed: number;
}

export interface ChallengeDefinition {
  schemaVersion: typeof CHALLENGE_SCHEMA_VERSION;
  id: string;
  title: string;
  description: string;
  learningObjective: string;
  startingExperiment: ChallengeStartingExperiment;
  allowedTools: ChallengeTool[];
  lockedControls: string[];
  successConditions: ChallengeCondition[];
  failureConditions: ChallengeCondition[];
  evaluationDuration: number;
  scoring: ChallengeScoringDimension[];
  hints: ChallengeHint[];
  guidedPrompts: string[];
  postRunExplanation: string;
  deterministicValidation: {
    version: string;
    seed: number;
  };
}

export type ChallengeValidationResult =
  | { ok: true; value: ChallengeDefinition }
  | { ok: false; error: string };

const CHALLENGE_TOOLS: readonly ChallengeTool[] = [
  "select",
  "create-body",
  "edit-body",
  "delete-body",
  "apply-impulse",
  "continuous-thrust",
  "change-integrator",
  "change-timestep",
  "change-gravity",
  "compare"
];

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

export function validateChallengeDefinition(value: unknown): ChallengeValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Challenge must be an object." };
  if (value.schemaVersion !== CHALLENGE_SCHEMA_VERSION) {
    return { ok: false, error: `Challenge schemaVersion must be ${CHALLENGE_SCHEMA_VERSION}.` };
  }
  if (!isIdentifier(value.id) || !isText(value.title, 160) || !isText(value.description, 2_000) || !isText(value.learningObjective, 1_000)) {
    return { ok: false, error: "Challenge identity fields are invalid." };
  }
  const startingExperiment = parseStartingExperiment(value.startingExperiment);
  if (!startingExperiment.ok) return startingExperiment;
  const allowedTools = parseTools(value.allowedTools);
  if (!allowedTools.ok) return allowedTools;
  const lockedControls = parseTextArray(value.lockedControls, "locked controls", 30, 128);
  if (!lockedControls.ok) return lockedControls;
  const successConditions = parseConditions(value.successConditions, "success conditions");
  if (!successConditions.ok || successConditions.value.length === 0) return successConditions.ok
    ? { ok: false, error: "Challenge requires at least one success condition." }
    : successConditions;
  const failureConditions = parseConditions(value.failureConditions, "failure conditions");
  if (!failureConditions.ok) return failureConditions;
  const scoring = parseScoring(value.scoring);
  if (!scoring.ok) return scoring;
  const hints = parseHints(value.hints);
  if (!hints.ok) return hints;
  const guidedPrompts = parseTextArray(value.guidedPrompts, "guided prompts", 8, 500);
  if (!guidedPrompts.ok) return guidedPrompts;
  if (!finiteInRange(value.evaluationDuration, 0.001, 1e9)) {
    return { ok: false, error: "Challenge evaluation duration must be finite and positive." };
  }
  if (!isText(value.postRunExplanation, 2_000)) {
    return { ok: false, error: "Challenge post-run explanation is invalid." };
  }
  const validation = parseDeterministicValidation(value.deterministicValidation);
  if (!validation.ok) return validation;
  return {
    ok: true,
    value: {
      schemaVersion: CHALLENGE_SCHEMA_VERSION,
      id: value.id,
      title: value.title,
      description: value.description,
      learningObjective: value.learningObjective,
      startingExperiment: cloneStartingExperiment(startingExperiment.value),
      allowedTools: [...allowedTools.value],
      lockedControls: [...lockedControls.value],
      successConditions: successConditions.value.map(cloneCondition),
      failureConditions: failureConditions.value.map(cloneCondition),
      evaluationDuration: value.evaluationDuration,
      scoring: scoring.value.map((dimension) => ({ ...dimension })),
      hints: hints.value.map((hint) => ({ ...hint })),
      guidedPrompts: [...guidedPrompts.value],
      postRunExplanation: value.postRunExplanation,
      deterministicValidation: { ...validation.value }
    }
  };
}

export function cloneChallengeDefinition(challenge: ChallengeDefinition): ChallengeDefinition {
  return {
    ...challenge,
    startingExperiment: cloneStartingExperiment(challenge.startingExperiment),
    allowedTools: [...challenge.allowedTools],
    lockedControls: [...challenge.lockedControls],
    successConditions: challenge.successConditions.map(cloneCondition),
    failureConditions: challenge.failureConditions.map(cloneCondition),
    scoring: challenge.scoring.map((dimension) => ({ ...dimension })),
    hints: challenge.hints.map((hint) => ({ ...hint })),
    guidedPrompts: [...challenge.guidedPrompts],
    deterministicValidation: { ...challenge.deterministicValidation }
  };
}

export function createExperimentFromChallenge(
  challenge: ChallengeDefinition,
  options: { id?: string; now?: string } = {}
): ExperimentDocument {
  const start = challenge.startingExperiment;
  return createExperimentDocument({
    id: options.id,
    title: start.title,
    description: start.description,
    modelVersion: EXPERIMENT_DOCUMENT_MODEL_VERSION,
    simulation: {
      integrator: start.integrator,
      timestep: start.timestep,
      accuracyMode: start.accuracyMode,
      seed: start.seed,
      collisionPolicy: start.collisionPolicy,
      restitution: start.restitution,
      runDuration: challenge.evaluationDuration
    },
    initialUniverse: cloneExperimentUniverse(start.universe),
    camera: null,
    challengeId: challenge.id
  }, { now: options.now });
}

export function nextChallengeHint(challenge: ChallengeDefinition, attempts: number): ChallengeHint | null {
  const eligible = challenge.hints
    .filter((hint) => hint.afterAttempt <= Math.max(0, attempts))
    .sort((left, right) => left.afterAttempt - right.afterAttempt || left.id.localeCompare(right.id));
  return eligible.length > 0 ? { ...eligible[eligible.length - 1] } : null;
}

function parseStartingExperiment(value: unknown):
  | { ok: true; value: ChallengeStartingExperiment }
  | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: "Challenge starting experiment is invalid." };
  if (!isText(value.title, 160) || !isText(value.description, 2_000)) {
    return { ok: false, error: "Challenge starting experiment text is invalid." };
  }
  if (!isUniverse(value.universe)) return { ok: false, error: "Challenge starting universe is invalid." };
  if (!isIntegrator(value.integrator) || !finiteInRange(value.timestep, 0.000001, 1) || !isAccuracyMode(value.accuracyMode) || !isCollisionPolicy(value.collisionPolicy)) {
    return { ok: false, error: "Challenge simulation settings are invalid." };
  }
  if (!finiteInRange(value.restitution, 0, 1) || !isSeed(value.seed)) {
    return { ok: false, error: "Challenge collision or seed settings are invalid." };
  }
  return {
    ok: true,
    value: {
      title: value.title,
      description: value.description,
      universe: cloneExperimentUniverse(value.universe),
      integrator: value.integrator,
      timestep: value.timestep,
      accuracyMode: value.accuracyMode,
      collisionPolicy: value.collisionPolicy,
      restitution: value.restitution,
      seed: value.seed
    }
  };
}

function parseTools(value: unknown): { ok: true; value: ChallengeTool[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > CHALLENGE_TOOLS.length) {
    return { ok: false, error: "Challenge allowed tools are invalid." };
  }
  if (!value.every((tool) => typeof tool === "string" && CHALLENGE_TOOLS.includes(tool as ChallengeTool))) {
    return { ok: false, error: "Challenge includes an unsupported tool." };
  }
  const tools = value as ChallengeTool[];
  if (new Set(tools).size !== tools.length) return { ok: false, error: "Challenge tools cannot be duplicated." };
  return { ok: true, value: [...tools] };
}

function parseTextArray(value: unknown, label: string, maxLength: number, maxTextLength: number): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > maxLength || !value.every((entry) => isText(entry, maxTextLength))) {
    return { ok: false, error: `Challenge ${label} are invalid.` };
  }
  const entries = value as string[];
  if (new Set(entries).size !== entries.length) return { ok: false, error: `Challenge ${label} cannot be duplicated.` };
  return { ok: true, value: [...entries] };
}

function parseConditions(value: unknown, label: string): { ok: true; value: ChallengeCondition[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > 10) return { ok: false, error: `Challenge ${label} are invalid.` };
  const conditions: ChallengeCondition[] = [];
  for (const condition of value) {
    if (!isRecord(condition) || !isChallengeMetric(condition.metric) || !isComparator(condition.comparator) || !finiteInRange(condition.value, -Number.MAX_VALUE, Number.MAX_VALUE) || !isText(condition.description, 500)) {
      return { ok: false, error: `Challenge ${label} contain an invalid condition.` };
    }
    conditions.push({
      metric: condition.metric,
      comparator: condition.comparator,
      value: condition.value,
      description: condition.description
    });
  }
  return { ok: true, value: conditions };
}

function parseScoring(value: unknown): { ok: true; value: ChallengeScoringDimension[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > 9) {
    return { ok: false, error: "Challenge scoring is invalid." };
  }
  const dimensions: ChallengeScoringDimension[] = [];
  for (const dimension of value) {
    if (!isRecord(dimension) || !isChallengeMetric(dimension.metric) ||
      (dimension.direction !== "lower-is-better" && dimension.direction !== "higher-is-better") ||
      !finiteInRange(dimension.weight, 0.000001, 1_000) ||
      !finiteInRange(dimension.target, -Number.MAX_VALUE, Number.MAX_VALUE) || !finiteInRange(dimension.worst, -Number.MAX_VALUE, Number.MAX_VALUE) ||
      !isText(dimension.label, 100)) {
      return { ok: false, error: "Challenge scoring contains an invalid dimension." };
    }
    if (dimension.direction === "lower-is-better" && dimension.worst <= dimension.target) {
      return { ok: false, error: "Lower-is-better scoring requires worst to exceed target." };
    }
    if (dimension.direction === "higher-is-better" && dimension.worst >= dimension.target) {
      return { ok: false, error: "Higher-is-better scoring requires worst to be below target." };
    }
    dimensions.push({
      metric: dimension.metric,
      weight: dimension.weight,
      direction: dimension.direction,
      target: dimension.target,
      worst: dimension.worst,
      label: dimension.label
    });
  }
  return { ok: true, value: dimensions };
}

function parseHints(value: unknown): { ok: true; value: ChallengeHint[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > 5) {
    return { ok: false, error: "Challenge hints are invalid." };
  }
  const hints: ChallengeHint[] = [];
  for (const hint of value) {
    if (!isRecord(hint) || !isIdentifier(hint.id) || !isSafeNonNegativeInteger(hint.afterAttempt) || !isText(hint.text, 1_000)) {
      return { ok: false, error: "Challenge hints contain an invalid hint." };
    }
    hints.push({ id: hint.id, afterAttempt: hint.afterAttempt, text: hint.text });
  }
  if (new Set(hints.map((hint) => hint.id)).size !== hints.length) {
    return { ok: false, error: "Challenge hint ids cannot be duplicated." };
  }
  return { ok: true, value: hints.sort((left, right) => left.afterAttempt - right.afterAttempt) };
}

function parseDeterministicValidation(value: unknown): { ok: true; value: { version: string; seed: number } } | { ok: false; error: string } {
  if (!isRecord(value) || !isText(value.version, 128) || !isSeed(value.seed)) {
    return { ok: false, error: "Challenge deterministic validation is invalid." };
  }
  return { ok: true, value: { version: value.version, seed: value.seed } };
}

function isUniverse(value: unknown): value is ExperimentUniverseSnapshot {
  if (!isRecord(value) || value.simulationType !== "nbody" || !isRecord(value.params) || !Array.isArray(value.bodies) || value.bodies.length === 0 || value.bodies.length > 5_000) return false;
  const params = value.params;
  return finiteInRange(params.G, -1_000, 1_000) && finiteInRange(params.gravityExponent, 0.01, 10) &&
    finiteInRange(params.dt, 0.000001, 1) && finiteInRange(params.softening, 0, 1e6) &&
    finiteInRange(value.simulationTime, 0, Number.MAX_SAFE_INTEGER) && isSafeNonNegativeInteger(value.stepCount);
}

function cloneStartingExperiment(start: ChallengeStartingExperiment): ChallengeStartingExperiment {
  return { ...start, universe: cloneExperimentUniverse(start.universe) };
}

function cloneCondition(condition: ChallengeCondition): ChallengeCondition {
  return { ...condition };
}

function isChallengeMetric(value: unknown): value is ChallengeMetric {
  return typeof value === "string" && CHALLENGE_METRICS.includes(value as ChallengeMetric);
}

function isComparator(value: unknown): value is ChallengeComparator {
  return value === "<" || value === "<=" || value === ">" || value === ">=" || value === "=";
}

function isIntegrator(value: unknown): value is IntegratorId {
  return value === "velocity-verlet" || value === "rk4" || value === "legacy-euler";
}

function isAccuracyMode(value: unknown): value is AccuracyMode {
  return value === "interactive" || value === "precision" || value === "large-system" || value === "analysis";
}

function isCollisionPolicy(value: unknown): value is CollisionPolicy {
  return value === "pass-through" || value === "merge" || value === "elastic" || value === "inelastic" || value === "absorb";
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function finiteInRange(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function isSeed(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647;
}

function isSafeNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
