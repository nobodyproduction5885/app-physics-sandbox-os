import type { UniverseParams } from "../../physics/types";
import { migrateExperimentDocument } from "../migrations/experimentMigrations";
import {
  EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
  MAX_EXPERIMENT_BODY_COUNT,
  MAX_EXPERIMENT_CHECKPOINT_COUNT,
  MAX_EXPERIMENT_COMMAND_COUNT,
  MAX_EXPERIMENT_EVENT_COUNT,
  MAX_EXPERIMENT_MEASUREMENT_COUNT,
  STUDY_PROMOTION_PROVENANCE_VERSION,
  cloneExperimentDocument,
  type AccuracyMode,
  type CollisionPolicy,
  type ExperimentBody,
  type ExperimentCameraState,
  type ExperimentCheckpoint,
  type ExperimentCommand,
  type ExperimentDocument,
  type ExperimentEvent,
  type ExperimentEventType,
  type ExperimentMeasurement,
  type ExperimentSimulationSettings,
  type ExperimentUniverseSnapshot,
  type IntegratorId,
  type JsonValue,
  type StudyPromotionProvenance
} from "../model/experimentDocument";
import { validateUnitContext } from "../../units";

export const DEFAULT_MAX_EXPERIMENT_IMPORT_BYTES = 2_000_000;
export const MAX_EXPERIMENT_TEXT_LENGTH = 20_000;
export const MAX_JSON_DEPTH = 12;

export interface ExperimentImportOptions {
  maxBytes?: number;
}

export type ExperimentDocumentParseResult =
  | { ok: true; value: ExperimentDocument; migratedFrom: number | null }
  | { ok: false; error: string };

export class ExperimentValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExperimentValidationError";
  }
}

const ACCURACY_MODES = [
  "interactive",
  "precision",
  "large-system",
  "analysis"
] as const satisfies readonly AccuracyMode[];

const INTEGRATORS = ["velocity-verlet", "rk4", "legacy-euler"] as const satisfies readonly IntegratorId[];

const COLLISION_POLICIES = [
  "pass-through",
  "merge",
  "elastic",
  "inelastic",
  "absorb"
] as const satisfies readonly CollisionPolicy[];

const EVENT_TYPES = [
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
  "finite-burn-start",
  "finite-burn-complete",
  "finite-burn-exhausted",
  "finite-burn-cancelled",
  "finite-burn-terminated",
  "challenge-success",
  "challenge-failure",
  "simulation-instability",
  "numerical-tolerance-violation"
] as const satisfies readonly ExperimentEventType[];

const COMMAND_TYPES = [
  "body-edit",
  "body-create",
  "body-delete",
  "impulse",
  "thrust-start",
  "thrust-stop",
  "settings-change"
] as const satisfies readonly ExperimentCommand["type"][];

const MEASUREMENT_STATUSES = [
  "available",
  "unavailable",
  "outside-reliable-conditions"
] as const satisfies readonly ExperimentMeasurement["status"][];

/** Parses text atomically: callers receive either a complete new document or no document. */
export function parseExperimentDocumentText(
  text: string,
  options: ExperimentImportOptions = {}
): ExperimentDocumentParseResult {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_EXPERIMENT_IMPORT_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    return { ok: false, error: "Import byte limit must be a positive safe integer." };
  }
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    return {
      ok: false,
      error: `Experiment file exceeds the ${maxBytes.toLocaleString()} byte import limit.`
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "The selected file is not valid JSON." };
  }
  return parseExperimentDocument(parsed);
}

export function parseExperimentDocument(value: unknown): ExperimentDocumentParseResult {
  const migration = migrateExperimentDocument(value);
  if (!migration.ok) return migration;

  try {
    return {
      ok: true,
      value: parseCurrentDocument(migration.value),
      migratedFrom: migration.migratedFrom
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof ExperimentValidationError
        ? error.message
        : "Experiment data could not be validated."
    };
  }
}

