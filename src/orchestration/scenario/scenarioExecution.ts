import {
  compileManeuverSchedule,
  hashManeuverCompilerScientificInputs,
  type CompiledManeuverCommand,
  type CompiledManeuverLedgerEntry,
} from "../../maneuvers";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  executeMission,
  executeMissionSynchronously,
  hashMissionSchedule,
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionExecutionResult,
  type MissionExecutorOptions,
  type MissionExecutionInput,
} from "../../missions/execution";
import { hashMissionDefinition } from "../../missions/model";
import {
  advanceSimulationMicrosteps,
  applySimulationCommand,
  type SimulationDefinition,
  type SimulationSnapshot,
} from "../../simulation/core";
import { hashCanonical } from "../../simulation/replay";
import { resolveSpacecraftPropulsion } from "../../spacecraft";
import { toSimulationScalar } from "../../units";
import { cloneScenarioDocument, type ScenarioDocument } from "../../scenarios/model";

export const SCENARIO_EXECUTION_COMPILER_VERSION = "scenario-foundry.execution-compiler/1" as const;
export const SCENARIO_EXECUTION_AUTHORITY_SCHEMA_VERSION = 1 as const;
export const SCENARIO_BRANCH_SCHEMA_VERSION = 1 as const;
export const SCENARIO_COMPARISON_SCHEMA_VERSION = 1 as const;
export const SCENARIO_EXECUTION_SOURCE_SCHEMA_VERSION = 1 as const;

export interface ScenarioExecutionAuthority {
  readonly schemaVersion: typeof SCENARIO_EXECUTION_AUTHORITY_SCHEMA_VERSION;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly scenarioScientificDefinitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitContextHash: string;
  readonly executionInput: MissionExecutionInput;
  readonly compilerLedger: readonly CompiledManeuverLedgerEntry[];
  readonly nodeCompilerHashes: readonly string[];
  readonly authorityHash: string;
}

export interface ScenarioExecutionBranch {
  readonly schemaVersion: typeof SCENARIO_BRANCH_SCHEMA_VERSION;
  readonly id: string;
  readonly sourceScenarioId: string;
  readonly sourceScenarioContentHash: string;
  readonly sourceExecutionId: string;
  readonly sourceResultHash: string;
  readonly retainedDefinition: SimulationDefinition;
  readonly retainedSnapshot: SimulationSnapshot;
  readonly retainedLogicalStep: number;
  readonly createdAt: string;
  readonly branchHash: string;
}

export interface ScenarioComparisonMetric {
  readonly metric: string;
  readonly unitId: string;
  readonly controlValue: number | null;
  readonly variantValue: number | null;
  readonly signedDelta: number | null;
}

export interface ScenarioExecutionComparison {
  readonly schemaVersion: typeof SCENARIO_COMPARISON_SCHEMA_VERSION;
  readonly id: string;
  readonly control: { readonly executionId: string; readonly resultHash: string };
  readonly variant: { readonly executionId: string; readonly resultHash: string };
  readonly metrics: readonly ScenarioComparisonMetric[];
  readonly comparisonHash: string;
}

export interface ScenarioExecutionSourceEnvelope {
  readonly schemaVersion: typeof SCENARIO_EXECUTION_SOURCE_SCHEMA_VERSION;
  readonly artifactId: string;
  readonly artifactHash: string;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly scenarioScientificDefinitionHash: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitContextHash: string;
  readonly executionAuthorityHash: string;
  readonly executionId: string;
  readonly executionResultHash: string;
  readonly replayHash: string;
  readonly sourceBranchId: string | null;
  readonly sourceBranchHash: string | null;
  readonly sourcePromotionId: string | null;
  readonly sourcePromotionHash: string | null;
  readonly authority: ScenarioExecutionAuthority;
  readonly result: MissionExecutionResult;
  readonly envelopeHash: string;
}

export interface ScenarioStudyBinding {
  readonly scenarioId: string;
  readonly scenarioContentHash: string;
  readonly scenarioScientificDefinitionHash: string;
  readonly scenarioGeneration: number;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitContextHash: string;
  readonly executionAuthorityHash: string;
  readonly family: "uncertainty" | "optimization";
  readonly definitionId: string;
  readonly definitionHash: string;
  readonly bindingHash: string;
}

