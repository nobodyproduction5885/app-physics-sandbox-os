export const WORKSPACE_TAB_SCHEMA_VERSION = 1 as const;
export const WORKSPACE_LAYOUT_SCHEMA_VERSION = 1 as const;
export const MAX_OPEN_WORKSPACE_TABS = 32;
export const MAX_CLOSED_WORKSPACE_TABS = 32;
export const MAX_WORKSPACE_LAYOUT_BYTES = 262_144;
export const MAX_WORKSPACE_VIEW_FIELDS = 32;
export const MAX_WORKSPACE_VIEW_BYTES = 8_192;

export type WorkspaceType =
  | "laboratory"
  | "studio"
  | "experiment"
  | "comparison"
  | "sweep"
  | "challenge"
  | "mission-control"
  | "library"
  | "script"
  | "lab-book"
  | "report"
  | "pack";

export type WorkspaceDocumentKind =
  | "experiment"
  | "studio"
  | "comparison"
  | "study"
  | "challenge"
  | "mission"
  | "script"
  | "lab-pack"
  | "lab-book"
  | "report"
  | "repository";

export interface WorkspaceDocumentReference {
  readonly kind: WorkspaceDocumentKind;
  readonly id: string;
  readonly repositoryId: string;
}

export type WorkspaceViewValue = string | number | boolean | null;

export interface WorkspaceTabDocument {
  readonly schemaVersion: typeof WORKSPACE_TAB_SCHEMA_VERSION;
  readonly id: string;
  readonly workspaceType: WorkspaceType;
  readonly title: string;
  readonly document: WorkspaceDocumentReference | null;
  readonly sessionGeneration: number;
  readonly mutationRevision: number;
  readonly dirtyState: "clean" | "dirty";
  readonly saveState: "idle" | "pending" | "saving" | "saved" | "error";
  readonly recoveryState: "none" | "candidate" | "recovering" | "error";
  readonly lastError: string | null;
  readonly lastAccessedAt: string;
  readonly view: Readonly<Record<string, WorkspaceViewValue>>;
}

export interface ClosedWorkspaceTab {
  readonly tab: WorkspaceTabDocument;
  readonly closedAt: string;
}

export interface WorkspaceLayoutDocument {
  readonly schemaVersion: typeof WORKSPACE_LAYOUT_SCHEMA_VERSION;
  readonly id: string;
  readonly revision: number;
  readonly activeTabId: string | null;
  readonly tabs: readonly WorkspaceTabDocument[];
  readonly closedTabs: readonly ClosedWorkspaceTab[];
  readonly updatedAt: string;
}

export type WorkspaceLayoutValidationResult =
  | { readonly ok: true; readonly value: WorkspaceLayoutDocument }
  | { readonly ok: false; readonly error: string };

export function createWorkspaceLayout(id: string, now: string): WorkspaceLayoutDocument {
  if (!isIdentifier(id) || !isIsoTimestamp(now)) throw new Error("Workspace layout id or timestamp is invalid.");
  return {
    schemaVersion: WORKSPACE_LAYOUT_SCHEMA_VERSION,
    id,
    revision: 0,
    activeTabId: null,
    tabs: [],
    closedTabs: [],
    updatedAt: now
  };
}

