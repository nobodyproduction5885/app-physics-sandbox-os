import { hashCanonical } from "../../simulation/replay";
import {
  cloneScenarioDocument,
  type ScenarioAvailability,
  type ScenarioDocument,
  type ScenarioMutability,
} from "../../scenarios/model";
import type { ScenarioRepository } from "../../scenarios/persistence";

export const SCENARIO_WORKSPACE_MOUNT_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_WORKSPACE_STATUS_TEXT = 1_024;

export type ScenarioWorkspaceKind =
  | "scenario-authoring"
  | "spacecraft-propulsion"
  | "maneuver-timeline"
  | "study-definition-results"
  | "labscript"
  | "template-extension"
  | "report-layout-report"
  | "lab-pack-catalog"
  | "lab-book-author"
  | "published-book"
  | "learner-preview-progress";

export type ScenarioWorkspaceDocumentKind =
  | "scenario"
  | "study"
  | "script"
  | "scenario-template"
  | "extension"
  | "report-layout"
  | "report"
  | "lab-pack"
  | "catalog-entry"
  | "lab-book"
  | "published-book"
  | "learner-progress";

export type ScenarioWorkspaceMode =
  | "mutable-author-draft"
  | "built-in-read-only"
  | "imported-immutable-read-only"
  | "published-immutable"
  | "active-mutable"
  | "recoverable"
  | "stale"
  | "incompatible"
  | "unavailable";

export interface ScenarioWorkspaceMount {
  readonly schemaVersion: typeof SCENARIO_WORKSPACE_MOUNT_SCHEMA_VERSION;
  readonly id: string;
  readonly workspaceKind: ScenarioWorkspaceKind;
  readonly repositoryId: string;
  readonly documentKind: ScenarioWorkspaceDocumentKind;
  readonly documentId: string;
  readonly documentRevision: number;
  readonly documentContentHash: string;
  readonly profileId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly authorityGeneration: number;
  readonly mode: ScenarioWorkspaceMode;
  readonly dirtyState: "clean" | "dirty";
  readonly saveState: "idle" | "pending" | "saving" | "saved" | "error";
  readonly recoveryState: "none" | "candidate" | "recovering" | "error";
  readonly statusAnnouncement: string;
  readonly mountedAt: string;
  readonly mountHash: string;
}

export interface CreateScenarioWorkspaceMountInput {
  readonly id: string;
  readonly workspaceKind: ScenarioWorkspaceKind;
  readonly repositoryId: string;
  readonly documentKind: ScenarioWorkspaceDocumentKind;
  readonly documentId: string;
  readonly documentRevision: number;
  readonly documentContentHash: string;
  readonly profileId: string;
  readonly storageId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
  readonly authorityGeneration: number;
  readonly mode: ScenarioWorkspaceMode;
  readonly mountedAt: string;
}

export function createScenarioWorkspaceMount(input: CreateScenarioWorkspaceMountInput): ScenarioWorkspaceMount {
  const base = {
    schemaVersion: SCENARIO_WORKSPACE_MOUNT_SCHEMA_VERSION,
    ...input,
    dirtyState: "clean" as const,
    saveState: "idle" as const,
    recoveryState: "none" as const,
    statusAnnouncement: `Opened ${input.documentKind} ${input.documentId}.`,
  };
  return sealMount(base);
}

export function mountScenarioWorkspace(
  scenarioValue: ScenarioDocument,
  input: Omit<CreateScenarioWorkspaceMountInput,
    "documentKind" | "documentId" | "documentRevision" | "documentContentHash" | "authorityGeneration" | "mode"> & {
      readonly workspaceKind: "scenario-authoring" | "spacecraft-propulsion" | "maneuver-timeline";
    },
): ScenarioWorkspaceMount {
  const scenario = cloneScenarioDocument(scenarioValue);
  return createScenarioWorkspaceMount({
    ...input,
    documentKind: "scenario",
    documentId: scenario.id,
    documentRevision: scenario.revision,
    documentContentHash: scenario.contentHash,
    authorityGeneration: scenario.generation,
    mode: modeFor(scenario.mutability, scenario.availability, scenario.source.kind),
  });
}

