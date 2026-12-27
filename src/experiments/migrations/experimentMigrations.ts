import { EXPERIMENT_DOCUMENT_SCHEMA_VERSION } from "../model/experimentDocument";
import { LEGACY_NORMALIZED_UNIT_CONTEXT, cloneUnitContext } from "../../units";

export interface ExperimentMigrationSuccess {
  ok: true;
  value: unknown;
  migratedFrom: number | null;
}

export interface ExperimentMigrationFailure {
  ok: false;
  error: string;
}

export type ExperimentMigrationResult =
  | ExperimentMigrationSuccess
  | ExperimentMigrationFailure;

/**
 * Converts known historic payloads to the current raw shape. Validation is
 * intentionally left to the serializer, so a migration can never smuggle an
 * invalid value into a live experiment.
 */
export function migrateExperimentDocument(value: unknown): ExperimentMigrationResult {
  if (!isRecord(value)) {
    return { ok: false, error: "Experiment data must be a JSON object." };
  }

  if (value.schemaVersion === EXPERIMENT_DOCUMENT_SCHEMA_VERSION) {
    return { ok: true, value, migratedFrom: null };
  }

  if (value.schemaVersion === 1) {
    return {
      ok: true,
      value: migrateLegacyExperimentFileV1(value),
      migratedFrom: 1
    };
  }

  if (value.schemaVersion === 2) {
    return {
      ok: true,
      value: {
        ...value,
        schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
        studyProvenance: null,
        unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT)
      },
      migratedFrom: 2
    };
  }

  if (value.schemaVersion === 3) {
    return {
      ok: true,
      value: {
        ...value,
        schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
        unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT)
      },
      migratedFrom: 3
    };
  }

  const version = typeof value.schemaVersion === "number"
    ? String(value.schemaVersion)
    : "missing";
  return {
    ok: false,
    error: `Unsupported experiment schema version (${version}).`
  };
}

function migrateLegacyExperimentFileV1(value: Record<string, unknown>): unknown {
  const createdAt = value.createdAt;
  const params = value.params;
  const bodies = value.bodies;
  const simulationTime = value.simulationTime;
  const stepCount = value.stepCount;
  const viewport = isRecord(value.viewport) ? value.viewport : {};

  return {
    schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT),
    id: `legacy-${stableLegacyId(createdAt)}`,
    title: "Imported orbital experiment",
    description: "Imported from Orbital Laboratory experiment schema v1.",
    hypothesis: "",
    controlledVariable: "",
    independentVariable: "",
    predictedResult: "",
    observation: "",
    conclusion: "",
    tags: ["imported", "legacy-v1"],
    createdAt,
    updatedAt: createdAt,
    modelVersion: value.modelVersion,
    simulation: {
      integrator: "legacy-euler",
      timestep: isRecord(params) ? params.dt : undefined,
      accuracyMode: "interactive",
      seed: null,
      collisionPolicy: "pass-through",
      restitution: 1,
      runDuration: simulationTime
    },
    initialUniverse: {
      simulationType: "nbody",
      params,
      bodies,
      simulationTime: 0,
      stepCount: 0
    },
    currentUniverse: {
      simulationType: "nbody",
      params,
      bodies,
      simulationTime,
      stepCount
    },
    measurements: [],
    events: [],
    checkpoints: [],
    commands: [],
    camera: {
      zoom: viewport.zoom,
      panX: viewport.panX,
      panY: viewport.panY,
      followTargetId: null,
      followMode: "none"
    },
    studyProvenance: null,
    challengeId: null,
    archived: false
  };
}

function stableLegacyId(value: unknown): string {
  const text = typeof value === "string" ? value : "unknown";
  let hash = 2_166_136_261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(36);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
