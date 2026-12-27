import type { LabScriptDiagnostic } from "./token";
import type { LabScriptExecutionEvidence } from "./executor";
import { LABSCRIPT_EXECUTION_VERSION } from "./executor";
import { hashCanonical } from "../simulation/replay";
import { LABSCRIPT_MAX_SOURCE_BYTES } from "./token";

export const LABSCRIPT_EDITOR_SCHEMA_VERSION = 1 as const;
export const MAX_LABSCRIPT_EDITOR_HISTORY = 100;
export const MAX_LABSCRIPT_RUN_HISTORY = 100;

export interface LabScriptEditorSnapshot {
  readonly source: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
}

export interface LabScriptRunHistoryEntry {
  readonly id: string;
  readonly startedAt: string;
  readonly completedAt: string;
  readonly evidence: LabScriptExecutionEvidence;
}

export interface LabScriptEditorDocument {
  readonly schemaVersion: typeof LABSCRIPT_EDITOR_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly current: LabScriptEditorSnapshot;
  readonly diagnostics: readonly LabScriptDiagnostic[];
  readonly undoStack: readonly LabScriptEditorSnapshot[];
  readonly redoStack: readonly LabScriptEditorSnapshot[];
  readonly runHistory: readonly LabScriptRunHistoryEntry[];
}

export type LabScriptEditorValidationResult =
  | { readonly ok: true; readonly value: LabScriptEditorDocument }
  | { readonly ok: false; readonly error: string };

/** Strict durable/import boundary for the bounded editor, undo, and run history state. */
export function validateLabScriptEditorDocument(value: unknown): LabScriptEditorValidationResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "revision", "current", "diagnostics", "undoStack", "redoStack", "runHistory"
  ]) || value.schemaVersion !== LABSCRIPT_EDITOR_SCHEMA_VERSION || !identifierValue(value.id) ||
      !Number.isSafeInteger(value.revision) || Number(value.revision) < 0) {
    return { ok: false, error: "LabScript editor document identity or keys are invalid." };
  }
  const current = parseSnapshot(value.current);
  if (!current.ok) return current;
  const undoStack = parseSnapshots(value.undoStack, MAX_LABSCRIPT_EDITOR_HISTORY, "undo");
  if (!undoStack.ok) return undoStack;
  const redoStack = parseSnapshots(value.redoStack, MAX_LABSCRIPT_EDITOR_HISTORY, "redo");
  if (!redoStack.ok) return redoStack;
  if (!Array.isArray(value.diagnostics) || value.diagnostics.length > 1_000) {
    return { ok: false, error: "LabScript diagnostics exceed their retention bound." };
  }
  const diagnostics: LabScriptDiagnostic[] = [];
  for (const diagnostic of value.diagnostics) {
    const parsed = parseDiagnostic(diagnostic);
    if (!parsed.ok) return parsed;
    diagnostics.push(parsed.value);
  }
  if (!Array.isArray(value.runHistory) || value.runHistory.length > MAX_LABSCRIPT_RUN_HISTORY) {
    return { ok: false, error: "LabScript run history exceeds its retention bound." };
  }
  const runHistory: LabScriptRunHistoryEntry[] = [];
  const runIds = new Set<string>();
  for (const entry of value.runHistory) {
    const parsed = parseRunHistory(entry);
    if (!parsed.ok) return parsed;
    if (runIds.has(parsed.value.id)) return { ok: false, error: `Duplicate LabScript run id '${parsed.value.id}'.` };
    runIds.add(parsed.value.id);
    runHistory.push(parsed.value);
  }
  return {
    ok: true,
    value: {
      schemaVersion: LABSCRIPT_EDITOR_SCHEMA_VERSION,
      id: value.id,
      revision: Number(value.revision),
      current: current.value,
      diagnostics,
      undoStack: undoStack.value,
      redoStack: redoStack.value,
      runHistory,
    }
  };
}

