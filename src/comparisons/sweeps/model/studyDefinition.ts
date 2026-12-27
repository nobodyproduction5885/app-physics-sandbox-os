import type {
  SweepParameter,
  SweepStopCondition,
  SweepSuccessMeasurement
} from "../parameterSweep";

export const STUDY_DEFINITION_SCHEMA_VERSION = 1 as const;
export const MAX_STUDY_DIMENSIONS = 2;
export const MAX_STUDY_TOTAL_SAMPLES = 1_024;
export const MAX_STUDY_WORKERS = 16;
export const MAX_STUDY_RETRIES = 3;
export const MAX_STUDY_TIMEOUT_MS = 3_600_000;

export interface StudyDimension {
  id: string;
  parameter: SweepParameter;
  targetBodyId: string | null;
  directionDegrees: number;
  minimum: number;
  maximum: number;
  sampleCount: number;
}

export interface StudyDefinition {
  schemaVersion: typeof STUDY_DEFINITION_SCHEMA_VERSION;
  id: string;
  experimentId: string;
  title: string;
  dimensions: StudyDimension[];
  runDuration: number;
  successMeasurement: SweepSuccessMeasurement;
  stopCondition: SweepStopCondition;
  workerPoolSize: number;
  timeoutMs: number;
  maxRetries: number;
  createdAt: string;
}

export interface StudySample {
  sampleIndex: number;
  sampleId: string;
  values: Readonly<Record<string, number>>;
}

export type StudyDefinitionValidationResult =
  | { ok: true; value: StudyDefinition }
  | { ok: false; error: string };

