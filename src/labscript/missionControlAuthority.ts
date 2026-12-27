import {
  MissionExecutionMachine,
  validateMissionExecutionCheckpoint,
  validateMissionExecutionInput,
  type MissionExecutionCheckpoint,
  type MissionExecutionInput,
} from "../missions/execution";
import {
  createExperimentDocument,
  type ExperimentDocument,
  type ExperimentUniverseSnapshot,
} from "../experiments/model/experimentDocument";
import {
  createComparisonDocument,
  validateComparisonDocument,
  type ComparisonDocument,
} from "../comparisons/model/comparisonDocument";
import {
  validateStudyDefinition,
  type StudyDefinition,
} from "../comparisons/sweeps/model/studyDefinition";
import {
  createMeasurementDefinition,
  defaultUnitForMeasurement,
  validateMeasurementDefinition,
  type MeasurementDefinition,
  type MeasurementKind,
  type MeasurementTarget,
} from "../measurements/definitions/measurementDefinitions";
import {
  validateEngineDefinition,
  validateSpacecraftDefinition,
  resolveSpacecraftPropulsion,
  type EngineDefinition,
  type SpacecraftDefinition,
} from "../spacecraft";
import {
  validateManeuverNode,
  type ManeuverNode,
} from "../maneuvers";
import {
  comparisonLabPackAdapter,
  experimentLabPackAdapter,
  exportLabPack,
  studyLabPackAdapter,
} from "../labpacks";
import {
  unitContextHash,
  unitQualifiedScalar,
  validateUnitContext,
  type UnitContext,
} from "../units";
import { hashCanonical } from "../simulation/replay";
import type { CompiledLabScriptOperation } from "./compiler";
import type { SourceSpan } from "./token";

export const LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION = 1 as const;
export const MAX_LABSCRIPT_MISSION_COMMANDS = 20_000;
export const MAX_LABSCRIPT_MISSION_BODIES = 512;
export const MAX_LABSCRIPT_MISSION_CHECKPOINTS = 512;
export const MAX_LABSCRIPT_MISSION_REPORTS = 512;
export const MAX_LABSCRIPT_MISSION_SPACECRAFT = 64;
export const MAX_LABSCRIPT_MISSION_MANEUVERS = 512;
export const MAX_LABSCRIPT_MISSION_MEASUREMENTS = 512;
export const MAX_LABSCRIPT_MISSION_COMPARISONS = 64;
export const MAX_LABSCRIPT_MISSION_STUDIES = 64;
export const MAX_LABSCRIPT_MISSION_EXPORTS = 64;
export const MAX_LABSCRIPT_MISSION_AUTHORITY_BYTES = 1_500_000;

const COMMAND_EVIDENCE_VERSION = "mission-control.labscript-command-evidence/1";
const CHECKPOINT_EVIDENCE_VERSION = "mission-control.labscript-checkpoint-evidence/1";
const REPORT_EVIDENCE_VERSION = "mission-control.labscript-report-evidence/1";
const AUTHORITY_HASH_VERSION = "mission-control.labscript-mission-authority/1";
const PREPARATION_HASH_VERSION = "mission-control.labscript-scientific-preparation/1";
const ARTIFACT_EVIDENCE_VERSION = "mission-control.labscript-prepared-artifact/1";
const PREPARATION_TIMESTAMP = "2026-08-16T00:00:00.000Z";

export type SupportedMissionControlStatement =
  | "units"
  | "body"
  | "spacecraft"
  | "maneuver"
  | "run"
  | "step"
  | "checkpoint"
  | "measurement"
  | "comparison"
  | "sweep"
  | "report"
  | "export";

export interface LabScriptMissionCommandEvidence {
  readonly schemaVersion: typeof LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION;
  readonly id: string;
  readonly sequence: number;
  readonly missionPlanId: string;
  readonly statementKind: SupportedMissionControlStatement;
  readonly action: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly payloadHash: string;
  readonly sourceSpan: SourceSpan;
  readonly evidenceHash: string;
}

export interface LabScriptMissionBodyDraft {
  readonly id: string;
  readonly mass: number;
  readonly fixed: boolean;
  readonly sourceCommandId: string;
  readonly definitionHash: string;
}

export interface LabScriptMissionCheckpointEvidence {
  readonly schemaVersion: typeof LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly sourceCommandId: string;
  readonly missionPlanId: string;
  readonly checkpointHash: string;
  readonly simulationTime: number;
  readonly coreStep: number;
  readonly evidenceHash: string;
}

export interface LabScriptMissionReportEvidence {
  readonly schemaVersion: typeof LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION;
  readonly id: string;
  readonly format: "json" | "markdown" | "html" | "csv";
  readonly sourceCommandId: string;
  readonly missionPlanId: string;
  readonly sourceCheckpointHash: string;
  readonly commandEvidenceHash: string;
  readonly evidenceHash: string;
}

export interface LabScriptMissionSpacecraftPreparation {
  readonly id: string;
  readonly bodyId: string;
  readonly sourceCommandId: string;
  readonly engine: EngineDefinition;
  readonly spacecraft: SpacecraftDefinition;
  readonly scientificHash: string;
}

export interface LabScriptMissionManeuverPreparation {
  readonly id: string;
  readonly maneuverId: string;
  readonly sourceCommandId: string;
  readonly status: "prepared-not-executed";
  readonly scientificHash: string;
  readonly reason: string;
}

export interface LabScriptMissionStudyPreparation {
  readonly definition: StudyDefinition;
  readonly deterministicSeed: number;
  readonly scientificHash: string;
}

export interface LabScriptMissionExportPreparation {
  readonly id: string;
  readonly kind: "experiment" | "studio" | "mission" | "comparison" | "study" | "report" | "lab-pack";
  readonly status: "prepared" | "unavailable";
  readonly filename: string | null;
  readonly contentHash: string | null;
  readonly byteLength: number | null;
  readonly reason: string;
  readonly evidenceHash: string;
}

export interface LabScriptMissionAuthority {
  readonly schemaVersion: typeof LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION;
  readonly id: string;
  readonly missionPlanId: string;
  readonly missionDefinitionHash: string;
  readonly sourceHash: string;
  readonly unitContextId: string;
  readonly unitContextHash: string;
  readonly unitContext: UnitContext;
  readonly missionInput: MissionExecutionInput;
  readonly baselineCheckpoint: MissionExecutionCheckpoint;
  readonly declaredBodies: readonly LabScriptMissionBodyDraft[];
  readonly commands: readonly LabScriptMissionCommandEvidence[];
  readonly checkpoints: readonly LabScriptMissionCheckpointEvidence[];
  readonly reports: readonly LabScriptMissionReportEvidence[];
  readonly spacecraft: readonly LabScriptMissionSpacecraftPreparation[];
  readonly maneuvers: readonly ManeuverNode[];
  readonly maneuverPreparations: readonly LabScriptMissionManeuverPreparation[];
  readonly measurements: readonly MeasurementDefinition[];
  readonly comparisons: readonly ComparisonDocument[];
  readonly studies: readonly LabScriptMissionStudyPreparation[];
  readonly exports: readonly LabScriptMissionExportPreparation[];
  readonly commandCount: number;
  readonly checkpointCount: number;
  readonly reportCount: number;
  readonly bodyCount: number;
  readonly manualScientificHash: string;
  readonly scriptedScientificHash: string;
  readonly authorityHash: string;
}

export type LabScriptMissionAuthorityValidationResult =
  | { readonly ok: true; readonly value: LabScriptMissionAuthority }
  | { readonly ok: false; readonly error: string };

