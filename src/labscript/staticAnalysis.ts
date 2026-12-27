import { literalToValue, type LabScriptDocument, type LabScriptStatement, type LabScriptStatementKind, type LabScriptValue } from "./ast";
import { hasLabScriptErrors, sortLabScriptDiagnostics } from "./diagnostics";
import type { LabScriptDiagnostic } from "./token";

export const LABSCRIPT_MAX_RUN_DURATION = 1_000_000_000;
export const LABSCRIPT_MAX_CORE_STEPS = 10_000_000;
export const LABSCRIPT_MAX_SWEEP_SAMPLES = 1_024;
export const LABSCRIPT_MAX_SWEEP_WORKERS = 16;
export const LABSCRIPT_MAX_OUTPUTS = 64;
export const LABSCRIPT_MAX_GENERATED_DOCUMENTS = 512;
export const LABSCRIPT_MAX_COMPILED_OPERATIONS = 20_000;

export interface LabScriptAnalysisContext {
  readonly unitContexts: readonly { readonly id: string; readonly hash: string }[];
  readonly bodyIds: readonly string[];
  readonly spacecraft: readonly { readonly id: string; readonly bodyId: string }[];
  readonly maneuvers: readonly {
    readonly id: string;
    readonly spacecraftId: string;
    readonly bodyId: string;
    readonly executionPrepared: boolean;
  }[];
  readonly extensionIds: readonly string[];
}

export interface LabScriptResourceEstimate {
  readonly statements: number;
  readonly runDuration: number;
  readonly coreSteps: number;
  readonly sweepSamples: number;
  readonly outputs: number;
  readonly generatedDocuments: number;
  readonly compiledOperations: number;
}

export interface LabScriptAnalysisResult {
  readonly ok: boolean;
  readonly diagnostics: readonly LabScriptDiagnostic[];
  readonly resources: LabScriptResourceEstimate;
  readonly unitContext: { readonly id: string; readonly hash: string } | null;
}

type Payload = Readonly<Record<string, LabScriptValue>>;

const ALLOWED_KEYS: Readonly<Record<LabScriptStatementKind, readonly string[]>> = Object.freeze({
  units: ["action", "contextId", "contextHash"],
  scenario: ["action", "id", "contentHash", "definition"],
  reference: ["action", "id", "definition"],
  body: ["action", "id", "definition"],
  engine: ["action", "id", "definition"],
  spacecraft: ["action", "id", "bodyId", "definition"],
  objective: ["action", "id", "definition"],
  constraint: ["action", "id", "definition"],
  maneuver: ["action", "id", "spacecraftId", "bodyId", "coreStep", "simulationTime", "definition"],
  template: ["action", "id", "definition"],
  run: ["duration", "seed"],
  step: ["count"],
  checkpoint: ["id", "label"],
  measurement: ["id", "metric", "bodyIds", "extensionId"],
  comparison: ["id", "controlId", "variantId"],
  sweep: ["id", "sampleCount", "workerCount", "seed", "definition"],
  study: ["id", "family", "seed", "definition"],
  assertion: ["path", "operator", "value"],
  report: ["id", "format"],
  "report-layout": ["id", "definition"],
  book: ["action", "id", "definition"],
  package: ["id", "format", "definition"],
  export: ["id", "kind"],
});

