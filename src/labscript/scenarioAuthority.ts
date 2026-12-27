import { hashCanonical } from "../simulation/replay";
import { hashMissionBaselineDefinition, hashMissionDefinition, type MissionPlanDocument } from "../missions/model";
import { createSimulationSnapshot, type SimulationBody } from "../simulation/core";
import { hashSimulationSnapshot } from "../simulation/replay";
import {
  cloneScenarioDocument,
  createScenarioDocument,
  validateScenarioDocument,
  type ScenarioDocument,
  type ScenarioDocumentReference,
} from "../scenarios/model";
import type { ScenarioRepository } from "../scenarios/persistence";
import type { CompiledLabScriptOperation } from "./compiler";
import type { LabScriptTransactionAdapter } from "./executor";

export interface ScenarioLabScriptLinkedRequest {
  readonly kind: "study" | "report" | "report-layout" | "book" | "package" | "checkpoint" | "comparison" | "sweep";
  readonly id: string;
  readonly operation: string;
  readonly definition: unknown;
  readonly requestHash: string;
}

export interface ScenarioLabScriptState {
  readonly revision: number;
  readonly scenario: ScenarioDocument | null;
  readonly draft?: ScenarioLabScriptCompositionDraft | null;
  readonly pendingUnits?: { readonly contextId: string; readonly contextHash: string } | null;
  readonly linkedRequests?: readonly ScenarioLabScriptLinkedRequest[];
}

export interface ScenarioLabScriptCompositionDraft {
  readonly id: string;
  readonly definition: Readonly<Record<string, unknown>>;
  readonly units: { readonly contextId: string; readonly contextHash: string } | null;
  readonly missionPlan: MissionPlanDocument | null;
  readonly expectedMissionDefinitionHash: string | null;
  readonly bodies: readonly SimulationBody[];
  readonly engines: MissionPlanDocument["engines"];
  readonly spacecraft: MissionPlanDocument["spacecraft"];
  readonly objectives: MissionPlanDocument["objectives"];
  readonly constraints: MissionPlanDocument["constraints"];
  readonly maneuvers: MissionPlanDocument["maneuvers"];
  readonly templateRefs: readonly ScenarioDocumentReference[];
}

export interface ScenarioLabScriptAuthority {
  readonly profileId: string;
  readonly repositoryId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly workspaceGeneration: number;
  readonly registryHash: string;
  readonly outputGeneration: number;
}

export interface ScenarioLabScriptAtomicTransactionInput {
  readonly scenario: ScenarioDocument;
  readonly expectedRevision: number;
  readonly expectedGeneration: number | null;
  readonly linkedRequests: readonly ScenarioLabScriptLinkedRequest[];
  readonly compiledHash: string;
  readonly authorityHash: string;
}

export interface CreateScenarioLabScriptAdapterOptions {
  readonly repository: ScenarioRepository;
  readonly expectedAuthority: ScenarioLabScriptAuthority;
  readonly currentAuthority: () => ScenarioLabScriptAuthority;
  readonly resolveScenario: (id: string, contentHash: string) => ScenarioDocument | null;
  readonly commitTransaction?: (input: ScenarioLabScriptAtomicTransactionInput) => Promise<{
    readonly revision: number;
    readonly scenarioContentHash: string;
    readonly linkedCommitHash: string;
  }>;
}