export function validateExperimentDocument(value: unknown): ExperimentDocumentParseResult {
  return parseExperimentDocument(value);
}

export function serializeExperimentDocument(document: ExperimentDocument): string {
  const validation = parseExperimentDocument(document);
  if (!validation.ok) throw new ExperimentValidationError(validation.error);
  return JSON.stringify(validation.value, null, 2);
}

export function experimentMeasurementsToCsv(
  measurements: readonly ExperimentMeasurement[]
): string {
  return serializeCsv(
    [
      { header: "id", value: (measurement) => measurement.id },
      { header: "definitionId", value: (measurement) => measurement.definitionId },
      { header: "time", value: (measurement) => measurement.time },
      { header: "value", value: (measurement) => measurement.value },
      { header: "unit", value: (measurement) => measurement.unit },
      { header: "status", value: (measurement) => measurement.status }
    ],
    measurements
  );
}

export interface CsvColumn<Row> {
  header: string;
  value: (row: Row) => string | number | boolean | null | undefined;
}

/**
 * CSV cells that spreadsheet programs may treat as a formula are prefixed
 * with an apostrophe before normal CSV escaping.
 */
export function serializeCsv<Row>(
  columns: readonly CsvColumn<Row>[],
  rows: readonly Row[]
): string {
  if (columns.length === 0) throw new ExperimentValidationError("CSV requires at least one column.");
  const header = columns.map((column) => escapeCsvCell(column.header)).join(",");
  const lines = rows.map((row) =>
    columns.map((column) => escapeCsvCell(column.value(row))).join(",")
  );
  return [header, ...lines].join("\r\n");
}

export function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const sanitized = removeNullCharacters(raw);
  const formulaSafe = /^[\t\r\n ]*[=+\-@]/.test(sanitized)
    ? `'${sanitized}`
    : sanitized;
  return /[",\r\n]/.test(formulaSafe)
    ? `"${formulaSafe.replace(/"/g, '""')}"`
    : formulaSafe;
}