export function analyzeLabScript(
  document: LabScriptDocument,
  context: LabScriptAnalysisContext,
): LabScriptAnalysisResult {
  const diagnostics: LabScriptDiagnostic[] = [];
  const bodyIds = new Set(context.bodyIds);
  const spacecraft = new Map(context.spacecraft.map((item) => [item.id, item.bodyId]));
  const maneuvers = new Map(context.maneuvers.map((item) => [item.id, {
    spacecraftId: item.spacecraftId,
    bodyId: item.bodyId,
    executionPrepared: item.executionPrepared,
  }]));
  const knownExtensions = new Set(context.extensionIds);
  const declaredIds = new Map<string, LabScriptStatement>();
  let selectedUnit: { id: string; hash: string } | null = null;
  let runDuration = 0;
  let coreSteps = 0;
  let sweepSamples = 0;
  let outputs = 0;
  let generatedDocuments = 0;
  let compiledOperations = 0;
  let previousManeuverStep = -1;
  let previousManeuverTime = -1;

  for (let index = 0; index < document.statements.length; index += 1) {
    const statement = document.statements[index];
    const value = literalToValue(statement.payload);
    if (!record(value)) {
      add(diagnostics, statement, "LS3001", "Statement payload must resolve to an object.");
      continue;
    }
    validateAllowedKeys(statement, value, diagnostics);
    if (index === 0 && statement.kind !== "units") {
      add(diagnostics, statement, "LS3002", "The first statement must select an explicit unit context.");
    }
    if (statement.kind !== "units" && selectedUnit === null) {
      add(diagnostics, statement, "LS3003", "A valid units statement is required before other statements.");
    }
    switch (statement.kind) {
      case "units": {
        if (selectedUnit) { add(diagnostics, statement, "LS3004", "Unit context may be selected only once per script."); break; }
        if (value.action !== "use" || !identifier(value.contextId) || !hash(value.contextHash)) {
          add(diagnostics, statement, "LS3005", "Units statement requires action 'use', contextId, and contextHash."); break;
        }
        const available = context.unitContexts.find((item) => item.id === value.contextId && item.hash === value.contextHash);
        if (!available) { add(diagnostics, statement, "LS3006", "Selected unit context id/hash is unavailable or mismatched."); break; }
        selectedUnit = { ...available };
        break;
      }
      case "reference":
      case "engine":
      case "objective":
      case "constraint":
      case "template": {
        if (!identifier(value.id) || !oneOf(value.action, ["create", "replace", "remove"]) ||
            (value.action !== "remove" && !record(value.definition))) {
          add(diagnostics, statement, "LS3007", `${statement.kind} requires a valid action, id, and declarative definition.`);
        } else {
          duplicateDefinitionId(declaredIds, `${statement.kind}:${value.id}`, statement, diagnostics);
          generatedDocuments += value.action === "create" ? 1 : 0;
        }
        break;
      }
      case "scenario": {
        if (!identifier(value.id) || !oneOf(value.action, ["create", "replace", "remove"]) ||
            (value.action !== "remove" && !hash(value.contentHash) && !record(value.definition))) {
          add(diagnostics, statement, "LS3008", "scenario requires a valid action, id, and exact contentHash or bounded definition.");
        } else {
          duplicateDefinitionId(declaredIds, `scenario:${value.id}`, statement, diagnostics);
          generatedDocuments += value.action === "create" ? 1 : 0;
        }
        break;
      }
      case "body": {
        if (!identifier(value.id) || !oneOf(value.action, ["create", "replace", "delete"])) {
          add(diagnostics, statement, "LS3010", "Body statement requires a valid id and create/replace/delete action."); break;
        }
        if (value.action === "create") {
          if (bodyIds.has(value.id)) add(diagnostics, statement, "LS3011", `Body '${value.id}' already exists.`);
          else { bodyIds.add(value.id); generatedDocuments += 1; }
          if (!record(value.definition)) add(diagnostics, statement, "LS3012", "Body create requires a declarative definition object.");
        } else if (!bodyIds.has(value.id)) {
          add(diagnostics, statement, "LS3013", `Body '${value.id}' does not exist.`);
        } else if (value.action === "delete") {
          bodyIds.delete(value.id);
          for (const [id, bodyId] of spacecraft) {
            if (bodyId !== value.id) continue;
            spacecraft.delete(id);
            for (const [maneuverId, maneuver] of maneuvers) {
              if (maneuver.spacecraftId === id) maneuvers.delete(maneuverId);
            }
          }
        } else if (!record(value.definition)) add(diagnostics, statement, "LS3014", "Body replace requires a declarative definition object.");
        break;
      }
      case "spacecraft": {
        if (!identifier(value.id) || !identifier(value.bodyId) || !oneOf(value.action, ["attach", "detach"])) {
          add(diagnostics, statement, "LS3020", "Spacecraft statement requires id, bodyId, and attach/detach action."); break;
        }
        if (!bodyIds.has(value.bodyId)) add(diagnostics, statement, "LS3021", `Spacecraft body '${value.bodyId}' is unresolved.`);
        if (value.action === "attach") {
          if (spacecraft.has(value.id)) add(diagnostics, statement, "LS3022", `Spacecraft '${value.id}' already exists.`);
          else { spacecraft.set(value.id, value.bodyId); generatedDocuments += 1; }
          if (!record(value.definition)) add(diagnostics, statement, "LS3023", "Spacecraft attach requires a declarative definition object.");
        } else if (!spacecraft.has(value.id)) {
          add(diagnostics, statement, "LS3024", `Spacecraft '${value.id}' does not exist.`);
        } else if (spacecraft.get(value.id) !== value.bodyId) {
          add(diagnostics, statement, "LS3025", `Spacecraft '${value.id}' is not attached to body '${value.bodyId}'.`);
        } else if ([...maneuvers.values()].some((maneuver) => maneuver.spacecraftId === value.id)) {
          add(diagnostics, statement, "LS3026", `Spacecraft '${value.id}' cannot detach while retained maneuvers reference it.`);
        } else {
          spacecraft.delete(value.id);
        }
        break;
      }
      case "maneuver": {
        if (!identifier(value.id) || !identifier(value.spacecraftId) || !identifier(value.bodyId) ||
          !oneOf(value.action, ["add", "remove", "execute"])) {
          add(diagnostics, statement, "LS3030", "Maneuver identity, binding, or action is invalid."); break;
        }
        const bindingResolved = spacecraft.get(value.spacecraftId) === value.bodyId;
        if (!bindingResolved) add(diagnostics, statement, "LS3031", "Maneuver spacecraft/body binding is unresolved.");
        if (!safeNonNegativeInteger(value.coreStep) || !finiteNonNegative(value.simulationTime)) {
          add(diagnostics, statement, "LS3032", "Maneuver coreStep and simulationTime must be finite and non-negative.");
        } else if (value.coreStep < previousManeuverStep || value.simulationTime < previousManeuverTime) {
          add(diagnostics, statement, "LS3033", "Maneuver ordering must not move backward in core step or simulation time.");
        } else { previousManeuverStep = value.coreStep; previousManeuverTime = value.simulationTime; }
        const retained = maneuvers.get(value.id);
        if (value.action === "add") {
          if (retained) {
            add(diagnostics, statement, "LS3035", `Maneuver '${value.id}' already exists.`);
          } else if (!record(value.definition)) {
            add(diagnostics, statement, "LS3034", "Maneuver add requires a declarative definition object.");
          } else if (bindingResolved) {
            maneuvers.set(value.id, {
              spacecraftId: value.spacecraftId,
              bodyId: value.bodyId,
              executionPrepared: false,
            });
          }
        } else if (!retained) {
          add(diagnostics, statement, "LS3036", `Maneuver '${value.id}' does not exist.`);
        } else if (retained.spacecraftId !== value.spacecraftId || retained.bodyId !== value.bodyId) {
          add(diagnostics, statement, "LS3037", `Maneuver '${value.id}' binding does not match its retained definition.`);
        } else if (value.action === "execute") {
          if (retained.executionPrepared) {
            add(diagnostics, statement, "LS3038", `Maneuver '${value.id}' already has an execution preparation.`);
          } else if (bindingResolved) {
            maneuvers.set(value.id, { ...retained, executionPrepared: true });
          }
        } else if (bindingResolved) {
          maneuvers.delete(value.id);
        }
        generatedDocuments += value.action === "add" ? 1 : 0;
        break;
      }
      case "run": {
        if (!finitePositive(value.duration) || !safeNonNegativeInteger(value.seed)) add(diagnostics, statement, "LS3040", "Run requires positive finite duration and an explicit non-negative integer seed.");
        else runDuration += value.duration;
        break;
      }
      case "step": {
        if (!safePositiveInteger(value.count)) add(diagnostics, statement, "LS3041", "Step count must be a positive safe integer.");
        else coreSteps += value.count;
        break;
      }
      case "checkpoint": {
        if (!identifier(value.id) || !boundedText(value.label, 160)) add(diagnostics, statement, "LS3050", "Checkpoint requires a valid id and bounded label.");
        else duplicateDefinitionId(declaredIds, `checkpoint:${value.id}`, statement, diagnostics);
        generatedDocuments += 1;
        break;
      }
      case "measurement": {
        if (!identifier(value.id) || !identifier(value.metric) || !identifierArray(value.bodyIds, 16) || value.bodyIds.some((id) => !bodyIds.has(id))) {
          add(diagnostics, statement, "LS3060", "Measurement identity, metric, or body references are invalid.");
        }
        if (value.extensionId !== undefined && (!identifier(value.extensionId) || !knownExtensions.has(value.extensionId))) {
          add(diagnostics, statement, "LS3061", "Measurement extension is unavailable or incompatible.");
        }
        duplicateDefinitionId(declaredIds, `measurement:${String(value.id)}`, statement, diagnostics);
        break;
      }
      case "comparison": {
        if (!identifier(value.id) || !identifier(value.controlId) || !identifier(value.variantId) || value.controlId === value.variantId) {
          add(diagnostics, statement, "LS3070", "Comparison requires distinct valid Control and Variant ids.");
        }
        duplicateDefinitionId(declaredIds, `comparison:${String(value.id)}`, statement, diagnostics);
        generatedDocuments += 1;
        break;
      }
      case "sweep": {
        if (!identifier(value.id) || !safePositiveInteger(value.sampleCount) || !safePositiveInteger(value.workerCount) ||
          value.workerCount > LABSCRIPT_MAX_SWEEP_WORKERS || !safeNonNegativeInteger(value.seed) || !record(value.definition)) {
          add(diagnostics, statement, "LS3080", "Sweep identity, definition, samples, workers, or deterministic seed is invalid.");
        } else sweepSamples += value.sampleCount;
        duplicateDefinitionId(declaredIds, `sweep:${String(value.id)}`, statement, diagnostics);
        generatedDocuments += 1;
        break;
      }
      case "study": {
        if (!identifier(value.id) || !oneOf(value.family, ["uncertainty", "optimization"]) ||
            !safeNonNegativeInteger(value.seed) || !record(value.definition)) {
          add(diagnostics, statement, "LS3081", "Study identity, family, seed, or declarative definition is invalid.");
        } else {
          duplicateDefinitionId(declaredIds, `study:${value.id}`, statement, diagnostics);
          generatedDocuments += 1;
        }
        break;
      }
      case "assertion": {
        if (!path(value.path) || !oneOf(value.operator, ["equals", "not-equals", "less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal"]) ||
          !(value.value === null || typeof value.value === "boolean" || typeof value.value === "number" || typeof value.value === "string")) {
          add(diagnostics, statement, "LS3090", "Assertion path, operator, or scalar value is invalid.");
        }
        break;
      }
      case "report": {
        if (!identifier(value.id) || !oneOf(value.format, ["json", "csv", "markdown", "html"])) {
          add(diagnostics, statement, "LS3100", "Report id or format is unsupported.");
        } else duplicateDefinitionId(declaredIds, `report:${value.id}`, statement, diagnostics);
        outputs += 1; generatedDocuments += 1;
        break;
      }
      case "report-layout": {
        if (!identifier(value.id) || !record(value.definition)) add(diagnostics, statement, "LS3101", "Report layout requires an id and declarative definition.");
        else duplicateDefinitionId(declaredIds, `report-layout:${value.id}`, statement, diagnostics);
        generatedDocuments += 1;
        break;
      }
      case "book": {
        if (!identifier(value.id) || !oneOf(value.action, ["draft", "publish", "reference"]) || !record(value.definition)) {
          add(diagnostics, statement, "LS3102", "Book requires a supported action, id, and declarative definition.");
        } else duplicateDefinitionId(declaredIds, `book:${value.id}`, statement, diagnostics);
        generatedDocuments += 1;
        break;
      }
      case "package": {
        if (!identifier(value.id) || value.format !== "pslab" || !record(value.definition)) {
          add(diagnostics, statement, "LS3103", "Package requires an id, pslab format, and declarative definition.");
        } else duplicateDefinitionId(declaredIds, `package:${value.id}`, statement, diagnostics);
        outputs += 1; generatedDocuments += 1;
        break;
      }
      case "export": {
        if (!identifier(value.id) || !oneOf(value.kind, ["experiment", "studio", "mission", "comparison", "study", "report", "lab-pack"])) {
          add(diagnostics, statement, "LS3110", "Export id or kind is unsupported.");
        } else duplicateDefinitionId(declaredIds, `export:${value.id}`, statement, diagnostics);
        outputs += 1;
        break;
      }
    }
    compiledOperations += operationExpansion(statement.kind, value);
  }

  const resources = { statements: document.statements.length, runDuration, coreSteps, sweepSamples, outputs, generatedDocuments, compiledOperations };
  if (runDuration > LABSCRIPT_MAX_RUN_DURATION) addAtDocument(diagnostics, document, "LS3200", `Total run duration exceeds ${LABSCRIPT_MAX_RUN_DURATION}.`);
  if (coreSteps > LABSCRIPT_MAX_CORE_STEPS) addAtDocument(diagnostics, document, "LS3201", `Total core steps exceed ${LABSCRIPT_MAX_CORE_STEPS}.`);
  if (sweepSamples > LABSCRIPT_MAX_SWEEP_SAMPLES) addAtDocument(diagnostics, document, "LS3202", `Total sweep samples exceed ${LABSCRIPT_MAX_SWEEP_SAMPLES}.`);
  if (outputs > LABSCRIPT_MAX_OUTPUTS) addAtDocument(diagnostics, document, "LS3203", `Output count exceeds ${LABSCRIPT_MAX_OUTPUTS}.`);
  if (generatedDocuments > LABSCRIPT_MAX_GENERATED_DOCUMENTS) addAtDocument(diagnostics, document, "LS3204", `Generated document count exceeds ${LABSCRIPT_MAX_GENERATED_DOCUMENTS}.`);
  if (compiledOperations > LABSCRIPT_MAX_COMPILED_OPERATIONS) addAtDocument(diagnostics, document, "LS3205", `Compiled operation estimate exceeds ${LABSCRIPT_MAX_COMPILED_OPERATIONS}.`);
  const ordered = sortLabScriptDiagnostics(diagnostics);
  return { ok: !hasLabScriptErrors(ordered), diagnostics: ordered, resources, unitContext: selectedUnit };
}

