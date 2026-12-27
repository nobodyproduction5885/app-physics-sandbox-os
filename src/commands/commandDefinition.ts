import type { WorkspaceDocumentKind, WorkspaceType } from "../workspaces/workspaceDocument";

export const COMMAND_DEFINITION_SCHEMA_VERSION = 1 as const;
export const COMMAND_INVOCATION_SCHEMA_VERSION = 1 as const;
export const MAX_COMMAND_KEYWORDS = 16;
export const MAX_COMMAND_CAPABILITIES = 16;

export type CommandMutationClass = "read-only" | "shell-state" | "authoritative-document" | "destructive";
export type CommandConfirmationPolicy = "none" | "when-dirty" | "always";

export interface CommandKeyboardBinding {
  readonly key: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly meta: boolean;
}

export interface CommandDefinition {
  readonly schemaVersion: typeof COMMAND_DEFINITION_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly category: string;
  readonly keywords: readonly string[];
  readonly workspaceTypes: readonly WorkspaceType[];
  readonly documentKinds: readonly WorkspaceDocumentKind[];
  readonly requiredCapabilities: readonly string[];
  readonly mutationClass: CommandMutationClass;
  readonly confirmationPolicy: CommandConfirmationPolicy;
  readonly allowInFormFields: boolean;
  readonly keyboard: CommandKeyboardBinding | null;
}

export interface CommandTargetIdentity {
  readonly layoutId: string;
  readonly tabId: string;
  readonly workspaceType: WorkspaceType;
  readonly documentKind: WorkspaceDocumentKind | null;
  readonly documentId: string | null;
  readonly repositoryId: string | null;
  readonly sessionGeneration: number;
  readonly mutationRevision: number;
}

export interface CommandInvocation {
  readonly schemaVersion: typeof COMMAND_INVOCATION_SCHEMA_VERSION;
  readonly id: string;
  readonly commandId: string;
  readonly target: CommandTargetIdentity | null;
  readonly confirmed: boolean;
  readonly requestedAt: string;
}

export function validateCommandDefinition(value: unknown):
  | { readonly ok: true; readonly value: CommandDefinition }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "label", "category", "keywords", "workspaceTypes", "documentKinds", "requiredCapabilities",
    "mutationClass", "confirmationPolicy", "allowInFormFields", "keyboard"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== COMMAND_DEFINITION_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isText(value.label, 160) || !isText(value.category, 80) ||
    !isUniqueTextArray(value.keywords, MAX_COMMAND_KEYWORDS, 80) || !isWorkspaceTypeArray(value.workspaceTypes) ||
    !isDocumentKindArray(value.documentKinds) || !isUniqueTextArray(value.requiredCapabilities, MAX_COMMAND_CAPABILITIES, 80) ||
    !["read-only", "shell-state", "authoritative-document", "destructive"].includes(String(value.mutationClass)) ||
    !["none", "when-dirty", "always"].includes(String(value.confirmationPolicy)) || typeof value.allowInFormFields !== "boolean") {
    return { ok: false, error: "Command definition is malformed or exceeds its bounds." };
  }
  const keyboard = validateKeyboard(value.keyboard);
  if (!keyboard.ok) return keyboard;
  if (value.mutationClass === "destructive" && value.confirmationPolicy !== "always") {
    return { ok: false, error: "Destructive commands require confirmationPolicy 'always'." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: COMMAND_DEFINITION_SCHEMA_VERSION,
      id: value.id,
      label: value.label,
      category: value.category,
      keywords: [...value.keywords] as string[],
      workspaceTypes: [...value.workspaceTypes] as WorkspaceType[],
      documentKinds: [...value.documentKinds] as WorkspaceDocumentKind[],
      requiredCapabilities: [...value.requiredCapabilities] as string[],
      mutationClass: value.mutationClass as CommandMutationClass,
      confirmationPolicy: value.confirmationPolicy as CommandConfirmationPolicy,
      allowInFormFields: value.allowInFormFields,
      keyboard: keyboard.value
    }
  };
}

