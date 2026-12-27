import { cacheNameForVersion } from "./cachePolicy";

export const PWA_UPDATE_STATE_SCHEMA_VERSION = 1 as const;
export const MAX_DIRTY_UPDATE_WORKSPACES = 32;

export type PwaUpdatePhase =
  | "idle"
  | "checking"
  | "installing"
  | "update-available"
  | "activation-requested"
  | "reload-ready"
  | "failed";

export interface PwaUpdateCandidate {
  readonly assetVersion: string;
  readonly cacheName: string;
  readonly minimumDocumentSchemaVersion: number;
  readonly maximumDocumentSchemaVersion: number;
  readonly compatible: boolean;
  readonly compatibilityReason: string | null;
  readonly installComplete: boolean;
}

export interface PwaUpdateState {
  readonly schemaVersion: typeof PWA_UPDATE_STATE_SCHEMA_VERSION;
  readonly id: string;
  readonly generation: number;
  readonly phase: PwaUpdatePhase;
  readonly currentAssetVersion: string;
  readonly currentCacheName: string;
  readonly activeDocumentSchemaVersion: number;
  readonly candidate: PwaUpdateCandidate | null;
  readonly activationRequestedByUser: boolean;
  readonly blockedDirtyWorkspaceIds: readonly string[];
  readonly interruptedInstall: boolean;
  readonly error: string | null;
  readonly updatedAt: string;
}

export type PwaActivationPlan =
  | { readonly status: "ready"; readonly state: PwaUpdateState; readonly cacheNameToActivate: string }
  | { readonly status: "blocked-dirty"; readonly state: PwaUpdateState; readonly dirtyWorkspaceIds: readonly string[] }
  | { readonly status: "unavailable"; readonly state: PwaUpdateState; readonly error: string };

export interface PwaInterruptedInstallRecoveryPlan {
  readonly keepCacheName: string;
  readonly discardCandidateCacheName: string;
  readonly resumeWithGeneration: number;
}