export function createLabScriptMissionAuthority(input: {
  readonly id: string;
  readonly unitContext: UnitContext;
  readonly missionInput: MissionExecutionInput;
}): LabScriptMissionAuthority {
  const missionInput = validateMissionExecutionInput(input.missionInput);
  if (!missionInput.ok) throw new Error(missionInput.error);
  const context = validateUnitContext(input.unitContext);
  if (!context.ok || !identifier(input.id)) {
    throw new Error("LabScript mission authority identity or unit context id is invalid.");
  }
  const contextHash = unitContextHash(context.value);
  if (contextHash !== missionInput.value.unitSystemHash) {
    throw new Error("LabScript mission authority unit context does not match the mission execution input.");
  }
  const baselineCheckpoint = new MissionExecutionMachine(missionInput.value).createCheckpoint();
  const manualScientificHash = scientificPreparationHash(missionInput.value, {
    bodies: [], spacecraft: [], maneuvers: [], measurements: [], comparisons: [], studies: [],
  });
  return withAuthorityHash({
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: input.id,
    missionPlanId: missionInput.value.missionPlanId,
    missionDefinitionHash: missionInput.value.missionDefinitionHash,
    sourceHash: missionInput.value.sourceHash,
    unitContextId: context.value.id,
    unitContextHash: contextHash,
    unitContext: context.value,
    missionInput: missionInput.value,
    baselineCheckpoint,
    declaredBodies: [],
    commands: [],
    checkpoints: [],
    reports: [],
    spacecraft: [],
    maneuvers: [],
    maneuverPreparations: [],
    measurements: [],
    comparisons: [],
    studies: [],
    exports: [],
    commandCount: 0,
    checkpointCount: 0,
    reportCount: 0,
    bodyCount: 0,
    manualScientificHash,
    scriptedScientificHash: manualScientificHash,
  });
}

