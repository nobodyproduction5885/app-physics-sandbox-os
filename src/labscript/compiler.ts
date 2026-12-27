import { literalToValue, type LabScriptDocument, type LabScriptStatement, type LabScriptStatementKind, type LabScriptValue } from "./ast";
import {
  LABSCRIPT_MAX_COMPILED_OPERATIONS,
  LABSCRIPT_MAX_CORE_STEPS,
  LABSCRIPT_MAX_GENERATED_DOCUMENTS,
  LABSCRIPT_MAX_OUTPUTS,
  LABSCRIPT_MAX_RUN_DURATION,
  LABSCRIPT_MAX_SWEEP_SAMPLES,
  analyzeLabScript,
  type LabScriptAnalysisContext,
  type LabScriptResourceEstimate,
} from "./staticAnalysis";
import {
  hashLabScriptDocument,
  parseCanonicalLabScriptDocument,
  serializeLabScriptDocument,
} from "./serialization";
import type { SourceSpan } from "./token";
import { hashCanonical } from "../simulation/replay";

export const LABSCRIPT_COMPILER_VERSION = "mission-control.labscript-compiler/1" as const;
export const LABSCRIPT_COMPILED_SCHEMA_VERSION = 1 as const;
export const LABSCRIPT_MAX_EFFECTS_PER_STATEMENT = 64;

const issuedCompiledPlans = new WeakSet<object>();

export type LabScriptEffect =
  | { readonly kind: "simulation-command"; readonly value: unknown }
  | { readonly kind: "document-operation"; readonly documentKind: string; readonly operation: string; readonly value: unknown }
  | { readonly kind: "host-action"; readonly action: string; readonly value: unknown }
  | { readonly kind: "assertion"; readonly path: string; readonly operator: string; readonly expected: null | boolean | number | string };

export interface LabScriptCompilationAdapter {
  readonly id: string;
  readonly version: string;
  readonly statementKind: LabScriptStatementKind;
  compile(statement: LabScriptStatement, payload: Readonly<Record<string, LabScriptValue>>): readonly LabScriptEffect[];
}

export interface CompiledLabScriptOperation {
  readonly id: string;
  readonly sequence: number;
  readonly statementKind: LabScriptStatementKind;
  readonly adapterId: string;
  readonly adapterVersion: string;
  readonly effect: LabScriptEffect;
  readonly sourceSpan: SourceSpan;
}

export interface CompiledLabScript {
  readonly schemaVersion: typeof LABSCRIPT_COMPILED_SCHEMA_VERSION;
  readonly compilerVersion: typeof LABSCRIPT_COMPILER_VERSION;
  readonly scriptHash: string;
  readonly unitContextId: string;
  readonly unitContextHash: string;
  readonly resources: LabScriptResourceEstimate;
  readonly operations: readonly CompiledLabScriptOperation[];
  readonly compiledHash: string;
}

export type CompiledLabScriptValidationResult =
  | { readonly ok: true; readonly value: CompiledLabScript }
  | { readonly ok: false; readonly error: string };

export function compileLabScript(
  document: LabScriptDocument,
  context: LabScriptAnalysisContext,
  adapters: readonly LabScriptCompilationAdapter[],
): CompiledLabScript {
  const normalizedDocument = parseCanonicalLabScriptDocument(serializeLabScriptDocument(document));
  const analysis = analyzeLabScript(normalizedDocument, context);
  if (!analysis.ok || !analysis.unitContext) throw new Error(analysis.diagnostics.map((item) => `${item.code}: ${item.message}`).join(" "));
  const adapterByKind = new Map<LabScriptStatementKind, LabScriptCompilationAdapter>();
  for (const adapter of adapters) {
    if (!identifier(adapter.id) || !version(adapter.version)) throw new Error("LabScript compilation adapter identity is invalid.");
    if (adapterByKind.has(adapter.statementKind)) throw new Error(`Duplicate LabScript adapter for '${adapter.statementKind}'.`);
    adapterByKind.set(adapter.statementKind, adapter);
  }
  const scriptHash = hashLabScriptDocument(normalizedDocument);
  const operations: CompiledLabScriptOperation[] = [];
  for (const statement of normalizedDocument.statements) {
    const adapter = adapterByKind.get(statement.kind);
    if (!adapter) throw new Error(`No trusted compilation adapter is registered for '${statement.kind}'.`);
    const payload = literalToValue(statement.payload);
    if (!record(payload)) throw new Error("Statement payload must be an object.");
    const effects = adapter.compile(statement, deepClone(payload));
    if (!Array.isArray(effects) || effects.length > LABSCRIPT_MAX_EFFECTS_PER_STATEMENT) {
      throw new Error(`Adapter '${adapter.id}' exceeded its effect bound.`);
    }
    for (const effect of effects) {
      validateEffect(effect);
      const sequence = operations.length;
      operations.push({
        id: `${scriptHash}:operation:${sequence}`,
        sequence,
        statementKind: statement.kind,
        adapterId: adapter.id,
        adapterVersion: adapter.version,
        effect: deepClone(effect),
        sourceSpan: deepClone(statement.span),
      });
    }
  }
  const base = {
    schemaVersion: LABSCRIPT_COMPILED_SCHEMA_VERSION,
    compilerVersion: LABSCRIPT_COMPILER_VERSION,
    scriptHash,
    unitContextId: analysis.unitContext.id,
    unitContextHash: analysis.unitContext.hash,
    resources: analysis.resources,
    operations,
  } as const;
  return issueCompiledPlan({ ...base, compiledHash: hashCanonical(base) });
}

