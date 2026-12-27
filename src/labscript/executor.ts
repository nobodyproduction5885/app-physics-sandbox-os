import { hashCanonical } from "../simulation/replay";
import {
  validateCompiledLabScript,
  type CompiledLabScript,
  type CompiledLabScriptOperation,
  type LabScriptEffect,
} from "./compiler";

export const LABSCRIPT_EXECUTION_VERSION = "mission-control.labscript-execution/1" as const;

export interface LabScriptCancellationToken {
  readonly aborted: boolean;
}

export interface LabScriptPreparedTransaction<State> {
  readonly compiledHash: string;
  readonly expectedRevision: number;
  readonly operationsApplied: number;
  readonly candidate: State;
  readonly candidateHash: string;
}

export interface LabScriptTransactionAdapter<State> {
  /** Applies one trusted compiled effect to an isolated candidate and returns the next candidate. */
  apply(candidate: State, operation: CompiledLabScriptOperation): State;
  /** Final whole-state validation before the single external commit call. */
  validate(candidate: State): { readonly ok: true } | { readonly ok: false; readonly error: string };
  /** Must provide compare-and-swap atomicity and no externally visible partial write. */
  commitAtomically(input: {
    readonly expectedRevision: number;
    readonly candidate: State;
    readonly candidateHash: string;
    readonly compiledHash: string;
  }): Promise<{ readonly ok: true; readonly revision: number; readonly committedHash: string } | { readonly ok: false; readonly error: string }>;
}

export interface LabScriptExecutionEvidence {
  readonly version: typeof LABSCRIPT_EXECUTION_VERSION;
  readonly compiledHash: string;
  readonly status: "completed" | "cancelled" | "assertion-failed" | "runtime-failed" | "commit-failed";
  readonly operationsApplied: number;
  readonly candidateHash: string | null;
  readonly committedHash: string | null;
  readonly resultingRevision: number | null;
  readonly error: string | null;
  readonly evidenceHash: string;
}

export function prepareLabScriptTransaction<State>(
  compiled: CompiledLabScript,
  authoritativeState: State,
  expectedRevision: number,
  adapter: Pick<LabScriptTransactionAdapter<State>, "apply" | "validate">,
  cancellation: LabScriptCancellationToken = { aborted: false },
): LabScriptPreparedTransaction<State> {
  const compiledValidation = validateCompiledLabScript(compiled);
  if (!compiledValidation.ok) throw new Error(compiledValidation.error);
  compiled = compiledValidation.value;
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw new Error("Expected revision must be a non-negative safe integer.");
  let candidate = deepClone(authoritativeState);
  let applied = 0;
  for (const operation of compiled.operations) {
    if (cancellation.aborted) throw new LabScriptCancellationError(applied);
    if (operation.effect.kind === "assertion") {
      const actual = readOwnScalar(candidate, operation.effect.path);
      if (!assertionPasses(actual, operation.effect)) {
        throw new LabScriptAssertionError(operation, actual, applied);
      }
    } else {
      candidate = adapter.apply(candidate, deepClone(operation));
      ensureCanonicalState(candidate);
    }
    applied += 1;
  }
  if (cancellation.aborted) throw new LabScriptCancellationError(applied);
  const validation = adapter.validate(candidate);
  if (!validation.ok) throw new Error(validation.error);
  const isolated = deepClone(candidate);
  return {
    compiledHash: compiled.compiledHash,
    expectedRevision,
    operationsApplied: applied,
    candidate: isolated,
    candidateHash: hashCanonical(isolated),
  };
}

export async function executeLabScriptTransaction<State>(
  compiled: CompiledLabScript,
  authoritativeState: State,
  expectedRevision: number,
  adapter: LabScriptTransactionAdapter<State>,
  cancellation: LabScriptCancellationToken = { aborted: false },
): Promise<LabScriptExecutionEvidence> {
  let prepared: LabScriptPreparedTransaction<State>;
  try {
    prepared = prepareLabScriptTransaction(compiled, authoritativeState, expectedRevision, adapter, cancellation);
  } catch (error) {
    if (error instanceof LabScriptCancellationError) return evidence(compiled.compiledHash, "cancelled", error.operationsApplied, null, null, null, error.message);
    if (error instanceof LabScriptAssertionError) return evidence(compiled.compiledHash, "assertion-failed", error.operationsApplied, null, null, null, error.message);
    return evidence(compiled.compiledHash, "runtime-failed", 0, null, null, null, error instanceof Error ? error.message : "LabScript preparation failed.");
  }
  if (cancellation.aborted) return evidence(compiled.compiledHash, "cancelled", prepared.operationsApplied, prepared.candidateHash, null, null, "LabScript was cancelled before commit.");
  let committed: Awaited<ReturnType<LabScriptTransactionAdapter<State>["commitAtomically"]>>;
  try {
    committed = await adapter.commitAtomically({
      expectedRevision,
      candidate: deepClone(prepared.candidate),
      candidateHash: prepared.candidateHash,
      compiledHash: prepared.compiledHash,
    });
  } catch (error) {
    return evidence(compiled.compiledHash, "commit-failed", prepared.operationsApplied, prepared.candidateHash, null, null, error instanceof Error ? error.message : "Atomic commit failed.");
  }
  if (!committed.ok) return evidence(compiled.compiledHash, "commit-failed", prepared.operationsApplied, prepared.candidateHash, null, null, committed.error);
  return evidence(compiled.compiledHash, "completed", prepared.operationsApplied, prepared.candidateHash, committed.committedHash, committed.revision, null);
}

class LabScriptCancellationError extends Error {
  public constructor(public readonly operationsApplied: number) { super("LabScript execution was cancelled before commit."); }
}

class LabScriptAssertionError extends Error {
  public constructor(operation: CompiledLabScriptOperation, actual: unknown, public readonly operationsApplied: number) {
    super(`Assertion at operation ${operation.sequence} failed: actual ${JSON.stringify(actual)}.`);
  }
}

function assertionPasses(actual: null | boolean | number | string, effect: Extract<LabScriptEffect, { kind: "assertion" }>): boolean {
  const expected = effect.expected;
  switch (effect.operator) {
    case "equals": return actual === expected;
    case "not-equals": return actual !== expected;
    case "less-than": return typeof actual === "number" && typeof expected === "number" && actual < expected;
    case "less-than-or-equal": return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case "greater-than": return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "greater-than-or-equal": return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    default: return false;
  }
}

function readOwnScalar(value: unknown, path: string): null | boolean | number | string {
  let current = value;
  for (const segment of path.split(".")) {
    if (!safeSegment(segment) || !record(current) || !Object.hasOwn(current, segment)) throw new Error(`Assertion path '${path}' is unavailable.`);
    current = current[segment];
  }
  if (current === null || typeof current === "boolean" || typeof current === "string") return current;
  if (typeof current === "number" && Number.isFinite(current)) return current;
  throw new Error(`Assertion path '${path}' does not resolve to a finite scalar.`);
}

function evidence(
  compiledHash: string,
  status: LabScriptExecutionEvidence["status"],
  operationsApplied: number,
  candidateHash: string | null,
  committedHash: string | null,
  resultingRevision: number | null,
  error: string | null,
): LabScriptExecutionEvidence {
  const base = { version: LABSCRIPT_EXECUTION_VERSION, compiledHash, status, operationsApplied, candidateHash, committedHash, resultingRevision, error } as const;
  return { ...base, evidenceHash: hashCanonical(base) };
}

function ensureCanonicalState(value: unknown): void { hashCanonical(value); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function safeSegment(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9_:-]{0,79}$/.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