function validateAllowedKeys(statement: LabScriptStatement, payload: Payload, diagnostics: LabScriptDiagnostic[]): void {
  const allowed = new Set(ALLOWED_KEYS[statement.kind]);
  for (const key of Object.keys(payload)) if (!allowed.has(key)) add(diagnostics, statement, "LS3000", `Unsupported ${statement.kind} field '${key}'.`);
}

function operationExpansion(kind: LabScriptStatementKind, payload: Payload): number {
  if (kind === "sweep" && safePositiveInteger(payload.sampleCount)) return payload.sampleCount;
  if (kind === "step" && safePositiveInteger(payload.count)) return payload.count;
  return 1;
}

function duplicateDefinitionId(map: Map<string, LabScriptStatement>, key: string, statement: LabScriptStatement, diagnostics: LabScriptDiagnostic[]): void {
  if (map.has(key)) add(diagnostics, statement, "LS3120", `Duplicate script identity '${key}'.`); else map.set(key, statement);
}

function add(diagnostics: LabScriptDiagnostic[], statement: LabScriptStatement, code: string, message: string): void { diagnostics.push({ code, severity: "error", message, span: statement.span }); }
function addAtDocument(diagnostics: LabScriptDiagnostic[], document: LabScriptDocument, code: string, message: string): void { diagnostics.push({ code, severity: "error", message, span: document.span }); }
function record(value: LabScriptValue | undefined): value is Payload { return typeof value === "object" && value !== null && !Array.isArray(value); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function hash(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 240 && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(value); }
function boundedText(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function finitePositive(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value) && value > 0; }
function finiteNonNegative(value: unknown): value is number { return typeof value === "number" && Number.isFinite(value) && value >= 0; }
function safeNonNegativeInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function safePositiveInteger(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function identifierArray(value: unknown, maximum: number): value is string[] { return Array.isArray(value) && value.length > 0 && value.length <= maximum && value.every(identifier) && new Set(value).size === value.length; }
function oneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T { return typeof value === "string" && allowed.includes(value as T); }
function path(value: unknown): value is string { return typeof value === "string" && value.length > 0 && value.length <= 240 && value.split(".").every(identifier); }
