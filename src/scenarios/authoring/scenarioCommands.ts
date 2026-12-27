import {
  cloneMissionPlanDocument,
  hashMissionBaselineDefinition,
  hashMissionSourceIdentity,
  type MissionConstraint,
  type MissionObjective,
  type MissionPlanDocument,
} from "../../missions/model";
import type { ManeuverNode } from "../../maneuvers";
import type { SimulationBody } from "../../simulation/core";
import { hashCanonical, hashSimulationSnapshot } from "../../simulation/replay";
import type { EngineDefinition, SpacecraftDefinition } from "../../spacecraft";
import {
  cloneScenarioDocument,
  reviseScenarioDocument,
  type ScenarioDocument,
  type ScenarioDocumentReference,
  type ScenarioHelperRegime,
  type ScenarioModelIdentity,
} from "../model";

export const MAX_SCENARIO_AUTHORING_HISTORY = 64;
export const SCENARIO_AUTHORING_COMMAND_SCHEMA_VERSION = 1 as const;
export const SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION = 1 as const;

export type ScenarioAuthoringCommand = { readonly schemaVersion: typeof SCENARIO_AUTHORING_COMMAND_SCHEMA_VERSION } & (
  | { readonly type: "update-metadata"; readonly title: string; readonly summary: string; readonly tags: readonly string[];
      readonly assumptions: readonly string[]; readonly limitations: readonly string[] }
  | { readonly type: "create-body"; readonly body: SimulationBody }
  | { readonly type: "update-body"; readonly body: SimulationBody }
  | { readonly type: "delete-body"; readonly bodyId: string }
  | { readonly type: "create-engine"; readonly engine: EngineDefinition }
  | { readonly type: "update-engine"; readonly engine: EngineDefinition }
  | { readonly type: "delete-engine"; readonly engineId: string }
  | { readonly type: "create-spacecraft"; readonly spacecraft: SpacecraftDefinition }
  | { readonly type: "update-spacecraft"; readonly spacecraft: SpacecraftDefinition }
  | { readonly type: "delete-spacecraft"; readonly spacecraftId: string }
  | { readonly type: "create-objective"; readonly objective: MissionObjective }
  | { readonly type: "update-objective"; readonly objective: MissionObjective }
  | { readonly type: "delete-objective"; readonly objectiveId: string }
  | { readonly type: "create-constraint"; readonly constraint: MissionConstraint }
  | { readonly type: "update-constraint"; readonly constraint: MissionConstraint }
  | { readonly type: "delete-constraint"; readonly constraintId: string }
  | { readonly type: "create-maneuver"; readonly maneuver: ManeuverNode }
  | { readonly type: "update-maneuver"; readonly maneuver: ManeuverNode }
  | { readonly type: "delete-maneuver"; readonly maneuverId: string }
  | { readonly type: "reorder-maneuvers"; readonly orderedIds: readonly string[] }
  | { readonly type: "replace-unit-reference-authority"; readonly missionPlan: MissionPlanDocument }
  | { readonly type: "replace-template-references"; readonly references: readonly ScenarioDocumentReference[] }
  | { readonly type: "replace-helper-references"; readonly references: readonly ScenarioDocumentReference[] }
  | { readonly type: "set-helper-regime"; readonly helperRegime: ScenarioHelperRegime }
);

export interface ScenarioAuthoringHistory {
  readonly schemaVersion: typeof SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION;
  readonly past: readonly ScenarioDocument[];
  readonly present: ScenarioDocument;
  readonly future: readonly ScenarioDocument[];
  readonly cancelled: boolean;
  readonly announcement: string;
}

export function createScenarioAuthoringHistory(document: ScenarioDocument): ScenarioAuthoringHistory {
  return {
    schemaVersion: SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION,
    past: [],
    present: cloneScenarioDocument(document),
    future: [],
    cancelled: false,
    announcement: `Editing ${document.title}.`,
  };
}

export function applyScenarioAuthoringCommand(
  document: ScenarioDocument,
  command: ScenarioAuthoringCommand,
  expectedRevision: number,
  expectedGeneration: number,
  updatedAt: string,
): ScenarioDocument {
  const current = cloneScenarioDocument(document);
  if (command.schemaVersion !== SCENARIO_AUTHORING_COMMAND_SCHEMA_VERSION) {
    throw new Error("Scenario authoring command schema version is unsupported.");
  }
  if (current.revision !== expectedRevision || current.generation !== expectedGeneration) {
    throw new Error(
      `Scenario authority conflict: expected revision/generation ${expectedRevision}/${expectedGeneration}, ` +
      `found ${current.revision}/${current.generation}.`,
    );
  }
  const transformed = transform(current, command, updatedAt);
  if (hashCanonical(transformed.candidate) === hashCanonical(withoutRevisionFields(current))) return current;
  return reviseScenarioDocument(
    current,
    transformed.candidate,
    expectedRevision,
    expectedGeneration,
    updatedAt,
    transformed.physicalChange,
  );
}

