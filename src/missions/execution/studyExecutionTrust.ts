import type { SimulationDefinition } from "../../simulation/core";
import { validateSimulationDefinition } from "../../simulation/core";
import { hashCanonical } from "../../simulation/replay";
import { validateUnitQualifiedScalar, type UnitQualifiedScalar } from "../../units/quantity";
import { validateCustomUnitDefinitions, type UnitDefinition } from "../../units/unitDefinition";
import {
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionExecutionInput,
  type MissionExecutionResult,
} from "./executionContracts";

export const PREPARED_MISSION_DEFINITION_HASH_VERSION =
  "mission-control.prepared-simulation-definition/1" as const;
export const PREPARED_MISSION_INPUT_HASH_VERSION =
  "mission-control.prepared-execution-input/1" as const;
export const PREPARED_MISSION_PROOF_HASH_VERSION =
  "mission-control.prepared-study-proof/1" as const;
export const MISSION_STUDY_VALUES_HASH_VERSION =
  "mission-control.study-values/1" as const;
export const MISSION_STUDY_CUSTOM_UNITS_HASH_VERSION =
  "mission-control.study-custom-units/1" as const;

export interface PreparedMissionExecution {
  readonly input: MissionExecutionInput;
  readonly preparedScheduleHash: string;
  readonly preparedDefinitionHash: string;
  readonly preparedInputHash: string;
  readonly appliedValuesHash: string;
  readonly preparationProofHash: string;
  readonly semanticStudyInputHash: string;
}

export interface PreparedMissionProvenance {
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly unitSystemHash: string;
  readonly studyDefinitionHash: string;
  readonly studyItemId: string;
  readonly baseInput: MissionExecutionInput;
  readonly appliedValues: Readonly<Record<string, UnitQualifiedScalar>>;
  readonly customUnits?: readonly UnitDefinition[];
  readonly allowBaselineEquivalent?: boolean;
}

export interface MissionStudyApplicationTracker {
  readonly scientificInputByValues: Map<string, string>;
  readonly valuesByScientificInput: Map<string, string>;
}

export interface LinkedMissionAbortController {
  readonly controller: AbortController;
  readonly dispose: () => void;
}

export class MissionStudyTrustError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "MissionStudyTrustError";
  }
}