/**
 * Strictly validates a compiler-issued declarative v1 plan before any host adapter sees it.
 * Serialized or caller-constructed plans are deliberately not executable capabilities.
 */
export function validateCompiledLabScript(value: unknown): CompiledLabScriptValidationResult {
  if (!recordUnknown(value) || !issuedCompiledPlans.has(value)) {
    return { ok: false, error: "Compiled LabScript was not issued by the trusted in-process compiler." };
  }
  if (!exactKeys(value, [
    "schemaVersion", "compilerVersion", "scriptHash", "unitContextId", "unitContextHash",
    "resources", "operations", "compiledHash",
  ]) || value.schemaVersion !== LABSCRIPT_COMPILED_SCHEMA_VERSION ||
    value.compilerVersion !== LABSCRIPT_COMPILER_VERSION || !hashToken(value.scriptHash) ||
    !identifierToken(value.unitContextId) || !portableHash(value.unitContextHash) ||
    !recordUnknown(value.resources) || !exactKeys(value.resources, [
      "statements", "runDuration", "coreSteps", "sweepSamples", "outputs",
      "generatedDocuments", "compiledOperations",
    ]) || !resourceEstimateValid(value.resources) || !Array.isArray(value.operations) ||
    value.operations.length > LABSCRIPT_MAX_COMPILED_OPERATIONS || !hashToken(value.compiledHash)) {
    return { ok: false, error: "Compiled LabScript is malformed or exceeds its declared bounds." };
  }
  const operations: CompiledLabScriptOperation[] = [];
  for (let index = 0; index < value.operations.length; index += 1) {
    const parsed = validateCompiledOperation(value.operations[index], String(value.scriptHash), index);
    if (!parsed.ok) return parsed;
    operations.push(parsed.value);
  }
  const resources = value.resources as unknown as LabScriptResourceEstimate;
  const base = {
    schemaVersion: LABSCRIPT_COMPILED_SCHEMA_VERSION,
    compilerVersion: LABSCRIPT_COMPILER_VERSION,
    scriptHash: value.scriptHash as string,
    unitContextId: value.unitContextId as string,
    unitContextHash: value.unitContextHash as string,
    resources: { ...resources },
    operations,
  } as const;
  if (hashCanonical(base) !== value.compiledHash) {
    return { ok: false, error: "Compiled LabScript hash does not match its canonical operations." };
  }
  return { ok: true, value: issueCompiledPlan(deepClone({ ...base, compiledHash: value.compiledHash as string })) };
}

export function dryRunLabScript(
  document: LabScriptDocument,
  context: LabScriptAnalysisContext,
  adapters: readonly LabScriptCompilationAdapter[],
): CompiledLabScript {
  return compileLabScript(document, context, adapters);
}

export function createDeclarativeLabScriptAdapters(): readonly LabScriptCompilationAdapter[] {
  const kinds: readonly LabScriptStatementKind[] = [
    "units", "scenario", "reference", "body", "engine", "spacecraft", "objective", "constraint",
    "maneuver", "template", "run", "step", "checkpoint", "measurement", "comparison", "sweep",
    "study", "assertion", "report", "report-layout", "book", "package", "export",
  ];
  return kinds.map((statementKind) => ({
    id: `mission-control.adapter.${statementKind}`,
    version: "1",
    statementKind,
    compile(_statement, payload) {
      if (statementKind === "assertion") {
        return [{ kind: "assertion", path: String(payload.path), operator: String(payload.operator), expected: payload.value as null | boolean | number | string }];
      }
      if (["scenario", "reference", "body", "engine", "spacecraft", "objective", "constraint", "maneuver",
        "template", "checkpoint", "comparison", "sweep", "study", "report", "report-layout", "book", "package"].includes(statementKind)) {
        return [{ kind: "document-operation", documentKind: statementKind, operation: String(payload.action ?? "create"), value: payload }];
      }
      return [{ kind: "host-action", action: statementKind, value: payload }];
    },
  }));
}