export function createScenarioLabScriptTransactionAdapter(
  options: CreateScenarioLabScriptAdapterOptions,
): LabScriptTransactionAdapter<ScenarioLabScriptState> {
  const expectedHash = authorityHash(options.expectedAuthority);
  if (options.expectedAuthority.repositoryId !== options.repository.repositoryId) {
    throw new Error("LabScript scenario adapter repository authority is incompatible.");
  }
  return {
    apply(candidate, operation) {
      return applyOperation(cloneState(candidate), operation, options);
    },
    validate(candidate) {
      if (!Number.isSafeInteger(candidate.revision) || candidate.revision < 0 ||
          (candidate.scenario === null && candidate.draft == null)) {
        return { ok: false, error: "LabScript scenario candidate lacks bounded scenario authority." };
      }
      let assembled: ScenarioDocument;
      try {
        assembled = assembleScenarioCandidate(candidate);
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "LabScript Scenario draft assembly failed." };
      }
      const validated = validateScenarioDocument(assembled);
      if (!validated.ok) return { ok: false, error: validated.error };
      const requests = candidate.linkedRequests ?? [];
      if (requests.length > 64 || requests.some((request) => request.requestHash !== requestHash(request))) {
        return { ok: false, error: "LabScript linked-document staging is forged or exceeds its bound." };
      }
      return { ok: true };
    },
    async commitAtomically(input) {
      if (authorityHash(options.currentAuthority()) !== expectedHash) {
        return { ok: false, error: "LabScript scenario commit refused stale profile/repository/storage/workspace/registry/output authority." };
      }
      if (input.expectedRevision !== input.candidate.revision ||
          hashCanonical(input.candidate) !== input.candidateHash || !/^fnv1a32:[0-9a-f]{8}$/u.test(input.compiledHash)) {
        return { ok: false, error: "LabScript scenario commit candidate or compare-and-swap revision is invalid." };
      }
      try {
        const candidate = assembleScenarioCandidate(input.candidate);
        const existing = await options.repository.get(candidate.id);
        if (input.candidate.draft && existing) {
          return { ok: false, error: "LabScript Scenario create refused an existing exact document." };
        }
        const scenario = existing ? cloneScenarioDocument(candidate) : normalizeComposedScenario(candidate);
        const requests = input.candidate.linkedRequests ?? [];
        if (requests.length > 0 && !options.commitTransaction) {
          return { ok: false, error: "LabScript linked requests require one configured atomic Scenario transaction boundary." };
        }
        if (options.commitTransaction) {
          const committed = await options.commitTransaction({
            scenario,
            expectedRevision: existing?.revision ?? input.expectedRevision,
            expectedGeneration: existing?.generation ?? null,
            linkedRequests: requests,
            compiledHash: input.compiledHash,
            authorityHash: expectedHash,
          });
          return {
            ok: true,
            revision: committed.revision,
            committedHash: hashCanonical({
              version: "scenario-foundry.labscript-atomic-commit/1",
              compiledHash: input.compiledHash,
              scenarioContentHash: committed.scenarioContentHash,
              linkedCommitHash: committed.linkedCommitHash,
              authorityHash: expectedHash,
            }),
          };
        }
        const saved = await options.repository.save(
          scenario,
          existing?.revision ?? null,
          existing?.generation ?? null,
        );
        return {
          ok: true,
          revision: saved.revision,
          committedHash: hashCanonical({
            version: "scenario-foundry.labscript-commit/2",
            compiledHash: input.compiledHash,
            scenarioContentHash: saved.contentHash,
            authorityHash: expectedHash,
          }),
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "LabScript scenario repository commit failed." };
      }
    },
  };
}

function applyOperation(
  candidate: ScenarioLabScriptState,
  operation: CompiledLabScriptOperation,
  options: CreateScenarioLabScriptAdapterOptions,
): ScenarioLabScriptState {
  if (operation.statementKind === "units") return applyUnits(candidate, operation);
  if (operation.effect.kind !== "document-operation") {
    throw new Error(`Scenario transaction refuses unrelated '${operation.statementKind}' effects.`);
  }
  const payload = requirePayload(operation);
  if (operation.statementKind === "scenario") return applyScenario(candidate, operation, payload, options);
  if (["study", "report", "report-layout", "book", "package", "checkpoint", "comparison", "sweep"].includes(operation.statementKind)) {
    return stageLinkedRequest(candidate, operation, payload);
  }
  const draft = requireDraft(candidate);
  if (!draft.units || (operation.statementKind !== "reference" && !draft.missionPlan)) {
    throw new Error(`Scenario LabScript '${operation.statementKind}' requires units and reference authority first.`);
  }
  return { ...candidate, draft: applyDraftOperation(draft, operation, payload) };
}

function applyUnits(candidate: ScenarioLabScriptState, operation: CompiledLabScriptOperation): ScenarioLabScriptState {
  if (operation.effect.kind !== "host-action" || operation.effect.action !== "units") {
    throw new Error("Scenario LabScript units effect is incompatible.");
  }
  const payload = requireRecord(operation.effect.value, "units payload");
  if (typeof payload.contextId !== "string" || typeof payload.contextHash !== "string") {
    throw new Error("Scenario LabScript units statement is malformed.");
  }
  if (operation.effect.value && operation.effect.action !== "units") throw new Error("Scenario LabScript units action is invalid.");
  const units = { contextId: payload.contextId, contextHash: payload.contextHash };
  if (candidate.draft) {
    if (candidate.draft.units !== null) throw new Error("Scenario LabScript duplicate units create is not allowed.");
    return { ...candidate, draft: { ...candidate.draft, units } };
  }
  if (candidate.scenario) {
    if (units.contextId !== candidate.scenario.missionPlan.unitContext.id || units.contextHash !== candidate.scenario.missionPlan.unitContextHash) {
      throw new Error("Scenario LabScript units statement does not match resolved Scenario authority.");
    }
    return candidate;
  }
  if (candidate.pendingUnits) throw new Error("Scenario LabScript duplicate units create is not allowed.");
  return { ...candidate, pendingUnits: units };
}

