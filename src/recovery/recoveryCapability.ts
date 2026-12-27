import { hashCanonical } from "../simulation/replay";

export const RECOVERY_CAPABILITY_SCHEMA_VERSION = 1 as const;

export interface RecoveryCapabilityInput {
  readonly expectedProfileId: string;
  readonly currentProfileId: string;
  readonly expectedSessionGeneration: number;
  readonly currentSessionGeneration: number;
  readonly localProfileStorageAvailable: boolean;
  readonly scenarioFoundryStorageAvailable: boolean;
  readonly missionArtifactRepositoryAvailable: boolean;
  readonly applicationCompatible: boolean;
}

export interface RecoveryCapabilityAssessment extends RecoveryCapabilityInput {
  readonly schemaVersion: typeof RECOVERY_CAPABILITY_SCHEMA_VERSION;
  readonly mode: "durable-available" | "inspect-only" | "unavailable";
  readonly canInspect: boolean;
  readonly canStage: boolean;
  readonly canCommit: boolean;
  readonly reasons: readonly string[];
  readonly capabilityHash: string;
}

export function assessRecoveryCapability(input: RecoveryCapabilityInput): RecoveryCapabilityAssessment {
  const exactProfile = input.expectedProfileId === input.currentProfileId;
  const exactSession = Number.isSafeInteger(input.expectedSessionGeneration) && input.expectedSessionGeneration >= 0 &&
    input.expectedSessionGeneration === input.currentSessionGeneration;
  const reasons = [
    !exactProfile ? "The active profile changed; inspect the backup again for the current profile." : null,
    !exactSession ? "The active session changed; inspect and stage the restore again." : null,
    !input.applicationCompatible ? "The backup is not compatible with this application version." : null,
    !input.localProfileStorageAvailable ? "Durable local profile storage is unavailable." : null,
    !input.scenarioFoundryStorageAvailable ? "IndexedDB Scenario Foundry storage is unavailable." : null,
    !input.missionArtifactRepositoryAvailable ? "The mission-artifact repository is unavailable for the active profile." : null,
  ].filter((reason): reason is string => reason !== null);
  const canInspect = exactProfile && exactSession;
  const canCommit = canInspect && input.applicationCompatible && input.localProfileStorageAvailable && input.scenarioFoundryStorageAvailable &&
    input.missionArtifactRepositoryAvailable;
  const canStage = canCommit;
  const base = {
    schemaVersion: RECOVERY_CAPABILITY_SCHEMA_VERSION,
    ...input,
    mode: canCommit ? "durable-available" as const : canInspect ? "inspect-only" as const : "unavailable" as const,
    canInspect,
    canStage,
    canCommit,
    reasons,
  };
  return {
    ...base,
    capabilityHash: hashCanonical({ version: "physics-sandbox-os.recovery-capability/1", capability: base }),
  };
}

export function recoveryCapabilityReason(capability: RecoveryCapabilityAssessment): string | null {
  return capability.canCommit ? null : capability.reasons.join(" ") || "Durable restore prerequisites are unavailable.";
}