export function safeExperimentFileName(
  title: string,
  extension: "json" | "csv" | "txt" = "json"
): string {
  const normalized = title
    .normalize("NFKD")
    .replace(/[<>:"/\\|?*]/g, " ");
  const safeCharacters = removeControlCharacters(normalized)
    .replace(/\.+/g, " ")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  const base = safeCharacters.length > 0 ? safeCharacters : "orbital-experiment";
  return `${base}.${extension}`;
}

function parseCurrentDocument(value: unknown): ExperimentDocument {
  const record = expectRecord(value, "Experiment data");
  expectOnlyKeys(record, [
    "schemaVersion",
    "unitContext",
    "id",
    "title",
    "description",
    "hypothesis",
    "controlledVariable",
    "independentVariable",
    "predictedResult",
    "observation",
    "conclusion",
    "tags",
    "createdAt",
    "updatedAt",
    "modelVersion",
    "simulation",
    "initialUniverse",
    "currentUniverse",
    "measurements",
    "events",
    "checkpoints",
    "commands",
    "camera",
    "studyProvenance",
    "challengeId",
    "archived"
  ], "Experiment data");

  if (record.schemaVersion !== EXPERIMENT_DOCUMENT_SCHEMA_VERSION) {
    fail(`schemaVersion must be ${EXPERIMENT_DOCUMENT_SCHEMA_VERSION}.`);
  }

  const commands = parseCommands(record.commands);
  const unitContext = validateUnitContext(record.unitContext);
  if (!unitContext.ok) fail(`unitContext is invalid: ${unitContext.error}`);
  const document: ExperimentDocument = {
    schemaVersion: EXPERIMENT_DOCUMENT_SCHEMA_VERSION,
    unitContext: unitContext.value,
    id: parseIdentifier(record.id, "id"),
    title: parseText(record.title, "title", 160, false),
    description: parseText(record.description, "description", MAX_EXPERIMENT_TEXT_LENGTH, true),
    hypothesis: parseText(record.hypothesis, "hypothesis", MAX_EXPERIMENT_TEXT_LENGTH, true),
    controlledVariable: parseText(record.controlledVariable, "controlledVariable", 256, true),
    independentVariable: parseText(record.independentVariable, "independentVariable", 256, true),
    predictedResult: parseText(record.predictedResult, "predictedResult", MAX_EXPERIMENT_TEXT_LENGTH, true),
    observation: parseText(record.observation, "observation", MAX_EXPERIMENT_TEXT_LENGTH, true),
    conclusion: parseText(record.conclusion, "conclusion", MAX_EXPERIMENT_TEXT_LENGTH, true),
    tags: parseTags(record.tags),
    createdAt: parseIsoDate(record.createdAt, "createdAt"),
    updatedAt: parseIsoDate(record.updatedAt, "updatedAt"),
    modelVersion: parseText(record.modelVersion, "modelVersion", 128, false),
    simulation: parseSimulation(record.simulation),
    initialUniverse: parseUniverse(record.initialUniverse, "initialUniverse"),
    currentUniverse: parseUniverse(record.currentUniverse, "currentUniverse"),
    measurements: parseMeasurements(record.measurements),
    events: parseEvents(record.events),
    checkpoints: parseCheckpoints(record.checkpoints, commands.length),
    commands,
    camera: parseCamera(record.camera),
    studyProvenance: parseStudyProvenance(record.studyProvenance),
    challengeId: record.challengeId === null
      ? null
      : parseIdentifier(record.challengeId, "challengeId"),
    archived: parseBoolean(record.archived, "archived")
  };

  if (document.updatedAt < document.createdAt) {
    fail("updatedAt cannot be earlier than createdAt.");
  }
  validateDocumentChronology(document);
  return cloneExperimentDocument(document);
}

function validateDocumentChronology(document: ExperimentDocument): void {
  const currentTime = document.currentUniverse.simulationTime;
  if (document.initialUniverse.simulationTime > currentTime) {
    fail("initialUniverse.simulationTime cannot be later than currentUniverse.simulationTime.");
  }

  validateMonotonicTimes(
    document.events.map((event) => event.simulationTime),
    currentTime,
    "events"
  );
  validateMonotonicTimes(
    document.checkpoints.map((checkpoint) => checkpoint.snapshot.simulationTime),
    currentTime,
    "checkpoints"
  );

  const eventIds = new Set<string>();
  for (const [index, event] of document.events.entries()) {
    if (eventIds.has(event.id)) fail(`events[${index}].id must be unique.`);
    eventIds.add(event.id);
  }
}

function validateMonotonicTimes(
  times: readonly number[],
  currentTime: number,
  path: string
): void {
  let previousTime = Number.NEGATIVE_INFINITY;
  for (const [index, time] of times.entries()) {
    if (time < previousTime) {
      fail(`${path}[${index}] must not move backward in simulation time.`);
    }
    if (time > currentTime) {
      fail(`${path}[${index}] cannot be later than currentUniverse.simulationTime.`);
    }
    previousTime = time;
  }
}

function parseSimulation(value: unknown): ExperimentSimulationSettings {
  const record = expectRecord(value, "simulation");
  expectOnlyKeys(record, [
    "integrator",
    "timestep",
    "accuracyMode",
    "seed",
    "collisionPolicy",
    "restitution",
    "runDuration"
  ], "simulation");
  const seed = record.seed;
  if (seed !== null && !isSafeIntegerInRange(seed, -2_147_483_648, 2_147_483_647)) {
    fail("simulation.seed must be null or a signed 32-bit safe integer.");
  }
  return {
    integrator: parseLiteral(record.integrator, INTEGRATORS, "simulation.integrator"),
    timestep: parseFiniteNumber(record.timestep, 0.000001, 1, "simulation.timestep"),
    accuracyMode: parseLiteral(record.accuracyMode, ACCURACY_MODES, "simulation.accuracyMode"),
    seed,
    collisionPolicy: parseLiteral(record.collisionPolicy, COLLISION_POLICIES, "simulation.collisionPolicy"),
    restitution: parseFiniteNumber(record.restitution, 0, 1, "simulation.restitution"),
    runDuration: parseFiniteNumber(record.runDuration, 0, Number.MAX_SAFE_INTEGER, "simulation.runDuration")
  };
}

function parseUniverse(value: unknown, path: string): ExperimentUniverseSnapshot {
  const record = expectRecord(value, path);
  expectOnlyKeys(record, ["simulationType", "params", "bodies", "simulationTime", "stepCount"], path);
  if (record.simulationType !== "nbody") fail(`${path}.simulationType must be 'nbody'.`);
  const bodies = parseBodies(record.bodies, `${path}.bodies`);
  return {
    simulationType: "nbody",
    params: parseParams(record.params, `${path}.params`),
    bodies,
    simulationTime: parseFiniteNumber(record.simulationTime, 0, Number.MAX_SAFE_INTEGER, `${path}.simulationTime`),
    stepCount: parseSafeInteger(record.stepCount, 0, Number.MAX_SAFE_INTEGER, `${path}.stepCount`)
  };
}

function parseParams(value: unknown, path: string): UniverseParams {
  const record = expectRecord(value, path);
  expectOnlyKeys(record, ["G", "gravityExponent", "dt", "softening"], path, [
    "airDensity",
    "collisionPolicy",
    "restitution",
    "integrator",
    "accuracyMode",
    "substeps"
  ]);
  const airDensity = record.airDensity;
  if (airDensity !== undefined && typeof airDensity !== "number") {
    fail(`${path}.airDensity must be a finite non-negative number when provided.`);
  }
  const collisionPolicy = record.collisionPolicy;
  const restitution = record.restitution;
  const integrator = record.integrator;
  const accuracyMode = record.accuracyMode;
  const substeps = record.substeps;
  if (restitution !== undefined && typeof restitution !== "number") {
    fail(`${path}.restitution must be a number between 0 and 1 when provided.`);
  }
  if (substeps !== undefined && typeof substeps !== "number") {
    fail(`${path}.substeps must be an integer between 1 and 16 when provided.`);
  }
  return {
    G: parseFiniteNumber(record.G, -1_000, 1_000, `${path}.G`),
    gravityExponent: parseFiniteNumber(record.gravityExponent, 0.01, 10, `${path}.gravityExponent`),
    dt: parseFiniteNumber(record.dt, 0.000001, 1, `${path}.dt`),
    softening: parseFiniteNumber(record.softening, 0, 1_000_000, `${path}.softening`),
    ...(airDensity === undefined
      ? {}
      : { airDensity: parseFiniteNumber(airDensity, 0, 1_000_000, `${path}.airDensity`) }),
    ...(collisionPolicy === undefined
      ? {}
      : { collisionPolicy: parseLiteral(collisionPolicy, COLLISION_POLICIES, `${path}.collisionPolicy`) }),
    ...(restitution === undefined
      ? {}
      : { restitution: parseFiniteNumber(restitution, 0, 1, `${path}.restitution`) }),
    ...(integrator === undefined
      ? {}
      : {
          integrator: parseLiteral(
            integrator,
            ["velocity-verlet", "rk4"] as const,
            `${path}.integrator`
          )
        }),
    ...(accuracyMode === undefined
      ? {}
      : { accuracyMode: parseLiteral(accuracyMode, ACCURACY_MODES, `${path}.accuracyMode`) }),
    ...(substeps === undefined
      ? {}
      : { substeps: parseSafeInteger(substeps, 1, 16, `${path}.substeps`) })
  };
}

function parseBodies(value: unknown, path: string): ExperimentBody[] {
  const array = expectArray(value, path, MAX_EXPERIMENT_BODY_COUNT, 1);
  const ids = new Set<string>();
  return array.map((entry, index) => {
    const bodyPath = `${path}[${index}]`;
    const record = expectRecord(entry, bodyPath);
    expectOnlyKeys(record, [
      "id",
      "position",
      "velocity",
      "mass",
      "radius",
      "color"
    ], bodyPath, [
      "dragCoefficient",
      "fixed",
      "absorber",
      "density",
      "restitution",
      "thrust"
    ]);
    const id = parseIdentifier(record.id, `${bodyPath}.id`);
    if (ids.has(id)) fail(`${path} contains duplicate body id '${id}'.`);
    ids.add(id);
    const dragCoefficient = record.dragCoefficient;
    const density = record.density;
    const restitution = record.restitution;
    const thrust = record.thrust;
    if (dragCoefficient !== undefined && typeof dragCoefficient !== "number") {
      fail(`${bodyPath}.dragCoefficient must be finite and non-negative when provided.`);
    }
    if (density !== undefined && typeof density !== "number") {
      fail(`${bodyPath}.density must be finite and greater than zero when provided.`);
    }
    if (restitution !== undefined && typeof restitution !== "number") {
      fail(`${bodyPath}.restitution must be a number between 0 and 1 when provided.`);
    }
    return {
      id,
      position: parseVector(record.position, `${bodyPath}.position`),
      velocity: parseVector(record.velocity, `${bodyPath}.velocity`),
      mass: parseFiniteNumber(bodyNumber(record.mass), Number.MIN_VALUE, 1e15, `${bodyPath}.mass`),
      radius: parseFiniteNumber(bodyNumber(record.radius), Number.MIN_VALUE, 1e9, `${bodyPath}.radius`),
      color: parseText(record.color, `${bodyPath}.color`, 64, false),
      ...(dragCoefficient === undefined
        ? {}
        : { dragCoefficient: parseFiniteNumber(dragCoefficient, 0, 1e6, `${bodyPath}.dragCoefficient`) }),
      ...(record.fixed === undefined ? {} : { fixed: parseBoolean(record.fixed, `${bodyPath}.fixed`) }),
      ...(record.absorber === undefined
        ? {}
        : { absorber: parseBoolean(record.absorber, `${bodyPath}.absorber`) }),
      ...(density === undefined
        ? {}
        : { density: parseFiniteNumber(density, Number.MIN_VALUE, 1e12, `${bodyPath}.density`) }),
      ...(restitution === undefined
        ? {}
        : { restitution: parseFiniteNumber(restitution, 0, 1, `${bodyPath}.restitution`) }),
      ...(thrust === undefined ? {} : { thrust: parseVector(thrust, `${bodyPath}.thrust`) })
    };
  });
}

function bodyNumber(value: unknown): number {
  if (typeof value !== "number") return Number.NaN;
  return value;
}

function parseVector(value: unknown, path: string): { x: number; y: number } {
  const record = expectRecord(value, path);
  expectOnlyKeys(record, ["x", "y"], path);
  return {
    x: parseFiniteNumber(record.x, -1e12, 1e12, `${path}.x`),
    y: parseFiniteNumber(record.y, -1e12, 1e12, `${path}.y`)
  };
}

function parseMeasurements(value: unknown): ExperimentMeasurement[] {
  const array = expectArray(value, "measurements", MAX_EXPERIMENT_MEASUREMENT_COUNT);
  return array.map((entry, index) => {
    const path = `measurements[${index}]`;
    const record = expectRecord(entry, path);
    expectOnlyKeys(record, ["id", "definitionId", "time", "value", "unit", "status"], path);
    const measurementValue = record.value;
    if (measurementValue !== null && typeof measurementValue !== "number") {
      fail(`${path}.value must be null or a finite number.`);
    }
    return {
      id: parseIdentifier(record.id, `${path}.id`),
      definitionId: parseIdentifier(record.definitionId, `${path}.definitionId`),
      time: parseFiniteNumber(record.time, 0, Number.MAX_SAFE_INTEGER, `${path}.time`),
      value: measurementValue === null
        ? null
        : parseFiniteNumber(measurementValue, -Number.MAX_VALUE, Number.MAX_VALUE, `${path}.value`),
      unit: parseText(record.unit, `${path}.unit`, 64, false),
      status: parseLiteral(record.status, MEASUREMENT_STATUSES, `${path}.status`)
    };
  });
}

function parseEvents(value: unknown): ExperimentEvent[] {
  const array = expectArray(value, "events", MAX_EXPERIMENT_EVENT_COUNT);
  return array.map((entry, index) => {
    const path = `events[${index}]`;
    const record = expectRecord(entry, path);
    expectOnlyKeys(record, [
      "id",
      "type",
      "simulationTime",
      "bodyIds",
      "measurements",
      "explanation",
      "detectorVersion"
    ], path);
    const bodyIds = expectArray(record.bodyIds, `${path}.bodyIds`, 32).map((id, bodyIndex) =>
      parseIdentifier(id, `${path}.bodyIds[${bodyIndex}]`)
    );
    if (new Set(bodyIds).size !== bodyIds.length) fail(`${path}.bodyIds cannot contain duplicates.`);
    return {
      id: parseIdentifier(record.id, `${path}.id`),
      type: parseLiteral(record.type, EVENT_TYPES, `${path}.type`),
      simulationTime: parseFiniteNumber(record.simulationTime, 0, Number.MAX_SAFE_INTEGER, `${path}.simulationTime`),
      bodyIds,
      measurements: parseFiniteNumberRecord(record.measurements, `${path}.measurements`, 64),
      explanation: parseText(record.explanation, `${path}.explanation`, 2_000, false),
      detectorVersion: parseText(record.detectorVersion, `${path}.detectorVersion`, 128, false)
    };
  });
}

function parseCommands(value: unknown): ExperimentCommand[] {
  const array = expectArray(value, "commands", MAX_EXPERIMENT_COMMAND_COUNT);
  return array.map((entry, index) => {
    const path = `commands[${index}]`;
    const record = expectRecord(entry, path);
    expectOnlyKeys(record, ["id", "type", "simulationTime", "payload"], path);
    return {
      id: parseIdentifier(record.id, `${path}.id`),
      type: parseLiteral(record.type, COMMAND_TYPES, `${path}.type`),
      simulationTime: parseFiniteNumber(record.simulationTime, 0, Number.MAX_SAFE_INTEGER, `${path}.simulationTime`),
      payload: parseJsonObject(record.payload, `${path}.payload`, 0)
    };
  });
}

function parseCheckpoints(value: unknown, commandCount: number): ExperimentCheckpoint[] {
  const array = expectArray(value, "checkpoints", MAX_EXPERIMENT_CHECKPOINT_COUNT);
  return array.map((entry, index) => {
    const path = `checkpoints[${index}]`;
    const record = expectRecord(entry, path);
    expectOnlyKeys(record, ["id", "name", "createdAt", "commandIndex", "eventId", "snapshot"], path);
    const commandIndex = parseSafeInteger(record.commandIndex, 0, commandCount, `${path}.commandIndex`);
    return {
      id: parseIdentifier(record.id, `${path}.id`),
      name: parseText(record.name, `${path}.name`, 160, false),
      createdAt: parseIsoDate(record.createdAt, `${path}.createdAt`),
      commandIndex,
      eventId: record.eventId === null ? null : parseIdentifier(record.eventId, `${path}.eventId`),
      snapshot: parseUniverse(record.snapshot, `${path}.snapshot`)
    };
  });
}

function parseCamera(value: unknown): ExperimentCameraState | null {
  if (value === null) return null;
  const record = expectRecord(value, "camera");
  expectOnlyKeys(record, ["zoom", "panX", "panY", "followTargetId", "followMode"], "camera");
  const mode = parseLiteral(record.followMode, ["none", "body", "barycenter"] as const, "camera.followMode");
  const followTargetId = record.followTargetId === null
    ? null
    : parseIdentifier(record.followTargetId, "camera.followTargetId");
  if (mode === "body" && followTargetId === null) {
    fail("camera.followTargetId is required when camera.followMode is 'body'.");
  }
  if (mode !== "body" && followTargetId !== null) {
    fail("camera.followTargetId must be null unless camera.followMode is 'body'.");
  }
  return {
    zoom: parseFiniteNumber(record.zoom, 0.05, 100, "camera.zoom"),
    panX: parseFiniteNumber(record.panX, -1e12, 1e12, "camera.panX"),
    panY: parseFiniteNumber(record.panY, -1e12, 1e12, "camera.panY"),
    followTargetId,
    followMode: mode
  };
}

function parseStudyProvenance(value: unknown): StudyPromotionProvenance | null {
  if (value === null) return null;
  const record = expectRecord(value, "studyProvenance");
  expectOnlyKeys(record, [
    "version",
    "studyId",
    "definitionHash",
    "executionId",
    "executionHash",
    "sampleId",
    "sampleHash"
  ], "studyProvenance");
  if (record.version !== STUDY_PROMOTION_PROVENANCE_VERSION) {
    fail(`studyProvenance.version must be ${STUDY_PROMOTION_PROVENANCE_VERSION}.`);
  }
  return {
    version: STUDY_PROMOTION_PROVENANCE_VERSION,
    studyId: parseIdentifier(record.studyId, "studyProvenance.studyId"),
    definitionHash: parseHash(record.definitionHash, "studyProvenance.definitionHash"),
    executionId: parseIdentifier(record.executionId, "studyProvenance.executionId"),
    executionHash: parseHash(record.executionHash, "studyProvenance.executionHash"),
    sampleId: parseIdentifier(record.sampleId, "studyProvenance.sampleId"),
    sampleHash: parseHash(record.sampleHash, "studyProvenance.sampleHash")
  };
}

function parseTags(value: unknown): string[] {
  const tags = expectArray(value, "tags", 30).map((tag, index) =>
    parseText(tag, `tags[${index}]`, 64, false)
  );
  if (new Set(tags.map((tag) => tag.toLocaleLowerCase())).size !== tags.length) {
    fail("tags cannot contain duplicates.");
  }
  return tags;
}

function parseFiniteNumber(value: unknown, min: number, max: number, path: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    fail(`${path} must be a finite number between ${min} and ${max}.`);
  }
  return value;
}

function parseSafeInteger(value: unknown, min: number, max: number, path: string): number {
  if (!isSafeIntegerInRange(value, min, max)) {
    fail(`${path} must be a safe integer between ${min} and ${max}.`);
  }
  return value;
}

function isSafeIntegerInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function parseText(value: unknown, path: string, maxLength: number, allowEmpty: boolean): string {
  if (typeof value !== "string" || value.length > maxLength || (!allowEmpty && value.trim().length === 0)) {
    fail(`${path} must be ${allowEmpty ? "a string" : "a non-empty string"} of at most ${maxLength} characters.`);
  }
  return value;
}

function parseIdentifier(value: unknown, path: string): string {
  const id = parseText(value, path, 128, false);
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(id)) {
    fail(`${path} may only contain letters, numbers, '.', '_', ':', or '-'.`);
  }
  return id;
}

