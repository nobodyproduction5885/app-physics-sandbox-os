import { canonicalJson, byteLength, parseBoundedJson } from "../labpacks/canonicalize";
import {
  cloneLabBookDocument,
  hashLabBookDocument,
  validateLabBookDocument,
  type LabBookCompletionCondition,
  type LabBookDocument,
  type LabBookReference,
  type LabBookValidationResult,
} from "./labBook";

export const LEARNER_PROGRESS_SCHEMA_VERSION = 1 as const;
export const MAX_LEARNER_PROGRESS_BYTES = 1024 * 1024;

export interface LearnerEvidenceReference {
  readonly referenceId: string;
  readonly observedHash: string;
}

export interface LearnerStepState {
  readonly stepId: string;
  readonly status: "locked" | "available" | "acknowledged" | "completed";
  readonly acknowledgedAt: string | null;
  readonly completedAt: string | null;
  readonly evidence: readonly LearnerEvidenceReference[];
  readonly explanation: string | null;
}

export interface LearnerProgressDocument {
  readonly schemaVersion: typeof LEARNER_PROGRESS_SCHEMA_VERSION;
  readonly id: string;
  readonly bookId: string;
  readonly bookHash: string;
  readonly learnerSessionId: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly stepStates: readonly LearnerStepState[];
}

export interface LabBookObservedMetric {
  readonly value: number;
  readonly reliability: "exact-discrete-state" | "numerical-estimate" | "outside-reliable-conditions" | "unavailable";
  readonly sourceHash: string;
}

export interface LabBookEvidenceResolver {
  artifact(reference: LabBookReference): { readonly hash: string } | null;
  metric(
    reference: LabBookReference,
    metric: string,
    dimension: string,
    unitId: string,
  ): LabBookObservedMetric | null;
  eventCount(reference: LabBookReference, eventType: string): { readonly count: number; readonly sourceHash: string } | null;
}

export interface LabBookCompletionEvaluation {
  readonly status: "satisfied" | "not-satisfied" | "unavailable" | "acknowledgement-only";
  readonly explanation: string;
  readonly evidence: readonly LearnerEvidenceReference[];
}

