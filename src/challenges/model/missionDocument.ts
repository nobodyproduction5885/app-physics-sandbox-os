import {
  cloneExperimentUniverse,
  type ExperimentBody,
  type ExperimentUniverseSnapshot
} from "../../experiments/model/experimentDocument";
import type {
  ChallengeScoringDimension,
  ChallengeTool
} from "./challengeDefinition";
import {
  cloneMissionCondition,
  validateMissionCondition,
  type MissionCondition
} from "./missionCondition";
import {
  LEGACY_NORMALIZED_UNIT_CONTEXT,
  cloneUnitContext,
  unitSystemsEquivalent,
  validateUnitContext,
  type UnitContext
} from "../../units";

export const MISSION_DOCUMENT_SCHEMA_VERSION = 2 as const;
export const MISSION_PACK_SCHEMA_VERSION = 2 as const;
export const MAX_MISSION_CONDITION_COUNT = 24;
export const MAX_MISSION_HINT_COUNT = 12;
export const MAX_MISSION_PACK_COUNT = 64;
export const MAX_MISSION_TAG_COUNT = 20;

export interface MissionHint {
  id: string;
  afterAttempt: number;
  text: string;
}

export interface MissionDocument {
  schemaVersion: typeof MISSION_DOCUMENT_SCHEMA_VERSION;
  unitContext: UnitContext;
  id: string;
  title: string;
  description: string;
  learningObjective: string;
  startingUniverse: ExperimentUniverseSnapshot;
  allowedTools: ChallengeTool[];
  lockedControls: string[];
  successConditions: MissionCondition[];
  failureConditions: MissionCondition[];
  evaluationDuration: number;
  scoring: ChallengeScoringDimension[];
  hints: MissionHint[];
  postRunExplanation: string;
  builtIn: boolean;
  sourceMissionId: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface MissionPack {
  schemaVersion: typeof MISSION_PACK_SCHEMA_VERSION;
  unitContext: UnitContext;
  id: string;
  title: string;
  createdAt: string;
  missions: MissionDocument[];
}

export type MissionDocumentValidationResult =
  | { ok: true; value: MissionDocument }
  | { ok: false; error: string };

export type MissionPackValidationResult =
  | { ok: true; value: MissionPack }
  | { ok: false; error: string };

const TOOLS: readonly ChallengeTool[] = [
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

export function cloneMissionDocument(mission: MissionDocument): MissionDocument {
  return {
    ...mission,
    unitContext: cloneUnitContext(mission.unitContext),
    startingUniverse: cloneExperimentUniverse(mission.startingUniverse),
    allowedTools: [...mission.allowedTools],
    lockedControls: [...mission.lockedControls],
    successConditions: mission.successConditions.map(cloneMissionCondition),
    failureConditions: mission.failureConditions.map(cloneMissionCondition),
    scoring: mission.scoring.map((dimension) => ({ ...dimension })),
    hints: mission.hints.map((hint) => ({ ...hint })),
    tags: [...mission.tags]
  };
}

export function cloneMissionPack(pack: MissionPack): MissionPack {
  return {
    ...pack,
    unitContext: cloneUnitContext(pack.unitContext),
    missions: pack.missions.map(cloneMissionDocument)
  };
}

export function migrateMissionDocument(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== 1) return value;
  return {
    ...value,
    schemaVersion: MISSION_DOCUMENT_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT)
  };
}

export function migrateMissionPack(value: unknown): unknown {
  if (!isRecord(value) || value.schemaVersion !== 1) return value;
  return {
    ...value,
    schemaVersion: MISSION_PACK_SCHEMA_VERSION,
    unitContext: cloneUnitContext(LEGACY_NORMALIZED_UNIT_CONTEXT),
    missions: Array.isArray(value.missions)
      ? value.missions.map(migrateMissionDocument)
      : value.missions
  };
}