export function commitScenarioAuthoringCommand(
  history: ScenarioAuthoringHistory,
  command: ScenarioAuthoringCommand,
  updatedAt: string,
): ScenarioAuthoringHistory {
  const next = applyScenarioAuthoringCommand(
    history.present,
    command,
    history.present.revision,
    history.present.generation,
    updatedAt,
  );
  if (next.contentHash === history.present.contentHash) {
    return { ...history, cancelled: false, announcement: "No scenario change was committed." };
  }
  return {
    schemaVersion: SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION,
    past: [...history.past, cloneScenarioDocument(history.present)].slice(-MAX_SCENARIO_AUTHORING_HISTORY),
    present: next,
    future: [],
    cancelled: false,
    announcement: `Scenario revision ${next.revision} committed.`,
  };
}

export function undoScenarioAuthoring(history: ScenarioAuthoringHistory): ScenarioAuthoringHistory {
  const previous = history.past.at(-1);
  if (!previous) return { ...history, announcement: "Nothing to undo." };
  return {
    schemaVersion: SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION,
    past: history.past.slice(0, -1),
    present: cloneScenarioDocument(previous),
    future: [cloneScenarioDocument(history.present), ...history.future].slice(0, MAX_SCENARIO_AUTHORING_HISTORY),
    cancelled: false,
    announcement: `Restored scenario revision ${previous.revision}.`,
  };
}

export function redoScenarioAuthoring(history: ScenarioAuthoringHistory): ScenarioAuthoringHistory {
  const [next, ...remaining] = history.future;
  if (!next) return { ...history, announcement: "Nothing to redo." };
  return {
    schemaVersion: SCENARIO_AUTHORING_HISTORY_SCHEMA_VERSION,
    past: [...history.past, cloneScenarioDocument(history.present)].slice(-MAX_SCENARIO_AUTHORING_HISTORY),
    present: cloneScenarioDocument(next),
    future: remaining,
    cancelled: false,
    announcement: `Restored scenario revision ${next.revision}.`,
  };
}

export function cancelScenarioAuthoring(history: ScenarioAuthoringHistory): ScenarioAuthoringHistory {
  return { ...history, cancelled: true, announcement: "Scenario edit cancelled; no authority changed." };
}