export function compileScenarioExecution(
  scenarioValue: ScenarioDocument,
  executionId: string,
): ScenarioExecutionAuthority {
  const scenario = cloneScenarioDocument(scenarioValue);
  if (scenario.availability !== "active") throw new Error("Scenario execution requires active authority.");
  const plan = scenario.missionPlan;
  const missionDefinitionHash = hashMissionDefinition(plan);
  const propulsion = plan.spacecraft.map((craft) => {
    const engine = plan.engines.find((candidate) => candidate.id === craft.engineId);
    const body = plan.baseline.snapshot.bodies.find((candidate) => candidate.id === craft.bodyId);
    if (!engine || !body) throw new Error(`Scenario spacecraft '${craft.id}' has unresolved propulsion authority.`);
    const resolution = resolveSpacecraftPropulsion(craft, engine, plan.unitContext, body);
    if (!resolution.ok) throw new Error(resolution.error);
    return resolution.value;
  });
  let definition = plan.baseline.definition;
  let snapshot = plan.baseline.snapshot;
  const commands: CompiledManeuverCommand[] = [];
  const ledger: CompiledManeuverLedgerEntry[] = [];
  const nodeCompilerHashes: string[] = [];
  const ordered = [...plan.maneuvers].sort((left, right) =>
    left.coreStep - right.coreStep || left.sequence - right.sequence || left.id.localeCompare(right.id));
  for (const node of ordered) {
    if (node.coreStep < snapshot.step) throw new Error(`Scenario maneuver '${node.id}' lies behind the compiled cursor.`);
    const advanced = advanceSimulationMicrosteps(snapshot, definition, node.coreStep - snapshot.step);
    snapshot = advanced.snapshot;
    const scientificInputs = {
      missionPlanId: plan.id,
      missionDefinitionHash,
      definition,
      cursor: { coreStep: snapshot.step, simulationTime: snapshot.time },
      maneuvers: [node],
      spacecraft: propulsion,
      ignitionSnapshots: { [node.id]: snapshot },
    } as const;
    const compiled = compileManeuverSchedule({
      ...scientificInputs,
      executionId,
      scientificInputHash: hashManeuverCompilerScientificInputs(scientificInputs),
    });
    const command = compiled.commands[0];
    if (!command || compiled.commands.length !== 1 || compiled.ledger.length !== 1) {
      throw new Error(`Scenario maneuver '${node.id}' did not compile into one bounded command and ledger entry.`);
    }
    commands.push(command);
    ledger.push(compiled.ledger[0]);
    nodeCompilerHashes.push(compiled.compilerHash);
    const applied = applySimulationCommand(definition, snapshot, command.command);
    definition = applied.definition;
    snapshot = applied.snapshot;
  }
  const finalBurnStep = ledger.reduce((maximum, entry) => Math.max(maximum, entry.endCoreStepExclusive), snapshot.step);
  const targetCoreStep = Math.max(snapshot.step, finalBurnStep);
  const executionInput: MissionExecutionInput = {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId,
    missionPlanId: plan.id,
    missionDefinitionHash,
    sourceHash: plan.source.sourceHash,
    unitSystemHash: plan.unitContextHash,
    compilerVersion: SCENARIO_EXECUTION_COMPILER_VERSION,
    scheduleHash: hashMissionSchedule(commands),
    initialDefinition: plan.baseline.definition,
    initialSnapshot: plan.baseline.snapshot,
    initialLogicalStep: plan.baseline.logicalStep,
    targetCoreStep,
    commands,
    predictions: plan.predictions.map((prediction) => ({
      id: prediction.id,
      metric: prediction.metric,
      unitId: prediction.value?.unitId ?? "unit.unavailable",
      frameId: plan.reference.frame.id,
      bodyIds: [...prediction.bodyIds],
      value: prediction.value === null ? null : simulationValue(prediction.value, plan.unitContext),
      reliability: prediction.reliability,
    })),
    constraints: plan.constraints.map((constraint) => ({
      id: constraint.id,
      metric: constraint.metric,
      unitId: constraint.threshold.unitId,
      operator: constraint.operator,
      threshold: simulationValue(constraint.threshold, plan.unitContext),
    })),
  };
  const validated = validateMissionExecutionInput(executionInput);
  if (!validated.ok) throw new Error(`Compiled scenario execution is invalid: ${validated.error}`);
  const base = {
    schemaVersion: SCENARIO_EXECUTION_AUTHORITY_SCHEMA_VERSION,
    scenarioId: scenario.id,
    scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash,
    scenarioScientificDefinitionHash: scenario.scientificDefinitionHash,
    missionPlanId: plan.id,
    missionDefinitionHash,
    unitContextHash: plan.unitContextHash,
    executionInput: validated.value,
    compilerLedger: ledger,
    nodeCompilerHashes,
  } as const;
  return { ...base, authorityHash: hashCanonical({ version: SCENARIO_EXECUTION_COMPILER_VERSION, authority: base }) };
}