export function markScenarioWorkspaceDirty(mount: ScenarioWorkspaceMount): ScenarioWorkspaceMount {
  const validated = validateScenarioWorkspaceMount(mount);
  return sealMount({
    ...validated,
    dirtyState: "dirty",
    saveState: "pending",
    statusAnnouncement: "Unsaved scenario changes.",
  });
}

export function cancelScenarioWorkspaceEdit(mount: ScenarioWorkspaceMount): ScenarioWorkspaceMount {
  const validated = validateScenarioWorkspaceMount(mount);
  return sealMount({
    ...validated,
    dirtyState: "clean",
    saveState: "idle",
    statusAnnouncement: "Edit cancelled; authoritative document unchanged.",
  });
}

export async function publishScenarioWorkspace(
  mountValue: ScenarioWorkspaceMount,
  documentValue: ScenarioDocument,
  repository: ScenarioRepository,
  expected: {
    readonly profileId: string;
    readonly storageId: string;
    readonly workspaceId: string;
    readonly sessionGeneration: number;
  },
): Promise<{ readonly mount: ScenarioWorkspaceMount; readonly document: ScenarioDocument }> {
  const mount = validateScenarioWorkspaceMount(mountValue);
  const document = cloneScenarioDocument(documentValue);
  if (mount.mode !== "mutable-author-draft" && mount.mode !== "active-mutable") {
    throw new Error("Scenario workspace is read-only, stale, incompatible, recoverable, or unavailable.");
  }
  if (mount.repositoryId !== repository.repositoryId || mount.documentId !== document.id ||
      mount.documentRevision + 1 !== document.revision || mount.authorityGeneration > document.generation ||
      mount.profileId !== expected.profileId || mount.storageId !== expected.storageId ||
      mount.workspaceId !== expected.workspaceId || mount.sessionGeneration !== expected.sessionGeneration) {
    throw new Error("Scenario workspace publication refused stale repository/profile/storage/workspace/session authority.");
  }
  const saved = await repository.save(document, mount.documentRevision, mount.authorityGeneration);
  const next = sealMount({
    ...mount,
    documentRevision: saved.revision,
    documentContentHash: saved.contentHash,
    authorityGeneration: saved.generation,
    dirtyState: "clean",
    saveState: "saved",
    recoveryState: "none",
    statusAnnouncement: `Saved scenario revision ${saved.revision}.`,
  });
  return { mount: next, document: saved };
}

export function validateScenarioWorkspaceMount(value: unknown): ScenarioWorkspaceMount {
  const keys = [
    "schemaVersion", "id", "workspaceKind", "repositoryId", "documentKind", "documentId",
    "documentRevision", "documentContentHash", "profileId", "storageId", "workspaceId",
    "sessionGeneration", "authorityGeneration", "mode", "dirtyState", "saveState", "recoveryState",
    "statusAnnouncement", "mountedAt", "mountHash",
  ];
  if (!record(value) || !exactKeys(value, keys) || value.schemaVersion !== SCENARIO_WORKSPACE_MOUNT_SCHEMA_VERSION ||
      !identifier(value.id) || !WORKSPACE_KINDS.includes(value.workspaceKind as ScenarioWorkspaceKind) ||
      !identifier(value.repositoryId) || !DOCUMENT_KINDS.includes(value.documentKind as ScenarioWorkspaceDocumentKind) ||
      !workspaceKindMatches(value.workspaceKind as ScenarioWorkspaceKind, value.documentKind as ScenarioWorkspaceDocumentKind) ||
      !identifier(value.documentId) || !safeInteger(value.documentRevision) || !hash(value.documentContentHash) ||
      !identifier(value.profileId) || !identifier(value.storageId) || !identifier(value.workspaceId) ||
      !safeInteger(value.sessionGeneration) || !safeInteger(value.authorityGeneration) ||
      !MODES.includes(value.mode as ScenarioWorkspaceMode) || !["clean", "dirty"].includes(String(value.dirtyState)) ||
      !["idle", "pending", "saving", "saved", "error"].includes(String(value.saveState)) ||
      !["none", "candidate", "recovering", "error"].includes(String(value.recoveryState)) ||
      !boundedText(value.statusAnnouncement, MAX_SCENARIO_WORKSPACE_STATUS_TEXT) || !isoDate(value.mountedAt) || !hash(value.mountHash)) {
    throw new Error("Scenario workspace mount is malformed, incompatible, or contains unknown fields.");
  }
  const mount = value as unknown as ScenarioWorkspaceMount;
  if (mount.mountHash !== mountHash(mount)) throw new Error("Scenario workspace mount hash is forged or stale.");
  return deepClone(mount);
}

