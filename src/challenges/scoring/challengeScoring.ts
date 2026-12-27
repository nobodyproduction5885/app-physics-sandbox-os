import {
  nextChallengeHint,
  type ChallengeCondition,
  type ChallengeDefinition,
  type ChallengeMetric,
  type ChallengeScoringDimension
} from "../model/challengeDefinition";

export interface ChallengeEvaluationInput {
  metrics: Partial<Record<ChallengeMetric, number>>;
  elapsedTime: number;
  attempts?: number;
}

export interface EvaluatedChallengeCondition {
  condition: ChallengeCondition;
  actualValue: number | null;
  met: boolean;
}

export interface ChallengeDimensionScore {
  dimension: ChallengeScoringDimension;
  actualValue: number | null;
  normalizedScore: number;
  weightedScore: number;
}

export interface ChallengeResult {
  status: "success" | "failure" | "incomplete";
  score: number;
  grade: "S" | "A" | "B" | "C" | "D" | "F";
  successConditions: EvaluatedChallengeCondition[];
  failureConditions: EvaluatedChallengeCondition[];
  dimensionScores: ChallengeDimensionScore[];
  explanation: string;
  hint: string | null;
}

export function evaluateChallenge(
  challenge: ChallengeDefinition,
  input: ChallengeEvaluationInput
): ChallengeResult {
  const metrics = normalizeMetrics(input);
  const successConditions = challenge.successConditions.map((condition) =>
    evaluateChallengeCondition(condition, metrics)
  );
  const failureConditions = challenge.failureConditions.map((condition) =>
    evaluateChallengeCondition(condition, metrics)
  );
  const hasFailure = failureConditions.some((condition) => condition.met);
  const hasSuccess = successConditions.every((condition) => condition.met);
  const status = hasFailure ? "failure" : hasSuccess ? "success" : "incomplete";
  const dimensionScores = challenge.scoring.map((dimension) => scoreDimension(dimension, metrics));
  const score = calculateWeightedScore(dimensionScores);
  const attempts = Math.max(0, Math.floor(input.attempts ?? 0));
  const hint = status === "success" ? null : nextChallengeHint(challenge, attempts)?.text ?? null;
  return {
    status,
    score,
    grade: scoreToGrade(score),
    successConditions,
    failureConditions,
    dimensionScores,
    explanation: buildExplanation(challenge, status, successConditions, failureConditions, hint),
    hint
  };
}

export function evaluateChallengeCondition(
  condition: ChallengeCondition,
  metrics: Readonly<Partial<Record<ChallengeMetric, number>>>
): EvaluatedChallengeCondition {
  const actualValue = metrics[condition.metric];
  const validValue = typeof actualValue === "number" && Number.isFinite(actualValue)
    ? actualValue
    : null;
  return {
    condition: { ...condition },
    actualValue: validValue,
    met: validValue === null ? false : compare(validValue, condition.comparator, condition.value)
  };
}

export function scoreDimension(
  dimension: ChallengeScoringDimension,
  metrics: Readonly<Partial<Record<ChallengeMetric, number>>>
): ChallengeDimensionScore {
  const value = metrics[dimension.metric];
  const actualValue = typeof value === "number" && Number.isFinite(value) ? value : null;
  const normalizedScore = actualValue === null ? 0 : normalizeDimension(dimension, actualValue);
  return {
    dimension: { ...dimension },
    actualValue,
    normalizedScore,
    weightedScore: normalizedScore * dimension.weight
  };
}

export function scoreToGrade(score: number): ChallengeResult["grade"] {
  if (score >= 95) return "S";
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  if (score >= 40) return "D";
  return "F";
}

function normalizeMetrics(input: ChallengeEvaluationInput): Partial<Record<ChallengeMetric, number>> {
  const metrics: Partial<Record<ChallengeMetric, number>> = {};
  for (const [metric, value] of Object.entries(input.metrics) as [ChallengeMetric, number | undefined][]) {
    if (typeof value === "number" && Number.isFinite(value)) metrics[metric] = value;
  }
  if (Number.isFinite(input.elapsedTime) && input.elapsedTime >= 0) {
    metrics["completion-time"] ??= input.elapsedTime;
    metrics["stability-duration"] ??= input.elapsedTime;
  }
  return metrics;
}

function normalizeDimension(dimension: ChallengeScoringDimension, actualValue: number): number {
  const span = Math.abs(dimension.worst - dimension.target);
  if (span === 0) return 0;
  const raw = dimension.direction === "lower-is-better"
    ? (dimension.worst - actualValue) / span
    : (actualValue - dimension.worst) / span;
  return Math.max(0, Math.min(1, raw));
}

function calculateWeightedScore(scores: readonly ChallengeDimensionScore[]): number {
  const totalWeight = scores.reduce((total, score) => total + score.dimension.weight, 0);
  if (totalWeight <= 0) return 0;
  const weighted = scores.reduce((total, score) => total + score.weightedScore, 0);
  return Math.round((weighted / totalWeight) * 10_000) / 100;
}

function compare(actual: number, comparator: ChallengeCondition["comparator"], expected: number): boolean {
  const tolerance = Math.max(1e-12, Math.abs(expected) * 1e-12);
  switch (comparator) {
    case "<": return actual < expected;
    case "<=": return actual <= expected + tolerance;
    case ">": return actual > expected;
    case ">=": return actual >= expected - tolerance;
    case "=": return Math.abs(actual - expected) <= tolerance;
  }
}

function buildExplanation(
  challenge: ChallengeDefinition,
  status: ChallengeResult["status"],
  successConditions: readonly EvaluatedChallengeCondition[],
  failureConditions: readonly EvaluatedChallengeCondition[],
  hint: string | null
): string {
  if (status === "success") return challenge.postRunExplanation;
  if (status === "failure") {
    const failed = failureConditions.find((condition) => condition.met);
    return failed
      ? `${failed.condition.description}${hint ? ` Hint: ${hint}` : ""}`
      : challenge.postRunExplanation;
  }
  const incomplete = successConditions.find((condition) => !condition.met);
  return incomplete
    ? `${incomplete.condition.description}${hint ? ` Hint: ${hint}` : ""}`
    : challenge.postRunExplanation;
}
