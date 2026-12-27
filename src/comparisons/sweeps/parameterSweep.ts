import {
  cloneExperimentDocument,
  cloneExperimentUniverse,
  type ExperimentDocument,
  type ExperimentBody,
  type ExperimentUniverseSnapshot
} from "../../experiments/model/experimentDocument";
import { serializeCsv } from "../../experiments/serialization/experimentSerialization";

export const PARAMETER_SWEEP_SCHEMA_VERSION = 1 as const;
export const MAX_SWEEP_SAMPLE_COUNT = 128;
export const MAX_SWEEP_CONCURRENCY = 8;

export type SweepParameter =
  | "initial-speed"
  | "launch-angle"
  | "body-mass"
  | "central-mass"
  | "gravity-strength"
  | "gravity-exponent"
  | "timestep"
  | "restitution"
  | "impulse-magnitude";

export type SweepOutcome =
  | "stable"
  | "collision"
  | "escape"
  | "capture"
  | "unstable"
  | "numerical-failure";

export type SweepSuccessMeasurement =
  | "stable-duration"
  | "minimum-separation"
  | "final-speed"
  | "energy-drift"
  | "custom";

export type SweepStopCondition =
  | { type: "none" }
  | { type: "first-collision" }
  | { type: "escape" }
  | { type: "numerical-failure" }
  | { type: "measurement-threshold"; measurement: SweepSuccessMeasurement; threshold: number };

export interface ParameterSweepDefinition {
  schemaVersion: typeof PARAMETER_SWEEP_SCHEMA_VERSION;
  id: string;
  experimentId: string;
  parameter: SweepParameter;
  targetBodyId: string | null;
  directionDegrees: number;
  minimum: number;
  maximum: number;
  sampleCount: number;
  runDuration: number;
  successMeasurement: SweepSuccessMeasurement;
  stopCondition: SweepStopCondition;
}

export interface SweepRunResult {
  sampleIndex: number;
  parameterValue: number;
  outcome: SweepOutcome;
  finalTime: number;
  successValue: number | null;
  measurements: Record<string, number | null>;
  error: string | null;
}

export interface SweepRunContext {
  definition: ParameterSweepDefinition;
  sampleIndex: number;
  parameterValue: number;
  experiment: ExperimentDocument;
}

/** Input accepted from a synchronous core or worker-backed runner. Undefined
 * metrics are discarded before a persisted SweepRunResult is returned. */
export interface SweepRunnerOutput {
  outcome: SweepOutcome;
  finalTime: number;
  successValue: number | null;
  measurements: Record<string, number | null | undefined>;
  error: string | null;
}

export type ParameterSweepRunner = (context: SweepRunContext) => SweepRunnerOutput;
export type AsyncParameterSweepRunner = (context: SweepRunContext) => Promise<SweepRunnerOutput>;

export interface ParameterSweepProgress {
  completed: number;
  total: number;
  latest: SweepRunResult;
}

export interface ParameterSweepOptions {
  isCancelled?: () => boolean;
  onProgress?: (progress: ParameterSweepProgress) => void;
}

export interface AsyncParameterSweepOptions extends ParameterSweepOptions {
  concurrency?: number;
}

export interface ParameterSweepExecution {
  definition: ParameterSweepDefinition;
  results: SweepRunResult[];
  cancelled: boolean;
  bestCandidate: SweepRunResult | null;
}

const SWEEP_PARAMETERS: readonly SweepParameter[] = [
  "initial-speed",
  "launch-angle",
  "body-mass",
  "central-mass",
  "gravity-strength",
  "gravity-exponent",
  "timestep",
  "restitution",
  "impulse-magnitude"
];

const SWEEP_OUTCOMES: readonly SweepOutcome[] = [
  "stable",
  "collision",
  "escape",
  "capture",
  "unstable",
  "numerical-failure"
];

const SUCCESS_MEASUREMENTS: readonly SweepSuccessMeasurement[] = [
  "stable-duration",
  "minimum-separation",
  "final-speed",
  "energy-drift",
  "custom"
];