export function createPwaUpdateState(input: {
  readonly id: string;
  readonly currentAssetVersion: string;
  readonly currentCacheName: string;
  readonly activeDocumentSchemaVersion: number;
  readonly now: string;
}): PwaUpdateState {
  const candidate: PwaUpdateState = {
    schemaVersion: PWA_UPDATE_STATE_SCHEMA_VERSION,
    id: input.id,
    generation: 0,
    phase: "idle",
    currentAssetVersion: input.currentAssetVersion,
    currentCacheName: input.currentCacheName,
    activeDocumentSchemaVersion: input.activeDocumentSchemaVersion,
    candidate: null,
    activationRequestedByUser: false,
    blockedDirtyWorkspaceIds: [],
    interruptedInstall: false,
    error: null,
    updatedAt: input.now
  };
  const validated = validatePwaUpdateState(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

export function validatePwaUpdateState(value: unknown):
  | { readonly ok: true; readonly value: PwaUpdateState }
  | { readonly ok: false; readonly error: string } {
  const keys = [
    "schemaVersion", "id", "generation", "phase", "currentAssetVersion", "currentCacheName", "activeDocumentSchemaVersion", "candidate",
    "activationRequestedByUser", "blockedDirtyWorkspaceIds", "interruptedInstall", "error", "updatedAt"
  ];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== PWA_UPDATE_STATE_SCHEMA_VERSION || !isIdentifier(value.id) ||
    !isNonnegativeSafeInteger(value.generation) || !UPDATE_PHASES.includes(value.phase as PwaUpdatePhase) || !isVersionToken(value.currentAssetVersion) ||
    value.currentCacheName !== cacheNameForVersion(value.currentAssetVersion) || !isNonnegativeSafeInteger(value.activeDocumentSchemaVersion) ||
    typeof value.activationRequestedByUser !== "boolean" ||
    !isUniqueIdentifierArray(value.blockedDirtyWorkspaceIds, MAX_DIRTY_UPDATE_WORKSPACES) || typeof value.interruptedInstall !== "boolean" ||
    (value.error !== null && !isText(value.error, 2_048)) || !isIsoTimestamp(value.updatedAt)) {
    return { ok: false, error: "PWA update state is malformed or exceeds its bounds." };
  }
  const candidate = validateCandidate(value.candidate);
  if (!candidate.ok) return candidate;
  if (candidate.value === null && !["idle", "checking", "failed"].includes(value.phase as string)) {
    return { ok: false, error: "PWA update phase requires an installed candidate." };
  }
  if (value.phase === "reload-ready" && (!value.activationRequestedByUser || value.blockedDirtyWorkspaceIds.length > 0 || !candidate.value?.compatible || !candidate.value.installComplete)) {
    return { ok: false, error: "Reload-ready update must be user-activated, compatible, installed, and free of dirty-workspace blockers." };
  }
  if (value.phase === "activation-requested" && (!value.activationRequestedByUser || !candidate.value?.installComplete)) {
    return { ok: false, error: "Activation-requested state requires an explicit user request and a completed candidate install." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: PWA_UPDATE_STATE_SCHEMA_VERSION,
      id: value.id,
      generation: value.generation as number,
      phase: value.phase as PwaUpdatePhase,
      currentAssetVersion: value.currentAssetVersion,
      currentCacheName: value.currentCacheName,
      activeDocumentSchemaVersion: value.activeDocumentSchemaVersion as number,
      candidate: candidate.value,
      activationRequestedByUser: value.activationRequestedByUser,
      blockedDirtyWorkspaceIds: [...value.blockedDirtyWorkspaceIds] as string[],
      interruptedInstall: value.interruptedInstall,
      error: value.error as string | null,
      updatedAt: value.updatedAt
    }
  };
}

export function beginPwaUpdateCheck(state: PwaUpdateState, now: string): PwaUpdateState {
  return nextState(state, {
    generation: state.generation + 1,
    phase: "checking",
    candidate: null,
    activationRequestedByUser: false,
    blockedDirtyWorkspaceIds: [],
    interruptedInstall: false,
    error: null,
    updatedAt: now
  });
}

export function beginPwaCandidateInstall(
  state: PwaUpdateState,
  input: Omit<PwaUpdateCandidate, "compatible" | "compatibilityReason" | "installComplete">,
  now: string
): PwaUpdateState {
  if (state.phase !== "checking") throw new Error("PWA candidate install can begin only after an update check.");
  const compatible = state.activeDocumentSchemaVersion >= input.minimumDocumentSchemaVersion &&
    state.activeDocumentSchemaVersion <= input.maximumDocumentSchemaVersion;
  return nextState(state, {
    phase: "installing",
    candidate: {
      ...input,
      compatible,
      compatibilityReason: compatible ? null : `Active document schema ${state.activeDocumentSchemaVersion} is outside supported range ${input.minimumDocumentSchemaVersion}-${input.maximumDocumentSchemaVersion}.`,
      installComplete: false
    },
    updatedAt: now
  });
}

export function completePwaCandidateInstall(state: PwaUpdateState, now: string): PwaUpdateState {
  if (state.phase !== "installing" || !state.candidate) throw new Error("No PWA candidate install is active.");
  return nextState(state, {
    phase: "update-available",
    candidate: { ...state.candidate, installComplete: true },
    interruptedInstall: false,
    error: null,
    updatedAt: now
  });
}

export function recordInterruptedPwaInstall(state: PwaUpdateState, error: string, now: string): PwaUpdateState {
  if (state.phase !== "installing") throw new Error("Only an active PWA installation can be interrupted.");
  return nextState(state, {
    phase: "failed",
    interruptedInstall: true,
    activationRequestedByUser: false,
    blockedDirtyWorkspaceIds: [],
    error,
    updatedAt: now
  });
}

export function planPwaActivation(
  state: PwaUpdateState,
  dirtyWorkspaceIds: readonly string[],
  now: string
): PwaActivationPlan {
  const validated = validatePwaUpdateState(state);
  if (!validated.ok) throw new Error(validated.error);
  if (!isUniqueIdentifierArray(dirtyWorkspaceIds, MAX_DIRTY_UPDATE_WORKSPACES)) throw new Error("Dirty workspace ids are invalid or unbounded.");
  const candidate = validated.value.candidate;
  if (!["update-available", "activation-requested"].includes(validated.value.phase) || !candidate?.installComplete) {
    return { status: "unavailable", state: validated.value, error: "No installed PWA update is available for activation." };
  }
  if (!candidate.compatible) {
    const unavailable = nextState(validated.value, {
      phase: "activation-requested",
      activationRequestedByUser: true,
      blockedDirtyWorkspaceIds: [],
      error: candidate.compatibilityReason,
      updatedAt: now
    });
    return { status: "unavailable", state: unavailable, error: candidate.compatibilityReason ?? "PWA update is incompatible." };
  }
  if (dirtyWorkspaceIds.length > 0) {
    const blocked = nextState(validated.value, {
      phase: "activation-requested",
      activationRequestedByUser: true,
      blockedDirtyWorkspaceIds: [...dirtyWorkspaceIds].sort(),
      error: "Save or close dirty workspaces before activating and reloading the update.",
      updatedAt: now
    });
    return { status: "blocked-dirty", state: blocked, dirtyWorkspaceIds: blocked.blockedDirtyWorkspaceIds };
  }
  const ready = nextState(validated.value, {
    phase: "reload-ready",
    activationRequestedByUser: true,
    blockedDirtyWorkspaceIds: [],
    error: null,
    updatedAt: now
  });
  return { status: "ready", state: ready, cacheNameToActivate: candidate.cacheName };
}

export function activatePwaUpdate(state: PwaUpdateState, now: string): PwaUpdateState {
  if (state.phase !== "reload-ready" || !state.candidate) throw new Error("PWA update is not ready for user-controlled activation.");
  return nextState(state, {
    generation: state.generation + 1,
    phase: "idle",
    currentAssetVersion: state.candidate.assetVersion,
    currentCacheName: state.candidate.cacheName,
    candidate: null,
    activationRequestedByUser: false,
    blockedDirtyWorkspaceIds: [],
    interruptedInstall: false,
    error: null,
    updatedAt: now
  });
}

export function planInterruptedPwaInstallRecovery(state: PwaUpdateState): PwaInterruptedInstallRecoveryPlan {
  const validated = validatePwaUpdateState(state);
  if (!validated.ok) throw new Error(validated.error);
  if (validated.value.phase !== "failed" || !validated.value.interruptedInstall || !validated.value.candidate) {
    throw new Error("PWA update state has no interrupted candidate installation to recover.");
  }
  return {
    keepCacheName: validated.value.currentCacheName,
    discardCandidateCacheName: validated.value.candidate.cacheName,
    resumeWithGeneration: validated.value.generation + 1
  };
}

function nextState(state: PwaUpdateState, patch: Partial<PwaUpdateState>): PwaUpdateState {
  const result = validatePwaUpdateState({ ...state, ...patch });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function validateCandidate(value: unknown):
  | { readonly ok: true; readonly value: PwaUpdateCandidate | null }
  | { readonly ok: false; readonly error: string } {
  if (value === null) return { ok: true, value: null };
  if (!isRecord(value) || !hasExactKeys(value, [
    "assetVersion", "cacheName", "minimumDocumentSchemaVersion", "maximumDocumentSchemaVersion", "compatible", "compatibilityReason", "installComplete"
  ]) || !isVersionToken(value.assetVersion) || value.cacheName !== cacheNameForVersion(value.assetVersion) ||
    !isNonnegativeSafeInteger(value.minimumDocumentSchemaVersion) ||
    !isNonnegativeSafeInteger(value.maximumDocumentSchemaVersion) || value.minimumDocumentSchemaVersion > value.maximumDocumentSchemaVersion ||
    typeof value.compatible !== "boolean" || (value.compatibilityReason !== null && !isText(value.compatibilityReason, 1_024)) ||
    typeof value.installComplete !== "boolean" || (value.compatible && value.compatibilityReason !== null) || (!value.compatible && value.compatibilityReason === null)) {
    return { ok: false, error: "PWA update candidate is malformed or internally contradictory." };
  }
  return {
    ok: true,
    value: {
      assetVersion: value.assetVersion,
      cacheName: value.cacheName,
      minimumDocumentSchemaVersion: value.minimumDocumentSchemaVersion as number,
      maximumDocumentSchemaVersion: value.maximumDocumentSchemaVersion as number,
      compatible: value.compatible,
      compatibilityReason: value.compatibilityReason as string | null,
      installComplete: value.installComplete
    }
  };
}

function isVersionToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 80 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(value);
}

function isUniqueIdentifierArray(value: unknown, maximum: number): value is string[] {
  return Array.isArray(value) && value.length <= maximum && value.every(isIdentifier) && new Set(value).size === value.length;
}

function isNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 && /^[a-zA-Z0-9][a-zA-Z0-9._:+-]*$/u.test(value);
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

const UPDATE_PHASES: readonly PwaUpdatePhase[] = [
  "idle", "checking", "installing", "update-available", "activation-requested", "reload-ready", "failed"
];