function parseHash(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^fnv1a32:[0-9a-f]{8}$/.test(value)) {
    fail(`${path} must be a versioned FNV-1a hash.`);
  }
  return value;
}

function parseIsoDate(value: unknown, path: string): string {
  const date = parseText(value, path, 64, false);
  const timestamp = Date.parse(date);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== date) {
    fail(`${path} must be an ISO-8601 timestamp.`);
  }
  return date;
}

function parseBoolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") fail(`${path} must be a boolean.`);
  return value;
}

function parseLiteral<Literal extends string>(
  value: unknown,
  allowed: readonly Literal[],
  path: string
): Literal {
  if (typeof value !== "string" || !allowed.includes(value as Literal)) {
    fail(`${path} must be one of: ${allowed.join(", ")}.`);
  }
  return value as Literal;
}

function parseFiniteNumberRecord(value: unknown, path: string, maxKeys: number): Record<string, number> {
  const record = expectRecord(value, path);
  const entries = Object.entries(record);
  if (entries.length > maxKeys) fail(`${path} cannot contain more than ${maxKeys} entries.`);
  return Object.fromEntries(entries.map(([key, number]) => {
    const parsedKey = parseIdentifier(key, `${path} key`);
    return [parsedKey, parseFiniteNumber(number, -Number.MAX_VALUE, Number.MAX_VALUE, `${path}.${parsedKey}`)];
  }));
}

