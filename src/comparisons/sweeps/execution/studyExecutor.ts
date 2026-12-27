import {
  cloneExperimentDocument,
  STUDY_PROMOTION_PROVENANCE_VERSION,
  type ExperimentDocument
} from "../../../experiments/model/experimentDocument";
import type { SweepRunnerOutput } from "../parameterSweep";
import {
  enumerateStudySamples,
  studyDefinitionHash,
  validateStudyDefinition,
  type StudyDefinition,
  type StudyDimension,
  type StudySample
} from "../model/studyDefinition";
import {
  STUDY_RESULT_SCHEMA_VERSION,
  createStudyResumePlan,
  orderStudyResults,
  studyExecutionHash,
  studySampleHash,
  validateStudyExecutionResult,
  type StudyExecutionResult,
  type StudySampleResult
} from "../model/studyResult";

export interface StudyTaskContext {
  definition: StudyDefinition;
  sample: StudySample;
  experiment: ExperimentDocument;
  attempt: number;
  generationId: string;
  sessionId: string;
  signal: AbortSignal;
}

export type StudyTaskRunner = (
  context: StudyTaskContext
) => Promise<SweepRunnerOutput> | SweepRunnerOutput;

export interface StudyExecutionProgress {
  generationId: string;
  sessionId: string;
  completed: number;
  total: number;
  latest: StudySampleResult;
}

export interface StudyPoolExecution {
  generationId: string;
  sessionId: string;
  execution: StudyExecutionResult;
  resultHash: string;
  peakConcurrency: number;
}

export interface StudyExecutorOptions {
  signal?: AbortSignal;
  prior?: StudyExecutionResult;
  generationId?: string;
  sessionId?: string;
  now?: () => string;
  onProgress?: (progress: StudyExecutionProgress) => void;
  onTaskReleased?: (sampleId: string) => void;
}

let executionSequence = 0;

export async function executeStudy(
  source: ExperimentDocument,
  definition: StudyDefinition,
  runner: StudyTaskRunner,
  options: StudyExecutorOptions = {}
): Promise<StudyPoolExecution> {
  const validation = validateStudyDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  const normalized = validation.value;
  if (normalized.experimentId !== source.id) {
    throw new Error("Study source experiment does not match definition.experimentId.");
  }
  const samples = enumerateStudySamples(normalized);
  const now = options.now ?? (() => new Date().toISOString());
  const generationId = options.generationId ?? `study-generation-${++executionSequence}`;
  const sessionId = options.sessionId ?? `study-session-${executionSequence}`;
  const definitionHash = studyDefinitionHash(normalized);
  const previous = prepareResume(normalized, samples, options.prior);
  const results = new Map(previous.map((result) => [result.sampleId, result]));
  const pending = samples.filter((sample) => !results.has(sample.sampleId));
  const startedAt = options.prior?.startedAt ?? now();
  let nextIndex = 0;
  let active = 0;
  let peakConcurrency = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      if (options.signal?.aborted) return;
      const index = nextIndex;
      nextIndex += 1;
      if (index >= pending.length) return;
      const sample = pending[index];
      active += 1;
      peakConcurrency = Math.max(peakConcurrency, active);
      let result: StudySampleResult;
      try {
        result = await executeSample(
          source,
          normalized,
          sample,
          runner,
          generationId,
          sessionId,
          now,
          options.signal
        );
      } finally {
        active -= 1;
        options.onTaskReleased?.(sample.sampleId);
      }
      results.set(result.sampleId, result);
      options.onProgress?.({
        generationId,
        sessionId,
        completed: results.size,
        total: samples.length,
        latest: cloneSampleResult(result)
      });
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(normalized.workerPoolSize, pending.length) }, () => worker())
  );
  const cancelled = options.signal?.aborted === true;
  const ordered = orderStudyResults([...results.values()]);
  const execution: StudyExecutionResult = {
    schemaVersion: STUDY_RESULT_SCHEMA_VERSION,
    id: options.prior?.id ?? `study-execution:${normalized.id}:${executionSequence}`,
    studyId: normalized.id,
    definitionHash,
    startedAt,
    completedAt: cancelled || ordered.length < samples.length ? null : now(),
    cancelled,
    results: ordered
  };
  const executionValidation = validateStudyExecutionResult(execution);
  if (!executionValidation.ok) throw new Error(executionValidation.error);
  return {
    generationId,
    sessionId,
    execution: executionValidation.value,
    resultHash: studyExecutionHash(executionValidation.value),
    peakConcurrency
  };
}