function transform(
  current: ScenarioDocument,
  command: ScenarioAuthoringCommand,
  updatedAt: string,
): { candidate: ReturnType<typeof withoutRevisionFields>; physicalChange: boolean } {
  const base = withoutRevisionFields(current);
  switch (command.type) {
    case "update-metadata":
      return {
        candidate: {
          ...base,
          title: command.title,
          summary: command.summary,
          tags: [...command.tags],
          assumptions: [...command.assumptions],
          limitations: [...command.limitations],
        },
        physicalChange: false,
      };
    case "create-body":
      return planChange(base, replaceBody(base.missionPlan, command.body, "create", updatedAt));
    case "update-body":
      return planChange(base, replaceBody(base.missionPlan, command.body, "update", updatedAt));
    case "delete-body":
      return planChange(base, deleteBody(base.missionPlan, command.bodyId, updatedAt));
    case "create-engine":
      return planChange(base, replaceById(base.missionPlan, "engines", command.engine, "create", updatedAt));
    case "update-engine":
      return planChange(base, replaceById(base.missionPlan, "engines", command.engine, "update", updatedAt));
    case "delete-engine": {
      if (base.missionPlan.spacecraft.some((entry) => entry.engineId === command.engineId)) {
        throw new Error(`Engine '${command.engineId}' is still referenced by a spacecraft.`);
      }
      return planChange(base, deleteById(base.missionPlan, "engines", command.engineId, updatedAt));
    }
    case "create-spacecraft":
      return planChange(base, replaceById(base.missionPlan, "spacecraft", command.spacecraft, "create", updatedAt));
    case "update-spacecraft":
      return planChange(base, replaceById(base.missionPlan, "spacecraft", command.spacecraft, "update", updatedAt));
    case "delete-spacecraft": {
      if (base.missionPlan.maneuvers.some((entry) => entry.spacecraftId === command.spacecraftId)) {
        throw new Error(`Spacecraft '${command.spacecraftId}' is still referenced by a maneuver.`);
      }
      return planChange(base, deleteById(base.missionPlan, "spacecraft", command.spacecraftId, updatedAt));
    }
    case "create-objective":
      return planChange(base, replaceById(base.missionPlan, "objectives", command.objective, "create", updatedAt));
    case "update-objective":
      return planChange(base, replaceById(base.missionPlan, "objectives", command.objective, "update", updatedAt));
    case "delete-objective":
      return planChange(base, deleteById(base.missionPlan, "objectives", command.objectiveId, updatedAt));
    case "create-constraint":
      return planChange(base, replaceById(base.missionPlan, "constraints", command.constraint, "create", updatedAt));
    case "update-constraint":
      return planChange(base, replaceById(base.missionPlan, "constraints", command.constraint, "update", updatedAt));
    case "delete-constraint":
      return planChange(base, deleteById(base.missionPlan, "constraints", command.constraintId, updatedAt));
    case "create-maneuver":
      return planChange(base, replaceById(base.missionPlan, "maneuvers", command.maneuver, "create", updatedAt, true));
    case "update-maneuver":
      return planChange(base, replaceById(base.missionPlan, "maneuvers", command.maneuver, "update", updatedAt, true));
    case "delete-maneuver": {
      if (base.missionPlan.predictions.some((entry) => entry.maneuverId === command.maneuverId)) {
        throw new Error(`Maneuver '${command.maneuverId}' is still referenced by a prediction.`);
      }
      return planChange(base, deleteById(base.missionPlan, "maneuvers", command.maneuverId, updatedAt, true));
    }
    case "reorder-maneuvers": {
      if (new Set(command.orderedIds).size !== command.orderedIds.length ||
          command.orderedIds.length !== base.missionPlan.maneuvers.length ||
          command.orderedIds.some((id) => !base.missionPlan.maneuvers.some((entry) => entry.id === id))) {
        throw new Error("Maneuver reorder must name every current maneuver exactly once.");
      }
      const maneuvers = command.orderedIds.map((id, sequence) => ({
        ...base.missionPlan.maneuvers.find((entry) => entry.id === id)!,
        sequence,
      }));
      return planChange(base, resealMissionPlan({ ...base.missionPlan, maneuvers }, updatedAt, true));
    }
    case "replace-unit-reference-authority":
      return planChange(base, resealMissionPlan(command.missionPlan, updatedAt, true));
    case "replace-template-references":
      return { candidate: { ...base, templateRefs: command.references.map((entry) => ({ ...entry })) }, physicalChange: true };
    case "replace-helper-references":
      return { candidate: { ...base, helperRefs: command.references.map((entry) => ({ ...entry })) }, physicalChange: true };
    case "set-helper-regime": {
      const model: ScenarioModelIdentity = { ...base.model, helperRegime: command.helperRegime };
      return { candidate: { ...base, model }, physicalChange: true };
    }
  }
}

function planChange(
  base: ReturnType<typeof withoutRevisionFields>,
  missionPlan: MissionPlanDocument,
): { candidate: ReturnType<typeof withoutRevisionFields>; physicalChange: true } {
  return { candidate: { ...base, missionPlan }, physicalChange: true };
}