export function applyLabScriptMissionOperation(
  authority: LabScriptMissionAuthority,
  operation: CompiledLabScriptOperation,
): LabScriptMissionAuthority {
  const current = validateLabScriptMissionAuthority(authority);
  if (!current.ok) throw new Error(current.error);
  const effect = operation.effect;
  if (effect.kind === "assertion") throw new Error("Assertions are evaluated by the LabScript transaction executor.");
  const decoded = decodeSupportedOperation(operation);
  const command = createCommandEvidence(current.value, operation, decoded.kind, decoded.action, decoded.payload);
  const commands = [...current.value.commands, command];
  if (commands.length > MAX_LABSCRIPT_MISSION_COMMANDS) {
    throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_COMMANDS} commands.`);
  }

  let declaredBodies = [...current.value.declaredBodies];
  const checkpoints = [...current.value.checkpoints];
  const reports = [...current.value.reports];
  let spacecraft = [...current.value.spacecraft];
  let maneuvers = [...current.value.maneuvers];
  const maneuverPreparations = [...current.value.maneuverPreparations];
  const measurements = [...current.value.measurements];
  const comparisons = [...current.value.comparisons];
  const studies = [...current.value.studies];
  const exports = [...current.value.exports];
  if (decoded.kind === "body") declaredBodies = applyBodyCommand(declaredBodies, command);
  if (decoded.kind === "spacecraft") spacecraft = applySpacecraftCommand(current.value, spacecraft, maneuvers, command);
  if (decoded.kind === "maneuver") {
    const result = applyManeuverCommand(current.value, spacecraft, maneuvers, maneuverPreparations, command);
    maneuvers = result.maneuvers;
  }
  if (decoded.kind === "checkpoint") {
    if (checkpoints.length >= MAX_LABSCRIPT_MISSION_CHECKPOINTS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_CHECKPOINTS} checkpoints.`);
    }
    checkpoints.push(createCheckpointEvidence(current.value, command));
  }
  if (decoded.kind === "report") {
    if (reports.length >= MAX_LABSCRIPT_MISSION_REPORTS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_REPORTS} reports.`);
    }
    reports.push(createReportEvidence(current.value, command));
  }
  if (decoded.kind === "measurement") {
    if (measurements.length >= MAX_LABSCRIPT_MISSION_MEASUREMENTS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_MEASUREMENTS} measurements.`);
    }
    measurements.push(createMeasurementPreparation(current.value, measurements, command));
  }
  if (decoded.kind === "comparison") {
    if (comparisons.length >= MAX_LABSCRIPT_MISSION_COMPARISONS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_COMPARISONS} comparisons.`);
    }
    comparisons.push(createComparisonPreparation(current.value, comparisons, command));
  }
  if (decoded.kind === "sweep") {
    if (studies.length >= MAX_LABSCRIPT_MISSION_STUDIES) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_STUDIES} studies.`);
    }
    studies.push(createStudyPreparation(current.value, studies, command));
  }
  if (decoded.kind === "export") {
    if (exports.length >= MAX_LABSCRIPT_MISSION_EXPORTS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_EXPORTS} exports.`);
    }
    exports.push(createExportPreparation(current.value, comparisons, studies, exports, command));
  }

  const scriptedScientificHash = scientificPreparationHash(current.value.missionInput, {
    bodies: declaredBodies,
    spacecraft,
    maneuvers,
    measurements,
    comparisons,
    studies,
  });

  const candidate = withAuthorityHash({
    ...withoutAuthorityHash(current.value),
    declaredBodies,
    commands,
    checkpoints,
    reports,
    spacecraft,
    maneuvers,
    maneuverPreparations,
    measurements,
    comparisons,
    studies,
    exports,
    commandCount: commands.length,
    checkpointCount: checkpoints.length,
    reportCount: reports.length,
    bodyCount: declaredBodies.length,
    scriptedScientificHash,
  });
  const validated = validateLabScriptMissionAuthority(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

export function validateLabScriptMissionAuthority(value: unknown): LabScriptMissionAuthorityValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "missionPlanId", "missionDefinitionHash", "sourceHash", "unitContextId",
    "unitContextHash", "unitContext", "missionInput", "baselineCheckpoint", "declaredBodies", "commands", "checkpoints",
    "reports", "spacecraft", "maneuvers", "maneuverPreparations", "measurements", "comparisons", "studies",
    "exports", "commandCount", "checkpointCount", "reportCount", "bodyCount", "manualScientificHash",
    "scriptedScientificHash", "authorityHash",
  ]) || value.schemaVersion !== LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION || !identifier(value.id) ||
      !identifier(value.missionPlanId) || !identifier(value.missionDefinitionHash) || !identifier(value.sourceHash) ||
      !identifier(value.unitContextId) || !identifier(value.unitContextHash) || !identifier(value.manualScientificHash) ||
      !identifier(value.scriptedScientificHash) || !identifier(value.authorityHash) ||
      !boundedInteger(value.commandCount, 0, MAX_LABSCRIPT_MISSION_COMMANDS) ||
      !boundedInteger(value.checkpointCount, 0, MAX_LABSCRIPT_MISSION_CHECKPOINTS) ||
      !boundedInteger(value.reportCount, 0, MAX_LABSCRIPT_MISSION_REPORTS) ||
      !boundedInteger(value.bodyCount, 0, MAX_LABSCRIPT_MISSION_BODIES) ||
      !Array.isArray(value.declaredBodies) || !Array.isArray(value.commands) || !Array.isArray(value.checkpoints) ||
      !Array.isArray(value.reports) || !Array.isArray(value.spacecraft) || !Array.isArray(value.maneuvers) ||
      !Array.isArray(value.maneuverPreparations) || !Array.isArray(value.measurements) ||
      !Array.isArray(value.comparisons) || !Array.isArray(value.studies) || !Array.isArray(value.exports)) {
    return failure("LabScript mission authority envelope, identity, counts, or exact keys are invalid.");
  }
  const missionInput = validateMissionExecutionInput(value.missionInput);
  if (!missionInput.ok) return failure(missionInput.error);
  const context = validateUnitContext(value.unitContext);
  if (!context.ok) return failure(context.error);
  const baselineCheckpoint = validateMissionExecutionCheckpoint(value.baselineCheckpoint, missionInput.value);
  if (!baselineCheckpoint.ok) return failure(baselineCheckpoint.error);
  if (value.missionPlanId !== missionInput.value.missionPlanId ||
      value.missionDefinitionHash !== missionInput.value.missionDefinitionHash ||
      value.sourceHash !== missionInput.value.sourceHash ||
      value.unitContextId !== context.value.id || value.unitContextHash !== unitContextHash(context.value) ||
      value.unitContextHash !== missionInput.value.unitSystemHash) {
    return failure("LabScript mission authority identity does not match its validated mission execution input.");
  }
  if (value.commands.length !== value.commandCount || value.checkpoints.length !== value.checkpointCount ||
      value.reports.length !== value.reportCount || value.declaredBodies.length !== value.bodyCount) {
    return failure("LabScript mission authority retained counts do not match their bounded evidence arrays.");
  }
  if (value.commands.length > MAX_LABSCRIPT_MISSION_COMMANDS || value.checkpoints.length > MAX_LABSCRIPT_MISSION_CHECKPOINTS ||
      value.reports.length > MAX_LABSCRIPT_MISSION_REPORTS || value.declaredBodies.length > MAX_LABSCRIPT_MISSION_BODIES ||
      value.spacecraft.length > MAX_LABSCRIPT_MISSION_SPACECRAFT || value.maneuvers.length > MAX_LABSCRIPT_MISSION_MANEUVERS ||
      value.maneuverPreparations.length > MAX_LABSCRIPT_MISSION_MANEUVERS ||
      value.measurements.length > MAX_LABSCRIPT_MISSION_MEASUREMENTS ||
      value.comparisons.length > MAX_LABSCRIPT_MISSION_COMPARISONS || value.studies.length > MAX_LABSCRIPT_MISSION_STUDIES ||
      value.exports.length > MAX_LABSCRIPT_MISSION_EXPORTS) {
    return failure("LabScript mission authority exceeds a retained evidence bound.");
  }

  const commands: LabScriptMissionCommandEvidence[] = [];
  let derivedBodies: LabScriptMissionBodyDraft[] = [];
  const derivedCheckpoints: LabScriptMissionCheckpointEvidence[] = [];
  const derivedReports: LabScriptMissionReportEvidence[] = [];
  let derivedSpacecraft: LabScriptMissionSpacecraftPreparation[] = [];
  let derivedManeuvers: ManeuverNode[] = [];
  const derivedManeuverPreparations: LabScriptMissionManeuverPreparation[] = [];
  const derivedMeasurements: MeasurementDefinition[] = [];
  const derivedComparisons: ComparisonDocument[] = [];
  const derivedStudies: LabScriptMissionStudyPreparation[] = [];
  const derivedExports: LabScriptMissionExportPreparation[] = [];
  const operationIds = new Set<string>();
  for (let index = 0; index < value.commands.length; index += 1) {
    const command = parseCommandEvidence(value.commands[index], index, missionInput.value.missionPlanId, value.unitContextId, value.unitContextHash);
    if (!command.ok) return command;
    if (operationIds.has(command.value.id)) return failure(`LabScript mission command '${command.value.id}' is duplicated.`);
    operationIds.add(command.value.id);
    commands.push(command.value);
    try {
      if (command.value.statementKind === "body") derivedBodies = applyBodyCommand(derivedBodies, command.value);
      if (command.value.statementKind === "spacecraft") {
        derivedSpacecraft = applySpacecraftCommandFromValues(
          missionInput.value,
          context.value,
          derivedBodies,
          derivedSpacecraft,
          derivedManeuvers,
          command.value,
        );
      }
      if (command.value.statementKind === "maneuver") {
        const maneuverResult = applyManeuverCommandFromValues(
          missionInput.value,
          derivedSpacecraft,
          derivedManeuvers,
          derivedManeuverPreparations,
          command.value,
        );
        derivedManeuvers = maneuverResult.maneuvers;
      }
      if (command.value.statementKind === "checkpoint") {
        derivedCheckpoints.push(createCheckpointEvidenceFromValues(
          missionInput.value.missionPlanId,
          baselineCheckpoint.value,
          command.value,
        ));
      }
      if (command.value.statementKind === "report") {
        derivedReports.push(createReportEvidenceFromValues(
          missionInput.value.missionPlanId,
          baselineCheckpoint.value.hash,
          command.value,
        ));
      }
      if (command.value.statementKind === "measurement") {
        derivedMeasurements.push(createMeasurementPreparationFromValues(
          missionInput.value,
          derivedBodies,
          derivedMeasurements,
          command.value,
        ));
      }
      if (command.value.statementKind === "comparison") {
        derivedComparisons.push(createComparisonPreparationFromValues(
          missionInput.value,
          context.value,
          derivedComparisons,
          command.value,
        ));
      }
      if (command.value.statementKind === "sweep") {
        derivedStudies.push(createStudyPreparationFromValues(
          missionInput.value,
          context.value,
          derivedStudies,
          command.value,
        ));
      }
      if (command.value.statementKind === "export") {
        derivedExports.push(createExportPreparationFromValues(
          missionInput.value,
          context.value,
          derivedComparisons,
          derivedStudies,
          derivedExports,
          command.value,
        ));
      }
    } catch (error) {
      return failure(error instanceof Error ? error.message : "LabScript mission command evidence is inconsistent.");
    }
  }
  if (!canonicalManeuverSequence(derivedManeuvers) ||
      !(value.maneuvers as readonly unknown[]).every((maneuver, index) =>
        record(maneuver) && maneuver.sequence === index)) {
    return failure("LabScript mission authority maneuver sequence must be unique, contiguous, and deterministic.");
  }
  if (hashCanonical(derivedBodies) !== hashCanonical(value.declaredBodies) ||
      hashCanonical(derivedCheckpoints) !== hashCanonical(value.checkpoints) ||
      hashCanonical(derivedReports) !== hashCanonical(value.reports) ||
      hashCanonical(derivedSpacecraft) !== hashCanonical(value.spacecraft) ||
      hashCanonical(derivedManeuvers) !== hashCanonical(value.maneuvers) ||
      hashCanonical(derivedManeuverPreparations) !== hashCanonical(value.maneuverPreparations) ||
      hashCanonical(derivedMeasurements) !== hashCanonical(value.measurements) ||
      hashCanonical(derivedComparisons) !== hashCanonical(value.comparisons) ||
      hashCanonical(derivedStudies) !== hashCanonical(value.studies) ||
      hashCanonical(derivedExports) !== hashCanonical(value.exports)) {
    return failure("LabScript mission authority derived scientific artifacts are inconsistent with its command log.");
  }
  const manualScientificHash = scientificPreparationHash(missionInput.value, {
    bodies: [], spacecraft: [], maneuvers: [], measurements: [], comparisons: [], studies: [],
  });
  const scriptedScientificHash = scientificPreparationHash(missionInput.value, {
    bodies: derivedBodies,
    spacecraft: derivedSpacecraft,
    maneuvers: derivedManeuvers,
    measurements: derivedMeasurements,
    comparisons: derivedComparisons,
    studies: derivedStudies,
  });
  if (manualScientificHash !== value.manualScientificHash || scriptedScientificHash !== value.scriptedScientificHash) {
    return failure("LabScript mission authority manual or scripted scientific hash is stale.");
  }

  const normalized = {
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: value.id,
    missionPlanId: missionInput.value.missionPlanId,
    missionDefinitionHash: missionInput.value.missionDefinitionHash,
    sourceHash: missionInput.value.sourceHash,
    unitContextId: value.unitContextId,
    unitContextHash: missionInput.value.unitSystemHash,
    unitContext: context.value,
    missionInput: missionInput.value,
    baselineCheckpoint: baselineCheckpoint.value,
    declaredBodies: derivedBodies,
    commands,
    checkpoints: derivedCheckpoints,
    reports: derivedReports,
    spacecraft: derivedSpacecraft,
    maneuvers: derivedManeuvers,
    maneuverPreparations: derivedManeuverPreparations,
    measurements: derivedMeasurements,
    comparisons: derivedComparisons,
    studies: derivedStudies,
    exports: derivedExports,
    commandCount: commands.length,
    checkpointCount: derivedCheckpoints.length,
    reportCount: derivedReports.length,
    bodyCount: derivedBodies.length,
    manualScientificHash,
    scriptedScientificHash,
  } as const;
  const expectedAuthorityHash = authorityHash(normalized);
  if (expectedAuthorityHash !== value.authorityHash) {
    return failure(`LabScript mission authority hash does not match its validated mission state and evidence (expected ${expectedAuthorityHash}, received ${value.authorityHash}).`);
  }
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_LABSCRIPT_MISSION_AUTHORITY_BYTES) {
    return failure(`LabScript mission authority exceeds ${MAX_LABSCRIPT_MISSION_AUTHORITY_BYTES} bytes.`);
  }
  return { ok: true, value: clonePlain({ ...normalized, authorityHash: value.authorityHash }) };
}

function decodeSupportedOperation(operation: CompiledLabScriptOperation): {
  readonly kind: SupportedMissionControlStatement;
  readonly action: string;
  readonly payload: Readonly<Record<string, unknown>>;
} {
  const kind = operation.statementKind;
  if (![
    "units", "body", "spacecraft", "maneuver", "run", "step", "checkpoint", "measurement",
    "comparison", "sweep", "report", "export",
  ].includes(kind)) {
    throw new Error(
      `LabScript '${kind}' statements are not supported by the Mission Control authority; the transaction was not committed.`,
    );
  }
  const effect = operation.effect;
  const action = effect.kind === "host-action" ? effect.action
    : effect.kind === "document-operation" ? effect.operation
      : "";
  const payload = effect.kind === "host-action" || effect.kind === "document-operation" ? effect.value : null;
  if (!record(payload)) throw new Error(`LabScript '${kind}' command payload is not an object.`);
  const decodedKind = kind as SupportedMissionControlStatement;
  validateCommandPayload(decodedKind, action, payload, null, null);
  return { kind: decodedKind, action, payload: clonePlain(payload) };
}

function createCommandEvidence(
  authority: LabScriptMissionAuthority,
  operation: CompiledLabScriptOperation,
  statementKind: SupportedMissionControlStatement,
  action: string,
  payload: Readonly<Record<string, unknown>>,
): LabScriptMissionCommandEvidence {
  validateCommandPayload(statementKind, action, payload, authority.unitContextId, authority.unitContextHash);
  const base = {
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: operation.id,
    sequence: authority.commands.length,
    missionPlanId: authority.missionPlanId,
    statementKind,
    action,
    payload: clonePlain(payload),
    payloadHash: hashCanonical(payload),
    sourceSpan: clonePlain(operation.sourceSpan),
  } as const;
  return { ...base, evidenceHash: hashCanonical({ version: COMMAND_EVIDENCE_VERSION, ...base }) };
}

function parseCommandEvidence(
  value: unknown,
  sequence: number,
  missionPlanId: string,
  unitContextId: unknown,
  unitContextHash: unknown,
): { readonly ok: true; readonly value: LabScriptMissionCommandEvidence } | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "sequence", "missionPlanId", "statementKind", "action", "payload", "payloadHash",
    "sourceSpan", "evidenceHash",
  ]) || value.schemaVersion !== LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION || !identifier(value.id) ||
      value.sequence !== sequence || value.missionPlanId !== missionPlanId || !supportedKind(value.statementKind) ||
      typeof value.action !== "string" || !record(value.payload) || !identifier(value.payloadHash) ||
      !sourceSpan(value.sourceSpan) || !identifier(value.evidenceHash)) {
    return failure(`LabScript mission command ${sequence} has invalid identity, ordering, or exact keys.`);
  }
  try {
    validateCommandPayload(value.statementKind, value.action, value.payload, unitContextId, unitContextHash);
  } catch (error) {
    return failure(error instanceof Error ? error.message : `LabScript mission command ${sequence} is invalid.`);
  }
  const base = {
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: value.id,
    sequence,
    missionPlanId,
    statementKind: value.statementKind,
    action: value.action,
    payload: clonePlain(value.payload),
    payloadHash: hashCanonical(value.payload),
    sourceSpan: clonePlain(value.sourceSpan as unknown as SourceSpan),
  } as const;
  if (base.payloadHash !== value.payloadHash ||
      hashCanonical({ version: COMMAND_EVIDENCE_VERSION, ...base }) !== value.evidenceHash) {
    return failure(`LabScript mission command ${sequence} has stale payload or evidence hashes.`);
  }
  return { ok: true, value: { ...base, evidenceHash: value.evidenceHash } };
}

function validateCommandPayload(
  kind: SupportedMissionControlStatement,
  action: string,
  payload: Readonly<Record<string, unknown>>,
  unitContextId: unknown,
  unitContextHash: unknown,
): void {
  if (JSON.stringify(payload).length > 262_144) throw new Error(`LabScript '${kind}' command payload exceeds its byte bound.`);
  if (kind === "units") {
    if (action !== "units" || !exactKeys(payload, ["action", "contextId", "contextHash"]) ||
        payload.action !== "use" || !identifier(payload.contextId) || !identifier(payload.contextHash) ||
        (unitContextId !== null && payload.contextId !== unitContextId) ||
        (unitContextHash !== null && payload.contextHash !== unitContextHash)) {
      throw new Error("LabScript units command does not match the qualified mission unit context.");
    }
    return;
  }
  if (kind === "body") {
    if (!["create", "replace", "delete"].includes(action) || payload.action !== action || !identifier(payload.id)) {
      throw new Error("LabScript body command identity or action is invalid.");
    }
    if (action === "delete") {
      if (!exactKeys(payload, ["action", "id"])) throw new Error("LabScript body deletion contains unknown fields.");
      return;
    }
    if (!exactKeys(payload, ["action", "id", "definition"]) || !record(payload.definition) ||
        !exactKeys(payload.definition, ["mass", "fixed"]) || !positiveFinite(payload.definition.mass) ||
        typeof payload.definition.fixed !== "boolean") {
      throw new Error("LabScript body draft must contain only a positive finite mass and explicit fixed flag.");
    }
    return;
  }
  if (kind === "spacecraft") {
    if (!["attach", "detach"].includes(action) || payload.action !== action ||
        !identifier(payload.id) || !identifier(payload.bodyId)) {
      throw new Error("LabScript spacecraft command identity, body binding, or action is invalid.");
    }
    if (action === "detach") {
      if (!exactKeys(payload, ["action", "id", "bodyId"])) {
        throw new Error("LabScript spacecraft detach contains unknown fields.");
      }
      return;
    }
    if (!exactKeys(payload, ["action", "id", "bodyId", "definition"]) || !record(payload.definition) ||
        !exactKeys(payload.definition, [
          "label", "dryMass", "payloadMass", "propellantMass", "wetMass", "minimumReservePropellant", "engine",
        ]) || !text(payload.definition.label, 160) || !record(payload.definition.engine) ||
        !exactKeys(payload.definition.engine, [
          "id", "label", "maximumThrustNewtons", "specificImpulseSeconds", "minimumThrottle",
          "maximumContinuousBurnDurationSeconds",
        ])) {
      throw new Error("LabScript spacecraft attach must contain the exact supported spacecraft and engine preparation fields.");
    }
    return;
  }
  if (kind === "maneuver") {
    if (!["add", "remove", "execute"].includes(action) || payload.action !== action || !identifier(payload.id) ||
        !identifier(payload.spacecraftId) || !identifier(payload.bodyId) ||
        !boundedInteger(payload.coreStep, 0, Number.MAX_SAFE_INTEGER) || !finiteNonNegative(payload.simulationTime)) {
      throw new Error("LabScript maneuver command identity, binding, time, step, or action is invalid.");
    }
    if (action !== "add") {
      if (!exactKeys(payload, ["action", "id", "spacecraftId", "bodyId", "coreStep", "simulationTime"])) {
        throw new Error(`LabScript maneuver ${action} contains unknown fields.`);
      }
      return;
    }
    if (!exactKeys(payload, ["action", "id", "spacecraftId", "bodyId", "coreStep", "simulationTime", "definition"]) ||
        !strictManeuverDefinition(payload.definition)) {
      throw new Error("LabScript maneuver add requires an exact impulse or finite-burn definition.");
    }
    return;
  }
  if (kind === "run") {
    if (action !== "run" || !exactKeys(payload, ["duration", "seed"]) || !positiveFinite(payload.duration) ||
        !boundedInteger(payload.seed, 0, Number.MAX_SAFE_INTEGER)) {
      throw new Error("LabScript run command requires a positive finite duration and explicit non-negative seed.");
    }
    return;
  }
  if (kind === "step") {
    if (action !== "step" || !exactKeys(payload, ["count"]) || !boundedInteger(payload.count, 1, 1_000_000)) {
      throw new Error("LabScript step command requires a bounded positive count.");
    }
    return;
  }
  if (kind === "checkpoint") {
    const keys = payload.action === undefined ? ["id", "label"] : ["action", "id", "label"];
    if (action !== "create" || !exactKeys(payload, keys) || (payload.action !== undefined && payload.action !== "create") ||
        !identifier(payload.id) || !text(payload.label, 200)) {
      throw new Error("LabScript checkpoint command is invalid or contains unknown fields.");
    }
    return;
  }
  if (kind === "measurement") {
    const keys = payload.extensionId === undefined ? ["id", "metric", "bodyIds"] : ["id", "metric", "bodyIds", "extensionId"];
    if (action !== "measurement" || !exactKeys(payload, keys) || !identifier(payload.id) ||
        !identifier(payload.metric) || !identifierArray(payload.bodyIds, 16) ||
        (payload.extensionId !== undefined && !identifier(payload.extensionId))) {
      throw new Error("LabScript measurement command is invalid or contains unknown fields.");
    }
    return;
  }
  if (kind === "comparison") {
    if (action !== "create" || !exactKeys(payload, ["id", "controlId", "variantId"]) ||
        !identifier(payload.id) || !identifier(payload.controlId) || !identifier(payload.variantId) ||
        payload.controlId === payload.variantId) {
      throw new Error("LabScript comparison command requires distinct Control and Variant identities.");
    }
    return;
  }
  if (kind === "sweep") {
    if (action !== "create" || !exactKeys(payload, ["id", "sampleCount", "workerCount", "seed", "definition"]) ||
        !identifier(payload.id) || !boundedInteger(payload.sampleCount, 1, 1_024) ||
        !boundedInteger(payload.workerCount, 1, 16) || !boundedInteger(payload.seed, 0, Number.MAX_SAFE_INTEGER) ||
        !record(payload.definition) || !exactKeys(payload.definition, [
          "title", "parameter", "targetBodyId", "directionDegrees", "minimum", "maximum", "runDuration",
          "successMeasurement", "stopCondition", "timeoutMs", "maxRetries",
        ])) {
      throw new Error("LabScript sweep command is invalid or contains unknown fields.");
    }
    return;
  }
  if (kind === "export") {
    if (action !== "export" || !exactKeys(payload, ["id", "kind"]) || !identifier(payload.id) ||
        !["experiment", "studio", "mission", "comparison", "study", "report", "lab-pack"].includes(String(payload.kind))) {
      throw new Error("LabScript export command is invalid or contains unknown fields.");
    }
    return;
  }
  const reportKeys = payload.action === undefined ? ["id", "format"] : ["action", "id", "format"];
  if (action !== "create" || !exactKeys(payload, reportKeys) || (payload.action !== undefined && payload.action !== "create") ||
      !identifier(payload.id) || !["json", "markdown", "html", "csv"].includes(String(payload.format))) {
    throw new Error("LabScript report command is invalid or contains unknown fields.");
  }
}

function applyBodyCommand(
  bodies: readonly LabScriptMissionBodyDraft[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionBodyDraft[] {
  const payload = command.payload;
  const id = String(payload.id);
  const index = bodies.findIndex((body) => body.id === id);
  if (command.action === "delete") {
    if (index < 0) throw new Error(`LabScript body '${id}' cannot be deleted because it is not declared by this authority.`);
    return bodies.filter((body) => body.id !== id).map(clonePlain);
  }
  if (command.action === "create" && index >= 0) throw new Error(`LabScript body '${id}' is already declared.`);
  if (command.action === "replace" && index < 0) throw new Error(`LabScript body '${id}' cannot be replaced because it is not declared.`);
  const definition = payload.definition as { readonly mass: number; readonly fixed: boolean };
  const next: LabScriptMissionBodyDraft = {
    id,
    mass: definition.mass,
    fixed: definition.fixed,
    sourceCommandId: command.id,
    definitionHash: hashCanonical({ id, mass: definition.mass, fixed: definition.fixed }),
  };
  const result = command.action === "replace"
    ? bodies.map((body) => body.id === id ? next : clonePlain(body))
    : [...bodies.map(clonePlain), next];
  if (result.length > MAX_LABSCRIPT_MISSION_BODIES) {
    throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_BODIES} body drafts.`);
  }
  return result;
}