async function executeSample(
  source: ExperimentDocument,
  definition: StudyDefinition,
  sample: StudySample,
  runner: StudyTaskRunner,
  generationId: string,
  sessionId: string,
  now: () => string,
  parentSignal?: AbortSignal
): Promise<StudySampleResult> {
  const startedAt = now();
  let lastError: unknown = null;
  let timedOut = false;
  for (let attempt = 1; attempt <= definition.maxRetries + 1; attempt += 1) {
    if (parentSignal?.aborted) {
      return terminalSample(sample, "cancelled", attempt - 1, startedAt, now(), "Study cancelled.");
    }
    const controller = new AbortController();
    const abort = () => controller.abort(parentSignal?.reason);
    parentSignal?.addEventListener("abort", abort, { once: true });
    try {
      const experiment = createStudySampleExperiment(source, definition, sample);
      const output = await withTimeout(
        Promise.resolve(runner({
          definition,
          sample,
          experiment,
          attempt,
          generationId,
          sessionId,
          signal: controller.signal
        })),
        definition.timeoutMs,
        controller
      );
      return normalizeCompletedSample(sample, output, attempt, startedAt, now());
    } catch (error) {
      lastError = error;
      timedOut = isTimeoutError(error);
      if (parentSignal?.aborted) {
        return terminalSample(sample, "cancelled", attempt, startedAt, now(), "Study cancelled.");
      }
    } finally {
      parentSignal?.removeEventListener("abort", abort);
      controller.abort();
    }
  }
  return terminalSample(
    sample,
    timedOut ? "timed-out" : "failed",
    definition.maxRetries + 1,
    startedAt,
    now(),
    errorMessage(lastError)
  );
}

export function createStudySampleExperiment(
  source: ExperimentDocument,
  definition: StudyDefinition,
  sample: StudySample
): ExperimentDocument {
  const validation = validateStudyDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  const expected = enumerateStudySamples(validation.value)[sample.sampleIndex];
  if (!expected || expected.sampleId !== sample.sampleId ||
    JSON.stringify(expected.values) !== JSON.stringify(sample.values)) {
    throw new Error(`Study sample '${sample.sampleId}' does not match the definition grid.`);
  }
  const experiment = cloneExperimentDocument(source);
  experiment.initialUniverse = {
    ...experiment.initialUniverse,
    params: { ...experiment.initialUniverse.params },
    bodies: experiment.initialUniverse.bodies.map(cloneBody)
  };
  for (const dimension of validation.value.dimensions) {
    applyStudyDimension(experiment, dimension, sample.values[dimension.id]);
  }
  experiment.currentUniverse = {
    ...experiment.initialUniverse,
    params: { ...experiment.initialUniverse.params },
    bodies: experiment.initialUniverse.bodies.map(cloneBody)
  };
  experiment.simulation.runDuration = validation.value.runDuration;
  return experiment;
}