function applyScenario(
  candidate: ScenarioLabScriptState,
  operation: CompiledLabScriptOperation,
  payload: Record<string, unknown>,
  options: CreateScenarioLabScriptAdapterOptions,
): ScenarioLabScriptState {
  if (operation.effect.kind !== "document-operation" || typeof payload.id !== "string") {
    throw new Error("Scenario LabScript payload is invalid.");
  }
  if (operation.effect.operation === "remove") {
    if (candidate.scenario?.id !== payload.id && candidate.draft?.id !== payload.id) {
      throw new Error(`Scenario '${payload.id}' is not the current candidate.`);
    }
    return { ...candidate, scenario: null, draft: null };
  }
  let composed: ScenarioDocument | null = null;
  if (record(payload.definition)) {
    if (operation.effect.operation !== "create" || candidate.scenario !== null || candidate.draft != null) {
      throw new Error("Scenario LabScript create requires an empty isolated candidate and exact create lifecycle.");
    }
    return {
      ...candidate,
      draft: {
        id: payload.id,
        definition: structuredClone(payload.definition),
        units: candidate.pendingUnits ?? null,
        missionPlan: null,
        expectedMissionDefinitionHash: null,
        bodies: [],
        engines: [],
        spacecraft: [],
        objectives: [],
        constraints: [],
        maneuvers: [],
        templateRefs: [],
      },
    };
  } else if (typeof payload.contentHash === "string") {
    composed = options.resolveScenario(payload.id, payload.contentHash);
  }
  const validated = validateScenarioDocument(composed);
  if (!validated.ok || validated.value.id !== payload.id) {
    throw new Error(validated.ok ? "Scenario LabScript payload id does not match its definition." : "Scenario LabScript exact scenario definition is unavailable or incompatible.");
  }
  if (typeof payload.contentHash === "string" && validated.value.contentHash !== payload.contentHash) {
    throw new Error("Scenario LabScript resolved content hash is stale or forged.");
  }
  if (operation.effect.operation === "create" && candidate.scenario !== null) throw new Error("Scenario LabScript create requires an empty isolated candidate.");
  if (operation.effect.operation === "replace" && candidate.scenario?.id !== validated.value.id) {
    throw new Error("Scenario LabScript replace requires matching current identity.");
  }
  if (candidate.pendingUnits && (candidate.pendingUnits.contextId !== validated.value.missionPlan.unitContext.id ||
      candidate.pendingUnits.contextHash !== validated.value.missionPlan.unitContextHash)) {
    throw new Error("Scenario LabScript resolved Scenario does not match established unit authority.");
  }
  return { ...candidate, scenario: cloneScenarioDocument(validated.value), draft: null };
}