function applySpacecraftCommand(
  authority: LabScriptMissionAuthority,
  spacecraft: readonly LabScriptMissionSpacecraftPreparation[],
  maneuvers: readonly ManeuverNode[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionSpacecraftPreparation[] {
  return applySpacecraftCommandFromValues(
    authority.missionInput,
    authority.unitContext,
    authority.declaredBodies,
    spacecraft,
    maneuvers,
    command,
  );
}

function applySpacecraftCommandFromValues(
  missionInput: MissionExecutionInput,
  context: UnitContext,
  bodies: readonly LabScriptMissionBodyDraft[],
  spacecraft: readonly LabScriptMissionSpacecraftPreparation[],
  maneuvers: readonly ManeuverNode[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionSpacecraftPreparation[] {
  const id = String(command.payload.id);
  const bodyId = String(command.payload.bodyId);
  const existingIndex = spacecraft.findIndex((candidate) => candidate.id === id);
  if (command.action === "detach") {
    if (existingIndex < 0 || spacecraft[existingIndex].bodyId !== bodyId) {
      throw new Error(`LabScript spacecraft '${id}' cannot be detached because its retained body binding is absent or different.`);
    }
    if (maneuvers.some((maneuver) => maneuver.spacecraftId === id)) {
      throw new Error(`LabScript spacecraft '${id}' cannot be detached while retained maneuvers reference it.`);
    }
    return spacecraft.filter((candidate) => candidate.id !== id).map(clonePlain);
  }
  if (existingIndex >= 0) throw new Error(`LabScript spacecraft '${id}' is already attached.`);
  if (spacecraft.length >= MAX_LABSCRIPT_MISSION_SPACECRAFT) {
    throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_SPACECRAFT} spacecraft.`);
  }
  const body = resolvePreparedBody(missionInput, bodies, bodyId);
  if (!body) throw new Error(`LabScript spacecraft body '${bodyId}' is not present in the qualified mission baseline or body drafts.`);
  const definition = command.payload.definition as Readonly<Record<string, unknown>>;
  const engineInput = definition.engine as Readonly<Record<string, unknown>>;
  const engineCandidate: EngineDefinition = {
    schemaVersion: 1,
    id: String(engineInput.id),
    label: String(engineInput.label),
    maximumThrust: unitQualifiedScalar(Number(engineInput.maximumThrustNewtons), "force", "si.newton"),
    specificImpulse: unitQualifiedScalar(Number(engineInput.specificImpulseSeconds), "specific-impulse", "si.second-specific-impulse"),
    minimumThrottle: Number(engineInput.minimumThrottle),
    maximumContinuousBurnDuration: unitQualifiedScalar(
      Number(engineInput.maximumContinuousBurnDurationSeconds),
      "time",
      "si.second",
    ),
  };
  const engine = validateEngineDefinition(engineCandidate, context);
  if (!engine.ok) throw new Error(engine.error);
  const spacecraftCandidate: SpacecraftDefinition = {
    schemaVersion: 1,
    id,
    bodyId,
    label: String(definition.label),
    unitContextHash: unitContextHash(context),
    engineId: engine.value.id,
    dryMass: unitQualifiedScalar(Number(definition.dryMass), "mass", "si.kilogram"),
    payloadMass: unitQualifiedScalar(Number(definition.payloadMass), "mass", "si.kilogram"),
    propellantMass: unitQualifiedScalar(Number(definition.propellantMass), "mass", "si.kilogram"),
    wetMass: unitQualifiedScalar(Number(definition.wetMass), "mass", "si.kilogram"),
    minimumReservePropellant: unitQualifiedScalar(Number(definition.minimumReservePropellant), "mass", "si.kilogram"),
  };
  const parsedSpacecraft = validateSpacecraftDefinition(spacecraftCandidate, context, unitContextHash(context));
  if (!parsedSpacecraft.ok) throw new Error(parsedSpacecraft.error);
  const propulsion = resolveSpacecraftPropulsion(parsedSpacecraft.value, engine.value, context, body);
  if (!propulsion.ok) throw new Error(propulsion.error);
  const base = {
    id,
    bodyId,
    sourceCommandId: command.id,
    engine: engine.value,
    spacecraft: parsedSpacecraft.value,
  } as const;
  return [...spacecraft.map(clonePlain), {
    ...base,
    scientificHash: hashCanonical({ version: ARTIFACT_EVIDENCE_VERSION, kind: "spacecraft", ...base }),
  }];
}

function applyManeuverCommand(
  authority: LabScriptMissionAuthority,
  spacecraft: readonly LabScriptMissionSpacecraftPreparation[],
  maneuvers: readonly ManeuverNode[],
  preparations: LabScriptMissionManeuverPreparation[],
  command: LabScriptMissionCommandEvidence,
): { readonly maneuvers: ManeuverNode[] } {
  return applyManeuverCommandFromValues(authority.missionInput, spacecraft, maneuvers, preparations, command);
}

function applyManeuverCommandFromValues(
  missionInput: MissionExecutionInput,
  spacecraft: readonly LabScriptMissionSpacecraftPreparation[],
  maneuvers: readonly ManeuverNode[],
  preparations: LabScriptMissionManeuverPreparation[],
  command: LabScriptMissionCommandEvidence,
): { readonly maneuvers: ManeuverNode[] } {
  const id = String(command.payload.id);
  const spacecraftId = String(command.payload.spacecraftId);
  const bodyId = String(command.payload.bodyId);
  const binding = spacecraft.find((candidate) => candidate.id === spacecraftId && candidate.bodyId === bodyId);
  if (!binding) throw new Error(`LabScript maneuver '${id}' has no qualified retained spacecraft/body binding.`);
  const index = maneuvers.findIndex((candidate) => candidate.id === id);
  if (command.action === "remove") {
    if (index < 0) throw new Error(`LabScript maneuver '${id}' cannot be removed because it is not retained.`);
    const preparationIndex = preparations.findIndex((candidate) => candidate.maneuverId === id);
    if (preparationIndex >= 0) preparations.splice(preparationIndex, 1);
    return {
      maneuvers: maneuvers
        .filter((candidate) => candidate.id !== id)
        .map((candidate, sequence) => ({ ...clonePlain(candidate), sequence })),
    };
  }
  if (command.action === "execute") {
    if (index < 0) throw new Error(`LabScript maneuver '${id}' cannot be prepared because it is not retained.`);
    if (preparations.some((candidate) => candidate.id === `maneuver-preparation:${id}`)) {
      throw new Error(`LabScript maneuver '${id}' already has a retained execution preparation.`);
    }
    if (preparations.length >= MAX_LABSCRIPT_MISSION_MANEUVERS) {
      throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_MANEUVERS} maneuver preparations.`);
    }
    const maneuver = maneuvers[index];
    const base = {
      id: `maneuver-preparation:${id}`,
      maneuverId: id,
      sourceCommandId: command.id,
      status: "prepared-not-executed" as const,
      scientificHash: hashCanonical({
        version: ARTIFACT_EVIDENCE_VERSION,
        kind: "maneuver-preparation",
        missionPlanId: missionInput.missionPlanId,
        missionDefinitionHash: missionInput.missionDefinitionHash,
        maneuver,
        spacecraft: binding,
      }),
      reason: "The maneuver is validated and scientifically bound, but LabScript does not apply arbitrary runtime commands; execution requires the mission executor and exact ignition state.",
    };
    preparations.push(base);
    return { maneuvers: maneuvers.map(clonePlain) };
  }
  if (index >= 0) throw new Error(`LabScript maneuver '${id}' is already retained.`);
  if (maneuvers.length >= MAX_LABSCRIPT_MISSION_MANEUVERS) {
    throw new Error(`LabScript mission authority cannot retain more than ${MAX_LABSCRIPT_MISSION_MANEUVERS} maneuvers.`);
  }
  const definition = command.payload.definition as Readonly<Record<string, unknown>>;
  const base = {
    schemaVersion: 1 as const,
    id,
    spacecraftId,
    bodyId,
    sequence: maneuvers.length,
    simulationTime: Number(command.payload.simulationTime),
    coreStep: Number(command.payload.coreStep),
    unitContextHash: binding.spacecraft.unitContextHash,
    frame: clonePlain(definition.frame),
    label: String(definition.label),
  };
  const candidate = definition.kind === "impulse"
    ? { ...base, kind: "impulse" as const, deltaVelocity: clonePlain(definition.deltaVelocity) }
    : {
        ...base,
        kind: "finite-burn" as const,
        direction: clonePlain(definition.direction),
        throttle: Number(definition.throttle),
        duration: Number(definition.duration),
      };
  const parsed = validateManeuverNode(candidate);
  if (!parsed.ok) throw new Error(parsed.error);
  const primaryBodyId = parsed.value.frame.kind === "local-orbital" ? parsed.value.frame.primaryBodyId : null;
  if (primaryBodyId !== null &&
      !missionInput.initialSnapshot.bodies.some((body) => body.id === primaryBodyId)) {
    throw new Error(`LabScript maneuver '${id}' local-orbital primary '${primaryBodyId}' is outside the qualified mission baseline.`);
  }
  const previous = maneuvers.at(-1);
  if (previous && (parsed.value.coreStep < previous.coreStep || parsed.value.simulationTime < previous.simulationTime)) {
    throw new Error("LabScript retained maneuvers must remain monotonic in core step and simulation time.");
  }
  return { maneuvers: [...maneuvers.map(clonePlain), parsed.value] };
}

function createMeasurementPreparation(
  authority: LabScriptMissionAuthority,
  measurements: readonly MeasurementDefinition[],
  command: LabScriptMissionCommandEvidence,
): MeasurementDefinition {
  return createMeasurementPreparationFromValues(authority.missionInput, authority.declaredBodies, measurements, command);
}

function createMeasurementPreparationFromValues(
  missionInput: MissionExecutionInput,
  bodies: readonly LabScriptMissionBodyDraft[],
  measurements: readonly MeasurementDefinition[],
  command: LabScriptMissionCommandEvidence,
): MeasurementDefinition {
  const id = String(command.payload.id);
  if (measurements.some((candidate) => candidate.id === id)) throw new Error(`LabScript measurement '${id}' is duplicated.`);
  const kind = String(command.payload.metric) as MeasurementKind;
  const bodyIds = command.payload.bodyIds as readonly string[];
  for (const bodyId of bodyIds) {
    if (!resolvePreparedBody(missionInput, bodies, bodyId)) throw new Error(`LabScript measurement '${id}' references unknown body '${bodyId}'.`);
  }
  if (command.payload.extensionId !== undefined && command.payload.extensionId !== "builtin.speed") {
    throw new Error(`LabScript measurement extension '${String(command.payload.extensionId)}' is not mounted in the scientific authority.`);
  }
  const target = measurementTarget(kind, bodyIds);
  const definition = createMeasurementDefinition({
    id,
    label: `LabScript ${kind}`,
    kind,
    target,
    unit: defaultUnitForMeasurement(kind),
    sampleInterval: missionInput.initialDefinition.runtime.timestep,
    enabled: true,
  });
  const validation = validateMeasurementDefinition(definition);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function createComparisonPreparation(
  authority: LabScriptMissionAuthority,
  comparisons: readonly ComparisonDocument[],
  command: LabScriptMissionCommandEvidence,
): ComparisonDocument {
  return createComparisonPreparationFromValues(authority.missionInput, authority.unitContext, comparisons, command);
}

function createComparisonPreparationFromValues(
  missionInput: MissionExecutionInput,
  context: UnitContext,
  comparisons: readonly ComparisonDocument[],
  command: LabScriptMissionCommandEvidence,
): ComparisonDocument {
  const id = String(command.payload.id);
  if (comparisons.some((candidate) => candidate.id === id)) throw new Error(`LabScript comparison '${id}' is duplicated.`);
  const source = createMissionExperiment(missionInput, context);
  const created = createComparisonDocument(source, { id, title: `LabScript comparison ${id}`, now: PREPARATION_TIMESTAMP });
  created.control.experiment.id = String(command.payload.controlId);
  created.variant.experiment.id = String(command.payload.variantId);
  const validation = validateComparisonDocument(created);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function createStudyPreparation(
  authority: LabScriptMissionAuthority,
  studies: readonly LabScriptMissionStudyPreparation[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionStudyPreparation {
  return createStudyPreparationFromValues(authority.missionInput, authority.unitContext, studies, command);
}

function createStudyPreparationFromValues(
  missionInput: MissionExecutionInput,
  context: UnitContext,
  studies: readonly LabScriptMissionStudyPreparation[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionStudyPreparation {
  const id = String(command.payload.id);
  if (studies.some((candidate) => candidate.definition.id === id)) throw new Error(`LabScript study '${id}' is duplicated.`);
  const definition = command.payload.definition as Readonly<Record<string, unknown>>;
  if (definition.targetBodyId !== null &&
      !missionInput.initialSnapshot.bodies.some((body) => body.id === definition.targetBodyId)) {
    throw new Error(`LabScript study '${id}' target body '${String(definition.targetBodyId)}' is outside the qualified mission baseline.`);
  }
  const source = createMissionExperiment(missionInput, context);
  const candidate: StudyDefinition = {
    schemaVersion: 1,
    id,
    experimentId: source.id,
    title: String(definition.title),
    dimensions: [{
      id: `${id}:dimension:0`,
      parameter: definition.parameter as StudyDefinition["dimensions"][number]["parameter"],
      targetBodyId: definition.targetBodyId === null ? null : String(definition.targetBodyId),
      directionDegrees: Number(definition.directionDegrees),
      minimum: Number(definition.minimum),
      maximum: Number(definition.maximum),
      sampleCount: Number(command.payload.sampleCount),
    }],
    runDuration: Number(definition.runDuration),
    successMeasurement: definition.successMeasurement as StudyDefinition["successMeasurement"],
    stopCondition: clonePlain(definition.stopCondition) as StudyDefinition["stopCondition"],
    workerPoolSize: Number(command.payload.workerCount),
    timeoutMs: Number(definition.timeoutMs),
    maxRetries: Number(definition.maxRetries),
    createdAt: PREPARATION_TIMESTAMP,
  };
  const parsed = validateStudyDefinition(candidate);
  if (!parsed.ok) throw new Error(parsed.error);
  const base = { definition: parsed.value, deterministicSeed: Number(command.payload.seed) } as const;
  return { ...base, scientificHash: hashCanonical({ version: ARTIFACT_EVIDENCE_VERSION, kind: "study", ...base }) };
}

function createExportPreparation(
  authority: LabScriptMissionAuthority,
  comparisons: readonly ComparisonDocument[],
  studies: readonly LabScriptMissionStudyPreparation[],
  exports: readonly LabScriptMissionExportPreparation[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionExportPreparation {
  return createExportPreparationFromValues(authority.missionInput, authority.unitContext, comparisons, studies, exports, command);
}

function createExportPreparationFromValues(
  missionInput: MissionExecutionInput,
  context: UnitContext,
  comparisons: readonly ComparisonDocument[],
  studies: readonly LabScriptMissionStudyPreparation[],
  exports: readonly LabScriptMissionExportPreparation[],
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionExportPreparation {
  const id = String(command.payload.id);
  const kind = String(command.payload.kind) as LabScriptMissionExportPreparation["kind"];
  if (exports.some((candidate) => candidate.id === id)) throw new Error(`LabScript export '${id}' is duplicated.`);
  let filename: string | null = null;
  let contentHash: string | null = null;
  let byteLength: number | null = null;
  let reason: string;
  let status: LabScriptMissionExportPreparation["status"] = "prepared";
  const source = createMissionExperiment(missionInput, context);
  if (kind === "experiment") {
    const text = JSON.stringify(source);
    filename = `${id}.json`; contentHash = hashCanonical(source); byteLength = textByteLength(text);
    reason = "A strictly validated mission-baseline experiment export is prepared; no download occurs until the user requests it.";
  } else if (kind === "comparison" && comparisons.length > 0) {
    const document = comparisons.at(-1)!;
    const text = JSON.stringify(document);
    filename = `${id}.comparison.json`; contentHash = hashCanonical(document); byteLength = textByteLength(text);
    reason = "The latest independent-arm comparison document is prepared for export.";
  } else if (kind === "study" && studies.length > 0) {
    const document = studies.at(-1)!.definition;
    const text = JSON.stringify(document);
    filename = `${id}.study.json`; contentHash = hashCanonical(document); byteLength = textByteLength(text);
    reason = "The latest validated deterministic study definition is prepared for export.";
  } else if (kind === "lab-pack") {
    const documents = [
      { kind: "experiment" as const, document: source, adapter: experimentLabPackAdapter },
      ...comparisons.map((document) => ({ kind: "comparison" as const, document, adapter: comparisonLabPackAdapter })),
      ...studies.map(({ definition }) => ({ kind: "study" as const, document: definition, adapter: studyLabPackAdapter })),
    ];
    const pack = exportLabPack({
      id,
      title: `LabScript prepared pack ${id}`,
      packVersion: "1.0.0",
      createdAt: PREPARATION_TIMESTAMP,
      minimumApplicationVersion: "3.0.0",
      documents,
    });
    filename = pack.filename; contentHash = pack.container.manifest.packHash; byteLength = textByteLength(pack.text);
    reason = "A canonical Lab Pack is prepared from validated experiment, comparison, and study documents; its integrity hash is not publisher authentication.";
  } else {
    status = "unavailable";
    reason = kind === "comparison" || kind === "study"
      ? `No validated ${kind} document exists earlier in this atomic transaction.`
      : `The '${kind}' export family has no safe mounted document adapter in this LabScript authority.`;
  }
  const base = { id, kind, status, filename, contentHash, byteLength, reason } as const;
  return {
    ...base,
    evidenceHash: hashCanonical({
      version: ARTIFACT_EVIDENCE_VERSION,
      artifactType: "export",
      export: base,
    }),
  };
}

function createMissionExperiment(missionInput: MissionExecutionInput, context: UnitContext): ExperimentDocument {
  const definition = missionInput.initialDefinition;
  const snapshot = missionInput.initialSnapshot;
  // Experiment documents intentionally bound their interactive timestep more tightly than
  // MissionExecutionInput. A prepared comparison/study is a new independent run, so adapt
  // the qualified mission baseline to the nearest supported experiment timestep without
  // claiming that it is the already-executed mission trajectory.
  const experimentTimestep = Math.min(1, Math.max(0.000001, definition.runtime.timestep));
  const maximumMass = Math.max(...snapshot.bodies.map((body) => body.mass));
  const massScale = Math.max(1, maximumMass / 1_000_000_000_000);
  const experimentContext = experimentUnitContext(context, massScale);
  const universe: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: {
      G: definition.forceModel.gravity.strength * massScale,
      gravityExponent: definition.forceModel.gravity.exponent,
      dt: experimentTimestep,
      softening: definition.forceModel.gravity.softening,
      ...(definition.forceModel.drag ? { airDensity: definition.forceModel.drag.coefficient / massScale } : {}),
      collisionPolicy: definition.collisionPolicy.type,
      restitution: collisionRestitution(definition.collisionPolicy),
      integrator: definition.integrator.id === "rk4" ? "rk4" : "velocity-verlet",
      accuracyMode: definition.runtime.accuracyMode,
      substeps: definition.runtime.substeps,
    },
    bodies: snapshot.bodies.map((body) => ({
      ...clonePlain(body),
      mass: body.mass / massScale,
      ...(body.thrust ? { thrust: { x: body.thrust.x / massScale, y: body.thrust.y / massScale } } : {}),
      ...(body.density !== undefined ? { density: body.density / massScale } : {}),
      color: "#d8ecff",
    })),
    simulationTime: snapshot.time,
    stepCount: missionInput.initialLogicalStep,
  };
  return createExperimentDocument({
    id: `${missionInput.missionPlanId}:labscript-source`,
    title: "Qualified LabScript mission baseline",
    description: massScale === 1
      ? "Deterministically adapted from the validated MissionExecutionInput baseline."
      : "Deterministically adapted from the validated MissionExecutionInput baseline with an explicitly calibrated mass unit; G and every mass-dependent scalar preserve the same physical dynamics.",
    unitContext: experimentContext,
    initialUniverse: universe,
    currentUniverse: universe,
    modelVersion: missionInput.compilerVersion,
    simulation: {
      integrator: definition.integrator.id === "rk4" ? "rk4" : "velocity-verlet",
      timestep: experimentTimestep,
      accuracyMode: definition.runtime.accuracyMode,
      seed: null,
      collisionPolicy: definition.collisionPolicy.type,
      restitution: collisionRestitution(definition.collisionPolicy),
      runDuration: snapshot.time,
    },
  }, { now: PREPARATION_TIMESTAMP });
}

function experimentUnitContext(context: UnitContext, massScale: number): UnitContext {
  if (massScale === 1) return clonePlain(context);
  if (context.system.calibration.kind !== "si-scaled") {
    throw new Error("The mission baseline exceeds ExperimentDocument mass bounds and its unscaled unit context cannot be truthfully adapted.");
  }
  const candidate: UnitContext = {
    schemaVersion: 1,
    id: `${context.id}.labscript-mass-scaled`,
    system: {
      schemaVersion: 1,
      id: `${context.system.id}.labscript-mass-scaled`,
      label: `${context.system.label} (LabScript experiment mass scale)`,
      kind: "custom",
      calibration: {
        ...context.system.calibration,
        massKilogramsPerUnit: context.system.calibration.massKilogramsPerUnit * massScale,
      },
      provenance: {
        schemaVersion: 1,
        kind: "custom",
        source: "Physics Sandbox OS LabScript Mission Control adapter",
        sourceVersion: ARTIFACT_EVIDENCE_VERSION,
        citation: null,
        limitations: [
          ...context.system.provenance.limitations.slice(0, 14),
          `One simulation mass unit equals ${context.system.calibration.massKilogramsPerUnit * massScale} kilograms so the authoritative mission baseline fits bounded ExperimentDocument scalars.`,
          "Body masses, density, continuous force, and gravitational strength are co-scaled to preserve the physical equations.",
        ],
      },
    },
    display: clonePlain(context.display),
    customUnits: clonePlain(context.customUnits),
  };
  const validated = validateUnitContext(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function resolvePreparedBody(
  missionInput: MissionExecutionInput,
  bodies: readonly LabScriptMissionBodyDraft[],
  id: string,
) {
  const baseline = missionInput.initialSnapshot.bodies.find((body) => body.id === id);
  if (baseline) return baseline;
  const draft = bodies.find((body) => body.id === id);
  return draft ? {
    id: draft.id,
    mass: draft.mass,
    radius: 1,
    position: { x: 0, y: 0 },
    velocity: { x: 0, y: 0 },
    fixed: draft.fixed,
  } : null;
}

function measurementTarget(kind: MeasurementKind, bodyIds: readonly string[]): MeasurementTarget {
  if (["position-x", "position-y", "speed"].includes(kind)) {
    if (bodyIds.length !== 1) throw new Error(`LabScript ${kind} measurement requires exactly one ordered body id.`);
    return { kind: "body", bodyId: bodyIds[0] };
  }
  if (["separation", "closest-approach", "orbital-period", "trajectory-divergence"].includes(kind)) {
    if (bodyIds.length !== 2 || bodyIds[0] === bodyIds[1]) {
      throw new Error(`LabScript ${kind} measurement requires exactly two distinct ordered body ids.`);
    }
    return { kind: "pair", primaryBodyId: bodyIds[0], secondaryBodyId: bodyIds[1] };
  }
  if (bodyIds.length < 1) throw new Error(`LabScript ${kind} system measurement requires an explicit body scope.`);
  return { kind: "system" };
}

function scientificPreparationHash(
  missionInput: MissionExecutionInput,
  artifacts: {
    readonly bodies: readonly LabScriptMissionBodyDraft[];
    readonly spacecraft: readonly LabScriptMissionSpacecraftPreparation[];
    readonly maneuvers: readonly ManeuverNode[];
    readonly measurements: readonly MeasurementDefinition[];
    readonly comparisons: readonly ComparisonDocument[];
    readonly studies: readonly LabScriptMissionStudyPreparation[];
  },
): string {
  return hashCanonical({
    version: PREPARATION_HASH_VERSION,
    missionPlanId: missionInput.missionPlanId,
    missionDefinitionHash: missionInput.missionDefinitionHash,
    sourceHash: missionInput.sourceHash,
    unitSystemHash: missionInput.unitSystemHash,
    baselineSnapshot: missionInput.initialSnapshot,
    bodies: artifacts.bodies,
    spacecraft: artifacts.spacecraft,
    maneuvers: artifacts.maneuvers,
    measurements: artifacts.measurements,
    comparisons: artifacts.comparisons,
    studies: artifacts.studies,
  });
}

function collisionRestitution(policy: MissionExecutionInput["initialDefinition"]["collisionPolicy"]): number {
  if (policy.type === "elastic") return policy.restitution ?? 1;
  if (policy.type === "inelastic") return 0;
  return policy.type === "pass-through" ? 1 : 0;
}

function textByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function createCheckpointEvidence(
  authority: LabScriptMissionAuthority,
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionCheckpointEvidence {
  if (authority.checkpoints.some((checkpoint) => checkpoint.id === command.payload.id)) {
    throw new Error(`LabScript checkpoint '${String(command.payload.id)}' is already retained.`);
  }
  return createCheckpointEvidenceFromValues(authority.missionPlanId, authority.baselineCheckpoint, command);
}

function createCheckpointEvidenceFromValues(
  missionPlanId: string,
  checkpoint: MissionExecutionCheckpoint,
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionCheckpointEvidence {
  const base = {
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: String(command.payload.id),
    label: String(command.payload.label),
    sourceCommandId: command.id,
    missionPlanId,
    checkpointHash: checkpoint.hash,
    simulationTime: checkpoint.snapshot.time,
    coreStep: checkpoint.snapshot.step,
  } as const;
  return { ...base, evidenceHash: hashCanonical({ version: CHECKPOINT_EVIDENCE_VERSION, ...base }) };
}

function createReportEvidence(
  authority: LabScriptMissionAuthority,
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionReportEvidence {
  if (authority.reports.some((report) => report.id === command.payload.id)) {
    throw new Error(`LabScript report '${String(command.payload.id)}' is already retained.`);
  }
  return createReportEvidenceFromValues(authority.missionPlanId, authority.baselineCheckpoint.hash, command);
}

function createReportEvidenceFromValues(
  missionPlanId: string,
  checkpointHash: string,
  command: LabScriptMissionCommandEvidence,
): LabScriptMissionReportEvidence {
  const base = {
    schemaVersion: LABSCRIPT_MISSION_AUTHORITY_SCHEMA_VERSION,
    id: String(command.payload.id),
    format: command.payload.format as LabScriptMissionReportEvidence["format"],
    sourceCommandId: command.id,
    missionPlanId,
    sourceCheckpointHash: checkpointHash,
    commandEvidenceHash: command.evidenceHash,
  } as const;
  return { ...base, evidenceHash: hashCanonical({ version: REPORT_EVIDENCE_VERSION, ...base }) };
}

function withAuthorityHash(
  value: Omit<LabScriptMissionAuthority, "authorityHash">,
): LabScriptMissionAuthority {
  const normalized = clonePlain(value);
  return { ...normalized, authorityHash: authorityHash(normalized) };
}

function withoutAuthorityHash(
  value: LabScriptMissionAuthority,
): Omit<LabScriptMissionAuthority, "authorityHash"> {
  const candidate = clonePlain(value) as unknown as Record<string, unknown>;
  delete candidate.authorityHash;
  return candidate as unknown as Omit<LabScriptMissionAuthority, "authorityHash">;
}

function authorityHash(value: Omit<LabScriptMissionAuthority, "authorityHash">): string {
  return hashCanonical({ version: AUTHORITY_HASH_VERSION, ...value });
}

function supportedKind(value: unknown): value is SupportedMissionControlStatement {
  return [
    "units", "body", "spacecraft", "maneuver", "run", "step", "checkpoint", "measurement",
    "comparison", "sweep", "report", "export",
  ].includes(String(value));
}

function sourceSpan(value: unknown): value is SourceSpan {
  return record(value) && exactKeys(value, ["start", "end"]) && sourcePosition(value.start) && sourcePosition(value.end) &&
    (value.end as { offset: number }).offset >= (value.start as { offset: number }).offset;
}

function sourcePosition(value: unknown): boolean {
  return record(value) && exactKeys(value, ["offset", "line", "column"]) &&
    boundedInteger(value.offset, 0, Number.MAX_SAFE_INTEGER) && boundedInteger(value.line, 1, Number.MAX_SAFE_INTEGER) &&
    boundedInteger(value.column, 1, Number.MAX_SAFE_INTEGER);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Readonly<Record<string, unknown>>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/u.test(value);
}

function text(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function positiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function identifierArray(value: unknown, maximum: number): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maximum &&
    value.every(identifier) && new Set(value).size === value.length;
}

function strictManeuverDefinition(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!record(value) || !record(value.frame) || !["inertial", "local-orbital"].includes(String(value.frame.kind))) {
    return false;
  }
  const validFrame = value.frame.kind === "inertial"
    ? exactKeys(value.frame, ["kind"])
    : exactKeys(value.frame, ["kind", "primaryBodyId"]) && identifier(value.frame.primaryBodyId);
  if (!validFrame || typeof value.label !== "string" || value.label.length > 160) return false;
  if (value.kind === "impulse") {
    return exactKeys(value, ["kind", "frame", "label", "deltaVelocity"]) && finiteNonzeroVector(value.deltaVelocity);
  }
  return value.kind === "finite-burn" &&
    exactKeys(value, ["kind", "frame", "label", "direction", "throttle", "duration"]) &&
    finiteNonzeroVector(value.direction) && positiveFinite(value.throttle) && Number(value.throttle) <= 1 &&
    positiveFinite(value.duration) && Number(value.duration) <= 1_000_000_000;
}

function finiteNonzeroVector(value: unknown): boolean {
  return record(value) && exactKeys(value, ["x", "y"]) &&
    typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y) &&
    (value.x !== 0 || value.y !== 0);
}

function canonicalManeuverSequence(value: readonly ManeuverNode[]): boolean {
  return value.every((maneuver, index) => maneuver.sequence === index) &&
    new Set(value.map((maneuver) => maneuver.sequence)).size === value.length;
}

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
}

function failure(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