function sealMount(value: Omit<ScenarioWorkspaceMount, "mountHash"> | ScenarioWorkspaceMount): ScenarioWorkspaceMount {
  const candidate = { ...value, mountHash: "" } as ScenarioWorkspaceMount;
  const sealed = { ...candidate, mountHash: mountHash(candidate) };
  return validateScenarioWorkspaceMount(sealed);
}

function mountHash(mount: ScenarioWorkspaceMount): string {
  const content = { ...mount } as unknown as Record<string, unknown>;
  delete content.mountHash;
  return hashCanonical({ version: "scenario-foundry.workspace-mount/1", mount: content });
}

function modeFor(mutability: ScenarioMutability, availability: ScenarioAvailability, sourceKind: ScenarioDocument["source"]["kind"]): ScenarioWorkspaceMode {
  if (availability === "recoverable") return "recoverable";
  if (availability === "unavailable") return "unavailable";
  if (mutability === "mutable") return "active-mutable";
  if (sourceKind === "built-in") return "built-in-read-only";
  if (sourceKind === "imported") return "imported-immutable-read-only";
  return "published-immutable";
}

function workspaceKindMatches(workspace: ScenarioWorkspaceKind, document: ScenarioWorkspaceDocumentKind): boolean {
  switch (workspace) {
    case "scenario-authoring":
    case "spacecraft-propulsion":
    case "maneuver-timeline": return document === "scenario";
    case "study-definition-results": return document === "study";
    case "labscript": return document === "script";
    case "template-extension": return document === "scenario-template" || document === "extension";
    case "report-layout-report": return document === "report-layout" || document === "report";
    case "lab-pack-catalog": return document === "lab-pack" || document === "catalog-entry";
    case "lab-book-author": return document === "lab-book";
    case "published-book": return document === "published-book";
    case "learner-preview-progress": return document === "published-book" || document === "learner-progress";
  }
}

const WORKSPACE_KINDS: readonly ScenarioWorkspaceKind[] = [
  "scenario-authoring", "spacecraft-propulsion", "maneuver-timeline", "study-definition-results",
  "labscript", "template-extension", "report-layout-report", "lab-pack-catalog", "lab-book-author",
  "published-book", "learner-preview-progress",
];

const DOCUMENT_KINDS: readonly ScenarioWorkspaceDocumentKind[] = [
  "scenario", "study", "script", "scenario-template", "extension", "report-layout", "report",
  "lab-pack", "catalog-entry", "lab-book", "published-book", "learner-progress",
];

const MODES: readonly ScenarioWorkspaceMode[] = [
  "mutable-author-draft", "built-in-read-only", "imported-immutable-read-only", "published-immutable",
  "active-mutable", "recoverable", "stale", "incompatible", "unavailable",
];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((entry, index) => entry === expected[index]);
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value);
}

function safeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function hash(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}

function isoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) && value.endsWith("Z");
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
