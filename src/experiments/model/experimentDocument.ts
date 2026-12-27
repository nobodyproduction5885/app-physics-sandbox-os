import type { Body, UniverseParams } from "../../physics/types";
import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  cloneUnitContext,
  type UnitContext
} from "../../units";

/**
 * The portable experiment format is deliberately separate from the live UI
 * store.  A document can therefore be saved, compared, or replayed without a
 * React or browser-storage dependency.
 */
export const EXPERIMENT_DOCUMENT_SCHEMA_VERSION = 4 as const;
export const EXPERIMENT_DOCUMENT_MODEL_VERSION = "orbital-laboratory-1.0" as const;
export const STUDY_PROMOTION_PROVENANCE_VERSION = 1 as const;

export const MAX_EXPERIMENT_BODY_COUNT = 5_000;
export const MAX_EXPERIMENT_MEASUREMENT_COUNT = 10_000;
export const MAX_EXPERIMENT_EVENT_COUNT = 5_000;
export const MAX_EXPERIMENT_COMMAND_COUNT = 10_000;
export const MAX_EXPERIMENT_CHECKPOINT_COUNT = 100;

export type AccuracyMode =
  | "interactive"
  | "precision"
  | "large-system"
  | "analysis";

export type IntegratorId = "velocity-verlet" | "rk4" | "legacy-euler";

export type CollisionPolicy =
  | "pass-through"
  | "merge"
  | "elastic"
  | "inelastic"
  | "absorb";

export interface ExperimentBody extends Body {
  /** A fixed body contributes gravity but is not moved by an integrator. */
  fixed?: boolean;
  /** An absorber consumes colliding bodies when the absorb policy is active. */
  absorber?: boolean;
  /** Optional density used by interfaces which derive a display radius. */
  density?: number;
}

export interface ExperimentUniverseSnapshot {
  simulationType: "nbody";
  params: UniverseParams;
  bodies: ExperimentBody[];
  simulationTime: number;
  stepCount: number;
}

export interface ExperimentSimulationSettings {
  integrator: IntegratorId;
  timestep: number;
  accuracyMode: AccuracyMode;
  seed: number | null;
  collisionPolicy: CollisionPolicy;
  restitution: number;
  runDuration: number;
}

export interface ExperimentCameraState {
  zoom: number;
  panX: number;
  panY: number;
  followTargetId: string | null;
  followMode: "none" | "body" | "barycenter";
}

export interface StudyPromotionProvenance {
  version: typeof STUDY_PROMOTION_PROVENANCE_VERSION;
  studyId: string;
  definitionHash: string;
  executionId: string;
  executionHash: string;
  sampleId: string;
  sampleHash: string;
}

export type ExperimentEventType =
  | "collision"
  | "merge"
  | "closest-approach"
  | "periapsis"
  | "apoapsis"
  | "escape"
  | "capture"
  | "body-created"
  | "body-deleted"
  | "impulse"
  | "finite-burn-start"
  | "finite-burn-complete"
  | "finite-burn-exhausted"
  | "finite-burn-cancelled"
  | "finite-burn-terminated"
  | "challenge-success"
  | "challenge-failure"
  | "simulation-instability"
  | "numerical-tolerance-violation";

export interface ExperimentEvent {
  id: string;
  type: ExperimentEventType;
  simulationTime: number;
  bodyIds: string[];
  measurements: Record<string, number>;
  explanation: string;
  detectorVersion: string;
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };

export interface ExperimentCommand {
  id: string;
  type:
    | "body-edit"
    | "body-create"
    | "body-delete"
    | "impulse"
    | "thrust-start"
    | "thrust-stop"
    | "settings-change";
  simulationTime: number;
  payload: { [key: string]: JsonValue };
}

export interface ExperimentMeasurement {
  id: string;
  definitionId: string;
  time: number;
  value: number | null;
  unit: string;
  status: "available" | "unavailable" | "outside-reliable-conditions";
}

export interface ExperimentCheckpoint {
  id: string;
  name: string;
  createdAt: string;
  commandIndex: number;
  eventId: string | null;
  snapshot: ExperimentUniverseSnapshot;
}

export interface ExperimentDocument {
  schemaVersion: typeof EXPERIMENT_DOCUMENT_SCHEMA_VERSION;
  unitContext: UnitContext;
  id: string;
  title: string;
  description: string;
  hypothesis: string;
  controlledVariable: string;
  independentVariable: string;
  predictedResult: string;
  observation: string;
  conclusion: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
  modelVersion: string;
  simulation: ExperimentSimulationSettings;
  initialUniverse: ExperimentUniverseSnapshot;
  currentUniverse: ExperimentUniverseSnapshot;
  measurements: ExperimentMeasurement[];
  events: ExperimentEvent[];
  checkpoints: ExperimentCheckpoint[];
  commands: ExperimentCommand[];
  camera: ExperimentCameraState | null;
  studyProvenance: StudyPromotionProvenance | null;
  challengeId: string | null;
  archived: boolean;
}

export interface CreateExperimentDocumentInput {
  id?: string;
  title?: string;
  description?: string;
  hypothesis?: string;
  controlledVariable?: string;
  independentVariable?: string;
  predictedResult?: string;
  observation?: string;
  conclusion?: string;
  tags?: readonly string[];
  modelVersion?: string;
  simulation?: Partial<ExperimentSimulationSettings>;
  initialUniverse: ExperimentUniverseSnapshot;
  currentUniverse?: ExperimentUniverseSnapshot;
  measurements?: readonly ExperimentMeasurement[];
  events?: readonly ExperimentEvent[];
  checkpoints?: readonly ExperimentCheckpoint[];
  commands?: readonly ExperimentCommand[];
  camera?: ExperimentCameraState | null;
  studyProvenance?: StudyPromotionProvenance | null;
  challengeId?: string | null;
  archived?: boolean;
  unitContext?: UnitContext;
}

