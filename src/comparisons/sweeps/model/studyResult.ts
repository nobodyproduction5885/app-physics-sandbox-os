import type { SweepOutcome } from "../parameterSweep";
import {
  studyDefinitionHash,
  validateStudyDefinition,
  type StudyDefinition,
  type StudySample
} from "./studyDefinition";

export const STUDY_RESULT_SCHEMA_VERSION = 1 as const;
export const MAX_STUDY_MEASUREMENT_COUNT = 128;

export type StudySampleStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed-out";

export interface StudySampleResult {
  sampleIndex: number;
  sampleId: string;
  values: Readonly<Record<string, number>>;
  status: StudySampleStatus;
  outcome: SweepOutcome | null;
  finalTime: number | null;
  successValue: number | null;
  measurements: Readonly<Record<string, number | null>>;
  error: string | null;
  attempts: number;
  startedAt: string | null;
  completedAt: string | null;
}

export interface StudyExecutionResult {
  schemaVersion: typeof STUDY_RESULT_SCHEMA_VERSION;
  id: string;
  studyId: string;
  definitionHash: string;
  startedAt: string;
  completedAt: string | null;
  cancelled: boolean;
  results: StudySampleResult[];
}

export interface StudyResumePlan {
  compatible: boolean;
  reason: string | null;
  completedSampleIds: string[];
  pendingSamples: StudySample[];
}

export type StudyExecutionValidationResult =
  | { ok: true; value: StudyExecutionResult }
  | { ok: false; error: string };

const SAMPLE_STATUSES: readonly StudySampleStatus[] = [
  "queued",
  "running",
  "completed",
  "failed",
  "cancelled",
  "timed-out"
];

const OUTCOMES: readonly SweepOutcome[] = [
  "stable",
  "collision",
  "escape",
  "capture",
  "unstable",
  "numerical-failure"
];

export function cloneStudySampleResult(result: StudySampleResult): StudySampleResult {
  return {
    ...result,
    values: Object.freeze({ ...result.values }),
    measurements: Object.freeze({ ...result.measurements })
  };
}

export function cloneStudyExecutionResult(
  execution: StudyExecutionResult
): StudyExecutionResult {
  return {
    ...execution,
    results: execution.results.map(cloneStudySampleResult)
  };
}

export function orderStudyResults(
  results: readonly StudySampleResult[]
): StudySampleResult[] {
  return [...results]
    .map(cloneStudySampleResult)
    .sort(
      (left, right) =>
        left.sampleIndex - right.sampleIndex || left.sampleId.localeCompare(right.sampleId)
    );
}

export function createStudyResumePlan(
  definition: StudyDefinition,
  expectedSamples: readonly StudySample[],
  prior: StudyExecutionResult
): StudyResumePlan {
  const definitionValidation = validateStudyDefinition(definition);
  if (!definitionValidation.ok) {
    return {
      compatible: false,
      reason: definitionValidation.error,
      completedSampleIds: [],
      pendingSamples: []
    };
  }
  const expectedHash = studyDefinitionHash(definitionValidation.value);
  if (prior.studyId !== definition.id || prior.definitionHash !== expectedHash) {
    return {
      compatible: false,
      reason: "Stored study results do not match the current definition hash.",
      completedSampleIds: [],
      pendingSamples: []
    };
  }

  const expectedById = new Map(expectedSamples.map((sample) => [sample.sampleId, sample]));
  const completed = new Set<string>();
  for (const result of prior.results) {
    const sample = expectedById.get(result.sampleId);
    if (!sample || sample.sampleIndex !== result.sampleIndex ||
      !sameValues(sample.values, result.values)) {
      return {
        compatible: false,
        reason: `Stored result '${result.sampleId}' does not match the current sample grid.`,
        completedSampleIds: [],
        pendingSamples: []
      };
    }
    if (result.status === "completed") completed.add(result.sampleId);
  }

  return {
    compatible: true,
    reason: null,
    completedSampleIds: [...completed].sort(),
    pendingSamples: expectedSamples
      .filter((sample) => !completed.has(sample.sampleId))
      .map((sample) => ({
        ...sample,
        values: Object.freeze({ ...sample.values })
      }))
  };
}

export function studyExecutionHash(execution: StudyExecutionResult): string {
  const validation = validateStudyExecutionResult(execution);
  if (!validation.ok) throw new Error(validation.error);
  const canonical = JSON.stringify({
    schemaVersion: validation.value.schemaVersion,
    studyId: validation.value.studyId,
    definitionHash: validation.value.definitionHash,
    cancelled: validation.value.cancelled,
    results: orderStudyResults(validation.value.results).map((result) => ({
      sampleIndex: result.sampleIndex,
      sampleId: result.sampleId,
      values: result.values,
      status: result.status,
      outcome: result.outcome,
      finalTime: result.finalTime,
      successValue: result.successValue,
      measurements: result.measurements,
      error: result.error,
      attempts: result.attempts
    }))
  });
  return `fnv1a32:${fnv1a32(canonical)}`;
}

export function studySampleHash(result: StudySampleResult): string {
  const validation = validateStudySampleResult(result);
  if (!validation.ok) throw new Error(validation.error);
  const value = validation.value;
  const canonical = JSON.stringify({
    sampleIndex: value.sampleIndex,
    sampleId: value.sampleId,
    values: Object.fromEntries(Object.entries(value.values).sort(([a], [b]) => a.localeCompare(b))),
    status: value.status,
    outcome: value.outcome,
    finalTime: value.finalTime,
    successValue: value.successValue,
    measurements: Object.fromEntries(
      Object.entries(value.measurements).sort(([a], [b]) => a.localeCompare(b))
    ),
    error: value.error,
    attempts: value.attempts
  });
  return `fnv1a32:${fnv1a32(canonical)}`;
}