export function validateParameterSweepDefinition(
  value: unknown
): { ok: true; value: ParameterSweepDefinition } | { ok: false; error: string } {
  if (!isRecord(value)) return { ok: false, error: "Sweep definition must be an object." };
  if (value.schemaVersion !== PARAMETER_SWEEP_SCHEMA_VERSION) {
    return { ok: false, error: `Sweep schemaVersion must be ${PARAMETER_SWEEP_SCHEMA_VERSION}.` };
  }
  if (!isIdentifier(value.id) || !isIdentifier(value.experimentId)) {
    return { ok: false, error: "Sweep id and experiment id must be valid identifiers." };
  }
  if (!isSweepParameter(value.parameter)) return { ok: false, error: "Sweep parameter is unsupported." };
  if (value.targetBodyId !== null && !isIdentifier(value.targetBodyId)) {
    return { ok: false, error: "Sweep target body id must be null or a valid identifier." };
  }
  if (requiresTarget(value.parameter) && value.targetBodyId === null) {
    return { ok: false, error: `Sweep parameter '${value.parameter}' requires a target body.` };
  }
  if (!finiteBetween(value.directionDegrees, -360, 360)) {
    return { ok: false, error: "Sweep directionDegrees must be between -360 and 360." };
  }
  if (!finiteBetween(value.minimum, -1e12, 1e12) || !finiteBetween(value.maximum, -1e12, 1e12) || value.maximum < value.minimum) {
    return { ok: false, error: "Sweep range is invalid." };
  }
  if (!isSafeIntegerBetween(value.sampleCount, 1, MAX_SWEEP_SAMPLE_COUNT)) {
    return { ok: false, error: `Sweep sampleCount must be between 1 and ${MAX_SWEEP_SAMPLE_COUNT}.` };
  }
  if (!finiteBetween(value.runDuration, 0, 1e9)) {
    return { ok: false, error: "Sweep runDuration must be finite and non-negative." };
  }
  if (!isSuccessMeasurement(value.successMeasurement)) {
    return { ok: false, error: "Sweep success measurement is unsupported." };
  }
  const stopCondition = parseStopCondition(value.stopCondition);
  if (!stopCondition.ok) return stopCondition;
  return {
    ok: true,
    value: {
      schemaVersion: PARAMETER_SWEEP_SCHEMA_VERSION,
      id: value.id,
      experimentId: value.experimentId,
      parameter: value.parameter,
      targetBodyId: value.targetBodyId,
      directionDegrees: value.directionDegrees,
      minimum: value.minimum,
      maximum: value.maximum,
      sampleCount: value.sampleCount,
      runDuration: value.runDuration,
      successMeasurement: value.successMeasurement,
      stopCondition: stopCondition.value
    }
  };
}

export function sampleSweepValues(definition: ParameterSweepDefinition): number[] {
  const validation = validateParameterSweepDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  if (definition.sampleCount === 1) return [definition.minimum];
  const distance = definition.maximum - definition.minimum;
  return Array.from({ length: definition.sampleCount }, (_, index) =>
    definition.minimum + (distance * index) / (definition.sampleCount - 1)
  );
}

/**
 * Chooses the default body target shown by the laboratory UI. A central-mass
 * sweep has a distinct physical meaning: it always varies the most massive
 * (therefore central) body. The other body-targeted sweeps default to the
 * most massive non-central body, which is normally the orbiting object a
 * learner intends to launch, edit, or impulse.
 *
 * Ties use IDs so that a saved sweep targets the same body on every machine.
 */
export function selectSweepTargetBodyId(
  bodies: readonly ExperimentBody[],
  parameter: SweepParameter
): string | null {
  if (!requiresTarget(parameter)) return null;
  const byDescendingMass = [...bodies].sort(
    (left, right) => right.mass - left.mass || left.id.localeCompare(right.id)
  );
  if (parameter === "central-mass") return byDescendingMass[0]?.id ?? null;
  return byDescendingMass[1]?.id ?? byDescendingMass[0]?.id ?? null;
}

/**
 * Produces a fresh, reset experiment for an individual sample. A runner may
 * mutate this copy freely without changing its source experiment or another
 * sweep sample.
 */