export function duplicateMissionDocument(
  mission: MissionDocument,
  input: { id: string; title?: string; now?: string }
): MissionDocument {
  if (!isIdentifier(input.id)) throw new Error("Duplicated mission id is invalid.");
  const now = input.now ?? new Date().toISOString();
  if (!isIsoDate(now)) throw new Error("Duplicated mission timestamp is invalid.");
  const duplicate = cloneMissionDocument(mission);
  return {
    ...duplicate,
    id: input.id,
    title: input.title?.trim() || `${mission.title} copy`,
    builtIn: false,
    sourceMissionId: mission.id,
    createdAt: now,
    updatedAt: now
  };
}

export function validateMissionDocument(
  value: unknown
): MissionDocumentValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Mission document must be an object." };
  if (value.schemaVersion !== MISSION_DOCUMENT_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Mission schemaVersion must be ${MISSION_DOCUMENT_SCHEMA_VERSION}.`
    };
  }
  const unitContext = validateUnitContext(value.unitContext);
  if (!unitContext.ok) return { ok: false, error: `Mission unit context is invalid: ${unitContext.error}` };
  if (!isIdentifier(value.id)) return { ok: false, error: "Mission id is invalid." };
  if (!isText(value.title, 160, false)) return { ok: false, error: "Mission title is invalid." };
  if (!isText(value.description, 4_000, true)) {
    return { ok: false, error: "Mission description is invalid." };
  }
  if (!isText(value.learningObjective, 2_000, true)) {
    return { ok: false, error: "Mission learning objective is invalid." };
  }
  if (!isUniverseSnapshot(value.startingUniverse)) {
    return { ok: false, error: "Mission starting universe is invalid." };
  }

  const allowedTools = parseTools(value.allowedTools);
  if (!allowedTools.ok) return allowedTools;
  const lockedControls = parseStringArray(value.lockedControls, 64, 128, "locked controls");
  if (!lockedControls.ok) return lockedControls;
  const successConditions = parseConditions(value.successConditions, "success conditions");
  if (!successConditions.ok) return successConditions;
  if (successConditions.value.length === 0) {
    return { ok: false, error: "Mission requires at least one success condition." };
  }
  const failureConditions = parseConditions(value.failureConditions, "failure conditions");
  if (!failureConditions.ok) return failureConditions;
  if (!finiteBetween(value.evaluationDuration, 0.001, 1e9)) {
    return { ok: false, error: "Mission evaluation duration must be finite and positive." };
  }
  const scoring = parseScoring(value.scoring);
  if (!scoring.ok) return scoring;
  const hints = parseHints(value.hints);
  if (!hints.ok) return hints;
  if (!isText(value.postRunExplanation, 4_000, true)) {
    return { ok: false, error: "Mission post-run explanation is invalid." };
  }
  if (typeof value.builtIn !== "boolean") {
    return { ok: false, error: "Mission builtIn flag is invalid." };
  }
  if (value.sourceMissionId !== null && !isIdentifier(value.sourceMissionId)) {
    return { ok: false, error: "Mission sourceMissionId is invalid." };
  }
  const tags = parseStringArray(value.tags, MAX_MISSION_TAG_COUNT, 80, "tags");
  if (!tags.ok) return tags;
  if (!isIsoDate(value.createdAt) || !isIsoDate(value.updatedAt)) {
    return { ok: false, error: "Mission timestamps are invalid." };
  }
  if (Date.parse(value.updatedAt) < Date.parse(value.createdAt)) {
    return { ok: false, error: "Mission updatedAt cannot precede createdAt." };
  }

  return {
    ok: true,
    value: {
      schemaVersion: MISSION_DOCUMENT_SCHEMA_VERSION,
      unitContext: unitContext.value,
      id: value.id,
      title: value.title,
      description: value.description,
      learningObjective: value.learningObjective,
      startingUniverse: cloneExperimentUniverse(value.startingUniverse),
      allowedTools: allowedTools.value,
      lockedControls: lockedControls.value,
      successConditions: successConditions.value,
      failureConditions: failureConditions.value,
      evaluationDuration: value.evaluationDuration,
      scoring: scoring.value,
      hints: hints.value,
      postRunExplanation: value.postRunExplanation,
      builtIn: value.builtIn,
      sourceMissionId: value.sourceMissionId,
      tags: tags.value,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt
    }
  };
}

export function validateMissionPack(value: unknown): MissionPackValidationResult {
  if (!isRecord(value)) return { ok: false, error: "Mission pack must be an object." };
  if (value.schemaVersion !== MISSION_PACK_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Mission pack schemaVersion must be ${MISSION_PACK_SCHEMA_VERSION}.`
    };
  }
  const unitContext = validateUnitContext(value.unitContext);
  if (!unitContext.ok) return { ok: false, error: `Mission pack unit context is invalid: ${unitContext.error}` };
  if (!isIdentifier(value.id) || !isText(value.title, 160, false) || !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Mission pack identity fields are invalid." };
  }
  if (!Array.isArray(value.missions) || value.missions.length > MAX_MISSION_PACK_COUNT) {
    return { ok: false, error: `Mission pack cannot contain more than ${MAX_MISSION_PACK_COUNT} missions.` };
  }
  const missions: MissionDocument[] = [];
  for (const mission of value.missions) {
    const validation = validateMissionDocument(mission);
    if (!validation.ok) return { ok: false, error: `Mission pack contains an invalid mission: ${validation.error}` };
    if (!unitSystemsEquivalent(unitContext.value.system, validation.value.unitContext.system)) {
      return { ok: false, error: "Mission pack contains incompatible unit systems." };
    }
    missions.push(validation.value);
  }
  if (new Set(missions.map((mission) => mission.id)).size !== missions.length) {
    return { ok: false, error: "Mission pack mission ids must be unique." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: MISSION_PACK_SCHEMA_VERSION,
      unitContext: unitContext.value,
      id: value.id,
      title: value.title,
      createdAt: value.createdAt,
      missions
    }
  };
}