export function executeScenarioSynchronously(
  authority: ScenarioExecutionAuthority,
  options: Omit<MissionExecutorOptions, "yieldControl"> = {},
): MissionExecutionResult {
  validateScenarioExecutionAuthority(authority);
  return executeMissionSynchronously(authority.executionInput, options);
}

export async function executeScenario(
  authority: ScenarioExecutionAuthority,
  options: MissionExecutorOptions = {},
): Promise<MissionExecutionResult> {
  validateScenarioExecutionAuthority(authority);
  return executeMission(authority.executionInput, options);
}

export function createScenarioExecutionBranch(
  authority: ScenarioExecutionAuthority,
  result: MissionExecutionResult,
  id: string,
  createdAt: string,
): ScenarioExecutionBranch {
  validateScenarioExecutionAuthority(authority);
  if (result.id !== authority.executionInput.executionId ||
      result.missionPlanId !== authority.missionPlanId || result.missionDefinitionHash !== authority.missionDefinitionHash) {
    throw new Error("Scenario branch result does not match its exact execution authority.");
  }
  const base = {
    schemaVersion: SCENARIO_BRANCH_SCHEMA_VERSION,
    id,
    sourceScenarioId: authority.scenarioId,
    sourceScenarioContentHash: authority.scenarioContentHash,
    sourceExecutionId: result.id,
    sourceResultHash: result.resultHash,
    retainedDefinition: clonePlain(result.definition),
    retainedSnapshot: clonePlain(result.snapshot),
    retainedLogicalStep: result.logicalStep,
    createdAt,
  } as const;
  return { ...base, branchHash: hashCanonical({ version: "scenario-foundry.execution-branch/1", branch: base }) };
}

export function compileScenarioBranchExecution(
  source: ScenarioExecutionAuthority,
  branch: ScenarioExecutionBranch,
  executionId: string,
  additionalCoreSteps = 1,
): ScenarioExecutionAuthority {
  validateScenarioExecutionAuthority(source);
  if (branch.sourceScenarioId !== source.scenarioId || branch.sourceScenarioContentHash !== source.scenarioContentHash ||
      branch.sourceExecutionId !== source.executionInput.executionId || !Number.isSafeInteger(additionalCoreSteps) ||
      additionalCoreSteps < 1 || additionalCoreSteps > 10_000) {
    throw new Error("Scenario branch execution refuses stale source authority or an invalid continuation bound.");
  }
  const executionInput: MissionExecutionInput = {
    ...source.executionInput,
    executionId,
    scheduleHash: hashMissionSchedule([]),
    initialDefinition: clonePlain(branch.retainedDefinition),
    initialSnapshot: clonePlain(branch.retainedSnapshot),
    initialLogicalStep: branch.retainedLogicalStep,
    targetCoreStep: branch.retainedSnapshot.step + additionalCoreSteps,
    commands: [],
  };
  const validated = validateMissionExecutionInput(executionInput);
  if (!validated.ok) throw new Error(`Compiled Scenario branch continuation is invalid: ${validated.error}`);
  const base = {
    schemaVersion: SCENARIO_EXECUTION_AUTHORITY_SCHEMA_VERSION,
    scenarioId: source.scenarioId,
    scenarioRevision: source.scenarioRevision,
    scenarioGeneration: source.scenarioGeneration,
    scenarioContentHash: source.scenarioContentHash,
    scenarioScientificDefinitionHash: source.scenarioScientificDefinitionHash,
    missionPlanId: source.missionPlanId,
    missionDefinitionHash: source.missionDefinitionHash,
    unitContextHash: source.unitContextHash,
    executionInput: validated.value,
    compilerLedger: [],
    nodeCompilerHashes: [],
  } as const;
  return { ...base, authorityHash: hashCanonical({ version: SCENARIO_EXECUTION_COMPILER_VERSION, authority: base }) };
}

