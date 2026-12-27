import {
  MAX_CLOSED_WORKSPACE_TABS,
  MAX_OPEN_WORKSPACE_TABS,
  WORKSPACE_LAYOUT_SCHEMA_VERSION,
  WORKSPACE_TAB_SCHEMA_VERSION,
  cloneWorkspaceLayout,
  validateWorkspaceLayout,
  validateWorkspaceTab,
  type WorkspaceDocumentReference,
  type WorkspaceLayoutDocument,
  type WorkspaceTabDocument,
  type WorkspaceType,
  type WorkspaceViewValue
} from "./workspaceDocument";

export interface OpenWorkspaceTabInput {
  readonly id: string;
  readonly workspaceType: WorkspaceType;
  readonly title: string;
  readonly document: WorkspaceDocumentReference | null;
  readonly view?: Readonly<Record<string, WorkspaceViewValue>>;
}

export interface WorkspaceOperationGuard {
  readonly layoutId: string;
  readonly tabId: string;
  readonly documentKey: string | null;
  readonly sessionGeneration: number;
  readonly mutationRevision: number;
}

export interface WorkspaceClosePlan {
  readonly tabId: string;
  readonly requiresConfirmation: boolean;
  readonly reasons: readonly ("dirty" | "save-in-flight" | "recovery-candidate")[];
}

export type WorkspaceOperationResult =
  | { readonly ok: true; readonly value: WorkspaceLayoutDocument }
  | { readonly ok: false; readonly error: string };

export function openWorkspaceTab(
  layout: WorkspaceLayoutDocument,
  input: OpenWorkspaceTabInput,
  now: string
): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  const existing = current.tabs.find((tab) => sameDocument(tab.document, input.document) && tab.workspaceType === input.workspaceType);
  if (existing) return switchWorkspaceTab(current, existing.id, now);
  if (current.tabs.length >= MAX_OPEN_WORKSPACE_TABS) {
    return { ok: false, error: `Cannot open more than ${MAX_OPEN_WORKSPACE_TABS} workspace tabs.` };
  }
  const candidate: WorkspaceTabDocument = {
    schemaVersion: WORKSPACE_TAB_SCHEMA_VERSION,
    id: input.id,
    workspaceType: input.workspaceType,
    title: input.title,
    document: input.document ? { ...input.document } : null,
    sessionGeneration: 0,
    mutationRevision: 0,
    dirtyState: "clean",
    saveState: "idle",
    recoveryState: "none",
    lastError: null,
    lastAccessedAt: now,
    view: { ...(input.view ?? {}) }
  };
  const parsed = validateWorkspaceTab(candidate);
  if (!parsed.ok) return parsed;
  if (current.tabs.some((tab) => tab.id === parsed.value.id)) return { ok: false, error: `Workspace tab '${parsed.value.id}' already exists.` };
  return success(current, [...current.tabs, parsed.value], current.closedTabs, parsed.value.id, now);
}

export function switchWorkspaceTab(layout: WorkspaceLayoutDocument, tabId: string, now: string): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  if (!current.tabs.some((tab) => tab.id === tabId)) return { ok: false, error: `Workspace tab '${tabId}' is not open.` };
  const tabs = current.tabs.map((tab) => tab.id === tabId ? { ...tab, lastAccessedAt: now } : tab);
  return success(current, tabs, current.closedTabs, tabId, now);
}

export function reorderWorkspaceTab(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  targetIndex: number,
  now: string
): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  if (!Number.isSafeInteger(targetIndex) || targetIndex < 0 || targetIndex >= current.tabs.length) {
    return { ok: false, error: "Workspace target index is out of bounds." };
  }
  const sourceIndex = current.tabs.findIndex((tab) => tab.id === tabId);
  if (sourceIndex < 0) return { ok: false, error: `Workspace tab '${tabId}' is not open.` };
  const tabs = [...current.tabs];
  const [tab] = tabs.splice(sourceIndex, 1);
  tabs.splice(targetIndex, 0, tab);
  return success(current, tabs, current.closedTabs, current.activeTabId, now);
}

export function captureWorkspaceOperationGuard(
  layout: WorkspaceLayoutDocument,
  tabId: string
): WorkspaceOperationGuard {
  const tab = layout.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) throw new Error(`Workspace tab '${tabId}' is not open.`);
  return {
    layoutId: layout.id,
    tabId,
    documentKey: documentKey(tab.document),
    sessionGeneration: tab.sessionGeneration,
    mutationRevision: tab.mutationRevision
  };
}

export function workspaceOperationGuardMatches(
  layout: WorkspaceLayoutDocument,
  guard: WorkspaceOperationGuard,
  requireMutationRevision = true
): boolean {
  if (layout.id !== guard.layoutId) return false;
  const tab = layout.tabs.find((candidate) => candidate.id === guard.tabId);
  return Boolean(tab && documentKey(tab.document) === guard.documentKey && tab.sessionGeneration === guard.sessionGeneration &&
    (!requireMutationRevision || tab.mutationRevision === guard.mutationRevision));
}

export function markWorkspaceMutated(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  now: string
): WorkspaceOperationResult {
  return updateTab(layout, tabId, now, (tab) => ({
    ...tab,
    mutationRevision: tab.mutationRevision + 1,
    dirtyState: "dirty",
    saveState: "pending",
    recoveryState: tab.recoveryState === "recovering" ? "none" : tab.recoveryState,
    lastError: null
  }));
}

export function markWorkspaceSaveStarted(
  layout: WorkspaceLayoutDocument,
  guard: WorkspaceOperationGuard,
  now: string
): WorkspaceOperationResult {
  if (!workspaceOperationGuardMatches(layout, guard)) return { ok: false, error: "Workspace save guard is stale." };
  return updateTab(layout, guard.tabId, now, (tab) => ({ ...tab, saveState: "saving", lastError: null }));
}