const PARAMETERS: readonly SweepParameter[] = [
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

const SUCCESS_MEASUREMENTS: readonly SweepSuccessMeasurement[] = [
  "stable-duration",
  "minimum-separation",
  "final-speed",
  "energy-drift",
  "custom"
];

export function cloneStudyDefinition(definition: StudyDefinition): StudyDefinition {
  return {
    ...definition,
    dimensions: definition.dimensions.map((dimension) => ({ ...dimension })),
    stopCondition: cloneStopCondition(definition.stopCondition)
  };
}

export function validateStudyDefinition(
  value: unknown
): StudyDefinitionValidationResult {
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "experimentId", "title", "dimensions", "runDuration",
    "successMeasurement", "stopCondition", "workerPoolSize", "timeoutMs", "maxRetries", "createdAt"
  ])) return { ok: false, error: "Study definition must contain exactly the supported fields." };
  if (value.schemaVersion !== STUDY_DEFINITION_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Study schemaVersion must be ${STUDY_DEFINITION_SCHEMA_VERSION}.`
    };
  }
  if (!isIdentifier(value.id) || !isIdentifier(value.experimentId)) {
    return { ok: false, error: "Study id and experimentId must be valid identifiers." };
  }
  if (!isText(value.title, 160, false)) {
    return { ok: false, error: "Study title is invalid." };
  }
  if (!Array.isArray(value.dimensions) || value.dimensions.length === 0 ||
    value.dimensions.length > MAX_STUDY_DIMENSIONS) {
    return {
      ok: false,
      error: `Study requires between 1 and ${MAX_STUDY_DIMENSIONS} dimensions.`
    };
  }

  const dimensions: StudyDimension[] = [];
  for (const dimension of value.dimensions) {
    const parsed = validateStudyDimension(dimension);
    if (!parsed.ok) return parsed;
    dimensions.push(parsed.value);
  }
  if (new Set(dimensions.map((dimension) => dimension.id)).size !== dimensions.length) {
    return { ok: false, error: "Study dimension ids must be unique." };
  }

  const totalSamples = dimensions.reduce(
    (total, dimension) => total * dimension.sampleCount,
    1
  );
  if (!Number.isSafeInteger(totalSamples) || totalSamples > MAX_STUDY_TOTAL_SAMPLES) {
    return {
      ok: false,
      error: `Study cannot exceed ${MAX_STUDY_TOTAL_SAMPLES} total samples.`
    };
  }
  if (!finiteBetween(value.runDuration, 0, 1e9)) {
    return { ok: false, error: "Study runDuration must be finite and non-negative." };
  }
  if (!isSuccessMeasurement(value.successMeasurement)) {
    return { ok: false, error: "Study successMeasurement is unsupported." };
  }
  const stopCondition = validateStopCondition(value.stopCondition);
  if (!stopCondition.ok) return stopCondition;
  if (!safeIntegerBetween(value.workerPoolSize, 1, MAX_STUDY_WORKERS)) {
    return {
      ok: false,
      error: `Study workerPoolSize must be between 1 and ${MAX_STUDY_WORKERS}.`
    };
  }
  if (!safeIntegerBetween(value.timeoutMs, 1, MAX_STUDY_TIMEOUT_MS)) {
    return {
      ok: false,
      error: `Study timeoutMs must be between 1 and ${MAX_STUDY_TIMEOUT_MS}.`
    };
  }
  if (!safeIntegerBetween(value.maxRetries, 0, MAX_STUDY_RETRIES)) {
    return {
      ok: false,
      error: `Study maxRetries must be between 0 and ${MAX_STUDY_RETRIES}.`
    };
  }
  if (!isIsoDate(value.createdAt)) {
    return { ok: false, error: "Study createdAt timestamp is invalid." };
  }

  return {
    ok: true,
    value: {
      schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
      id: value.id,
      experimentId: value.experimentId,
      title: value.title,
      dimensions,
      runDuration: value.runDuration,
      successMeasurement: value.successMeasurement,
      stopCondition: stopCondition.value,
      workerPoolSize: value.workerPoolSize,
      timeoutMs: value.timeoutMs,
      maxRetries: value.maxRetries,
      createdAt: value.createdAt
    }
  };
}

export function enumerateStudySamples(definition: StudyDefinition): StudySample[] {
  const validation = validateStudyDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  const dimensions = validation.value.dimensions;
  const valueSets = dimensions.map(sampleStudyDimension);
  const samples: StudySample[] = [];

  const visit = (dimensionIndex: number, values: Record<string, number>): void => {
    if (dimensionIndex >= dimensions.length) {
      const sampleIndex = samples.length;
      samples.push({
        sampleIndex,
        sampleId: `${definition.id}:sample:${sampleIndex}`,
        values: Object.freeze({ ...values })
      });
      return;
    }
    const dimension = dimensions[dimensionIndex];
    for (const value of valueSets[dimensionIndex]) {
      values[dimension.id] = value;
      visit(dimensionIndex + 1, values);
    }
    delete values[dimension.id];
  };

  visit(0, {});
  return samples;
}

export function sampleStudyDimension(dimension: StudyDimension): number[] {
  const validation = validateStudyDimension(dimension);
  if (!validation.ok) throw new Error(validation.error);
  if (dimension.sampleCount === 1) return [dimension.minimum];
  const span = dimension.maximum - dimension.minimum;
  return Array.from({ length: dimension.sampleCount }, (_, index) =>
    dimension.minimum + (span * index) / (dimension.sampleCount - 1)
  );
}

export function studyDefinitionHash(definition: StudyDefinition): string {
  const validation = validateStudyDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  const canonical = JSON.stringify({
    schemaVersion: validation.value.schemaVersion,
    id: validation.value.id,
    experimentId: validation.value.experimentId,
    dimensions: validation.value.dimensions.map((dimension) => ({
      id: dimension.id,
      parameter: dimension.parameter,
      targetBodyId: dimension.targetBodyId,
      directionDegrees: dimension.directionDegrees,
      minimum: dimension.minimum,
      maximum: dimension.maximum,
      sampleCount: dimension.sampleCount
    })),
    runDuration: validation.value.runDuration,
    successMeasurement: validation.value.successMeasurement,
    stopCondition: validation.value.stopCondition
  });
  return `fnv1a32:${fnv1a32(canonical)}`;
}

function validateStudyDimension(
  value: unknown
): { ok: true; value: StudyDimension } | { ok: false; error: string } {
  if (!isRecord(value) || !exactKeys(value, [
    "id", "parameter", "targetBodyId", "directionDegrees", "minimum", "maximum", "sampleCount"
  ])) return { ok: false, error: "Study dimension must contain exactly the supported fields." };
  if (!isIdentifier(value.id) || !isSweepParameter(value.parameter)) {
    return { ok: false, error: "Study dimension identity is invalid." };
  }
  if (value.targetBodyId !== null && !isIdentifier(value.targetBodyId)) {
    return { ok: false, error: "Study dimension targetBodyId is invalid." };
  }
  if (requiresTarget(value.parameter) && value.targetBodyId === null) {
    return { ok: false, error: `Study parameter '${value.parameter}' requires a target body.` };
  }
  if (!finiteBetween(value.directionDegrees, -360, 360)) {
    return { ok: false, error: "Study directionDegrees must be between -360 and 360." };
  }

  const minimum = value.minimum;
  const maximum = value.maximum;
  if (!isFiniteNumber(minimum) || !isFiniteNumber(maximum) ||
    minimum < -1e12 || minimum > 1e12 || maximum < -1e12 || maximum > 1e12 ||
    maximum < minimum) {
    return { ok: false, error: "Study dimension range is invalid." };
  }
  if (!safeIntegerBetween(value.sampleCount, 1, MAX_STUDY_TOTAL_SAMPLES)) {
    return { ok: false, error: "Study dimension sampleCount is invalid." };
  }

  return {
    ok: true,
    value: {
      id: value.id,
      parameter: value.parameter,
      targetBodyId: value.targetBodyId,
      directionDegrees: value.directionDegrees,
      minimum,
      maximum,
      sampleCount: value.sampleCount
    }
  };
}

function validateStopCondition(
  value: unknown
): { ok: true; value: SweepStopCondition } | { ok: false; error: string } {
  if (!isRecord(value) || typeof value.type !== "string") {
    return { ok: false, error: "Study stopCondition is invalid." };
  }
  switch (value.type) {
    case "none":
    case "first-collision":
    case "escape":
    case "numerical-failure":
      if (!exactKeys(value, ["type"])) return { ok: false, error: "Study stopCondition contains unknown fields." };
      return { ok: true, value: { type: value.type } };
    case "measurement-threshold":
      if (!exactKeys(value, ["type", "measurement", "threshold"]) ||
        !isSuccessMeasurement(value.measurement) || !isFiniteNumber(value.threshold)) {
        return { ok: false, error: "Study measurement threshold is invalid." };
      }
      return {
        ok: true,
        value: {
          type: "measurement-threshold",
          measurement: value.measurement,
          threshold: value.threshold
        }
      };
    default:
      return { ok: false, error: "Study stopCondition type is unsupported." };
  }
}

function cloneStopCondition(condition: SweepStopCondition): SweepStopCondition {
  return condition.type === "measurement-threshold"
    ? { ...condition }
    : { type: condition.type };
}

function requiresTarget(parameter: SweepParameter): boolean {
  return parameter === "initial-speed" || parameter === "launch-angle" ||
    parameter === "body-mass" || parameter === "central-mass" ||
    parameter === "impulse-magnitude";
}

function isSweepParameter(value: unknown): value is SweepParameter {
  return typeof value === "string" && PARAMETERS.includes(value as SweepParameter);
}

function isSuccessMeasurement(value: unknown): value is SweepSuccessMeasurement {
  return typeof value === "string" &&
    SUCCESS_MEASUREMENTS.includes(value as SweepSuccessMeasurement);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function isText(value: unknown, maximumLength: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximumLength && (allowEmpty || value.length > 0);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return isFiniteNumber(value) && value >= minimum && value <= maximum;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
