import type { OfflineCapabilityObservation, OfflineCapabilityStatus } from "./offlineStatus";
import type { PwaBrowserRuntimeState } from "./browserRuntime";
import type { PwaInstallabilityState } from "./installability";
import type { PwaUpdateState } from "./updateState";

export const PWA_OPERATOR_STATE_SCHEMA_VERSION = 1 as const;

export type PwaOperatorPhase =
  | "not-installable"
  | "install-available"
  | "installed-current"
  | "active-offline"
  | "waiting-compatible"
  | "waiting-blocked-dirty"
  | "waiting-incompatible"
  | "controller-ledger-mismatch"
  | "corrupt-ledger"
  | "incomplete-cache"
  | "storage-unavailable"
  | "recovery-required";

export interface PwaOperatorState {
  readonly schemaVersion: typeof PWA_OPERATOR_STATE_SCHEMA_VERSION;
  readonly phase: PwaOperatorPhase;
  readonly installability: PwaInstallabilityState["status"];
  readonly buildGraph: string;
  readonly activeControllerGraph: string | null;
  readonly activeLedgerGraph: string | null;
  readonly waitingGraph: string | null;
  readonly candidateGraph: string | null;
  readonly cacheComplete: boolean;
  readonly offlineReady: boolean;
  readonly storageMode: "durable" | "volatile" | "unavailable";
  readonly dirtyBlockerCount: number;
  readonly compatible: boolean | null;
  readonly recoveryRequired: boolean;
  readonly reasons: readonly string[];
}

export function derivePwaOperatorState(input: {
  readonly installability: PwaInstallabilityState;
  readonly runtime: PwaBrowserRuntimeState;
  readonly update: PwaUpdateState;
  readonly observation: OfflineCapabilityObservation;
  readonly offlineStatus: OfflineCapabilityStatus;
  readonly activeLedgerGraph: string | null;
  readonly online: boolean;
}): PwaOperatorState {
  const activeControllerGraph = input.runtime.controllerAssetVersion;
  const waitingGraph = input.runtime.waitingAssetVersion;
  const candidateGraph = input.update.candidate?.assetVersion ?? null;
  const storageMode = input.observation.indexedDbStorageAvailable && input.observation.localProfileStorageAvailable
    ? "durable" as const
    : input.observation.volatileSessionAvailable
      ? "volatile" as const
      : "unavailable" as const;
  const reasons: string[] = [];
  let phase: PwaOperatorPhase;
  let recoveryRequired = false;

  if (input.update.interruptedInstall || input.update.phase === "failed" || input.runtime.status === "failed") {
    phase = "recovery-required";
    recoveryRequired = true;
    reasons.push(input.update.error ?? input.runtime.error ?? "An interrupted application update requires recovery.");
  } else if (input.runtime.controlled && input.activeLedgerGraph === null) {
    phase = "corrupt-ledger";
    recoveryRequired = true;
    reasons.push("A controlling service Worker was observed without one unambiguous active-ledger graph.");
  } else if (activeControllerGraph !== null && input.activeLedgerGraph !== null && activeControllerGraph !== input.activeLedgerGraph) {
    phase = "controller-ledger-mismatch";
    recoveryRequired = true;
    reasons.push("The active controller and activation ledger identify different graphs.");
  } else if (input.runtime.controlled && !input.observation.runtimeAssetsComplete) {
    phase = "incomplete-cache";
    recoveryRequired = true;
    reasons.push("The active graph cache is incomplete.");
  } else if (storageMode === "unavailable") {
    phase = "storage-unavailable";
    reasons.push("Neither durable profile storage nor volatile session storage is available.");
  } else if (waitingGraph !== null) {
    if (!input.update.candidate || candidateGraph !== waitingGraph || !input.update.candidate.installComplete) {
      phase = "recovery-required";
      recoveryRequired = true;
      reasons.push("The waiting graph has no matching complete validated update candidate.");
    } else if (!input.update.candidate.compatible) {
      phase = "waiting-incompatible";
      reasons.push(input.update.candidate.compatibilityReason ?? "The waiting graph is incompatible with active documents.");
    } else if (input.update.blockedDirtyWorkspaceIds.length > 0) {
      phase = "waiting-blocked-dirty";
      reasons.push(`${input.update.blockedDirtyWorkspaceIds.length} dirty workspace(s) block explicit activation.`);
    } else {
      phase = "waiting-compatible";
    }
  } else if (input.runtime.controlled && input.offlineStatus.state === "ready" && !input.online) {
    phase = "active-offline";
  } else if (input.runtime.controlled) {
    phase = "installed-current";
  } else if (input.installability.status === "install-available") {
    phase = "install-available";
  } else {
    phase = "not-installable";
  }

  return {
    schemaVersion: PWA_OPERATOR_STATE_SCHEMA_VERSION,
    phase,
    installability: input.installability.status,
    buildGraph: input.update.currentAssetVersion,
    activeControllerGraph,
    activeLedgerGraph: input.activeLedgerGraph,
    waitingGraph,
    candidateGraph,
    cacheComplete: input.observation.runtimeAssetsComplete,
    offlineReady: input.offlineStatus.state === "ready",
    storageMode,
    dirtyBlockerCount: input.update.blockedDirtyWorkspaceIds.length,
    compatible: input.update.candidate?.compatible ?? null,
    recoveryRequired,
    reasons,
  };
}