export function applyWorkspaceSaveResult(
  layout: WorkspaceLayoutDocument,
  guard: WorkspaceOperationGuard,
  outcome: { readonly ok: true } | { readonly ok: false; readonly error: string },
  now: string
): WorkspaceOperationResult {
  if (!workspaceOperationGuardMatches(layout, guard, false)) {
    return { ok: false, error: "Workspace save result belongs to a replaced workspace session." };
  }
  return updateTab(layout, guard.tabId, now, (tab) => {
    if (!outcome.ok) return { ...tab, dirtyState: "dirty", saveState: "error", lastError: outcome.error };
    if (tab.mutationRevision !== guard.mutationRevision) {
      return { ...tab, dirtyState: "dirty", saveState: "pending", lastError: null };
    }
    return { ...tab, dirtyState: "clean", saveState: "saved", lastError: null };
  });
}

export function replaceWorkspaceDocument(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  document: WorkspaceDocumentReference | null,
  title: string,
  now: string
): WorkspaceOperationResult {
  return updateTab(layout, tabId, now, (tab) => ({
    ...tab,
    title,
    document: document ? { ...document } : null,
    sessionGeneration: tab.sessionGeneration + 1,
    mutationRevision: 0,
    dirtyState: "clean",
    saveState: "idle",
    recoveryState: "none",
    lastError: null,
    view: {}
  }));
}

export function planCloseWorkspaceTab(layout: WorkspaceLayoutDocument, tabId: string): WorkspaceClosePlan {
  const tab = layout.tabs.find((candidate) => candidate.id === tabId);
  if (!tab) throw new Error(`Workspace tab '${tabId}' is not open.`);
  const reasons: WorkspaceClosePlan["reasons"][number][] = [];
  if (tab.dirtyState === "dirty") reasons.push("dirty");
  if (tab.saveState === "saving") reasons.push("save-in-flight");
  if (tab.recoveryState === "candidate") reasons.push("recovery-candidate");
  return { tabId, requiresConfirmation: reasons.length > 0, reasons };
}

export function closeWorkspaceTab(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  confirmed: boolean,
  now: string
): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  const plan = planCloseWorkspaceTab(current, tabId);
  if (plan.requiresConfirmation && !confirmed) return { ok: false, error: "Workspace close requires explicit confirmation." };
  const tabIndex = current.tabs.findIndex((tab) => tab.id === tabId);
  if (tabIndex < 0) return { ok: false, error: `Workspace tab '${tabId}' is not open.` };
  const tabs = current.tabs.filter((tab) => tab.id !== tabId);
  const closedTabs = [{ tab: current.tabs[tabIndex], closedAt: now }, ...current.closedTabs].slice(0, MAX_CLOSED_WORKSPACE_TABS);
  let activeTabId = current.activeTabId;
  if (activeTabId === tabId) activeTabId = tabs[Math.min(tabIndex, tabs.length - 1)]?.id ?? null;
  return success(current, tabs, closedTabs, activeTabId, now);
}

export function restoreClosedWorkspaceTab(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  now: string
): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  if (current.tabs.length >= MAX_OPEN_WORKSPACE_TABS) return { ok: false, error: `Cannot open more than ${MAX_OPEN_WORKSPACE_TABS} workspace tabs.` };
  const record = current.closedTabs.find((candidate) => candidate.tab.id === tabId);
  if (!record) return { ok: false, error: `Closed workspace tab '${tabId}' is unavailable.` };
  if (current.tabs.some((tab) => tab.id === tabId)) return { ok: false, error: `Workspace tab '${tabId}' is already open.` };
  const restored = {
    ...record.tab,
    sessionGeneration: record.tab.sessionGeneration + 1,
    saveState: record.tab.dirtyState === "dirty" ? "pending" as const : "idle" as const,
    recoveryState: "none" as const,
    lastError: null,
    lastAccessedAt: now
  };
  return success(
    current,
    [...current.tabs, restored],
    current.closedTabs.filter((candidate) => candidate.tab.id !== tabId),
    tabId,
    now
  );
}

function updateTab(
  layout: WorkspaceLayoutDocument,
  tabId: string,
  now: string,
  updater: (tab: WorkspaceTabDocument) => WorkspaceTabDocument
): WorkspaceOperationResult {
  const current = cloneWorkspaceLayout(layout);
  if (!current.tabs.some((tab) => tab.id === tabId)) return { ok: false, error: `Workspace tab '${tabId}' is not open.` };
  return success(current, current.tabs.map((tab) => tab.id === tabId ? updater(tab) : tab), current.closedTabs, current.activeTabId, now);
}

function success(
  current: WorkspaceLayoutDocument,
  tabs: readonly WorkspaceTabDocument[],
  closedTabs: WorkspaceLayoutDocument["closedTabs"],
  activeTabId: string | null,
  now: string
): WorkspaceOperationResult {
  return validateWorkspaceLayout({
    schemaVersion: WORKSPACE_LAYOUT_SCHEMA_VERSION,
    id: current.id,
    revision: current.revision + 1,
    activeTabId,
    tabs,
    closedTabs,
    updatedAt: now
  });
}

function sameDocument(left: WorkspaceDocumentReference | null, right: WorkspaceDocumentReference | null): boolean {
  return documentKey(left) === documentKey(right);
}

function documentKey(document: WorkspaceDocumentReference | null): string | null {
  return document ? `${document.repositoryId}:${document.kind}:${document.id}` : null;
}