function parseConditions(
  value: unknown,
  label: string
): { ok: true; value: MissionCondition[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_MISSION_CONDITION_COUNT) {
    return {
      ok: false,
      error: `Mission ${label} cannot contain more than ${MAX_MISSION_CONDITION_COUNT} entries.`
    };
  }
  const conditions: MissionCondition[] = [];
  for (const condition of value) {
    const validation = validateMissionCondition(condition);
    if (!validation.ok) return { ok: false, error: `Mission ${label} contain an invalid entry: ${validation.error}` };
    conditions.push(validation.value);
  }
  if (new Set(conditions.map((condition) => condition.id)).size !== conditions.length) {
    return { ok: false, error: `Mission ${label} ids must be unique.` };
  }
  return { ok: true, value: conditions };
}

function parseTools(
  value: unknown
): { ok: true; value: ChallengeTool[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > TOOLS.length) {
    return { ok: false, error: "Mission allowed tools are invalid." };
  }
  const tools: ChallengeTool[] = [];
  for (const tool of value) {
    if (typeof tool !== "string" || !TOOLS.includes(tool as ChallengeTool)) {
      return { ok: false, error: "Mission includes an unsupported tool." };
    }
    tools.push(tool as ChallengeTool);
  }
  if (new Set(tools).size !== tools.length) {
    return { ok: false, error: "Mission allowed tools cannot be duplicated." };
  }
  return { ok: true, value: tools };
}

function parseScoring(
  value: unknown
): { ok: true; value: ChallengeScoringDimension[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0 || value.length > 16) {
    return { ok: false, error: "Mission scoring dimensions are invalid." };
  }
  const scoring: ChallengeScoringDimension[] = [];
  for (const dimension of value) {
    if (!isRecord(dimension)) return { ok: false, error: "Mission scoring contains an invalid entry." };
    if (!isText(dimension.metric, 80, false)) {
      return { ok: false, error: "Mission scoring metric is invalid." };
    }
    if (dimension.direction !== "lower-is-better" && dimension.direction !== "higher-is-better") {
      return { ok: false, error: "Mission scoring direction is invalid." };
    }
    if (!finiteBetween(dimension.weight, 0.000001, 1_000) ||
      !isFiniteNumber(dimension.target) || !isFiniteNumber(dimension.worst) ||
      !isText(dimension.label, 160, false)) {
      return { ok: false, error: "Mission scoring values are invalid." };
    }
    scoring.push({
      metric: dimension.metric as ChallengeScoringDimension["metric"],
      direction: dimension.direction,
      weight: dimension.weight,
      target: dimension.target,
      worst: dimension.worst,
      label: dimension.label
    });
  }
  return { ok: true, value: scoring };
}