export function cloneWorkspaceLayout(layout: WorkspaceLayoutDocument): WorkspaceLayoutDocument {
  const result = validateWorkspaceLayout(layout);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function validateWorkspaceLayout(value: unknown): WorkspaceLayoutValidationResult {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "revision", "activeTabId", "tabs", "closedTabs", "updatedAt"]) ||
    value.schemaVersion !== WORKSPACE_LAYOUT_SCHEMA_VERSION || !isIdentifier(value.id) || !isNonnegativeSafeInteger(value.revision) ||
    (value.activeTabId !== null && !isIdentifier(value.activeTabId)) || !Array.isArray(value.tabs) ||
    value.tabs.length > MAX_OPEN_WORKSPACE_TABS || !Array.isArray(value.closedTabs) ||
    value.closedTabs.length > MAX_CLOSED_WORKSPACE_TABS || !isIsoTimestamp(value.updatedAt)) {
    return { ok: false, error: "Workspace layout is malformed or exceeds its tab bounds." };
  }
  const tabs: WorkspaceTabDocument[] = [];
  for (const candidate of value.tabs) {
    const parsed = validateWorkspaceTab(candidate);
    if (!parsed.ok) return parsed;
    tabs.push(parsed.value);
  }
  if (new Set(tabs.map((tab) => tab.id)).size !== tabs.length) {
    return { ok: false, error: "Open workspace tab ids must be unique." };
  }
  if (value.activeTabId !== null && !tabs.some((tab) => tab.id === value.activeTabId)) {
    return { ok: false, error: "Active workspace tab must refer to an open tab." };
  }
  const closedTabs: ClosedWorkspaceTab[] = [];
  for (const candidate of value.closedTabs) {
    if (!isRecord(candidate) || !hasExactKeys(candidate, ["tab", "closedAt"]) || !isIsoTimestamp(candidate.closedAt)) {
      return { ok: false, error: "Closed workspace record is malformed." };
    }
    const parsed = validateWorkspaceTab(candidate.tab);
    if (!parsed.ok) return parsed;
    closedTabs.push({ tab: parsed.value, closedAt: candidate.closedAt });
  }
  const closedIds = closedTabs.map((item) => item.tab.id);
  if (new Set(closedIds).size !== closedIds.length || closedIds.some((id) => tabs.some((tab) => tab.id === id))) {
    return { ok: false, error: "Closed workspace tab ids must be unique and separate from open tabs." };
  }
  const normalized: WorkspaceLayoutDocument = {
    schemaVersion: WORKSPACE_LAYOUT_SCHEMA_VERSION,
    id: value.id,
    revision: value.revision as number,
    activeTabId: value.activeTabId as string | null,
    tabs,
    closedTabs,
    updatedAt: value.updatedAt
  };
  if (byteLength(JSON.stringify(normalized)) > MAX_WORKSPACE_LAYOUT_BYTES) {
    return { ok: false, error: `Workspace layout exceeds ${MAX_WORKSPACE_LAYOUT_BYTES} bytes.` };
  }
  return { ok: true, value: normalized };
}

export function validateWorkspaceTab(value: unknown):
  | { readonly ok: true; readonly value: WorkspaceTabDocument }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "workspaceType", "title", "document", "sessionGeneration", "mutationRevision", "dirtyState",
    "saveState", "recoveryState", "lastError", "lastAccessedAt", "view"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== WORKSPACE_TAB_SCHEMA_VERSION || !isIdentifier(value.id) ||
    !WORKSPACE_TYPES.includes(value.workspaceType as WorkspaceType) || !isText(value.title, 160) ||
    !isNonnegativeSafeInteger(value.sessionGeneration) || !isNonnegativeSafeInteger(value.mutationRevision) ||
    !["clean", "dirty"].includes(String(value.dirtyState)) || !["idle", "pending", "saving", "saved", "error"].includes(String(value.saveState)) ||
    !["none", "candidate", "recovering", "error"].includes(String(value.recoveryState)) ||
    (value.lastError !== null && !isText(value.lastError, 2_048)) || !isIsoTimestamp(value.lastAccessedAt)) {
    return { ok: false, error: "Workspace tab is malformed or contains unsupported state." };
  }
  const document = validateDocumentReference(value.document);
  if (!document.ok) return document;
  if (!workspaceDocumentKindMatches(value.workspaceType as WorkspaceType, document.value?.kind ?? null)) {
    return { ok: false, error: "Workspace type and authoritative document kind are incompatible." };
  }
  const view = validateWorkspaceView(value.view);
  if (!view.ok) return view;
  return {
    ok: true,
    value: {
      schemaVersion: WORKSPACE_TAB_SCHEMA_VERSION,
      id: value.id,
      workspaceType: value.workspaceType as WorkspaceType,
      title: value.title,
      document: document.value,
      sessionGeneration: value.sessionGeneration as number,
      mutationRevision: value.mutationRevision as number,
      dirtyState: value.dirtyState as WorkspaceTabDocument["dirtyState"],
      saveState: value.saveState as WorkspaceTabDocument["saveState"],
      recoveryState: value.recoveryState as WorkspaceTabDocument["recoveryState"],
      lastError: value.lastError as string | null,
      lastAccessedAt: value.lastAccessedAt,
      view: view.value
    }
  };
}