export function validatePreparedMissionExecution(
  value: unknown,
  provenance: PreparedMissionProvenance,
): PreparedMissionExecution {
  const validation = validateMissionExecutionInput(value);
  if (!validation.ok) {
    throw new MissionStudyTrustError(`Prepared mission execution input is invalid: ${validation.error}`);
  }
  const rawInput = validation.value;
  const baseValidation = validateMissionExecutionInput(provenance.baseInput);
  if (!baseValidation.ok) {
    throw new MissionStudyTrustError(`Mission study baseline input is invalid: ${baseValidation.error}`);
  }
  const baseInput = baseValidation.value;
  if (rawInput.missionPlanId !== provenance.missionPlanId ||
      rawInput.missionDefinitionHash !== provenance.missionDefinitionHash ||
      rawInput.unitSystemHash !== provenance.unitSystemHash ||
      baseInput.missionPlanId !== provenance.missionPlanId ||
      baseInput.missionDefinitionHash !== provenance.missionDefinitionHash ||
      baseInput.unitSystemHash !== provenance.unitSystemHash) {
    throw new MissionStudyTrustError("Prepared mission execution changed the plan, mission-definition, or unit-system identity.");
  }
  if (!isIdentifier(provenance.studyItemId) || !isHash(provenance.studyDefinitionHash)) {
    throw new MissionStudyTrustError("Prepared mission study identity is invalid.");
  }
  const customUnits = validateCustomUnitDefinitions(provenance.customUnits ?? []);
  if (!customUnits.ok) throw new MissionStudyTrustError(`Mission study custom units are invalid: ${customUnits.error}`);
  const appliedValuesHash = hashMissionStudyValues(provenance.appliedValues, customUnits.value);
  const preparedDefinitionHash = hashPreparedMissionDefinition(rawInput.initialDefinition);
  const preparedScientificInputHash = hashCanonical({
    version: "mission-control.prepared-scientific-input/1",
    missionPlanId: rawInput.missionPlanId,
    missionDefinitionHash: rawInput.missionDefinitionHash,
    unitSystemHash: rawInput.unitSystemHash,
    compilerVersion: rawInput.compilerVersion,
    scheduleHash: rawInput.scheduleHash,
    initialDefinition: rawInput.initialDefinition,
    initialSnapshot: rawInput.initialSnapshot,
    initialLogicalStep: rawInput.initialLogicalStep,
    targetCoreStep: rawInput.targetCoreStep,
    commands: rawInput.commands,
  });
  const semanticStudyInputHash = hashMissionStudyScientificInput(rawInput);
  const baselineScientificInputHash = hashMissionStudyScientificInput(baseInput);
  const preparationProofHash = hashCanonical({
    version: PREPARED_MISSION_PROOF_HASH_VERSION,
    studyDefinitionHash: provenance.studyDefinitionHash,
    studyItemId: provenance.studyItemId,
    appliedValuesHash,
    customUnitsHash: hashMissionStudyCustomUnits(customUnits.value),
    baseSourceHash: baseInput.sourceHash,
    preparedScientificInputHash,
  });
  if (rawInput.sourceHash !== baseInput.sourceHash) {
    throw new MissionStudyTrustError("Prepared mission execution changed the immutable mission source-provenance hash.");
  }
  if (semanticStudyInputHash === baselineScientificInputHash && provenance.allowBaselineEquivalent !== true) {
    throw new MissionStudyTrustError(
      "Prepared mission execution did not apply the study item values to a scientific input.",
    );
  }
  const input = rawInput;
  return {
    input,
    preparedScheduleHash: input.scheduleHash,
    preparedDefinitionHash,
    preparedInputHash: hashCanonical({
      version: PREPARED_MISSION_INPUT_HASH_VERSION,
      input,
    }),
    appliedValuesHash,
    preparationProofHash,
    semanticStudyInputHash,
  };
}

export function validateReturnedMissionExecution(
  value: unknown,
  prepared: PreparedMissionExecution,
): MissionExecutionResult {
  const validation = validateMissionExecutionResult(value, prepared.input);
  if (!validation.ok) {
    throw new MissionStudyTrustError(`Mission execution result is incompatible with its prepared input: ${validation.error}`);
  }
  return validation.value;
}

export function assertStablePreparedMissionExecution(
  prior: PreparedMissionExecution | null,
  current: PreparedMissionExecution,
): void {
  if (prior !== null && prior.preparedInputHash !== current.preparedInputHash) {
    throw new MissionStudyTrustError("Prepared mission execution changed across retries for the same study item.");
  }
}

export function createMissionStudyApplicationTracker(): MissionStudyApplicationTracker {
  return {
    scientificInputByValues: new Map<string, string>(),
    valuesByScientificInput: new Map<string, string>(),
  };
}

export function assertUniqueMissionStudyApplication(
  tracker: MissionStudyApplicationTracker,
  prepared: PreparedMissionExecution,
): void {
  assertMissionStudyApplicationHashes(
    tracker,
    prepared.appliedValuesHash,
    prepared.semanticStudyInputHash,
  );
}

export function assertMissionStudyApplicationHashes(
  tracker: MissionStudyApplicationTracker,
  appliedValuesHash: string,
  semanticStudyInputHash: string,
): void {
  if (!isHash(appliedValuesHash) || !isHash(semanticStudyInputHash)) {
    throw new MissionStudyTrustError("Mission study application hashes are invalid.");
  }
  const priorInput = tracker.scientificInputByValues.get(appliedValuesHash);
  if (priorInput !== undefined && priorInput !== semanticStudyInputHash) {
    throw new MissionStudyTrustError("The same study values produced different prepared scientific inputs.");
  }
  const priorValues = tracker.valuesByScientificInput.get(semanticStudyInputHash);
  if (priorValues !== undefined && priorValues !== appliedValuesHash) {
    throw new MissionStudyTrustError("Different study values produced the same prepared scientific input; the preparation callback ignored a sample or candidate.");
  }
  tracker.scientificInputByValues.set(appliedValuesHash, semanticStudyInputHash);
  tracker.valuesByScientificInput.set(semanticStudyInputHash, appliedValuesHash);
}