export function compareScenarioExecutions(
  id: string,
  control: MissionExecutionResult,
  variant: MissionExecutionResult,
): ScenarioExecutionComparison {
  const controlMetrics = executionMetrics(control);
  const variantByKey = new Map(executionMetrics(variant).map((entry) => [`${entry.metric}\u0000${entry.unitId}`, entry]));
  const metrics = controlMetrics.map((entry) => {
    const other = variantByKey.get(`${entry.metric}\u0000${entry.unitId}`);
    const signedDelta = other === undefined ? null : other.value - entry.value;
    return {
      metric: entry.metric,
      unitId: entry.unitId,
      controlValue: entry.value,
      variantValue: other?.value ?? null,
      signedDelta,
    };
  }).sort((left, right) => left.metric.localeCompare(right.metric) || left.unitId.localeCompare(right.unitId));
  const base = {
    schemaVersion: SCENARIO_COMPARISON_SCHEMA_VERSION,
    id,
    control: { executionId: control.id, resultHash: control.resultHash },
    variant: { executionId: variant.id, resultHash: variant.resultHash },
    metrics,
  } as const;
  return { ...base, comparisonHash: hashCanonical({ version: "scenario-foundry.execution-comparison/1", comparison: base }) };
}

export function createScenarioExecutionSourceEnvelope(input: {
  readonly artifactId: string;
  readonly artifactHash: string;
  readonly authority: ScenarioExecutionAuthority;
  readonly result: MissionExecutionResult;
  readonly sourceBranchId?: string | null;
  readonly sourceBranchHash?: string | null;
  readonly sourcePromotionId?: string | null;
  readonly sourcePromotionHash?: string | null;
}): ScenarioExecutionSourceEnvelope {
  validateScenarioExecutionAuthority(input.authority);
  const result = validateMissionExecutionResult(input.result);
  if (!result.ok) throw new Error(`Scenario execution source result is invalid: ${result.error}`);
  const base = {
    schemaVersion: SCENARIO_EXECUTION_SOURCE_SCHEMA_VERSION,
    artifactId: input.artifactId,
    artifactHash: input.artifactHash,
    scenarioId: input.authority.scenarioId,
    scenarioRevision: input.authority.scenarioRevision,
    scenarioGeneration: input.authority.scenarioGeneration,
    scenarioContentHash: input.authority.scenarioContentHash,
    scenarioScientificDefinitionHash: input.authority.scenarioScientificDefinitionHash,
    missionPlanId: input.authority.missionPlanId,
    missionDefinitionHash: input.authority.missionDefinitionHash,
    unitContextHash: input.authority.unitContextHash,
    executionAuthorityHash: input.authority.authorityHash,
    executionId: result.value.id,
    executionResultHash: result.value.resultHash,
    replayHash: result.value.replayHash,
    sourceBranchId: input.sourceBranchId ?? null,
    sourceBranchHash: input.sourceBranchHash ?? null,
    sourcePromotionId: input.sourcePromotionId ?? null,
    sourcePromotionHash: input.sourcePromotionHash ?? null,
    authority: clonePlain(input.authority),
    result: clonePlain(result.value),
  } as const;
  return validateScenarioExecutionSourceEnvelope({
    ...base,
    envelopeHash: hashCanonical({ version: "scenario-foundry.execution-source/1", source: base }),
  });
}