export function cloneLabScriptEditorDocument(value: LabScriptEditorDocument): LabScriptEditorDocument {
  const parsed = validateLabScriptEditorDocument(value);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

export function createLabScriptEditorDocument(id: string, source = "labscript 1;\n"): LabScriptEditorDocument {
  if (!identifier(id)) throw new Error("LabScript editor id is invalid.");
  const current = snapshot(source, source.length, source.length);
  return { schemaVersion: LABSCRIPT_EDITOR_SCHEMA_VERSION, id, revision: 0, current, diagnostics: [], undoStack: [], redoStack: [], runHistory: [] };
}

export function updateLabScriptEditor(
  document: LabScriptEditorDocument,
  source: string,
  selectionStart: number,
  selectionEnd: number,
  diagnostics: readonly LabScriptDiagnostic[],
): LabScriptEditorDocument {
  validateEditor(document);
  const current = snapshot(source, selectionStart, selectionEnd);
  return validateEditor({
    ...document,
    revision: document.revision + 1,
    current,
    diagnostics: diagnostics.map(cloneDiagnostic),
    undoStack: [...document.undoStack, document.current].slice(-MAX_LABSCRIPT_EDITOR_HISTORY),
    redoStack: [],
  });
}

export function undoLabScriptEditor(document: LabScriptEditorDocument): LabScriptEditorDocument {
  validateEditor(document);
  const prior = document.undoStack.at(-1);
  if (!prior) return cloneEditor(document);
  return validateEditor({
    ...document,
    revision: document.revision + 1,
    current: prior,
    diagnostics: [],
    undoStack: document.undoStack.slice(0, -1),
    redoStack: [...document.redoStack, document.current].slice(-MAX_LABSCRIPT_EDITOR_HISTORY),
  });
}

export function redoLabScriptEditor(document: LabScriptEditorDocument): LabScriptEditorDocument {
  validateEditor(document);
  const next = document.redoStack.at(-1);
  if (!next) return cloneEditor(document);
  return validateEditor({
    ...document,
    revision: document.revision + 1,
    current: next,
    diagnostics: [],
    undoStack: [...document.undoStack, document.current].slice(-MAX_LABSCRIPT_EDITOR_HISTORY),
    redoStack: document.redoStack.slice(0, -1),
  });
}

export function appendLabScriptRunHistory(
  document: LabScriptEditorDocument,
  entry: LabScriptRunHistoryEntry,
): LabScriptEditorDocument {
  validateEditor(document);
  if (!identifier(entry.id) || !isoDate(entry.startedAt) || !isoDate(entry.completedAt)) throw new Error("LabScript run history entry is invalid.");
  if (document.runHistory.some((item) => item.id === entry.id)) throw new Error(`Duplicate LabScript run id '${entry.id}'.`);
  return validateEditor({
    ...document,
    revision: document.revision + 1,
    runHistory: [...document.runHistory, deepClone(entry)].slice(-MAX_LABSCRIPT_RUN_HISTORY),
  });
}

function validateEditor(document: LabScriptEditorDocument): LabScriptEditorDocument {
  const parsed = validateLabScriptEditorDocument(document);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

function parseSnapshots(value: unknown, maximum: number, label: string):
  | { readonly ok: true; readonly value: LabScriptEditorSnapshot[] }
  | { readonly ok: false; readonly error: string } {
  if (!Array.isArray(value) || value.length > maximum) {
    return { ok: false, error: `LabScript ${label} history exceeds its retention bound.` };
  }
  const parsed: LabScriptEditorSnapshot[] = [];
  for (const item of value) {
    const result = parseSnapshot(item);
    if (!result.ok) return result;
    parsed.push(result.value);
  }
  return { ok: true, value: parsed };
}

function parseSnapshot(value: unknown):
  | { readonly ok: true; readonly value: LabScriptEditorSnapshot }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, ["source", "selectionStart", "selectionEnd"]) ||
      typeof value.source !== "string") return { ok: false, error: "LabScript editor snapshot is malformed." };
  try {
    return { ok: true, value: snapshot(value.source, Number(value.selectionStart), Number(value.selectionEnd)) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "LabScript editor snapshot is invalid." };
  }
}

function parseDiagnostic(value: unknown):
  | { readonly ok: true; readonly value: LabScriptDiagnostic }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, ["code", "severity", "message", "span"]) ||
      !boundedText(value.code, 80) || !boundedText(value.message, 2_000) ||
      !["error", "warning", "information"].includes(String(value.severity))) {
    return { ok: false, error: "LabScript diagnostic is malformed or exceeds its bound." };
  }
  const span = parseSpan(value.span);
  if (!span.ok) return span;
  return { ok: true, value: { code: value.code, severity: value.severity as LabScriptDiagnostic["severity"], message: value.message, span: span.value } };
}