function applyDraftOperation(
  draft: ScenarioLabScriptCompositionDraft,
  operation: CompiledLabScriptOperation,
  payload: Record<string, unknown>,
): ScenarioLabScriptCompositionDraft {
  if (operation.effect.kind !== "document-operation") throw new Error("Scenario draft operation is incompatible.");
  const id = String(payload.id ?? "");
  const action = operation.effect.operation;
  const definition = payload.definition;
  if (operation.statementKind === "reference") {
    assertLifecycle(action, draft.missionPlan !== null, "reference", id, ["create"], ["replace", "update"], ["remove", "delete"]);
    if (action === "remove" || action === "delete") {
      if (draft.bodies.length || draft.engines.length || draft.spacecraft.length || draft.objectives.length ||
          draft.constraints.length || draft.maneuvers.length) {
        throw new Error("Scenario reference authority cannot be removed while dependent physical definitions exist.");
      }
      return { ...draft, missionPlan: null, expectedMissionDefinitionHash: null };
    }
    if (!record(definition) || !record(definition.missionPlan) || typeof definition.expectedMissionDefinitionHash !== "string") {
      throw new Error("Scenario reference statement requires a blank bounded mission scaffold and expected final hash.");
    }
    const validation = validateScenarioDocument(createScenarioFromDraft({
      ...draft,
      missionPlan: definition.missionPlan as unknown as MissionPlanDocument,
      expectedMissionDefinitionHash: definition.expectedMissionDefinitionHash,
    }, false));
    if (!validation.ok) throw new Error(`Scenario reference scaffold is invalid: ${validation.error}`);
    const plan = validation.value.missionPlan;
    if (plan.baseline.snapshot.bodies.length || plan.baseline.definition.bodies.length || plan.engines.length ||
        plan.spacecraft.length || plan.objectives.length || plan.constraints.length || plan.maneuvers.length) {
      throw new Error("Scenario reference scaffold must be genuinely blank; source mission content may not be preloaded.");
    }
    if (!draft.units || draft.units.contextId !== plan.unitContext.id || draft.units.contextHash !== plan.unitContextHash) {
      throw new Error("Scenario reference scaffold does not match the established unit authority.");
    }
    return { ...draft, missionPlan: plan, expectedMissionDefinitionHash: definition.expectedMissionDefinitionHash };
  }
  if (operation.statementKind === "template") {
    const references = record(definition) && Array.isArray(definition.references) ? definition.references as ScenarioDocumentReference[] : [];
    assertLifecycle(action, draft.templateRefs.length > 0, "template", id, ["create"], ["replace", "update"], ["remove", "delete"]);
    return { ...draft, templateRefs: action === "remove" || action === "delete" ? [] : structuredClone(references) };
  }
  if (operation.statementKind === "maneuver" && action === "reorder") {
    const orderedIds = record(definition) && Array.isArray(definition.orderedIds) ? definition.orderedIds : [];
    if (orderedIds.length !== draft.maneuvers.length || new Set(orderedIds).size !== orderedIds.length ||
        orderedIds.some((candidate) => typeof candidate !== "string" || !draft.maneuvers.some((entry) => entry.id === candidate))) {
      throw new Error("Scenario maneuver reorder must name every staged maneuver exactly once.");
    }
    return { ...draft, maneuvers: orderedIds.map((candidate, sequence) => ({
      ...draft.maneuvers.find((entry) => entry.id === candidate)!, sequence,
    })) };
  }
  const family = draftFamily(operation.statementKind);
  const current = draft[family] as readonly { readonly id: string }[];
  const exists = current.some((entry) => entry.id === id);
  assertLifecycle(action, exists, operation.statementKind, id, createActions(operation.statementKind),
    ["update", "replace"], removeActions(operation.statementKind));
  if (removeActions(operation.statementKind).includes(action)) {
    assertRemovalDependencies(draft, operation.statementKind, id);
    return { ...draft, [family]: current.filter((entry) => entry.id !== id) };
  }
  if (!record(definition) || definition.id !== id) {
    throw new Error(`Scenario ${operation.statementKind} definition must retain exact identity '${id}'.`);
  }
  const next = exists
    ? current.map((entry) => entry.id === id ? structuredClone(definition) as never : entry)
    : [...current, structuredClone(definition) as never];
  const updated = { ...draft, [family]: next } as ScenarioLabScriptCompositionDraft;
  validateDraftDependencies(updated, operation.statementKind, id);
  return updated;
}

function assembleScenarioCandidate(candidate: ScenarioLabScriptState): ScenarioDocument {
  if (candidate.scenario) return cloneScenarioDocument(candidate.scenario);
  if (!candidate.draft) throw new Error("Scenario LabScript candidate has no isolated draft.");
  return createScenarioFromDraft(candidate.draft, true);
}