export function validateScenarioExecutionSourceEnvelope(value: unknown): ScenarioExecutionSourceEnvelope {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "artifactId", "artifactHash", "scenarioId", "scenarioRevision", "scenarioGeneration",
    "scenarioContentHash", "scenarioScientificDefinitionHash", "missionPlanId", "missionDefinitionHash",
    "unitContextHash", "executionAuthorityHash", "executionId", "executionResultHash", "replayHash",
    "sourceBranchId", "sourceBranchHash", "sourcePromotionId", "sourcePromotionHash", "authority", "result",
    "envelopeHash",
  ]) || !record(value.authority) || !record(value.result)) {
    throw new Error("Scenario execution source envelope is malformed or contains unknown fields.");
  }
  const source = value as unknown as ScenarioExecutionSourceEnvelope;
  validateScenarioExecutionAuthority(source.authority);
  const result = validateMissionExecutionResult(source.result);
  if (!result.ok) throw new Error(`Scenario execution source result is invalid: ${result.error}`);
  const base = { ...source } as unknown as Record<string, unknown>;
  delete base.envelopeHash;
  const expectedHash = hashCanonical({ version: "scenario-foundry.execution-source/1", source: base });
  if (source.schemaVersion !== SCENARIO_EXECUTION_SOURCE_SCHEMA_VERSION || source.envelopeHash !== expectedHash ||
      source.artifactId !== source.result.id || source.executionId !== source.result.id ||
      source.executionResultHash !== source.result.resultHash || source.replayHash !== source.result.replayHash ||
      source.scenarioId !== source.authority.scenarioId || source.scenarioRevision !== source.authority.scenarioRevision ||
      source.scenarioGeneration !== source.authority.scenarioGeneration ||
      source.scenarioContentHash !== source.authority.scenarioContentHash ||
      source.scenarioScientificDefinitionHash !== source.authority.scenarioScientificDefinitionHash ||
      source.missionPlanId !== source.authority.missionPlanId ||
      source.missionDefinitionHash !== source.authority.missionDefinitionHash ||
      source.unitContextHash !== source.authority.unitContextHash ||
      source.executionAuthorityHash !== source.authority.authorityHash ||
      source.result.missionPlanId !== source.missionPlanId ||
      source.result.missionDefinitionHash !== source.missionDefinitionHash ||
      source.authority.executionInput.executionId !== source.executionId ||
      !/^fnv1a32:[0-9a-f]{8}$/u.test(source.artifactHash) ||
      !nullableIdentifier(source.sourceBranchId) || !nullableHash(source.sourceBranchHash) ||
      !nullableIdentifier(source.sourcePromotionId) || !nullableHash(source.sourcePromotionHash) ||
      (source.sourceBranchId === null) !== (source.sourceBranchHash === null) ||
      (source.sourcePromotionId === null) !== (source.sourcePromotionHash === null)) {
    throw new Error("Scenario execution source envelope is forged, stale, or internally incompatible.");
  }
  return clonePlain(source);
}

export function bindScenarioStudy(
  scenarioValue: ScenarioDocument,
  authority: ScenarioExecutionAuthority,
  family: ScenarioStudyBinding["family"],
  definitionId: string,
  definitionHash: string,
): ScenarioStudyBinding {
  const scenario = cloneScenarioDocument(scenarioValue);
  validateScenarioExecutionAuthority(authority);
  if (scenario.id !== authority.scenarioId || scenario.contentHash !== authority.scenarioContentHash ||
      scenario.generation !== authority.scenarioGeneration) {
    throw new Error("Scenario study binding refuses stale scenario or execution authority.");
  }
  const base = {
    scenarioId: scenario.id,
    scenarioContentHash: scenario.contentHash,
    scenarioScientificDefinitionHash: scenario.scientificDefinitionHash,
    scenarioGeneration: scenario.generation,
    missionPlanId: authority.missionPlanId,
    missionDefinitionHash: authority.missionDefinitionHash,
    unitContextHash: authority.unitContextHash,
    executionAuthorityHash: authority.authorityHash,
    family,
    definitionId,
    definitionHash,
  } as const;
  return { ...base, bindingHash: hashCanonical({ version: "scenario-foundry.study-binding/1", binding: base }) };
}

export function validateScenarioExecutionAuthority(authority: ScenarioExecutionAuthority): void {
  const base = { ...authority } as unknown as Record<string, unknown>;
  delete base.authorityHash;
  const expected = hashCanonical({ version: SCENARIO_EXECUTION_COMPILER_VERSION, authority: base });
  if (authority.schemaVersion !== SCENARIO_EXECUTION_AUTHORITY_SCHEMA_VERSION || authority.authorityHash !== expected) {
    throw new Error("Scenario execution authority hash is forged or stale.");
  }
  const input = validateMissionExecutionInput(authority.executionInput);
  if (!input.ok || input.value.missionPlanId !== authority.missionPlanId ||
      input.value.missionDefinitionHash !== authority.missionDefinitionHash ||
      input.value.unitSystemHash !== authority.unitContextHash) {
    throw new Error("Scenario execution authority contains incompatible mission or unit bindings.");
  }
}

function simulationValue(
  value: Parameters<typeof toSimulationScalar>[0],
  context: Parameters<typeof toSimulationScalar>[1],
): number {
  const converted = toSimulationScalar(value, context);
  if (!converted.ok) throw new Error(converted.error);
  return converted.value;
}

function executionMetrics(result: MissionExecutionResult): { metric: string; unitId: string; value: number }[] {
  return [
    { metric: "mission-duration", unitId: "simulation.time", value: result.snapshot.time },
    ...result.snapshot.bodies.map((body) => ({
      metric: `final-mass:${body.id}`,
      unitId: "simulation.mass",
      value: body.mass,
    })),
  ];
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

function nullableIdentifier(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value));
}

function nullableHash(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value));
}