export function promoteStudyResultToExperiment(
  source: ExperimentDocument,
  definition: StudyDefinition,
  sample: StudySample,
  result: StudySampleResult,
  options: {
    id: string;
    title: string;
    execution: StudyExecutionResult;
    createdAt?: string;
  }
): ExperimentDocument {
  if (result.sampleId !== sample.sampleId || result.sampleIndex !== sample.sampleIndex ||
    result.status !== "completed") {
    throw new Error("Only the matching completed study result can be promoted.");
  }
  const executionValidation = validateStudyExecutionResult(options.execution);
  if (!executionValidation.ok) throw new Error(executionValidation.error);
  if (executionValidation.value.studyId !== definition.id ||
    executionValidation.value.definitionHash !== studyDefinitionHash(definition)) {
    throw new Error("Study promotion execution does not match the definition.");
  }
  const storedResult = executionValidation.value.results.find(
    (candidate) => candidate.sampleId === result.sampleId
  );
  if (!storedResult || studySampleHash(storedResult) !== studySampleHash(result)) {
    throw new Error("Study promotion result is not part of the supplied execution.");
  }
  const promoted = createStudySampleExperiment(source, definition, sample);
  const createdAt = options.createdAt ?? new Date().toISOString();
  const provenance = {
    version: STUDY_PROMOTION_PROVENANCE_VERSION,
    studyId: definition.id,
    definitionHash: studyDefinitionHash(definition),
    executionId: executionValidation.value.id,
    executionHash: studyExecutionHash(executionValidation.value),
    sampleId: sample.sampleId,
    sampleHash: studySampleHash(result)
  } as const;
  return {
    ...promoted,
    id: options.id,
    title: options.title,
    createdAt,
    updatedAt: createdAt,
    tags: [...new Set([...promoted.tags, "study-candidate", `study:${definition.id}`])],
    observation: `Promoted from ${sample.sampleId}; outcome ${result.outcome ?? "unavailable"}; execution ${provenance.executionHash}; sample ${provenance.sampleHash}.`,
    studyProvenance: provenance
  };
}

function prepareResume(
  definition: StudyDefinition,
  samples: readonly StudySample[],
  prior: StudyExecutionResult | undefined
): StudySampleResult[] {
  if (!prior) return [];
  const priorValidation = validateStudyExecutionResult(prior);
  if (!priorValidation.ok) throw new Error(priorValidation.error);
  const plan = createStudyResumePlan(definition, samples, priorValidation.value);
  if (!plan.compatible) throw new Error(plan.reason ?? "Stored study execution is incompatible.");
  const completedIds = new Set(plan.completedSampleIds);
  return priorValidation.value.results
    .filter((result) => completedIds.has(result.sampleId))
    .map(cloneSampleResult);
}

function normalizeCompletedSample(
  sample: StudySample,
  output: SweepRunnerOutput,
  attempts: number,
  startedAt: string,
  completedAt: string
): StudySampleResult {
  if (!isOutcome(output.outcome) || !Number.isFinite(output.finalTime) || output.finalTime < 0 ||
    (output.successValue !== null && !Number.isFinite(output.successValue)) ||
    (output.error !== null && typeof output.error !== "string")) {
    throw new Error("Study runner returned invalid result metadata.");
  }
  const measurements: Record<string, number | null> = {};
  for (const [key, value] of Object.entries(output.measurements)) {
    if (value === undefined) continue;
    if (!isIdentifier(key) || (value !== null && !Number.isFinite(value))) {
      throw new Error("Study runner returned invalid measurements.");
    }
    measurements[key] = value;
  }
  return {
    sampleIndex: sample.sampleIndex,
    sampleId: sample.sampleId,
    values: Object.freeze({ ...sample.values }),
    status: "completed",
    outcome: output.outcome,
    finalTime: output.finalTime,
    successValue: output.successValue,
    measurements: Object.freeze(measurements),
    error: output.error,
    attempts,
    startedAt,
    completedAt
  };
}

function terminalSample(
  sample: StudySample,
  status: "failed" | "cancelled" | "timed-out",
  attempts: number,
  startedAt: string,
  completedAt: string,
  error: string
): StudySampleResult {
  return {
    sampleIndex: sample.sampleIndex,
    sampleId: sample.sampleId,
    values: Object.freeze({ ...sample.values }),
    status,
    outcome: null,
    finalTime: null,
    successValue: null,
    measurements: Object.freeze({}),
    error: error.slice(0, 2_000),
    attempts,
    startedAt,
    completedAt
  };
}

function withTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  controller: AbortController
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      controller.abort("timeout");
      reject(new StudyTimeoutError(`Study sample exceeded ${timeoutMs} ms.`));
    }, timeoutMs);
    work.then(
      (value) => {
        globalThis.clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        globalThis.clearTimeout(timer);
        reject(error);
      }
    );
  });
}

class StudyTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StudyTimeoutError";
  }
}

function isTimeoutError(error: unknown): boolean {
  return error instanceof StudyTimeoutError;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "Study sample failed.");
}

function applyStudyDimension(
  experiment: ExperimentDocument,
  dimension: StudyDimension,
  value: number
): void {
  if (!Number.isFinite(value)) throw new Error(`Study dimension '${dimension.id}' is non-finite.`);
  const universe = experiment.initialUniverse;
  const target = dimension.targetBodyId === null
    ? null
    : universe.bodies.find((body) => body.id === dimension.targetBodyId);
  if (requiresTarget(dimension.parameter) && !target) {
    throw new Error(`Study target body '${dimension.targetBodyId}' is unavailable.`);
  }
  switch (dimension.parameter) {
    case "initial-speed": {
      const current = Math.atan2(target!.velocity.y, target!.velocity.x);
      const direction = Math.hypot(target!.velocity.x, target!.velocity.y) > 0
        ? current
        : radians(dimension.directionDegrees);
      target!.velocity = { x: Math.cos(direction) * value, y: Math.sin(direction) * value };
      return;
    }
    case "launch-angle": {
      const speed = Math.hypot(target!.velocity.x, target!.velocity.y);
      const direction = radians(value);
      target!.velocity = { x: Math.cos(direction) * speed, y: Math.sin(direction) * speed };
      return;
    }
    case "body-mass":
    case "central-mass":
      if (value <= 0) throw new Error("Study mass values must be positive.");
      target!.mass = value;
      return;
    case "gravity-strength":
      universe.params.G = value;
      return;
    case "gravity-exponent":
      if (value <= 0) throw new Error("Study gravity exponents must be positive.");
      universe.params.gravityExponent = value;
      return;
    case "timestep":
      if (value <= 0 || value > 1) throw new Error("Study timesteps must be in (0, 1].");
      universe.params.dt = value;
      experiment.simulation.timestep = value;
      return;
    case "restitution":
      if (value < 0 || value > 1) throw new Error("Study restitution must be in [0, 1].");
      universe.params.restitution = value;
      experiment.simulation.restitution = value;
      return;
    case "impulse-magnitude": {
      const direction = radians(dimension.directionDegrees);
      target!.velocity = {
        x: target!.velocity.x + Math.cos(direction) * value / target!.mass,
        y: target!.velocity.y + Math.sin(direction) * value / target!.mass
      };
      return;
    }
  }
}

function cloneBody<T extends ExperimentDocument["initialUniverse"]["bodies"][number]>(body: T): T {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  };
}

function cloneSampleResult(result: StudySampleResult): StudySampleResult {
  return {
    ...result,
    values: Object.freeze({ ...result.values }),
    measurements: Object.freeze({ ...result.measurements })
  };
}

function requiresTarget(parameter: StudyDimension["parameter"]): boolean {
  return parameter === "initial-speed" || parameter === "launch-angle" ||
    parameter === "body-mass" || parameter === "central-mass" ||
    parameter === "impulse-magnitude";
}

function isOutcome(value: unknown): value is NonNullable<StudySampleResult["outcome"]> {
  return typeof value === "string" && [
    "stable", "collision", "escape", "capture", "unstable", "numerical-failure"
  ].includes(value);
}

function isIdentifier(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value);
}

function radians(degrees: number): number {
  return degrees * Math.PI / 180;
}
