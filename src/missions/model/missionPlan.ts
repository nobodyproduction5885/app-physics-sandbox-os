import {
  validateSimulationDefinition,
  validateSimulationSnapshot,
  type SimulationDefinition,
  type SimulationSnapshot,
} from "../../simulation/core";
import { hashCanonical, hashSimulationSnapshot } from "../../simulation/replay";
import {
  unitContextHash,
  validateUnitContext,
  validateUnitQualifiedScalar,
  type DimensionId,
  type UnitContext,
  type UnitQualifiedScalar,
} from "../../units";
import {
  validateReferenceEpoch,
  validateReferenceFrame,
  validateReferenceProvenance,
  type ReferenceEpoch,
  type ReferenceFrameDefinition,
  type ReferenceProvenance,
} from "../../reference";
import {
  MAX_MANEUVER_NODES,
  validateManeuverNode,
  type ManeuverNode,
} from "../../maneuvers/maneuverNode";
import {
  validateEngineDefinition,
  type EngineDefinition,
} from "../../spacecraft/engine";
import {
  MAX_SPACECRAFT_DEFINITIONS,
  validateSpacecraftDefinition,
  type SpacecraftDefinition,
} from "../../spacecraft/spacecraft";
import { resolveSpacecraftPropulsion } from "../../spacecraft/validation";

export const MISSION_PLAN_SCHEMA_VERSION = 1 as const;
export const MISSION_DEFINITION_HASH_VERSION = "mission-control.mission-definition/1" as const;
export const MISSION_SOURCE_HASH_VERSION = "mission-control.mission-source/1" as const;
export const MAX_MISSION_PLAN_BYTES = 4_000_000;
export const MAX_MISSION_PLAN_JSON_DEPTH = 48;
export const MAX_MISSION_OBJECTIVES = 64;
export const MAX_MISSION_CONSTRAINTS = 64;
export const MAX_MISSION_PREDICTIONS = 512;
export const MAX_MISSION_ARTIFACT_REFS_PER_FAMILY = 64;
export const MAX_MISSION_ASSUMPTIONS = 32;

export interface MissionSourceIdentity {
  readonly experimentId: string;
  readonly studioId: string | null;
  readonly lineageNodeId: string | null;
  readonly experimentHash: string;
  readonly studioHash: string | null;
  readonly timelineHash: string | null;
  readonly sourceHash: string;
}

export interface MissionBaseline {
  readonly definition: SimulationDefinition;
  readonly snapshot: SimulationSnapshot;
  readonly logicalStep: number;
  readonly definitionHash: string;
  readonly snapshotHash: string;
}

export interface MissionReferenceContext {
  readonly frame: ReferenceFrameDefinition;
  readonly epoch: ReferenceEpoch;
  readonly provenance: ReferenceProvenance | null;
}

export type MissionMetric =
  | "total-delta-v"
  | "propellant-used"
  | "final-mass"
  | "mission-duration"
  | "arrival-time-error"
  | "arrival-position-error"
  | "arrival-speed-error"
  | "closest-approach";

export interface MissionObjective {
  readonly id: string;
  readonly kind: "minimize" | "maximize" | "target";
  readonly metric: MissionMetric;
  readonly bodyIds: readonly string[];
  readonly target: UnitQualifiedScalar | null;
  readonly weight: number;
}

export interface MissionConstraint {
  readonly id: string;
  readonly metric: MissionMetric;
  readonly bodyIds: readonly string[];
  readonly operator: "less-than" | "less-than-or-equal" | "greater-than" | "greater-than-or-equal";
  readonly threshold: UnitQualifiedScalar;
}

export interface MissionPrediction {
  readonly id: string;
  readonly maneuverId: string | null;
  readonly metric: MissionMetric;
  readonly bodyIds: readonly string[];
  readonly value: UnitQualifiedScalar | null;
  readonly reliability:
    | "exact-discrete-state"
    | "numerical-estimate"
    | "analytical-estimate"
    | "outside-reliable-conditions"
    | "unavailable";
  readonly modelVersion: string;
  readonly assumptions: readonly string[];
  readonly failedAssumptions: readonly string[];
}

export type MissionArtifactStatus =
  | "completed"
  | "cancelled"
  | "failed"
  | "infeasible"
  | "numerical-failure";

