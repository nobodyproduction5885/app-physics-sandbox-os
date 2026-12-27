export type RecoveryCaseCode =
  | "quota-exceeded"
  | "storage-blocked"
  | "corrupt-record"
  | "incompatible-schema"
  | "stale-generation"
  | "interrupted-write"
  | "interrupted-update"
  | "missing-dependency"
  | "partial-migration";

export interface RecoveryCase {
  readonly code: RecoveryCaseCode;
  readonly title: string;
  readonly summary: string;
  readonly userDataChanged: false;
  readonly retryable: boolean;
  readonly recommendedAction: "free-space" | "enable-storage" | "isolate-record" | "use-compatible-version" | "restage" | "resume-or-rollback" | "restore-dependency";
}

export function classifyRecoveryCase(code: RecoveryCaseCode): RecoveryCase {
  const values: Record<RecoveryCaseCode, Omit<RecoveryCase, "code" | "userDataChanged">> = {
    "quota-exceeded": { title: "Storage quota reached", summary: "The write was not committed. Free storage or export a backup before retrying.", retryable: true, recommendedAction: "free-space" },
    "storage-blocked": { title: "Durable storage blocked", summary: "Work remains volatile until browser storage access is restored.", retryable: true, recommendedAction: "enable-storage" },
    "corrupt-record": { title: "Corrupt record isolated", summary: "The invalid record remains outside active authority for inspection or replacement.", retryable: false, recommendedAction: "isolate-record" },
    "incompatible-schema": { title: "Incompatible data version", summary: "The source remains unchanged and requires a compatible application or reviewed migration.", retryable: false, recommendedAction: "use-compatible-version" },
    "stale-generation": { title: "Authority changed", summary: "The staged operation is stale and must be prepared again against current authority.", retryable: true, recommendedAction: "restage" },
    "interrupted-write": { title: "Write interrupted", summary: "Verify the retained generation, then resume or restore the prior snapshot.", retryable: true, recommendedAction: "resume-or-rollback" },
    "interrupted-update": { title: "Application update interrupted", summary: "Keep the last complete active graph and discard or resume only the validated candidate.", retryable: true, recommendedAction: "resume-or-rollback" },
    "missing-dependency": { title: "Required authority missing", summary: "Restore the exact dependency before reopening dependent work.", retryable: true, recommendedAction: "restore-dependency" },
    "partial-migration": { title: "Migration incomplete", summary: "Isolate partial output and retry from the unchanged source document.", retryable: true, recommendedAction: "resume-or-rollback" },
  };
  return { code, ...values[code], userDataChanged: false };
}