function parseHints(
  value: unknown
): { ok: true; value: MissionHint[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_MISSION_HINT_COUNT) {
    return { ok: false, error: `Mission cannot contain more than ${MAX_MISSION_HINT_COUNT} hints.` };
  }
  const hints: MissionHint[] = [];
  for (const hint of value) {
    if (!isRecord(hint) || !isIdentifier(hint.id) ||
      !safeIntegerBetween(hint.afterAttempt, 0, 1_000_000) ||
      !isText(hint.text, 2_000, false)) {
      return { ok: false, error: "Mission contains an invalid hint." };
    }
    hints.push({ id: hint.id, afterAttempt: hint.afterAttempt, text: hint.text });
  }
  if (new Set(hints.map((hint) => hint.id)).size !== hints.length) {
    return { ok: false, error: "Mission hint ids must be unique." };
  }
  return {
    ok: true,
    value: hints.sort((left, right) => left.afterAttempt - right.afterAttempt || left.id.localeCompare(right.id))
  };
}

function parseStringArray(
  value: unknown,
  maximumCount: number,
  maximumLength: number,
  label: string
): { ok: true; value: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > maximumCount) {
    return { ok: false, error: `Mission ${label} are invalid.` };
  }
  const entries: string[] = [];
  for (const entry of value) {
    if (!isText(entry, maximumLength, false)) {
      return { ok: false, error: `Mission ${label} contain invalid text.` };
    }
    entries.push(entry);
  }
  if (new Set(entries).size !== entries.length) {
    return { ok: false, error: `Mission ${label} cannot contain duplicates.` };
  }
  return { ok: true, value: entries };
}

function isUniverseSnapshot(value: unknown): value is ExperimentUniverseSnapshot {
  if (!isRecord(value) || value.simulationType !== "nbody" || !isRecord(value.params) ||
    !Array.isArray(value.bodies) || value.bodies.length === 0 || value.bodies.length > 5_000 ||
    !finiteBetween(value.simulationTime, 0, Number.MAX_SAFE_INTEGER) ||
    !safeIntegerBetween(value.stepCount, 0, Number.MAX_SAFE_INTEGER)) {
    return false;
  }
  const params = value.params;
  if (!finiteBetween(params.G, -1_000, 1_000) ||
    !finiteBetween(params.gravityExponent, 0.01, 10) ||
    !finiteBetween(params.dt, 0.000001, 1) ||
    !finiteBetween(params.softening, 0, 1e9)) {
    return false;
  }
  return value.bodies.every(isExperimentBody);
}

function isExperimentBody(value: unknown): value is ExperimentBody {
  if (!isRecord(value) || !isIdentifier(value.id) || !isRecord(value.position) ||
    !isRecord(value.velocity) || !isFiniteNumber(value.position.x) ||
    !isFiniteNumber(value.position.y) || !isFiniteNumber(value.velocity.x) ||
    !isFiniteNumber(value.velocity.y) || !finiteBetween(value.mass, Number.MIN_VALUE, 1e18) ||
    !finiteBetween(value.radius, Number.MIN_VALUE, 1e12) ||
    !isText(value.color, 128, false)) {
    return false;
  }
  return (
    (value.fixed === undefined || typeof value.fixed === "boolean") &&
    (value.absorber === undefined || typeof value.absorber === "boolean") &&
    (value.density === undefined || finiteBetween(value.density, Number.MIN_VALUE, 1e18)) &&
    (value.restitution === undefined || finiteBetween(value.restitution, 0, 1)) &&
    (value.dragCoefficient === undefined || finiteBetween(value.dragCoefficient, 0, 1e12))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function isText(value: unknown, maximumLength: number, allowEmpty: boolean): value is string {
  return typeof value === "string" && value.length <= maximumLength && (allowEmpty || value.length > 0);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return isFiniteNumber(value) && value >= minimum && value <= maximum;
}

function safeIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isSafeInteger(value) && typeof value === "number" && value >= minimum && value <= maximum;
}