export interface MissionArtifactRef {
  readonly id: string;
  readonly definitionHash: string;
  readonly sourceHash: string;
  readonly resultHash: string;
  readonly status: MissionArtifactStatus;
  readonly algorithmVersion: string;
}

export type MissionArtifactFamily = "execution" | "uncertainty" | "optimization";

export interface MissionArtifactRefs {
  readonly execution: readonly MissionArtifactRef[];
  readonly uncertainty: readonly MissionArtifactRef[];
  readonly optimization: readonly MissionArtifactRef[];
}

export interface MissionDecisionProvenance {
  readonly sourceArtifactId: string;
  readonly sourceResultHash: string;
  readonly candidateId: string;
  readonly algorithmVersion: string;
}

export interface MissionPlanDocument {
  readonly schemaVersion: typeof MISSION_PLAN_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly unitContext: UnitContext;
  readonly unitContextHash: string;
  readonly source: MissionSourceIdentity;
  readonly reference: MissionReferenceContext;
  readonly baseline: MissionBaseline;
  readonly engines: readonly EngineDefinition[];
  readonly spacecraft: readonly SpacecraftDefinition[];
  readonly maneuvers: readonly ManeuverNode[];
  readonly objectives: readonly MissionObjective[];
  readonly constraints: readonly MissionConstraint[];
  readonly predictions: readonly MissionPrediction[];
  readonly artifactRefs: MissionArtifactRefs;
  readonly decisionProvenance: MissionDecisionProvenance | null;
}

export type MissionPlanValidationResult =
  | { readonly ok: true; readonly value: MissionPlanDocument }
  | { readonly ok: false; readonly error: string };

export function hashMissionSourceIdentity(
  source: Omit<MissionSourceIdentity, "sourceHash"> & { readonly sourceHash?: string },
): string {
  return hashCanonical({
    version: MISSION_SOURCE_HASH_VERSION,
    experimentId: source.experimentId,
    studioId: source.studioId,
    lineageNodeId: source.lineageNodeId,
    experimentHash: source.experimentHash,
    studioHash: source.studioHash,
    timelineHash: source.timelineHash,
  });
}

export function hashMissionBaselineDefinition(definition: SimulationDefinition): string {
  if (validateSimulationDefinition(definition).length > 0) {
    throw new Error("Cannot hash an invalid mission baseline definition.");
  }
  return hashCanonical({ version: "mission-control.baseline-definition/1", definition });
}