export function hashPreparedMissionDefinition(definition: SimulationDefinition): string {
  const errors = validateSimulationDefinition(definition);
  if (errors.length > 0) {
    throw new MissionStudyTrustError(`Prepared simulation definition is invalid: ${errors.join(" ")}`);
  }
  return hashCanonical({
    version: PREPARED_MISSION_DEFINITION_HASH_VERSION,
    definition,
  });
}

export function hashMissionStudyValues(
  values: Readonly<Record<string, UnitQualifiedScalar>>,
  customUnits: readonly UnitDefinition[] = [],
): string {
  if (typeof values !== "object" || values === null || Array.isArray(values)) {
    throw new MissionStudyTrustError("Mission study applied values must be a record.");
  }
  const keys = Object.keys(values).sort();
  if (keys.length === 0 || keys.length > 64 || keys.some((key) => !isIdentifier(key))) {
    throw new MissionStudyTrustError("Mission study applied values have invalid or unbounded identities.");
  }
  const normalized: Record<string, UnitQualifiedScalar> = Object.create(null) as Record<string, UnitQualifiedScalar>;
  for (const key of keys) {
    const scalar = validateUnitQualifiedScalar(values[key], customUnits);
    if (!scalar.ok) throw new MissionStudyTrustError(`Mission study value '${key}' is invalid: ${scalar.error}`);
    normalized[key] = scalar.value;
  }
  return hashCanonical({ version: MISSION_STUDY_VALUES_HASH_VERSION, values: normalized });
}

export function hashMissionStudyCustomUnits(customUnits: readonly UnitDefinition[] = []): string {
  const validation = validateCustomUnitDefinitions(customUnits);
  if (!validation.ok) throw new MissionStudyTrustError(`Mission study custom units are invalid: ${validation.error}`);
  return hashCanonical({ version: MISSION_STUDY_CUSTOM_UNITS_HASH_VERSION, customUnits: validation.value });
}

export function hashMissionStudyScientificInput(input: MissionExecutionInput): string {
  return hashCanonical({
    version: "mission-control.prepared-semantic-input/1",
    missionPlanId: input.missionPlanId,
    missionDefinitionHash: input.missionDefinitionHash,
    unitSystemHash: input.unitSystemHash,
    compilerVersion: input.compilerVersion,
    initialDefinition: input.initialDefinition,
    initialSnapshot: input.initialSnapshot,
    initialLogicalStep: input.initialLogicalStep,
    targetCoreStep: input.targetCoreStep,
    commands: input.commands.map((scheduled) => ({
      coreStep: scheduled.coreStep,
      simulationTime: scheduled.simulationTime,
      sequence: scheduled.sequence,
      command: Object.fromEntries(Object.entries(scheduled.command)
        .filter(([key]) => key !== "id" && key !== "executionId")),
    })),
  });
}

export function createLinkedMissionAbortController(
  externalSignal?: AbortSignal,
): LinkedMissionAbortController {
  const controller = new AbortController();
  const abortFromExternal = (): void => controller.abort(externalSignal?.reason);
  if (externalSignal?.aborted) {
    abortFromExternal();
    return { controller, dispose: () => undefined };
  }
  externalSignal?.addEventListener("abort", abortFromExternal, { once: true });
  return {
    controller,
    dispose: () => externalSignal?.removeEventListener("abort", abortFromExternal),
  };
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/u.test(value);
}

function isHash(value: unknown): value is string {
  return isIdentifier(value);
}