export function createLearnerProgress(
  book: LabBookDocument,
  input: { readonly id: string; readonly learnerSessionId: string; readonly timestamp: string },
): LearnerProgressDocument {
  const source = cloneLabBookDocument(book);
  const candidate: LearnerProgressDocument = {
    schemaVersion: LEARNER_PROGRESS_SCHEMA_VERSION,
    id: input.id,
    bookId: source.id,
    bookHash: hashLabBookDocument(source),
    learnerSessionId: input.learnerSessionId,
    revision: 0,
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
    stepStates: source.steps.map((step, index) => ({
      stepId: step.id,
      status: index === 0 ? "available" : "locked",
      acknowledgedAt: null,
      completedAt: null,
      evidence: [],
      explanation: null,
    })),
  };
  const validation = validateLearnerProgress(candidate, source);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function validateLearnerProgress(
  value: unknown,
  book: LabBookDocument,
): LabBookValidationResult<LearnerProgressDocument> {
  const source = validateLabBookDocument(book);
  if (!source.ok) return source;
  if (!isRecord(value) || !exactKeys(value, [
    "schemaVersion", "id", "bookId", "bookHash", "learnerSessionId", "revision", "createdAt", "updatedAt", "stepStates",
  ]) || value.schemaVersion !== LEARNER_PROGRESS_SCHEMA_VERSION || !identifier(value.id) ||
      value.bookId !== source.value.id || value.bookHash !== hashLabBookDocument(source.value) ||
      !identifier(value.learnerSessionId) || !safeInteger(value.revision, 0, Number.MAX_SAFE_INTEGER) ||
      !isoDate(value.createdAt) || !isoDate(value.updatedAt) || Date.parse(value.updatedAt) < Date.parse(value.createdAt) ||
      !Array.isArray(value.stepStates) || value.stepStates.length !== source.value.steps.length) {
    return failure("Learner progress identity, book hash, revision, timestamps, or step count are invalid.");
  }
  const states: LearnerStepState[] = [];
  for (let index = 0; index < value.stepStates.length; index += 1) {
    const parsed = validateStepState(value.stepStates[index], source.value.steps[index].id);
    if (!parsed.ok) return parsed;
    states.push(parsed.value);
  }
  const firstIncomplete = states.findIndex((state) => state.status === "available" || state.status === "locked");
  if (firstIncomplete >= 0) {
    if (states[firstIncomplete].status !== "available" ||
        states.slice(0, firstIncomplete).some((state) => state.status === "available" || state.status === "locked") ||
        states.slice(firstIncomplete + 1).some((state) => state.status !== "locked")) {
      return failure("Learner progress requires completed/acknowledged steps, one available step, then locked steps.");
    }
  }
  const document: LearnerProgressDocument = {
    schemaVersion: LEARNER_PROGRESS_SCHEMA_VERSION,
    id: value.id,
    bookId: value.bookId,
    bookHash: value.bookHash,
    learnerSessionId: value.learnerSessionId,
    revision: value.revision,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    stepStates: states,
  };
  if (byteLength(canonicalJson(document)) > MAX_LEARNER_PROGRESS_BYTES) return failure("Learner progress exceeds its size bound.");
  return { ok: true, value: document };
}

export function evaluateLabBookStep(
  book: LabBookDocument,
  stepId: string,
  resolver: LabBookEvidenceResolver,
): LabBookCompletionEvaluation {
  const source = cloneLabBookDocument(book);
  const step = source.steps.find((candidate) => candidate.id === stepId);
  if (!step) throw new Error(`Unknown lab-book step '${stepId}'.`);
  if (step.completion === null) {
    if (step.kind === "execution") {
      return {
        status: "unavailable",
        explanation: "This execution step cannot complete until an exact compatible retained execution artifact is authored.",
        evidence: [],
      };
    }
    return {
      status: "acknowledgement-only",
      explanation: "This explanatory step records learner acknowledgement and makes no scientific completion claim.",
      evidence: [],
    };
  }
  const reference = source.references.find((candidate) => candidate.id === step.completion!.referenceId)!;
  return evaluateCondition(step.completion, reference, resolver);
}

export function applyLabBookStepEvaluation(
  book: LabBookDocument,
  progress: LearnerProgressDocument,
  stepId: string,
  evaluation: LabBookCompletionEvaluation,
  expectedRevision: number,
  timestamp: string,
): LearnerProgressDocument {
  const current = validateLearnerProgress(progress, book);
  if (!current.ok) throw new Error(current.error);
  if (current.value.revision !== expectedRevision) {
    throw new Error(`Learner-progress revision conflict: expected ${expectedRevision}, current ${current.value.revision}.`);
  }
  const index = current.value.stepStates.findIndex((state) => state.stepId === stepId);
  if (index < 0 || current.value.stepStates[index].status !== "available") {
    throw new Error("Only the currently available lab-book step can be updated.");
  }
  if (evaluation.status === "not-satisfied" || evaluation.status === "unavailable") {
    const candidate = replaceState(current.value, index, {
      ...current.value.stepStates[index],
      evidence: evaluation.evidence,
      explanation: evaluation.explanation,
    }, timestamp);
    const validation = validateLearnerProgress(candidate, book);
    if (!validation.ok) throw new Error(validation.error);
    return validation.value;
  }
  const acknowledged = evaluation.status === "acknowledgement-only";
  const states = current.value.stepStates.map((state, stateIndex): LearnerStepState => {
    if (stateIndex === index) {
      return {
        ...state,
        status: acknowledged ? "acknowledged" : "completed",
        acknowledgedAt: acknowledged ? timestamp : state.acknowledgedAt,
        completedAt: acknowledged ? null : timestamp,
        evidence: [...evaluation.evidence],
        explanation: evaluation.explanation,
      };
    }
    if (stateIndex === index + 1) return { ...state, status: "available" };
    return { ...state };
  });
  const candidate = { ...current.value, revision: current.value.revision + 1, updatedAt: timestamp, stepStates: states };
  const validation = validateLearnerProgress(candidate, book);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function serializeLearnerProgress(document: LearnerProgressDocument, book: LabBookDocument): string {
  const validation = validateLearnerProgress(document, book);
  if (!validation.ok) throw new Error(validation.error);
  return canonicalJson(validation.value);
}

export function parseLearnerProgressText(text: string, book: LabBookDocument): LabBookValidationResult<LearnerProgressDocument> {
  if (byteLength(text) > MAX_LEARNER_PROGRESS_BYTES) return failure("Learner progress exceeds its pre-parse size bound.");
  const parsed = parseBoundedJson(text);
  return parsed.ok ? validateLearnerProgress(parsed.value, book) : parsed;
}

function evaluateCondition(
  condition: LabBookCompletionCondition,
  reference: LabBookReference,
  resolver: LabBookEvidenceResolver,
): LabBookCompletionEvaluation {
  if (condition.kind === "artifact-exists") {
    const artifact = resolver.artifact(reference);
    const satisfied = artifact?.hash === condition.expectedHash && artifact.hash === reference.hash;
    return {
      status: satisfied ? "satisfied" : artifact ? "not-satisfied" : "unavailable",
      explanation: satisfied
        ? "The exact hash-bound artifact is available."
        : artifact ? "The artifact exists, but its integrity hash does not match the authored requirement." : "The required artifact is unavailable.",
      evidence: artifact ? [{ referenceId: reference.id, observedHash: artifact.hash }] : [],
    };
  }
  if (condition.kind === "event-count") {
    const observed = resolver.eventCount(reference, condition.eventType);
    if (!observed) return { status: "unavailable", explanation: "Required event evidence is unavailable.", evidence: [] };
    return {
      status: observed.count >= condition.minimum ? "satisfied" : "not-satisfied",
      explanation: observed.count >= condition.minimum
        ? `Observed ${observed.count} matching events; required at least ${condition.minimum}.`
        : `Observed ${observed.count} matching events; required at least ${condition.minimum}.`,
      evidence: [{ referenceId: reference.id, observedHash: observed.sourceHash }],
    };
  }
  const observed = resolver.metric(reference, condition.metric, condition.dimension, condition.unitId);
  if (!observed || observed.reliability === "unavailable" || observed.reliability === "outside-reliable-conditions") {
    return {
      status: "unavailable",
      explanation: "The required metric is unavailable or outside reliable conditions with matching unit semantics.",
      evidence: observed ? [{ referenceId: reference.id, observedHash: observed.sourceHash }] : [],
    };
  }
  const satisfied = condition.operator === "less-than-or-equal"
    ? observed.value <= condition.threshold.value
    : observed.value >= condition.threshold.value;
  return {
    status: satisfied ? "satisfied" : "not-satisfied",
    explanation: `Observed ${observed.value} ${condition.unitId}; threshold is ${condition.operator} ${condition.threshold.value} ${condition.unitId}.`,
    evidence: [{ referenceId: reference.id, observedHash: observed.sourceHash }],
  };
}

function replaceState(
  document: LearnerProgressDocument,
  index: number,
  state: LearnerStepState,
  timestamp: string,
): LearnerProgressDocument {
  return {
    ...document,
    revision: document.revision + 1,
    updatedAt: timestamp,
    stepStates: document.stepStates.map((entry, stateIndex) => stateIndex === index ? state : { ...entry }),
  };
}

function validateStepState(value: unknown, expectedStepId: string): LabBookValidationResult<LearnerStepState> {
  if (!isRecord(value) || !exactKeys(value, [
    "stepId", "status", "acknowledgedAt", "completedAt", "evidence", "explanation",
  ]) || value.stepId !== expectedStepId || !["locked", "available", "acknowledged", "completed"].includes(String(value.status)) ||
      (value.acknowledgedAt !== null && !isoDate(value.acknowledgedAt)) ||
      (value.completedAt !== null && !isoDate(value.completedAt)) ||
      !Array.isArray(value.evidence) || value.evidence.length > 64 || !value.evidence.every(evidenceReference) ||
      (value.explanation !== null && (typeof value.explanation !== "string" || value.explanation.length > 4_000))) {
    return failure(`Learner step state '${expectedStepId}' is invalid.`);
  }
  if ((value.status === "completed") !== (value.completedAt !== null) ||
      (value.status === "acknowledged") !== (value.acknowledgedAt !== null)) {
    return failure(`Learner step state '${expectedStepId}' timestamp contradicts its status.`);
  }
  return { ok: true, value: JSON.parse(JSON.stringify(value)) as LearnerStepState };
}

function evidenceReference(value: unknown): value is LearnerEvidenceReference {
  return isRecord(value) && exactKeys(value, ["referenceId", "observedHash"]) &&
    identifier(value.referenceId) && hash(value.observedHash);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/.test(value);
}

function hash(value: unknown): value is string {
  return identifier(value);
}

function safeInteger(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum;
}

function isoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function failure<T>(error: string): LabBookValidationResult<T> {
  return { ok: false, error };
}