export function validateMissionPlanDocument(value: unknown): MissionPlanValidationResult {
  const topKeys = [
    "schemaVersion", "id", "title", "revision", "createdAt", "updatedAt", "unitContext",
    "unitContextHash", "source", "reference", "baseline", "engines", "spacecraft", "maneuvers",
    "objectives", "constraints", "predictions", "artifactRefs", "decisionProvenance",
  ];
  if (!record(value) || !exactKeys(value, topKeys)) {
    return failure("Mission plan contains missing or unknown top-level fields.");
  }
  if (value.schemaVersion !== MISSION_PLAN_SCHEMA_VERSION || !identifier(value.id) ||
    !text(value.title, 200) || !safeNonNegativeInteger(value.revision) ||
    !isoDate(value.createdAt) || !isoDate(value.updatedAt)) {
    return failure("Mission plan identity, revision, or timestamps are invalid.");
  }
  const units = validateUnitContext(value.unitContext);
  if (!units.ok) return failure(units.error);
  const expectedUnitHash = unitContextHash(units.value);
  if (value.unitContextHash !== expectedUnitHash) {
    return failure("Mission plan unitContextHash does not match the persisted unit context.");
  }
  const source = parseSource(value.source);
  if (!source.ok) return source;
  const reference = parseReference(value.reference);
  if (!reference.ok) return reference;
  const baseline = parseBaseline(value.baseline);
  if (!baseline.ok) return baseline;
  const engines = parseBoundedArray(value.engines, MAX_SPACECRAFT_DEFINITIONS, (entry) =>
    validateEngineDefinition(entry, units.value), "engines");
  if (!engines.ok) return engines;
  const spacecraft = parseBoundedArray(value.spacecraft, MAX_SPACECRAFT_DEFINITIONS, (entry) =>
    validateSpacecraftDefinition(entry, units.value, expectedUnitHash), "spacecraft");
  if (!spacecraft.ok) return spacecraft;
  const maneuvers = parseBoundedArray(value.maneuvers, MAX_MANEUVER_NODES, validateManeuverNode, "maneuvers");
  if (!maneuvers.ok) return maneuvers;
  const objectives = parseBoundedArray(value.objectives, MAX_MISSION_OBJECTIVES, (entry) =>
    parseObjective(entry, units.value), "objectives");
  if (!objectives.ok) return objectives;
  const constraints = parseBoundedArray(value.constraints, MAX_MISSION_CONSTRAINTS, (entry) =>
    parseConstraint(entry, units.value), "constraints");
  if (!constraints.ok) return constraints;
  const predictions = parseBoundedArray(value.predictions, MAX_MISSION_PREDICTIONS, (entry) =>
    parsePrediction(entry, units.value), "predictions");
  if (!predictions.ok) return predictions;
  const artifactRefs = parseArtifactRefs(value.artifactRefs, source.value.sourceHash);
  if (!artifactRefs.ok) return artifactRefs;
  const decisionProvenance = parseDecisionProvenance(value.decisionProvenance);
  if (!decisionProvenance.ok) return decisionProvenance;

  const engineIds = uniqueIds(engines.value, "engine");
  if (!engineIds.ok) return engineIds;
  const spacecraftIds = uniqueIds(spacecraft.value, "spacecraft");
  if (!spacecraftIds.ok) return spacecraftIds;
  const bodyIds = new Set(baseline.value.snapshot.bodies.map((body) => body.id));
  for (const craft of spacecraft.value) {
    const engine = engines.value.find((candidate) => candidate.id === craft.engineId);
    const body = baseline.value.snapshot.bodies.find((candidate) => candidate.id === craft.bodyId);
    if (!engine || !body) return failure(`Spacecraft '${craft.id}' has an unresolved engine or body binding.`);
    const resolution = resolveSpacecraftPropulsion(craft, engine, units.value, body);
    if (!resolution.ok) return failure(`Spacecraft '${craft.id}' is invalid: ${resolution.error}`);
  }
  const maneuverIds = new Set<string>();
  let previousCoreStep = -1;
  let previousTime = -1;
  let previousSequence = -1;
  for (const maneuver of maneuvers.value) {
    if (maneuverIds.has(maneuver.id)) return failure(`Duplicate maneuver id '${maneuver.id}'.`);
    maneuverIds.add(maneuver.id);
    const craft = spacecraft.value.find((candidate) => candidate.id === maneuver.spacecraftId);
    if (!craft || craft.bodyId !== maneuver.bodyId || maneuver.unitContextHash !== expectedUnitHash) {
      return failure(`Maneuver '${maneuver.id}' has an unresolved spacecraft, body, or unit binding.`);
    }
    if (!bodyIds.has(maneuver.bodyId) ||
      (maneuver.frame.kind === "local-orbital" && !bodyIds.has(maneuver.frame.primaryBodyId))) {
      return failure(`Maneuver '${maneuver.id}' references a body absent from the baseline.`);
    }
    if (maneuver.coreStep < previousCoreStep || maneuver.simulationTime < previousTime ||
      maneuver.sequence <= previousSequence) {
      return failure("Maneuvers must be stored in strictly increasing sequence and monotonic core-step/time order.");
    }
    previousCoreStep = maneuver.coreStep;
    previousTime = maneuver.simulationTime;
    previousSequence = maneuver.sequence;
  }
  const objectiveIds = uniqueIds(objectives.value, "objective");
  if (!objectiveIds.ok) return objectiveIds;
  const constraintIds = uniqueIds(constraints.value, "constraint");
  if (!constraintIds.ok) return constraintIds;
  const predictionIds = uniqueIds(predictions.value, "prediction");
  if (!predictionIds.ok) return predictionIds;
  for (const item of [...objectives.value, ...constraints.value, ...predictions.value]) {
    if (item.bodyIds.some((id) => !bodyIds.has(id))) return failure(`Mission metric '${item.id}' references an unknown body.`);
  }
  for (const prediction of predictions.value) {
    if (prediction.maneuverId !== null && !maneuverIds.has(prediction.maneuverId)) {
      return failure(`Prediction '${prediction.id}' references an unknown maneuver.`);
    }
  }

  const document: MissionPlanDocument = {
    schemaVersion: MISSION_PLAN_SCHEMA_VERSION,
    id: value.id,
    title: value.title,
    revision: value.revision,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    unitContext: units.value,
    unitContextHash: expectedUnitHash,
    source: source.value,
    reference: reference.value,
    baseline: baseline.value,
    engines: engines.value,
    spacecraft: spacecraft.value,
    maneuvers: maneuvers.value,
    objectives: objectives.value,
    constraints: constraints.value,
    predictions: predictions.value,
    artifactRefs: artifactRefs.value,
    decisionProvenance: decisionProvenance.value,
  };
  const definitionHash = definitionHashFromValidated(document);
  if (document.artifactRefs.execution.some((ref) => ref.definitionHash !== definitionHash)) {
    return failure("Execution artifact definitionHash must match the current mission definition hash.");
  }
  return { ok: true, value: document };
}