export function applySweepValue(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  value: number
): ExperimentDocument {
  const validation = validateParameterSweepDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  if (!Number.isFinite(value)) throw new Error("Sweep value must be finite.");

  const experiment = cloneExperimentDocument(source);
  experiment.currentUniverse = cloneExperimentUniverse(experiment.initialUniverse);
  experiment.simulation.runDuration = definition.runDuration;
  applyParameterToUniverse(experiment.initialUniverse, experiment, definition, value);
  experiment.currentUniverse = cloneExperimentUniverse(experiment.initialUniverse);
  return experiment;
}

export function runParameterSweepSynchronously(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  runner: ParameterSweepRunner,
  options: ParameterSweepOptions = {}
): ParameterSweepExecution {
  const values = sampleSweepValues(definition);
  const results: SweepRunResult[] = [];
  for (let sampleIndex = 0; sampleIndex < values.length; sampleIndex += 1) {
    if (options.isCancelled?.()) break;
    const result = runSingleSample(source, definition, sampleIndex, values[sampleIndex], runner);
    results.push(result);
    options.onProgress?.({ completed: results.length, total: values.length, latest: { ...result, measurements: { ...result.measurements } } });
  }
  return finishExecution(definition, results, results.length < values.length);
}

/**
 * A bounded async worker-pool adapter. Callers can provide workers, promises,
 * or the synchronous fallback wrapped in a Promise; output order remains
 * deterministic even when completion order does not.
 */