export interface CreateExperimentDocumentOptions {
  now?: string;
  idFactory?: () => string;
}

const DEFAULT_SIMULATION: ExperimentSimulationSettings = {
  integrator: "velocity-verlet",
  timestep: 0.016,
  accuracyMode: "interactive",
  seed: null,
  collisionPolicy: "pass-through",
  restitution: 1,
  runDuration: 0
};

let generatedDocumentSequence = 0;

export function createExperimentDocument(
  input: CreateExperimentDocumentInput,
  options: CreateExperimentDocumentOptions = {}
): ExperimentDocument {
  const now = options.now ?? new Date().toISOString();
  const id = input.id ?? options.idFactory?.() ?? createDocumentId(now);
  const initialUniverse = cloneExperimentUniverse(input.initialUniverse);
  const currentUniverse = cloneExperimentUniverse(
    input.currentUniverse ?? input.initialUniverse
  );

  return {
    schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(input.unitContext ?? LEGACY_NORMALIZED_UNIT_CONTEXT),
    id,
    title: input.title ?? "Untitled experiment",
    description: input.description ?? "",
    hypothesis: input.hypothesis ?? "",
    controlledVariable: input.controlledVariable ?? "",
    independentVariable: input.independentVariable ?? "",
    predictedResult: input.predictedResult ?? "",
    observation: input.observation ?? "",
    conclusion: input.conclusion ?? "",
    tags: [...(input.tags ?? [])],
    createdAt: now,
    updatedAt: now,
    modelVersion: input.modelVersion ?? EXPERIMENT_DOCUMENT_MODEL_VERSION,
    simulation: {
      ...DEFAULT_SIMULATION,
      ...input.simulation,
      timestep: input.simulation?.timestep ?? initialUniverse.params.dt
    },
    initialUniverse,
    currentUniverse,
    measurements: input.measurements?.map(cloneMeasurement) ?? [],
    events: input.events?.map(cloneEvent) ?? [],
    checkpoints: input.checkpoints?.map(cloneCheckpoint) ?? [],
    commands: input.commands?.map(cloneCommand) ?? [],
    camera: input.camera ? { ...input.camera } : null,
    studyProvenance: input.studyProvenance ? { ...input.studyProvenance } : null,
    challengeId: input.challengeId ?? null,
    archived: input.archived ?? false
  };
}

export function cloneExperimentDocument(document: ExperimentDocument): ExperimentDocument {
  return {
    ...document,
    unitContext: cloneUnitContext(document.unitContext),
    tags: [...document.tags],
    simulation: { ...document.simulation },
    initialUniverse: cloneExperimentUniverse(document.initialUniverse),
    currentUniverse: cloneExperimentUniverse(document.currentUniverse),
    measurements: document.measurements.map(cloneMeasurement),
    events: document.events.map(cloneEvent),
    checkpoints: document.checkpoints.map(cloneCheckpoint),
    commands: document.commands.map(cloneCommand),
    camera: document.camera ? { ...document.camera } : null,
    studyProvenance: document.studyProvenance ? { ...document.studyProvenance } : null
  };
}

export function cloneExperimentUniverse(
  universe: ExperimentUniverseSnapshot
): ExperimentUniverseSnapshot {
  return {
    simulationType: "nbody",
    params: { ...universe.params },
    bodies: universe.bodies.map(cloneExperimentBody),
    simulationTime: universe.simulationTime,
    stepCount: universe.stepCount
  };
}

export function cloneExperimentBody(body: ExperimentBody): ExperimentBody {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  };
}

export function updateExperimentDocument(
  document: ExperimentDocument,
  patch: Partial<Omit<ExperimentDocument, "schemaVersion" | "id" | "createdAt">>,
  updatedAt = new Date().toISOString()
): ExperimentDocument {
  const merged: ExperimentDocument = {
    ...cloneExperimentDocument(document),
    ...patch,
    schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
    id: document.id,
    createdAt: document.createdAt,
    updatedAt
  };

  return cloneExperimentDocument(merged);
}

export function createCheckpoint(
  snapshot: ExperimentUniverseSnapshot,
  input: Omit<ExperimentCheckpoint, "snapshot">
): ExperimentCheckpoint {
  return {
    ...input,
    snapshot: cloneExperimentUniverse(snapshot)
  };
}

function cloneMeasurement(measurement: ExperimentMeasurement): ExperimentMeasurement {
  return { ...measurement };
}

function cloneEvent(event: ExperimentEvent): ExperimentEvent {
  return {
    ...event,
    bodyIds: [...event.bodyIds],
    measurements: { ...event.measurements }
  };
}

function cloneCheckpoint(checkpoint: ExperimentCheckpoint): ExperimentCheckpoint {
  return {
    ...checkpoint,
    snapshot: cloneExperimentUniverse(checkpoint.snapshot)
  };
}

function cloneCommand(command: ExperimentCommand): ExperimentCommand {
  return {
    ...command,
    payload: cloneJsonObject(command.payload)
  };
}

function cloneJsonObject(value: { [key: string]: JsonValue }): { [key: string]: JsonValue } {
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, cloneJsonValue(entry)])
  );
}

function cloneJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(cloneJsonValue);
  if (typeof value === "object" && value !== null) return cloneJsonObject(value);
  return value;
}

function createDocumentId(now: string): string {
  generatedDocumentSequence += 1;
  const timestamp = Number.isFinite(Date.parse(now))
    ? Date.parse(now).toString(36)
    : "undated";
  return `experiment-${timestamp}-${generatedDocumentSequence}`;
}