export function hashMissionDefinition(document: MissionPlanDocument): string {
  const validation = validateMissionPlanDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return definitionHashFromValidated(validation.value);
}

export function cloneMissionPlanDocument(document: MissionPlanDocument): MissionPlanDocument {
  const validation = validateMissionPlanDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return deepClone(validation.value);
}

export function serializeMissionPlanDocument(document: MissionPlanDocument): string {
  const validation = validateMissionPlanDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  const textValue = JSON.stringify(validation.value);
  if (byteLength(textValue) > MAX_MISSION_PLAN_BYTES) throw new Error("Mission plan exceeds its serialized size bound.");
  return textValue;
}

export function parseMissionPlanDocumentText(textValue: string): MissionPlanValidationResult {
  if (byteLength(textValue) > MAX_MISSION_PLAN_BYTES) return failure("Mission plan import exceeds its serialized size bound.");
  let value: unknown;
  try {
    value = JSON.parse(textValue) as unknown;
  } catch {
    return failure("Mission plan import is not valid JSON.");
  }
  if (containsUnsafeKey(value)) return failure("Mission plan import contains an unsafe object key.");
  if (jsonDepth(value) > MAX_MISSION_PLAN_JSON_DEPTH) return failure("Mission plan import exceeds its nesting-depth bound.");
  return validateMissionPlanDocument(value);
}

export function attachMissionArtifactRef(
  document: MissionPlanDocument,
  family: MissionArtifactFamily,
  ref: MissionArtifactRef,
  expectedRevision: number,
  updatedAt = document.updatedAt,
): MissionPlanDocument {
  const current = cloneMissionPlanDocument(document);
  assertExpectedRevision(current, expectedRevision);
  const parsed = parseArtifactRef(ref, current.source.sourceHash);
  if (!parsed.ok) throw new Error(parsed.error);
  const existing = current.artifactRefs[family].find((entry) => entry.id === parsed.value.id);
  if (existing) {
    if (hashCanonical(existing) === hashCanonical(parsed.value)) return current;
    throw new Error(`Artifact ref '${parsed.value.id}' already exists with different immutable evidence.`);
  }
  if (current.artifactRefs[family].length >= MAX_MISSION_ARTIFACT_REFS_PER_FAMILY) {
    throw new Error(`Mission cannot retain more than ${MAX_MISSION_ARTIFACT_REFS_PER_FAMILY} ${family} artifact refs.`);
  }
  const candidate = {
    ...current,
    revision: current.revision + 1,
    updatedAt,
    artifactRefs: {
      ...current.artifactRefs,
      [family]: [...current.artifactRefs[family], parsed.value],
    },
  };
  return validateOrThrow(candidate);
}

export function replaceMissionArtifactRefs(
  document: MissionPlanDocument,
  refs: MissionArtifactRefs,
  expectedRevision: number,
  updatedAt = document.updatedAt,
): MissionPlanDocument {
  const current = cloneMissionPlanDocument(document);
  assertExpectedRevision(current, expectedRevision);
  return validateOrThrow({ ...current, revision: current.revision + 1, updatedAt, artifactRefs: refs });
}

function definitionHashFromValidated(document: MissionPlanDocument): string {
  return hashCanonical({
    version: MISSION_DEFINITION_HASH_VERSION,
    unitContext: document.unitContext,
    unitContextHash: document.unitContextHash,
    source: document.source,
    reference: document.reference,
    baseline: document.baseline,
    engines: document.engines,
    spacecraft: document.spacecraft,
    maneuvers: document.maneuvers,
    objectives: document.objectives,
    constraints: document.constraints,
    decisionProvenance: document.decisionProvenance,
  });
}