function validateEffect(effect: LabScriptEffect): void {
  if (!effect || typeof effect !== "object") throw new Error("Compilation adapter returned an invalid effect.");
  hashCanonical(effect);
  const bytes = new TextEncoder().encode(JSON.stringify(effect)).byteLength;
  if (bytes > 262_144) throw new Error("Compiled effect exceeds its serialized size bound.");
}

function validateCompiledOperation(
  value: unknown,
  scriptHash: string,
  sequence: number,
): { readonly ok: true; readonly value: CompiledLabScriptOperation } | { readonly ok: false; readonly error: string } {
  if (!recordUnknown(value) || !exactKeys(value, [
    "id", "sequence", "statementKind", "adapterId", "adapterVersion", "effect", "sourceSpan",
  ]) || value.id !== `${scriptHash}:operation:${sequence}` || value.sequence !== sequence ||
    !statementKind(value.statementKind) || value.adapterId !== `mission-control.adapter.${value.statementKind}` ||
    value.adapterVersion !== "1" || !validSourceSpan(value.sourceSpan)) {
    return { ok: false, error: `Compiled LabScript operation ${sequence} has invalid identity, ordering, adapter, or source span.` };
  }
  const effect = validateDeclarativeEffect(value.effect, value.statementKind);
  if (!effect.ok) return effect;
  return {
    ok: true,
    value: {
      id: value.id,
      sequence,
      statementKind: value.statementKind,
      adapterId: value.adapterId,
      adapterVersion: "1",
      effect: effect.value,
      sourceSpan: deepClone(value.sourceSpan as SourceSpan),
    },
  };
}

function validateDeclarativeEffect(
  value: unknown,
  kind: LabScriptStatementKind,
): { readonly ok: true; readonly value: LabScriptEffect } | { readonly ok: false; readonly error: string } {
  if (!recordUnknown(value) || typeof value.kind !== "string") {
    return { ok: false, error: "Compiled LabScript effect is malformed." };
  }
  if (kind === "assertion") {
    if (!exactKeys(value, ["kind", "path", "operator", "expected"]) || value.kind !== "assertion" ||
      typeof value.path !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,511}$/u.test(value.path) ||
      !["equals", "not-equals", "less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal"].includes(String(value.operator)) ||
      !scalar(value.expected)) return { ok: false, error: "Compiled LabScript assertion effect is invalid." };
    return { ok: true, value: deepClone(value as unknown as LabScriptEffect) };
  }
  const documentActions: Partial<Record<LabScriptStatementKind, readonly string[]>> = {
    scenario: ["create", "replace", "remove"],
    reference: ["create", "replace", "remove"],
    body: ["create", "replace", "delete"],
    engine: ["create", "replace", "remove"],
    spacecraft: ["attach", "detach"],
    objective: ["create", "replace", "remove"],
    constraint: ["create", "replace", "remove"],
    maneuver: ["add", "remove", "execute"],
    template: ["create", "replace", "remove"],
    checkpoint: ["create"],
    comparison: ["create"],
    sweep: ["create"],
    study: ["create"],
    report: ["create"],
    "report-layout": ["create"],
    book: ["draft", "publish", "reference"],
    package: ["create"],
  };
  const actions = documentActions[kind];
  if (actions) {
    if (!exactKeys(value, ["kind", "documentKind", "operation", "value"]) || value.kind !== "document-operation" ||
      value.documentKind !== kind || !actions.includes(String(value.operation)) || !canonicalRecord(value.value) ||
      !validDocumentOperationPayload(kind, String(value.operation), value.value)) {
      return { ok: false, error: `Compiled LabScript ${kind} document effect is invalid.` };
    }
    return { ok: true, value: deepClone(value as unknown as LabScriptEffect) };
  }
  if (!exactKeys(value, ["kind", "action", "value"]) || value.kind !== "host-action" ||
    value.action !== kind || !canonicalRecord(value.value) ||
    !["units", "run", "step", "measurement", "export"].includes(kind) ||
    !validHostActionPayload(kind, value.value)) {
    return { ok: false, error: `Compiled LabScript ${kind} host effect is not allowlisted.` };
  }
  return { ok: true, value: deepClone(value as unknown as LabScriptEffect) };
}

