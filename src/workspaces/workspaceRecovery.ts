import { isWorkspaceDocumentKind, type WorkspaceDocumentReference, type WorkspaceLayoutDocument, type WorkspaceTabDocument } from "./workspaceDocument";
import {
  captureWorkspaceOperationGuard,
  workspaceOperationGuardMatches,
  type WorkspaceOperationGuard
} from "./workspaceOperations";

export const WORKSPACE_RECOVERY_CANDIDATE_SCHEMA_VERSION = 1 as const;

export interface WorkspaceRecoveryCandidate {
  readonly schemaVersion: typeof WORKSPACE_RECOVERY_CANDIDATE_SCHEMA_VERSION;
  readonly id: string;
  readonly layoutId: string;
  readonly tabId: string;
  readonly document: WorkspaceDocumentReference;
  readonly sessionGeneration: number;
  readonly capturedMutationRevision: number;
  readonly discoveredAt: string;
  readonly sourceHash: string;
  readonly summary: string;
}

export interface WorkspaceRecoveryDecision {
  readonly candidateId: string;
  readonly action: "recover" | "dismiss";
  readonly guard: WorkspaceOperationGuard;
  readonly nextSessionGeneration: number;
}

export function validateWorkspaceRecoveryCandidate(value: unknown):
  | { readonly ok: true; readonly value: WorkspaceRecoveryCandidate }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "layoutId", "tabId", "document", "sessionGeneration", "capturedMutationRevision", "discoveredAt", "sourceHash", "summary"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== WORKSPACE_RECOVERY_CANDIDATE_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isIdentifier(value.layoutId) || !isIdentifier(value.tabId) || !isNonnegativeSafeInteger(value.sessionGeneration) ||
    !isNonnegativeSafeInteger(value.capturedMutationRevision) || !isIsoTimestamp(value.discoveredAt) || !isText(value.sourceHash, 200) ||
    !isText(value.summary, 1_024) || !isRecord(value.document) || !hasExactKeys(value.document, ["kind", "id", "repositoryId"]) ||
    !isIdentifier(value.document.id) || !isIdentifier(value.document.repositoryId) || !isWorkspaceDocumentKind(value.document.kind)) {
    return { ok: false, error: "Workspace recovery candidate is malformed or unbounded." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: WORKSPACE_RECOVERY_CANDIDATE_SCHEMA_VERSION,
      id: value.id,
      layoutId: value.layoutId,
      tabId: value.tabId,
      document: {
        kind: value.document.kind,
        id: value.document.id,
        repositoryId: value.document.repositoryId
      },
      sessionGeneration: value.sessionGeneration as number,
      capturedMutationRevision: value.capturedMutationRevision as number,
      discoveredAt: value.discoveredAt,
      sourceHash: value.sourceHash,
      summary: value.summary
    }
  };
}

export function recoveryCandidateMatchesWorkspace(
  layout: WorkspaceLayoutDocument,
  candidate: WorkspaceRecoveryCandidate
): boolean {
  const tab = layout.tabs.find((item) => item.id === candidate.tabId);
  return Boolean(tab && layout.id === candidate.layoutId && sameDocument(tab.document, candidate.document) &&
    tab.sessionGeneration === candidate.sessionGeneration && tab.mutationRevision === candidate.capturedMutationRevision);
}

export function planWorkspaceRecovery(
  layout: WorkspaceLayoutDocument,
  candidate: WorkspaceRecoveryCandidate,
  action: "recover" | "dismiss"
): { readonly ok: true; readonly value: WorkspaceRecoveryDecision } | { readonly ok: false; readonly error: string } {
  const validated = validateWorkspaceRecoveryCandidate(candidate);
  if (!validated.ok) return validated;
  if (!recoveryCandidateMatchesWorkspace(layout, validated.value)) {
    return { ok: false, error: "Recovery candidate is stale and cannot replace the current workspace session." };
  }
  const guard = captureWorkspaceOperationGuard(layout, candidate.tabId);
  if (!workspaceOperationGuardMatches(layout, guard)) return { ok: false, error: "Workspace changed before recovery decision." };
  return {
    ok: true,
    value: {
      candidateId: candidate.id,
      action,
      guard,
      nextSessionGeneration: action === "recover" ? guard.sessionGeneration + 1 : guard.sessionGeneration
    }
  };
}

export function createRecoveryCandidateForTab(
  layout: WorkspaceLayoutDocument,
  tab: WorkspaceTabDocument,
  input: Pick<WorkspaceRecoveryCandidate, "id" | "discoveredAt" | "sourceHash" | "summary">
): WorkspaceRecoveryCandidate {
  if (!tab.document) throw new Error("A document-backed tab is required for recovery.");
  const candidate: WorkspaceRecoveryCandidate = {
    schemaVersion: WORKSPACE_RECOVERY_CANDIDATE_SCHEMA_VERSION,
    id: input.id,
    layoutId: layout.id,
    tabId: tab.id,
    document: { ...tab.document },
    sessionGeneration: tab.sessionGeneration,
    capturedMutationRevision: tab.mutationRevision,
    discoveredAt: input.discoveredAt,
    sourceHash: input.sourceHash,
    summary: input.summary
  };
  const validated = validateWorkspaceRecoveryCandidate(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function sameDocument(left: WorkspaceDocumentReference | null, right: WorkspaceDocumentReference): boolean {
  return Boolean(left && left.kind === right.kind && left.id === right.id && left.repositoryId === right.repositoryId);
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value) && Number.isFinite(Date.parse(value));
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