export function validateStudyExecutionResult(
  value: unknown
): StudyExecutionValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Study execution result must be an object." };
  if (value.schemaVersion !== STUDY_RESULT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Study result schemaVersion must be ${STUDY_RESULT_SCHEMA_VERSION}.`
    };
  }
  if (!isIdentifier(value.id) || !isIdentifier(value.studyId)) {
    return { ok: false, error: "Study result identity fields are invalid." };
  }
  if (!isHash(value.definitionHash) || !isIsoDate(value.startedAt) ||
    (value.completedAt !== null && !isIsoDate(value.completedAt)) ||
    typeof value.cancelled !== "boolean") {
    return { ok: false, error: "Study result metadata is invalid." };
  }
  if (value.completedAt !== null && Date.parse(value.completedAt) < Date.parse(value.startedAt)) {
    return { ok: false, error: "Study result completedAt cannot precede startedAt." };
  }
  if (!Array.isArray(value.results) || value.results.length > 1_024) {
    return { ok: false, error: "Study result sample collection is invalid." };
  }

  const results: StudySampleResult[] = [];
  for (const result of value.results) {
    const parsed = validateStudySampleResult(result);
    if (!parsed.ok) return parsed;
    results.push(parsed.value);
  }
  if (new Set(results.map((result) => result.sampleId)).size !== results.length) {
    return { ok: false, error: "Study result sample ids must be unique." };
  }
  if (new Set(results.map((result) => result.sampleIndex)).size !== results.length) {
    return { ok: false, error: "Study result sample indexes must be unique." };
  }

  return {
    ok: true,
    value: {
      schemaVersion: STUDY_RESULT_SCHEMA_VERSION,
      id: value.id,
      studyId: value.studyId,
      definitionHash: value.definitionHash,
      startedAt: value.startedAt,
      completedAt: value.completedAt,
      cancelled: value.cancelled,
      results: orderStudyResults(results)
    }
  };
}

function validateStudySampleResult(
  value: unknown
): { ok: true; value: StudySampleResult } | { ok: false; error: string } {
  if (!isRecord(value) || !safeIntegerBetween(value.sampleIndex, 0, 1_023) ||
    !isIdentifier(value.sampleId) || !isFiniteNumberRecord(value.values, 2) ||
    !isStudySampleStatus(value.status) ||
    (value.outcome !== null && !isSweepOutcome(value.outcome)) ||
    (value.finalTime !== null && !finiteBetween(value.finalTime, 0, 1e12)) ||
    (value.successValue !== null && !isFiniteNumber(value.successValue)) ||
    !isNullableFiniteNumberRecord(value.measurements, MAX_STUDY_MEASUREMENT_COUNT) ||
    (value.error !== null && !isText(value.error, 2_000, false)) ||
    !safeIntegerBetween(value.attempts, 0, 1_000) ||
    (value.startedAt !== null && !isIsoDate(value.startedAt)) ||
    (value.completedAt !== null && !isIsoDate(value.completedAt))) {
    return { ok: false, error: "Study contains an invalid sample result." };
  }
  if (value.startedAt !== null && value.completedAt !== null &&
    Date.parse(value.completedAt) < Date.parse(value.startedAt)) {
    return { ok: false, error: "Study sample completedAt cannot precede startedAt." };
  }
  return {
    ok: true,
    value: {
      sampleIndex: value.sampleIndex,
      sampleId: value.sampleId,
      values: Object.freeze({ ...value.values }),
      status: value.status,
      outcome: value.outcome,
      finalTime: value.finalTime,
      successValue: value.successValue,
      measurements: Object.freeze({ ...value.measurements }),
      error: value.error,
      attempts: value.attempts,
      startedAt: value.startedAt,
      completedAt: value.completedAt
    }
  };
}

function sameValues(
  left: Readonly<Record<string, number>>,
  right: Readonly<Record<string, number>>
): boolean {
  const leftEntries = Object.entries(left).sort(([a], [b]) => a.localeCompare(b));
  const rightEntries = Object.entries(right).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(leftEntries) === JSON.stringify(rightEntries);
}

function isFiniteNumberRecord(
  value: unknown,
  maximumCount: number
): value is Record<string, number> {
  if (!isRecord(value) || Object.keys(value).length > maximumCount) return false;
  return Object.entries(value).every(([key, entry]) => isIdentifier(key) && isFiniteNumber(entry));
}

function isNullableFiniteNumberRecord(
  value: unknown,
  maximumCount: number
): value is Record<string, number | null> {
  if (!isRecord(value) || Object.keys(value).length > maximumCount) return false;
  return Object.entries(value).every(
    ([key, entry]) => isIdentifier(key) && (entry === null || isFiniteNumber(entry))
  );
}

function isStudySampleStatus(value: unknown): value is StudySampleStatus {
  return typeof value === "string" && SAMPLE_STATUSES.includes(value as StudySampleStatus);
}

function isSweepOutcome(value: unknown): value is SweepOutcome {
  return typeof value === "string" && OUTCOMES.includes(value as SweepOutcome);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 &&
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

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/.test(value);
}

function fnv1a32(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