function resourceEstimateValid(value: Record<string, unknown>): boolean {
  return boundedInteger(value.statements, 0, 512) &&
    boundedNumber(value.runDuration, 0, LABSCRIPT_MAX_RUN_DURATION) &&
    boundedInteger(value.coreSteps, 0, LABSCRIPT_MAX_CORE_STEPS) &&
    boundedInteger(value.sweepSamples, 0, LABSCRIPT_MAX_SWEEP_SAMPLES) &&
    boundedInteger(value.outputs, 0, LABSCRIPT_MAX_OUTPUTS) &&
    boundedInteger(value.generatedDocuments, 0, LABSCRIPT_MAX_GENERATED_DOCUMENTS) &&
    boundedInteger(value.compiledOperations, 0, LABSCRIPT_MAX_COMPILED_OPERATIONS);
}

function validSourceSpan(value: unknown): value is SourceSpan {
  if (!recordUnknown(value) || !exactKeys(value, ["start", "end"]) ||
    !validPosition(value.start) || !validPosition(value.end)) return false;
  const start = value.start as { offset: number };
  const end = value.end as { offset: number };
  return end.offset >= start.offset;
}

function validPosition(value: unknown): boolean {
  return recordUnknown(value) && exactKeys(value, ["offset", "line", "column"]) &&
    boundedInteger(value.offset, 0, Number.MAX_SAFE_INTEGER) &&
    boundedInteger(value.line, 1, Number.MAX_SAFE_INTEGER) &&
    boundedInteger(value.column, 1, Number.MAX_SAFE_INTEGER);
}

function canonicalRecord(value: unknown): boolean {
  if (!recordUnknown(value)) return false;
  try { hashCanonical(value); return JSON.stringify(value).length <= 262_144; } catch { return false; }
}

function validDocumentOperationPayload(
  kind: LabScriptStatementKind,
  operation: string,
  value: unknown,
): boolean {
  if (!recordUnknown(value)) return false;
  if (kind === "scenario") {
    if (!scriptIdentifier(value.id) || value.action !== operation) return false;
    if (operation === "remove") return exactKeys(value, ["action", "id"]);
    if (!["create", "replace"].includes(operation)) return false;
    return (exactKeys(value, ["action", "id", "contentHash"]) && portableHash(value.contentHash)) ||
      (exactKeys(value, ["action", "id", "definition"]) && canonicalRecord(value.definition));
  }
  if (["reference", "engine", "objective", "constraint", "template"].includes(kind)) {
    if (!scriptIdentifier(value.id) || value.action !== operation) return false;
    if (operation === "remove") return exactKeys(value, ["action", "id"]);
    return ["create", "replace"].includes(operation) && exactKeys(value, ["action", "id", "definition"]) && canonicalRecord(value.definition);
  }
  if (kind === "body") {
    if (!scriptIdentifier(value.id) || value.action !== operation) return false;
    if (operation === "delete") return exactKeys(value, ["action", "id"]);
    return ["create", "replace"].includes(operation) && exactKeys(value, ["action", "id", "definition"]) && canonicalRecord(value.definition);
  }
  if (kind === "spacecraft") {
    if (!scriptIdentifier(value.id) || !scriptIdentifier(value.bodyId) || value.action !== operation) return false;
    if (operation === "detach") return exactKeys(value, ["action", "id", "bodyId"]);
    return operation === "attach" && exactKeys(value, ["action", "id", "bodyId", "definition"]) && canonicalRecord(value.definition);
  }
  if (kind === "maneuver") {
    if (!scriptIdentifier(value.id) || !scriptIdentifier(value.spacecraftId) || !scriptIdentifier(value.bodyId) ||
      value.action !== operation || !safeNonNegativeInteger(value.coreStep) || !finiteNonNegative(value.simulationTime)) return false;
    const baseKeys = ["action", "id", "spacecraftId", "bodyId", "coreStep", "simulationTime"];
    if (operation === "remove" || operation === "execute") return exactKeys(value, baseKeys);
    return operation === "add" && exactKeys(value, [...baseKeys, "definition"]) && canonicalRecord(value.definition);
  }
  if (kind === "checkpoint") {
    return operation === "create" && exactKeys(value, ["id", "label"]) && scriptIdentifier(value.id) && boundedString(value.label, 160);
  }
  if (kind === "comparison") {
    return operation === "create" && exactKeys(value, ["id", "controlId", "variantId"]) &&
      scriptIdentifier(value.id) && scriptIdentifier(value.controlId) && scriptIdentifier(value.variantId) && value.controlId !== value.variantId;
  }
  if (kind === "sweep") {
    return operation === "create" && exactKeys(value, ["id", "sampleCount", "workerCount", "seed", "definition"]) &&
      scriptIdentifier(value.id) && safePositiveInteger(value.sampleCount) && safePositiveInteger(value.workerCount) &&
      Number(value.workerCount) <= 16 && safeNonNegativeInteger(value.seed) && canonicalRecord(value.definition);
  }
  if (kind === "report") {
    return operation === "create" && exactKeys(value, ["id", "format"]) && scriptIdentifier(value.id) &&
      ["json", "csv", "markdown", "html"].includes(String(value.format));
  }
  if (kind === "study") {
    return operation === "create" && exactKeys(value, ["id", "family", "seed", "definition"]) &&
      scriptIdentifier(value.id) && ["uncertainty", "optimization"].includes(String(value.family)) &&
      safeNonNegativeInteger(value.seed) && canonicalRecord(value.definition);
  }
  if (kind === "report-layout") {
    return operation === "create" && exactKeys(value, ["id", "definition"]) && scriptIdentifier(value.id) && canonicalRecord(value.definition);
  }
  if (kind === "book") {
    return value.action === operation && ["draft", "publish", "reference"].includes(operation) &&
      exactKeys(value, ["action", "id", "definition"]) && scriptIdentifier(value.id) && canonicalRecord(value.definition);
  }
  if (kind === "package") {
    return operation === "create" && exactKeys(value, ["id", "format", "definition"]) &&
      scriptIdentifier(value.id) && value.format === "pslab" && canonicalRecord(value.definition);
  }
  return false;
}