function parseSource(value: unknown): { ok: true; value: MissionSourceIdentity } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, [
    "experimentId", "studioId", "lineageNodeId", "experimentHash", "studioHash", "timelineHash", "sourceHash",
  ]) || !identifier(value.experimentId) || !nullableIdentifier(value.studioId) || !nullableIdentifier(value.lineageNodeId) ||
    !hash(value.experimentHash) || !nullableHash(value.studioHash) || !nullableHash(value.timelineHash) || !hash(value.sourceHash)) {
    return failure("Mission source identity is invalid.");
  }
  const source = value as unknown as MissionSourceIdentity;
  if (source.sourceHash !== hashMissionSourceIdentity(source)) return failure("Mission sourceHash does not match its source identities and hashes.");
  return { ok: true, value: { ...source } };
}

function parseReference(value: unknown): { ok: true; value: MissionReferenceContext } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["frame", "epoch", "provenance"])) return failure("Mission reference context is invalid.");
  const frame = validateReferenceFrame(value.frame);
  if (!frame.ok) return failure(frame.error);
  const epoch = validateReferenceEpoch(value.epoch);
  if (!epoch.ok) return failure(epoch.error);
  if (value.provenance === null) return { ok: true, value: { frame: frame.value, epoch: epoch.value, provenance: null } };
  const provenance = validateReferenceProvenance(value.provenance);
  if (!provenance.ok) return failure(provenance.error);
  return { ok: true, value: { frame: frame.value, epoch: epoch.value, provenance: provenance.value } };
}

function parseBaseline(value: unknown): { ok: true; value: MissionBaseline } | { ok: false; error: string } {
  if (!record(value) || !exactKeys(value, ["definition", "snapshot", "logicalStep", "definitionHash", "snapshotHash"]) ||
    !safeNonNegativeInteger(value.logicalStep) || !hash(value.definitionHash) || !hash(value.snapshotHash)) {
    return failure("Mission baseline envelope is invalid.");
  }
  if (validateSimulationDefinition(value.definition).length > 0 ||
    validateSimulationSnapshot(value.snapshot, value.definition).length > 0) {
    return failure("Mission baseline simulation definition or snapshot is invalid.");
  }
  const definition = value.definition as SimulationDefinition;
  const snapshot = value.snapshot as SimulationSnapshot;
  if (value.definitionHash !== hashMissionBaselineDefinition(definition) || value.snapshotHash !== hashSimulationSnapshot(snapshot)) {
    return failure("Mission baseline hashes do not match their persisted simulation state.");
  }
  return {
    ok: true,
    value: { definition: deepClone(definition), snapshot: deepClone(snapshot), logicalStep: value.logicalStep, definitionHash: value.definitionHash, snapshotHash: value.snapshotHash },
  };
}

function parseObjective(value: unknown, context: UnitContext) {
  if (!record(value) || !exactKeys(value, ["id", "kind", "metric", "bodyIds", "target", "weight"]) ||
    !identifier(value.id) || !objectiveKind(value.kind) || !missionMetric(value.metric) ||
    !bodyIdArray(value.bodyIds) || !Number.isFinite(value.weight) || (value.weight as number) <= 0) {
    return failure("Mission objective is invalid.");
  }
  const target = nullableMetricQuantity(value.target, value.metric, context);
  if (!target.ok || (value.kind === "target" && target.value === null)) return failure("Mission target objective requires a compatible target quantity.");
  return { ok: true as const, value: { id: value.id, kind: value.kind, metric: value.metric, bodyIds: [...value.bodyIds], target: target.value, weight: value.weight } as MissionObjective };
}

function parseConstraint(value: unknown, context: UnitContext) {
  if (!record(value) || !exactKeys(value, ["id", "metric", "bodyIds", "operator", "threshold"]) ||
    !identifier(value.id) || !missionMetric(value.metric) || !bodyIdArray(value.bodyIds) || !constraintOperator(value.operator)) {
    return failure("Mission constraint is invalid.");
  }
  const threshold = metricQuantity(value.threshold, value.metric, context);
  if (!threshold.ok) return threshold;
  return { ok: true as const, value: { id: value.id, metric: value.metric, bodyIds: [...value.bodyIds], operator: value.operator, threshold: threshold.value } as MissionConstraint };
}