export function serializeWorkspaceLayout(layout: WorkspaceLayoutDocument): string {
  const validated = validateWorkspaceLayout(layout);
  if (!validated.ok) throw new Error(validated.error);
  return JSON.stringify(validated.value);
}

export function isWorkspaceDocumentKind(value: unknown): value is WorkspaceDocumentKind {
  return typeof value === "string" && DOCUMENT_KINDS.includes(value as WorkspaceDocumentKind);
}

export function workspaceDocumentKindMatches(
  workspaceType: WorkspaceType,
  documentKind: WorkspaceDocumentKind | null
): boolean {
  switch (workspaceType) {
    case "laboratory":
      return documentKind === null;
    case "library":
      return documentKind === null || documentKind === "repository";
    case "studio":
      return documentKind === "studio";
    case "experiment":
      return documentKind === "experiment";
    case "comparison":
      return documentKind === "comparison";
    case "sweep":
      return documentKind === "study";
    case "challenge":
      return documentKind === "challenge";
    case "mission-control":
      return documentKind === null || documentKind === "mission";
    case "script":
      return documentKind === "script";
    case "lab-book":
      return documentKind === "lab-book";
    case "report":
      return documentKind === "report";
    case "pack":
      return documentKind === "lab-pack";
  }
}

export function parseWorkspaceLayoutText(text: string): WorkspaceLayoutValidationResult {
  if (byteLength(text) > MAX_WORKSPACE_LAYOUT_BYTES) {
    return { ok: false, error: `Workspace layout exceeds ${MAX_WORKSPACE_LAYOUT_BYTES} bytes.` };
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return { ok: false, error: "Workspace layout is not valid JSON." };
  }
  return validateWorkspaceLayout(value);
}

function validateDocumentReference(value: unknown):
  | { readonly ok: true; readonly value: WorkspaceDocumentReference | null }
  | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  if (!isRecord(value) || !hasExactKeys(value, ["kind", "id", "repositoryId"]) ||
    !isWorkspaceDocumentKind(value.kind) || !isIdentifier(value.id) || !isIdentifier(value.repositoryId)) {
    return { ok: false, error: "Workspace document reference is malformed." };
  }
  return { ok: true, value: { kind: value.kind as WorkspaceDocumentKind, id: value.id, repositoryId: value.repositoryId } };
}

function validateWorkspaceView(value: unknown):
  | { readonly ok: true; readonly value: Readonly<Record<string, WorkspaceViewValue>> }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || Object.keys(value).length > MAX_WORKSPACE_VIEW_FIELDS || byteLength(JSON.stringify(value)) > MAX_WORKSPACE_VIEW_BYTES) {
    return { ok: false, error: "Workspace view metadata exceeds its field or byte bound." };
  }
  const normalized: Record<string, WorkspaceViewValue> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!isIdentifier(key) || !isViewValue(item)) return { ok: false, error: "Workspace view metadata must contain safe primitive values." };
    normalized[key] = item;
  }
  return { ok: true, value: normalized };
}

const WORKSPACE_TYPES: readonly WorkspaceType[] = [
  "laboratory", "studio", "experiment", "comparison", "sweep", "challenge", "mission-control", "library", "script", "lab-book", "report", "pack"
];

const DOCUMENT_KINDS: readonly WorkspaceDocumentKind[] = [
  "experiment", "studio", "comparison", "study", "challenge", "mission", "script", "lab-pack", "lab-book", "report",
  "repository"
];

function isViewValue(value: unknown): value is WorkspaceViewValue {
  return value === null || typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value));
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

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