export async function runParameterSweep(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  runner: AsyncParameterSweepRunner,
  options: AsyncParameterSweepOptions = {}
): Promise<ParameterSweepExecution> {
  const values = sampleSweepValues(definition);
  const concurrency = Math.max(1, Math.min(MAX_SWEEP_CONCURRENCY, Math.floor(options.concurrency ?? 1)));
  const results: Array<SweepRunResult | undefined> = Array(values.length);
  let nextIndex = 0;
  let completed = 0;
  let cancelled = false;

  const worker = async (): Promise<void> => {
    while (true) {
      if (options.isCancelled?.()) {
        cancelled = true;
        return;
      }
      const sampleIndex = nextIndex;
      nextIndex += 1;
      if (sampleIndex >= values.length) return;
      const result = await runSingleSampleAsync(source, definition, sampleIndex, values[sampleIndex], runner);
      results[sampleIndex] = result;
      completed += 1;
      options.onProgress?.({ completed, total: values.length, latest: { ...result, measurements: { ...result.measurements } } });
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  const completedResults = results.filter((result): result is SweepRunResult => result !== undefined);
  return finishExecution(definition, completedResults, cancelled || completedResults.length < values.length);
}

export function sortSweepResults(
  results: readonly SweepRunResult[],
  order: "parameter" | "success" = "parameter"
): SweepRunResult[] {
  return [...results]
    .sort((left, right) => order === "parameter"
      ? left.parameterValue - right.parameterValue || left.sampleIndex - right.sampleIndex
      : compareSweepResult(left, right))
    .map(cloneSweepResult);
}

export function findBestSweepCandidate(results: readonly SweepRunResult[]): SweepRunResult | null {
  if (results.length === 0) return null;
  return [...results].sort(compareSweepResult)[0] ? cloneSweepResult([...results].sort(compareSweepResult)[0]) : null;
}

export function sweepResultsToCsv(results: readonly SweepRunResult[]): string {
  return serializeCsv(
    [
      { header: "sampleIndex", value: (result) => result.sampleIndex },
      { header: "parameterValue", value: (result) => result.parameterValue },
      { header: "outcome", value: (result) => result.outcome },
      { header: "finalTime", value: (result) => result.finalTime },
      { header: "successValue", value: (result) => result.successValue },
      { header: "error", value: (result) => result.error }
    ],
    sortSweepResults(results)
  );
}

function runSingleSample(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  sampleIndex: number,
  parameterValue: number,
  runner: ParameterSweepRunner
): SweepRunResult {
  const context = createRunContext(source, definition, sampleIndex, parameterValue);
  try {
    return normalizeRunResult(sampleIndex, parameterValue, runner(context));
  } catch (error) {
    return failedRunResult(sampleIndex, parameterValue, error);
  }
}

async function runSingleSampleAsync(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  sampleIndex: number,
  parameterValue: number,
  runner: AsyncParameterSweepRunner
): Promise<SweepRunResult> {
  const context = createRunContext(source, definition, sampleIndex, parameterValue);
  try {
    return normalizeRunResult(sampleIndex, parameterValue, await runner(context));
  } catch (error) {
    return failedRunResult(sampleIndex, parameterValue, error);
  }
}

function createRunContext(
  source: ExperimentDocument,
  definition: ParameterSweepDefinition,
  sampleIndex: number,
  parameterValue: number
): SweepRunContext {
  return {
    definition,
    sampleIndex,
    parameterValue,
    experiment: applySweepValue(source, definition, parameterValue)
  };
}

function normalizeRunResult(
  sampleIndex: number,
  parameterValue: number,
  result: SweepRunnerOutput
): SweepRunResult {
  if (!isSweepOutcome(result.outcome)) return failedRunResult(sampleIndex, parameterValue, "Runner returned an invalid outcome.");
  if (!Number.isFinite(result.finalTime) || result.finalTime < 0) {
    return failedRunResult(sampleIndex, parameterValue, "Runner returned an invalid final time.");
  }
  if (result.successValue !== null && !Number.isFinite(result.successValue)) {
    return failedRunResult(sampleIndex, parameterValue, "Runner returned an invalid success value.");
  }
  const measurements: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(result.measurements)) {
    if (value === undefined) continue;
    if (!isIdentifier(key) || (value !== null && !Number.isFinite(value))) {
      return failedRunResult(sampleIndex, parameterValue, "Runner returned invalid measurements.");
    }
    measurements[key] = value;
  }
  return {
    sampleIndex,
    parameterValue,
    outcome: result.outcome,
    finalTime: result.finalTime,
    successValue: result.successValue,
    measurements,
    error: result.error === null || typeof result.error === "string" ? result.error : "Runner returned an invalid error message."
  };
}

function failedRunResult(sampleIndex: number, parameterValue: number, error: unknown): SweepRunResult {
  return {
    sampleIndex,
    parameterValue,
    outcome: "numerical-failure",
    finalTime: 0,
    successValue: null,
    measurements: {},
    error: error instanceof Error ? error.message : String(error)
  };
}

function finishExecution(
  definition: ParameterSweepDefinition,
  results: readonly SweepRunResult[],
  cancelled: boolean
): ParameterSweepExecution {
  const ordered = sortSweepResults(results);
  return {
    definition: cloneDefinition(definition),
    results: ordered,
    cancelled,
    bestCandidate: findBestSweepCandidate(ordered)
  };
}

function applyParameterToUniverse(
  universe: ExperimentUniverseSnapshot,
  experiment: ExperimentDocument,
  definition: ParameterSweepDefinition,
  value: number
): void {
  const target = definition.targetBodyId === null
    ? null
    : universe.bodies.find((body) => body.id === definition.targetBodyId);
  if (requiresTarget(definition.parameter) && !target) {
    throw new Error(`Sweep target body '${definition.targetBodyId}' is not present in the initial universe.`);
  }

  switch (definition.parameter) {
    case "initial-speed": {
      const direction = Math.atan2(target!.velocity.y, target!.velocity.x);
      const angle = Number.isFinite(direction) && (target!.velocity.x !== 0 || target!.velocity.y !== 0)
        ? direction
        : degreesToRadians(definition.directionDegrees);
      target!.velocity = { x: Math.cos(angle) * value, y: Math.sin(angle) * value };
      return;
    }
    case "launch-angle": {
      const speed = Math.hypot(target!.velocity.x, target!.velocity.y);
      const angle = degreesToRadians(value);
      target!.velocity = { x: Math.cos(angle) * speed, y: Math.sin(angle) * speed };
      return;
    }
    case "body-mass":
    case "central-mass":
      if (value <= 0) throw new Error(`${definition.parameter} sweep values must be greater than zero.`);
      target!.mass = value;
      return;
    case "gravity-strength":
      universe.params.G = value;
      return;
    case "gravity-exponent":
      if (value <= 0) throw new Error("Gravity exponent sweep values must be greater than zero.");
      universe.params.gravityExponent = value;
      return;
    case "timestep":
      if (value <= 0 || value > 1) throw new Error("Timestep sweep values must be between 0 and 1.");
      universe.params.dt = value;
      experiment.simulation.timestep = value;
      return;
    case "restitution":
      if (value < 0 || value > 1) throw new Error("Restitution sweep values must be between 0 and 1.");
      // The runner advances currentUniverse.params through the live adapter;
      // keeping this in the document-level simulation metadata alone would
      // make every restitution sample execute with the source value instead.
      universe.params.restitution = value;
      experiment.simulation.restitution = value;
      return;
    case "impulse-magnitude": {
      const angle = degreesToRadians(definition.directionDegrees);
      target!.velocity = {
        x: target!.velocity.x + Math.cos(angle) * value,
        y: target!.velocity.y + Math.sin(angle) * value
      };
      return;
    }
  }
}

function compareSweepResult(left: SweepRunResult, right: SweepRunResult): number {
  const outcomeDifference = outcomeRank(left.outcome) - outcomeRank(right.outcome);
  if (outcomeDifference !== 0) return outcomeDifference;
  const leftScore = left.successValue ?? Number.NEGATIVE_INFINITY;
  const rightScore = right.successValue ?? Number.NEGATIVE_INFINITY;
  if (leftScore !== rightScore) return rightScore - leftScore;
  return left.sampleIndex - right.sampleIndex;
}

function outcomeRank(outcome: SweepOutcome): number {
  switch (outcome) {
    case "stable": return 0;
    case "capture": return 1;
    case "escape": return 2;
    case "collision": return 3;
    case "unstable": return 4;
    case "numerical-failure": return 5;
  }
}

function cloneSweepResult(result: SweepRunResult): SweepRunResult {
  return { ...result, measurements: { ...result.measurements } };
}

function cloneDefinition(definition: ParameterSweepDefinition): ParameterSweepDefinition {
  return {
    ...definition,
    stopCondition: definition.stopCondition.type === "measurement-threshold"
      ? { ...definition.stopCondition }
      : { ...definition.stopCondition }
  };
}

function parseStopCondition(value: unknown): { ok: true; value: SweepStopCondition } | { ok: false; error: string } {
  if (!isRecord(value) || typeof value.type !== "string") {
    return { ok: false, error: "Sweep stop condition is invalid." };
  }
  if (["none", "first-collision", "escape", "numerical-failure"].includes(value.type)) {
    return { ok: true, value: { type: value.type as Exclude<SweepStopCondition["type"], "measurement-threshold"> } };
  }
  if (
    value.type === "measurement-threshold" &&
    isSuccessMeasurement(value.measurement) &&
    typeof value.threshold === "number" &&
    Number.isFinite(value.threshold)
  ) {
    return {
      ok: true,
      value: { type: "measurement-threshold", measurement: value.measurement, threshold: value.threshold }
    };
  }
  return { ok: false, error: "Sweep stop condition is invalid." };
}

function requiresTarget(parameter: SweepParameter): boolean {
  return parameter === "initial-speed" || parameter === "launch-angle" ||
    parameter === "body-mass" || parameter === "central-mass" || parameter === "impulse-magnitude";
}

function degreesToRadians(degrees: number): number {
  return (degrees * Math.PI) / 180;
}

function isSweepParameter(value: unknown): value is SweepParameter {
  return typeof value === "string" && SWEEP_PARAMETERS.includes(value as SweepParameter);
}

function isSweepOutcome(value: unknown): value is SweepOutcome {
  return typeof value === "string" && SWEEP_OUTCOMES.includes(value as SweepOutcome);
}

function isSuccessMeasurement(value: unknown): value is SweepSuccessMeasurement {
  return typeof value === "string" && SUCCESS_MEASUREMENTS.includes(value as SweepSuccessMeasurement);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function isSafeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}