function parsePrediction(value: unknown, context: UnitContext) {
  if (!record(value) || !exactKeys(value, [
    "id", "maneuverId", "metric", "bodyIds", "value", "reliability", "modelVersion", "assumptions", "failedAssumptions",
  ]) || !identifier(value.id) || !nullableIdentifier(value.maneuverId) || !missionMetric(value.metric) ||
    !bodyIdArray(value.bodyIds) || !reliability(value.reliability) || !version(value.modelVersion) ||
    !boundedTextArray(value.assumptions, MAX_MISSION_ASSUMPTIONS, 500) ||
    !boundedTextArray(value.failedAssumptions, MAX_MISSION_ASSUMPTIONS, 500)) {
    return failure("Mission prediction is invalid.");
  }
  const parsedValue = nullableMetricQuantity(value.value, value.metric, context);
  if (!parsedValue.ok) return parsedValue;
  if ((value.reliability === "unavailable" || value.reliability === "outside-reliable-conditions") && parsedValue.value !== null) {
    return failure("Unavailable or outside-reliable prediction must not retain a numeric value.");
  }
  return {
    ok: true as const,
    value: {
      id: value.id,
      maneuverId: value.maneuverId,
      metric: value.metric,
      bodyIds: [...value.bodyIds],
      value: parsedValue.value,
      reliability: value.reliability,
      modelVersion: value.modelVersion,
      assumptions: [...value.assumptions],
      failedAssumptions: [...value.failedAssumptions],
    } as MissionPrediction,
  };
}

function parseArtifactRefs(value: unknown, sourceHash: string) {
  if (!record(value) || !exactKeys(value, ["execution", "uncertainty", "optimization"])) return failure("Mission artifactRefs are invalid.");
  const result: Record<MissionArtifactFamily, MissionArtifactRef[]> = { execution: [], uncertainty: [], optimization: [] };
  const allIds = new Set<string>();
  for (const family of ["execution", "uncertainty", "optimization"] as const) {
    if (!Array.isArray(value[family]) || value[family].length > MAX_MISSION_ARTIFACT_REFS_PER_FAMILY) {
      return failure(`Mission ${family} artifact refs exceed their bound.`);
    }
    for (const candidate of value[family]) {
      const parsed = parseArtifactRef(candidate, sourceHash);
      if (!parsed.ok) return parsed;
      if (allIds.has(parsed.value.id)) return failure(`Duplicate mission artifact id '${parsed.value.id}'.`);
      allIds.add(parsed.value.id);
      result[family].push(parsed.value);
    }
  }
  return { ok: true as const, value: result as unknown as MissionArtifactRefs };
}

function parseArtifactRef(value: unknown, sourceHash: string) {
  if (!record(value) || !exactKeys(value, ["id", "definitionHash", "sourceHash", "resultHash", "status", "algorithmVersion"]) ||
    !identifier(value.id) || !hash(value.definitionHash) || value.sourceHash !== sourceHash || !hash(value.resultHash) ||
    !artifactStatus(value.status) || !version(value.algorithmVersion)) {
    return failure("Mission artifact ref is invalid or does not match the mission source.");
  }
  return { ok: true as const, value: { ...value } as unknown as MissionArtifactRef };
}

function parseDecisionProvenance(value: unknown) {
  if (value === null) return { ok: true as const, value: null };
  if (!record(value) || !exactKeys(value, ["sourceArtifactId", "sourceResultHash", "candidateId", "algorithmVersion"]) ||
    !identifier(value.sourceArtifactId) || !hash(value.sourceResultHash) || !identifier(value.candidateId) || !version(value.algorithmVersion)) {
    return failure("Mission decision provenance is invalid.");
  }
  return {
    ok: true as const,
    value: {
      sourceArtifactId: value.sourceArtifactId,
      sourceResultHash: value.sourceResultHash,
      candidateId: value.candidateId,
      algorithmVersion: value.algorithmVersion,
    } as MissionDecisionProvenance,
  };
}