export function validateCommandInvocation(value: unknown):
  | { readonly ok: true; readonly value: CommandInvocation }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "commandId", "target", "confirmed", "requestedAt"]) ||
    value.schemaVersion !== COMMAND_INVOCATION_SCHEMA_VERSION || !isIdentifier(value.id) || !isIdentifier(value.commandId) ||
    typeof value.confirmed !== "boolean" || !isIsoTimestamp(value.requestedAt)) {
    return { ok: false, error: "Command invocation is malformed." };
  }
  const target = validateCommandTarget(value.target);
  if (!target.ok) return target;
  return {
    ok: true,
    value: {
      schemaVersion: COMMAND_INVOCATION_SCHEMA_VERSION,
      id: value.id,
      commandId: value.commandId,
      target: target.value,
      confirmed: value.confirmed,
      requestedAt: value.requestedAt
    }
  };
}

function validateCommandTarget(value: unknown):
  | { readonly ok: true; readonly value: CommandTargetIdentity | null }
  | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  const keys = [
    "layoutId", "tabId", "workspaceType", "documentKind", "documentId", "repositoryId", "sessionGeneration", "mutationRevision"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || !isIdentifier(value.layoutId) || !isIdentifier(value.tabId) ||
    !WORKSPACE_TYPES.includes(value.workspaceType) || (value.documentKind !== null && !DOCUMENT_KINDS.includes(value.documentKind)) ||
    (value.documentId !== null && !isIdentifier(value.documentId)) || (value.repositoryId !== null && !isIdentifier(value.repositoryId)) ||
    !isNonnegativeSafeInteger(value.sessionGeneration) || !isNonnegativeSafeInteger(value.mutationRevision) ||
    ((value.documentKind === null) !== (value.documentId === null)) || ((value.documentKind === null) !== (value.repositoryId === null))) {
    return { ok: false, error: "Command target identity is malformed or internally inconsistent." };
  }
  return {
    ok: true,
    value: {
      layoutId: value.layoutId,
      tabId: value.tabId,
      workspaceType: value.workspaceType as WorkspaceType,
      documentKind: value.documentKind as WorkspaceDocumentKind | null,
      documentId: value.documentId as string | null,
      repositoryId: value.repositoryId as string | null,
      sessionGeneration: value.sessionGeneration as number,
      mutationRevision: value.mutationRevision as number
    }
  };
}

function validateKeyboard(value: unknown):
  | { readonly ok: true; readonly value: CommandKeyboardBinding | null }
  | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  if (!isRecord(value) || !hasExactKeys(value, ["key", "ctrl", "alt", "shift", "meta"]) || !isText(value.key, 32) ||
    typeof value.ctrl !== "boolean" || typeof value.alt !== "boolean" || typeof value.shift !== "boolean" || typeof value.meta !== "boolean") {
    return { ok: false, error: "Command keyboard binding is malformed." };
  }
  return { ok: true, value: { key: value.key, ctrl: value.ctrl, alt: value.alt, shift: value.shift, meta: value.meta } };
}

function isWorkspaceTypeArray(value: unknown): value is WorkspaceType[] {
  return Array.isArray(value) && value.length <= 16 && new Set(value).size === value.length && value.every((item) => WORKSPACE_TYPES.includes(item));
}

function isDocumentKindArray(value: unknown): value is WorkspaceDocumentKind[] {
  return Array.isArray(value) && value.length <= 16 && new Set(value).size === value.length && value.every((item) => DOCUMENT_KINDS.includes(item));
}

const WORKSPACE_TYPES: readonly unknown[] = [
  "laboratory", "studio", "experiment", "comparison", "sweep", "challenge", "mission-control", "library", "script", "lab-book", "report", "pack"
];
const DOCUMENT_KINDS: readonly unknown[] = ["experiment", "studio", "comparison", "study", "challenge", "mission", "script", "lab-pack", "lab-book", "report"];

function isUniqueTextArray(value: unknown, maximumItems: number, maximumText: number): value is string[] {
  return Array.isArray(value) && value.length <= maximumItems && value.every((item) => isText(item, maximumText)) && new Set(value).size === value.length;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/u.test(value);
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value) && Number.isFinite(Date.parse(value));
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