function createScenarioFromDraft(draft: ScenarioLabScriptCompositionDraft, enforceFinalHash: boolean): ScenarioDocument {
  if (!draft.units || !draft.missionPlan || !draft.expectedMissionDefinitionHash) {
    throw new Error("Scenario LabScript draft requires exact units and blank reference authority before assembly.");
  }
  const baselineDefinition = { ...draft.missionPlan.baseline.definition, bodies: structuredClone(draft.bodies) };
  const baselineSnapshot = createSimulationSnapshot(
    baselineDefinition,
    draft.missionPlan.baseline.snapshot.selectedBodyIds,
    { time: draft.missionPlan.baseline.snapshot.time, step: draft.missionPlan.baseline.snapshot.step },
  );
  const missionPlan = {
    ...draft.missionPlan,
    baseline: {
      ...draft.missionPlan.baseline,
      definition: baselineDefinition,
      snapshot: baselineSnapshot,
      definitionHash: hashMissionBaselineDefinition(baselineDefinition),
      snapshotHash: hashSimulationSnapshot(baselineSnapshot),
    },
    engines: structuredClone(draft.engines),
    spacecraft: structuredClone(draft.spacecraft),
    objectives: structuredClone(draft.objectives),
    constraints: structuredClone(draft.constraints),
    maneuvers: structuredClone(draft.maneuvers),
  } as MissionPlanDocument;
  const missionDefinitionHash = hashMissionDefinition(missionPlan);
  if (enforceFinalHash && missionDefinitionHash !== draft.expectedMissionDefinitionHash) {
    throw new Error("Scenario LabScript composed mission definition does not match its declared final reference authority.");
  }
  const definition = draft.definition;
  if (typeof definition.title !== "string" || typeof definition.summary !== "string" ||
      typeof definition.createdAt !== "string" || !record(definition.source) || !record(definition.model)) {
    throw new Error("Scenario LabScript draft metadata is incomplete.");
  }
  return createScenarioDocument({
    id: draft.id,
    title: definition.title,
    summary: definition.summary,
    tags: Array.isArray(definition.tags) ? definition.tags as string[] : [],
    source: definition.source as unknown as ScenarioDocument["source"],
    assumptions: Array.isArray(definition.assumptions) ? definition.assumptions as string[] : [],
    limitations: Array.isArray(definition.limitations) ? definition.limitations as string[] : [],
    createdAt: definition.createdAt,
    model: definition.model as unknown as ScenarioDocument["model"],
    missionPlan,
    templateRefs: draft.templateRefs,
    helperRefs: Array.isArray(definition.helperRefs) ? definition.helperRefs as ScenarioDocumentReference[] : [],
    linkedDocuments: Array.isArray(definition.linkedDocuments) ? definition.linkedDocuments as ScenarioDocumentReference[] : [],
  });
}

function assertLifecycle(
  action: string,
  exists: boolean,
  kind: string,
  id: string,
  create: readonly string[],
  update: readonly string[],
  remove: readonly string[],
): void {
  if (![...create, ...update, ...remove].includes(action)) {
    throw new Error(`Scenario ${kind} '${id}' uses unsupported lifecycle action '${action}'.`);
  }
  if (create.includes(action) && exists) throw new Error(`Scenario ${kind} '${id}' duplicate create is not allowed.`);
  if ((update.includes(action) || remove.includes(action)) && !exists) {
    throw new Error(`Scenario ${kind} '${id}' ${action} requires an existing staged definition.`);
  }
}

type DraftCollection = "bodies" | "engines" | "spacecraft" | "objectives" | "constraints" | "maneuvers";

function draftFamily(kind: string): DraftCollection {
  switch (kind) {
    case "body": return "bodies";
    case "engine": return "engines";
    case "spacecraft": return "spacecraft";
    case "objective": return "objectives";
    case "constraint": return "constraints";
    case "maneuver": return "maneuvers";
    default: throw new Error(`Scenario transaction refuses unsupported '${kind}' composition effect.`);
  }
}

function createActions(kind: string): readonly string[] {
  if (kind === "spacecraft") return ["create", "attach"];
  if (kind === "maneuver") return ["create", "add"];
  return ["create"];
}

function removeActions(kind: string): readonly string[] {
  if (kind === "spacecraft") return ["remove", "delete", "detach"];
  return ["remove", "delete"];
}

function assertRemovalDependencies(draft: ScenarioLabScriptCompositionDraft, kind: string, id: string): void {
  if (kind === "body" && (draft.spacecraft.some((entry) => entry.bodyId === id) ||
      draft.maneuvers.some((entry) => entry.bodyId === id) ||
      draft.objectives.some((entry) => entry.bodyIds.includes(id)) ||
      draft.constraints.some((entry) => entry.bodyIds.includes(id)))) {
    throw new Error(`Scenario body '${id}' is still referenced by a spacecraft, maneuver, objective, or constraint.`);
  }
  if (kind === "engine" && draft.spacecraft.some((entry) => entry.engineId === id)) {
    throw new Error(`Scenario engine '${id}' is still referenced by a spacecraft.`);
  }
  if (kind === "spacecraft" && draft.maneuvers.some((entry) => entry.spacecraftId === id)) {
    throw new Error(`Scenario spacecraft '${id}' is still referenced by a maneuver.`);
  }
}