function parseRunHistory(value: unknown):
  | { readonly ok: true; readonly value: LabScriptRunHistoryEntry }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, ["id", "startedAt", "completedAt", "evidence"]) ||
      !identifierValue(value.id) || typeof value.startedAt !== "string" || typeof value.completedAt !== "string" ||
      !isoDate(value.startedAt) || !isoDate(value.completedAt) || value.completedAt < value.startedAt) {
    return { ok: false, error: "LabScript run history entry is invalid." };
  }
  const evidence = parseExecutionEvidence(value.evidence);
  if (!evidence.ok) return evidence;
  return { ok: true, value: { id: value.id, startedAt: value.startedAt, completedAt: value.completedAt, evidence: evidence.value } };
}

function parseExecutionEvidence(value: unknown):
  | { readonly ok: true; readonly value: LabScriptExecutionEvidence }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, [
    "version", "compiledHash", "status", "operationsApplied", "candidateHash", "committedHash",
    "resultingRevision", "error", "evidenceHash"
  ]) || value.version !== LABSCRIPT_EXECUTION_VERSION || !hash(value.compiledHash) || !hash(value.evidenceHash) ||
      !["completed", "cancelled", "assertion-failed", "runtime-failed", "commit-failed"].includes(String(value.status)) ||
      !safeNonNegative(value.operationsApplied) || !nullableHash(value.candidateHash) || !nullableHash(value.committedHash) ||
      !(value.resultingRevision === null || safeNonNegative(value.resultingRevision)) ||
      !(value.error === null || boundedText(value.error, 2_000))) {
    return { ok: false, error: "LabScript execution evidence is malformed." };
  }
  const base = {
    version: value.version,
    compiledHash: value.compiledHash,
    status: value.status,
    operationsApplied: value.operationsApplied,
    candidateHash: value.candidateHash,
    committedHash: value.committedHash,
    resultingRevision: value.resultingRevision,
    error: value.error,
  } as const;
  if (value.evidenceHash !== hashCanonical(base)) return { ok: false, error: "LabScript execution evidence hash is invalid." };
  return { ok: true, value: { ...base, evidenceHash: value.evidenceHash } as LabScriptExecutionEvidence };
}

function parseSpan(value: unknown):
  | { readonly ok: true; readonly value: LabScriptDiagnostic["span"] }
  | { readonly ok: false; readonly error: string } {
  if (!record(value) || !exactKeys(value, ["start", "end"])) return { ok: false, error: "LabScript source span is malformed." };
  const start = parsePosition(value.start);
  const end = parsePosition(value.end);
  if (!start || !end || end.offset < start.offset) return { ok: false, error: "LabScript source span is malformed." };
  return { ok: true, value: { start, end } };
}

function parsePosition(value: unknown): { readonly offset: number; readonly line: number; readonly column: number } | null {
  if (!record(value) || !exactKeys(value, ["offset", "line", "column"]) || !safeNonNegative(value.offset) ||
      !Number.isSafeInteger(value.line) || Number(value.line) < 1 || !Number.isSafeInteger(value.column) || Number(value.column) < 1) return null;
  return { offset: Number(value.offset), line: Number(value.line), column: Number(value.column) };
}

function snapshot(source: string, selectionStart: number, selectionEnd: number): LabScriptEditorSnapshot {
  if (new TextEncoder().encode(source).byteLength > LABSCRIPT_MAX_SOURCE_BYTES) throw new Error("LabScript editor source exceeds its byte bound.");
  if (!Number.isSafeInteger(selectionStart) || !Number.isSafeInteger(selectionEnd) || selectionStart < 0 || selectionEnd < selectionStart || selectionEnd > source.length) {
    throw new Error("LabScript editor selection is invalid.");
  }
  return { source, selectionStart, selectionEnd };
}

function cloneDiagnostic(value: LabScriptDiagnostic): LabScriptDiagnostic { return deepClone(value); }
function cloneEditor(value: LabScriptEditorDocument): LabScriptEditorDocument { return deepClone(value); }
function identifier(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value); }
function identifierValue(value: unknown): value is string { return typeof value === "string" && identifier(value); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean { const actual = Object.keys(value).sort(); const sorted = [...expected].sort(); return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]); }
function boundedText(value: unknown, maximum: number): value is string { return typeof value === "string" && value.length > 0 && value.length <= maximum; }
function safeNonNegative(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value >= 0; }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function nullableHash(value: unknown): value is string | null { return value === null || hash(value); }
function isoDate(value: string): boolean { return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) && Number.isFinite(Date.parse(value)); }
function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