function replaceBody(
  plan: MissionPlanDocument,
  body: SimulationBody,
  mode: "create" | "update",
  updatedAt: string,
): MissionPlanDocument {
  const exists = plan.baseline.definition.bodies.some((entry) => entry.id === body.id);
  if ((mode === "create" && exists) || (mode === "update" && !exists)) {
    throw new Error(`Body '${body.id}' ${exists ? "already exists" : "does not exist"}.`);
  }
  const replace = (items: readonly SimulationBody[]) =>
    mode === "create" ? [...items, { ...body }] : items.map((entry) => entry.id === body.id ? { ...body } : entry);
  const definition = { ...plan.baseline.definition, bodies: replace(plan.baseline.definition.bodies) };
  const snapshot = { ...plan.baseline.snapshot, bodies: replace(plan.baseline.snapshot.bodies) };
  return resealMissionPlan({
    ...plan,
    baseline: {
      ...plan.baseline,
      definition,
      snapshot,
      definitionHash: hashMissionBaselineDefinition(definition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
  }, updatedAt, true, { definition, snapshot });
}

function deleteBody(plan: MissionPlanDocument, bodyId: string, updatedAt: string): MissionPlanDocument {
  if (!plan.baseline.definition.bodies.some((entry) => entry.id === bodyId)) throw new Error(`Body '${bodyId}' does not exist.`);
  if (plan.spacecraft.some((entry) => entry.bodyId === bodyId) ||
      plan.maneuvers.some((entry) => entry.bodyId === bodyId || (entry.frame.kind === "local-orbital" && entry.frame.primaryBodyId === bodyId)) ||
      [...plan.objectives, ...plan.constraints, ...plan.predictions].some((entry) => entry.bodyIds.includes(bodyId))) {
    throw new Error(`Body '${bodyId}' is still referenced by scenario authority.`);
  }
  const definition = { ...plan.baseline.definition, bodies: plan.baseline.definition.bodies.filter((entry) => entry.id !== bodyId) };
  const trails = { ...plan.baseline.snapshot.trails };
  delete trails[bodyId];
  const snapshot = {
    ...plan.baseline.snapshot,
    bodies: plan.baseline.snapshot.bodies.filter((entry) => entry.id !== bodyId),
    selectedBodyIds: plan.baseline.snapshot.selectedBodyIds.filter((id) => id !== bodyId),
    trails,
    eventDetectorState: {
      ...plan.baseline.snapshot.eventDetectorState,
      pairs: {},
      escapedBodyIds: plan.baseline.snapshot.eventDetectorState.escapedBodyIds.filter((id) => id !== bodyId),
      capturedBodyIds: plan.baseline.snapshot.eventDetectorState.capturedBodyIds.filter((id) => id !== bodyId),
    },
  };
  return resealMissionPlan({
    ...plan,
    baseline: {
      ...plan.baseline,
      definition,
      snapshot,
      definitionHash: hashMissionBaselineDefinition(definition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
  }, updatedAt, true, { definition, snapshot });
}

type IdentifiedMissionListKey = "engines" | "spacecraft" | "objectives" | "constraints" | "maneuvers";

function replaceById<K extends IdentifiedMissionListKey>(
  plan: MissionPlanDocument,
  key: K,
  value: MissionPlanDocument[K][number],
  mode: "create" | "update",
  updatedAt: string,
  timelineChanged = false,
): MissionPlanDocument {
  const entries = plan[key] as readonly { readonly id: string }[];
  const exists = entries.some((entry) => entry.id === value.id);
  if ((mode === "create" && exists) || (mode === "update" && !exists)) {
    throw new Error(`${key} entry '${value.id}' ${exists ? "already exists" : "does not exist"}.`);
  }
  const next = mode === "create" ? [...entries, value] : entries.map((entry) => entry.id === value.id ? value : entry);
  return resealMissionPlan({ ...plan, [key]: next } as unknown as MissionPlanDocument, updatedAt, timelineChanged);
}

function deleteById<K extends IdentifiedMissionListKey>(
  plan: MissionPlanDocument,
  key: K,
  id: string,
  updatedAt: string,
  timelineChanged = false,
): MissionPlanDocument {
  const entries = plan[key] as readonly { readonly id: string }[];
  if (!entries.some((entry) => entry.id === id)) throw new Error(`${key} entry '${id}' does not exist.`);
  return resealMissionPlan({ ...plan, [key]: entries.filter((entry) => entry.id !== id) } as unknown as MissionPlanDocument, updatedAt, timelineChanged);
}

function resealMissionPlan(
  input: MissionPlanDocument,
  updatedAt: string,
  timelineChanged = false,
  baseline?: Pick<MissionPlanDocument["baseline"], "definition" | "snapshot">,
): MissionPlanDocument {
  const sourceBase = {
    ...input.source,
    experimentHash: baseline ? hashCanonical(baseline) : input.source.experimentHash,
    timelineHash: timelineChanged ? hashCanonical(input.maneuvers) : input.source.timelineHash,
  };
  const source = { ...sourceBase, sourceHash: hashMissionSourceIdentity(sourceBase) };
  return cloneMissionPlanDocument({
    ...input,
    revision: input.revision + 1,
    updatedAt,
    source,
    predictions: [],
    artifactRefs: { execution: [], uncertainty: [], optimization: [] },
    decisionProvenance: null,
  });
}

function withoutRevisionFields(document: ScenarioDocument) {
  const candidate = { ...document } as unknown as Record<string, unknown>;
  delete candidate.revision;
  delete candidate.generation;
  delete candidate.updatedAt;
  delete candidate.downstream;
  delete candidate.scientificDefinitionHash;
  delete candidate.contentHash;
  return candidate as unknown as Omit<
    ScenarioDocument,
    "revision" | "generation" | "updatedAt" | "downstream" | "scientificDefinitionHash" | "contentHash"
  >;
}