function validateDraftDependencies(draft: ScenarioLabScriptCompositionDraft, kind: string, id: string): void {
  if (kind === "spacecraft") {
    const craft = draft.spacecraft.find((entry) => entry.id === id)!;
    if (!draft.bodies.some((entry) => entry.id === craft.bodyId) || !draft.engines.some((entry) => entry.id === craft.engineId)) {
      throw new Error(`Scenario spacecraft '${id}' requires its body and engine to be staged first.`);
    }
  }
  if (kind === "maneuver") {
    const maneuver = draft.maneuvers.find((entry) => entry.id === id)!;
    if (!draft.bodies.some((entry) => entry.id === maneuver.bodyId) ||
        !draft.spacecraft.some((entry) => entry.id === maneuver.spacecraftId)) {
      throw new Error(`Scenario maneuver '${id}' requires its body and spacecraft to be staged first.`);
    }
  }
  if (kind === "objective" || kind === "constraint") {
    const entry = (kind === "objective" ? draft.objectives : draft.constraints).find((candidate) => candidate.id === id)!;
    if (entry.bodyIds.some((bodyId) => !draft.bodies.some((body) => body.id === bodyId))) {
      throw new Error(`Scenario ${kind} '${id}' references a body that has not been staged.`);
    }
  }
}

function stageLinkedRequest(
  candidate: ScenarioLabScriptState,
  operation: CompiledLabScriptOperation,
  payload: Record<string, unknown>,
): ScenarioLabScriptState {
  const kind = operation.statementKind as ScenarioLabScriptLinkedRequest["kind"];
  const id = String(payload.id ?? "");
  const base = { kind, id, operation: operation.effect.kind === "document-operation" ? operation.effect.operation : "create", definition: payload };
  const request = { ...base, requestHash: hashCanonical({ version: "scenario-foundry.labscript-linked-request/1", request: base }) };
  return { ...candidate, linkedRequests: [...(candidate.linkedRequests ?? []), request] };
}

function normalizeComposedScenario(document: ScenarioDocument): ScenarioDocument {
  return createScenarioDocument({
    id: document.id,
    title: document.title,
    summary: document.summary,
    tags: document.tags,
    source: document.source,
    cloneProvenance: document.cloneProvenance,
    assumptions: document.assumptions,
    limitations: document.limitations,
    availability: document.availability,
    mutability: document.mutability,
    createdAt: document.createdAt,
    model: document.model,
    missionPlan: document.missionPlan,
    templateRefs: document.templateRefs,
    helperRefs: document.helperRefs,
    linkedDocuments: document.linkedDocuments,
  });
}

function requestHash(request: ScenarioLabScriptLinkedRequest): string {
  const base = { ...request } as { requestHash?: string };
  delete base.requestHash;
  return hashCanonical({ version: "scenario-foundry.labscript-linked-request/1", request: base });
}

function requirePayload(operation: CompiledLabScriptOperation): Record<string, unknown> {
  return requireRecord(operation.effect.kind === "document-operation" ? operation.effect.value :
    operation.effect.kind === "host-action" ? operation.effect.value : null, "operation payload");
}

function requireDraft(candidate: ScenarioLabScriptState): ScenarioLabScriptCompositionDraft {
  if (!candidate.draft || candidate.scenario) {
    throw new Error("Scenario LabScript authoring statement requires one genuinely blank isolated composition draft.");
  }
  return structuredClone(candidate.draft);
}

function authorityHash(authority: ScenarioLabScriptAuthority): string {
  return hashCanonical({ version: "scenario-foundry.labscript-authority/1", authority });
}

function cloneState(value: ScenarioLabScriptState): ScenarioLabScriptState {
  return {
    revision: value.revision,
    scenario: value.scenario ? cloneScenarioDocument(value.scenario) : null,
    draft: value.draft ? structuredClone(value.draft) : null,
    pendingUnits: value.pendingUnits ? { ...value.pendingUnits } : null,
    linkedRequests: value.linkedRequests?.map((request) => structuredClone(request)),
  };
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!record(value)) throw new Error(`Scenario LabScript ${label} is invalid.`);
  return value;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