function metricQuantity(value: unknown, metric: MissionMetric, context: UnitContext) {
  const parsed = validateUnitQualifiedScalar(value, context.customUnits);
  if (!parsed.ok || parsed.value.dimension !== metricDimension(metric)) return failure(`Mission ${metric} quantity has an incompatible dimension.`);
  return { ok: true as const, value: parsed.value };
}

function nullableMetricQuantity(value: unknown, metric: MissionMetric, context: UnitContext) {
  return value === null ? { ok: true as const, value: null } : metricQuantity(value, metric, context);
}

function metricDimension(metric: MissionMetric): DimensionId {
  switch (metric) {
    case "total-delta-v": case "arrival-speed-error": return "velocity";
    case "propellant-used": case "final-mass": return "mass";
    case "mission-duration": case "arrival-time-error": return "time";
    case "arrival-position-error": case "closest-approach": return "length";
  }
}

function parseBoundedArray<T>(value: unknown, maximum: number, parser: (candidate: unknown) => { ok: true; value: T } | { ok: false; error: string }, label: string) {
  if (!Array.isArray(value) || value.length > maximum) return failure(`Mission ${label} must be an array with at most ${maximum} entries.`);
  const parsed: T[] = [];
  for (const candidate of value) {
    const result = parser(candidate);
    if (!result.ok) return result;
    parsed.push(result.value);
  }
  return { ok: true as const, value: parsed };
}

function uniqueIds<T extends { readonly id: string }>(values: readonly T[], label: string) {
  const ids = values.map((value) => value.id);
  return new Set(ids).size === ids.length ? { ok: true as const, value: ids } : failure(`Mission ${label} ids must be unique.`);
}

function validateOrThrow(value: unknown): MissionPlanDocument {
  const result = validateMissionPlanDocument(value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function assertExpectedRevision(document: MissionPlanDocument, expectedRevision: number): void {
  if (!safeNonNegativeInteger(expectedRevision) || expectedRevision !== document.revision) {
    throw new Error(`Mission revision conflict: expected ${expectedRevision}, current ${document.revision}.`);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(value);
}

function nullableIdentifier(value: unknown): value is string | null { return value === null || identifier(value); }
function hash(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 240 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value); }
function nullableHash(value: unknown): value is string | null { return value === null || hash(value); }
function version(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 160 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value); }
function text(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function isoDate(value: unknown): value is string { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)); }
function safeNonNegativeInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function bodyIdArray(value: unknown): value is string[] { return Array.isArray(value) && value.length > 0 && value.length <= 16 && value.every(identifier) && new Set(value).size === value.length; }
function boundedTextArray(value: unknown, maximum: number, textMaximum: number): value is string[] { return Array.isArray(value) && value.length <= maximum && value.every((item) => text(item, textMaximum)); }
function objectiveKind(value: unknown): value is MissionObjective["kind"] { return value === "minimize" || value === "maximize" || value === "target"; }
function constraintOperator(value: unknown): value is MissionConstraint["operator"] { return ["less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal"].includes(String(value)); }
function missionMetric(value: unknown): value is MissionMetric { return ["total-delta-v", "propellant-used", "final-mass", "mission-duration", "arrival-time-error", "arrival-position-error", "arrival-speed-error", "closest-approach"].includes(String(value)); }
function reliability(value: unknown): value is MissionPrediction["reliability"] { return ["exact-discrete-state", "numerical-estimate", "analytical-estimate", "outside-reliable-conditions", "unavailable"].includes(String(value)); }
function artifactStatus(value: unknown): value is MissionArtifactStatus { return ["completed", "cancelled", "failed", "infeasible", "numerical-failure"].includes(String(value)); }
function failure(error: string): { ok: false; error: string } { return { ok: false, error }; }
function byteLength(value: string): number { return new TextEncoder().encode(value).byteLength; }
function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }

function containsUnsafeKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsUnsafeKey);
  if (!record(value)) return false;
  return Object.keys(value).some((key) => key === "__proto__" || key === "prototype" || key === "constructor" || containsUnsafeKey(value[key]));
}

function jsonDepth(value: unknown, depth = 0): number {
  if (Array.isArray(value)) return value.reduce((maximum, item) => Math.max(maximum, jsonDepth(item, depth + 1)), depth);
  if (!record(value)) return depth;
  return Object.values(value).reduce<number>((maximum, item) => Math.max(maximum, jsonDepth(item, depth + 1)), depth);
}