function validHostActionPayload(kind: LabScriptStatementKind, value: unknown): boolean {
  if (!recordUnknown(value)) return false;
  if (kind === "units") {
    return exactKeys(value, ["action", "contextId", "contextHash"]) && value.action === "use" &&
      scriptIdentifier(value.contextId) && portableHash(value.contextHash);
  }
  if (kind === "run") {
    return exactKeys(value, ["duration", "seed"]) && finitePositive(value.duration) && safeNonNegativeInteger(value.seed);
  }
  if (kind === "step") return exactKeys(value, ["count"]) && safePositiveInteger(value.count);
  if (kind === "measurement") {
    const expected = value.extensionId === undefined
      ? ["id", "metric", "bodyIds"]
      : ["id", "metric", "bodyIds", "extensionId"];
    return exactKeys(value, expected) && scriptIdentifier(value.id) && scriptIdentifier(value.metric) &&
      scriptIdentifierArray(value.bodyIds, 16) && (value.extensionId === undefined || scriptIdentifier(value.extensionId));
  }
  if (kind === "export") {
    return exactKeys(value, ["id", "kind"]) && scriptIdentifier(value.id) &&
      ["experiment", "studio", "mission", "comparison", "study", "report", "lab-pack"].includes(String(value.kind));
  }
  return false;
}

function statementKind(value: unknown): value is LabScriptStatementKind {
  return typeof value === "string" && [
    "units", "scenario", "reference", "body", "engine", "spacecraft", "objective", "constraint",
    "maneuver", "template", "run", "step", "checkpoint", "measurement", "comparison", "sweep",
    "study", "assertion", "report", "report-layout", "book", "package", "export",
  ].includes(value);
}

function scalar(value: unknown): value is null | boolean | number | string {
  return value === null || typeof value === "boolean" || typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value));
}

function boundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return Number.isSafeInteger(value) && Number(value) >= minimum && Number(value) <= maximum;
}

function safeNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0;
}

function safePositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function finitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function boundedString(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function scriptIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/u.test(value) &&
    !["__proto__", "prototype", "constructor"].includes(value);
}

function scriptIdentifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= maximum &&
    value.every(scriptIdentifier) && new Set(value).size === value.length;
}

function boundedNumber(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function recordUnknown(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hashToken(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function identifierToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(value);
}

function portableHash(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,255}$/u.test(value);
}

function record(value: LabScriptValue): value is Readonly<Record<string, LabScriptValue>> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function identifier(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value); }
function version(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value); }
function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function issueCompiledPlan<T extends object>(value: T): T {
  const issued = deepFreeze(value);
  issuedCompiledPlans.add(issued);
  return issued;
}
function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