function parseJsonObject(value: unknown, path: string, depth: number): { [key: string]: JsonValue } {
  const record = expectRecord(value, path);
  if (depth >= MAX_JSON_DEPTH) fail(`${path} exceeds the maximum JSON nesting depth.`);
  const entries = Object.entries(record);
  if (entries.length > 100) fail(`${path} cannot contain more than 100 entries.`);
  return Object.fromEntries(entries.map(([key, entry]) => {
    if (isUnsafeKey(key)) fail(`${path} contains a forbidden key.`);
    return [key, parseJsonValue(entry, `${path}.${key}`, depth + 1)];
  }));
}

function parseJsonValue(value: unknown, path: string, depth: number): JsonValue {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") return parseFiniteNumber(value, -Number.MAX_VALUE, Number.MAX_VALUE, path);
  if (typeof value === "string") return parseText(value, path, 10_000, true);
  if (Array.isArray(value)) {
    if (depth >= MAX_JSON_DEPTH) fail(`${path} exceeds the maximum JSON nesting depth.`);
    if (value.length > 100) fail(`${path} cannot contain more than 100 entries.`);
    return value.map((entry, index) => parseJsonValue(entry, `${path}[${index}]`, depth + 1));
  }
  return parseJsonObject(value, path, depth);
}

function expectRecord(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(`${path} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function expectArray(value: unknown, path: string, maxLength: number, minLength = 0): unknown[] {
  if (!Array.isArray(value) || value.length < minLength || value.length > maxLength) {
    const range = minLength === 0
      ? `at most ${maxLength}`
      : `between ${minLength} and ${maxLength}`;
    fail(`${path} must be an array containing ${range} entries.`);
  }
  return value;
}

function expectOnlyKeys(
  record: Record<string, unknown>,
  required: readonly string[],
  path: string,
  optional: readonly string[] = []
): void {
  const allowed = [...required, ...optional];
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) fail(`${path} contains unsupported field '${key}'.`);
    if (isUnsafeKey(key)) fail(`${path} contains a forbidden field.`);
  }
  for (const key of required) {
    if (!(key in record)) fail(`${path} is missing required field '${key}'.`);
  }
}

function isUnsafeKey(key: string): boolean {
  return key === "__proto__" || key === "prototype" || key === "constructor";
}

function removeNullCharacters(value: string): string {
  return [...value].filter((character) => character.charCodeAt(0) !== 0).join("");
}

function removeControlCharacters(value: string): string {
  return [...value]
    .map((character) => character.charCodeAt(0) < 32 ? " " : character)
    .join("");
}

function fail(message: string): never {
  throw new ExperimentValidationError(message);
}
