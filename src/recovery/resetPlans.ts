import { hashCanonical } from "../simulation/replay";

export const RESET_PLAN_SCHEMA_VERSION = 1 as const;
export type ResetCategory = "presentation-session" | "derived-index" | "application-cache" | "recovery-state" | "user-data";

const RESET_CATEGORIES: readonly ResetCategory[] = Object.freeze([
  "presentation-session", "derived-index", "application-cache", "recovery-state", "user-data",
]);

export interface ResetInventoryItem {
  readonly repositoryId: string;
  readonly label: string;
  readonly recordCount: number;
  readonly byteLength: number;
  readonly generation: number;
  readonly contentHash: string | null;
}

export interface ResetPlan {
  readonly schemaVersion: typeof RESET_PLAN_SCHEMA_VERSION;
  readonly id: string;
  readonly profileId: string;
  readonly category: ResetCategory;
  readonly destructiveUserDataDeletion: boolean;
  readonly inventory: readonly ResetInventoryItem[];
  readonly backupRecommended: boolean;
  readonly confirmationPhrase: string | null;
  readonly consequence: string;
  readonly planHash: string;
}

export interface ResetExecutor {
  inventory(profileId: string): Promise<readonly ResetInventoryItem[]>;
  resetPresentation(profileId: string): Promise<void>;
  rebuildDerivedIndex(profileId: string): Promise<void>;
  clearApplicationCaches(profileId: string): Promise<void>;
  clearRecoveryState(profileId: string): Promise<void>;
  deleteUserData(profileId: string): Promise<void>;
}

export function createResetPlan(profileId: string, category: ResetCategory, inventory: readonly ResetInventoryItem[]): ResetPlan {
  if (!identifier(profileId) || !RESET_CATEGORIES.includes(category) || inventory.length > 32 || !inventory.every(validInventoryItem)) {
    throw new Error("Reset profile, category, or inventory is invalid.");
  }
  const destructive = category === "user-data";
  const base = {
    schemaVersion: RESET_PLAN_SCHEMA_VERSION,
    id: `reset:${category}:${profileId}`,
    profileId,
    category,
    destructiveUserDataDeletion: destructive,
    inventory: inventory.map((entry) => ({ ...entry })).sort((left, right) => left.repositoryId.localeCompare(right.repositoryId)),
    backupRecommended: destructive,
    confirmationPhrase: destructive ? `DELETE PROFILE ${profileId}` : null,
    consequence: consequence(category),
  };
  return { ...base, planHash: hashCanonical({ version: "physics-sandbox-os.reset-plan/1", plan: base }) };
}

export async function executeResetPlan(plan: ResetPlan, confirmation: string | null, executor: ResetExecutor): Promise<void> {
  const expected = createResetPlan(plan.profileId, plan.category, plan.inventory);
  if (expected.planHash !== plan.planHash || hashCanonical(expected) !== hashCanonical(plan)) {
    throw new Error("Reset plan authority is forged, stale, or internally inconsistent.");
  }
  const current = await executor.inventory(expected.profileId);
  if (hashCanonical(current) !== hashCanonical(expected.inventory)) throw new Error("Reset inventory changed after confirmation was prepared.");
  if (expected.destructiveUserDataDeletion && confirmation !== expected.confirmationPhrase) {
    throw new Error(`Destructive user-data deletion requires exact confirmation '${expected.confirmationPhrase}'.`);
  }
  if (expected.category === "presentation-session") await executor.resetPresentation(expected.profileId);
  else if (expected.category === "derived-index") await executor.rebuildDerivedIndex(expected.profileId);
  else if (expected.category === "application-cache") await executor.clearApplicationCaches(expected.profileId);
  else if (expected.category === "recovery-state") await executor.clearRecoveryState(expected.profileId);
  else await executor.deleteUserData(expected.profileId);
}

function consequence(category: ResetCategory): string {
  switch (category) {
    case "presentation-session": return "Reset transient presentation and session UI only; user documents remain unchanged.";
    case "derived-index": return "Rebuild derived Library and Catalog indexes from authoritative repositories.";
    case "application-cache": return "Remove immutable application caches; user repositories remain unchanged.";
    case "recovery-state": return "Remove recoverable history only after its exact inventory is reviewed.";
    case "user-data": return "Permanently delete the listed profile repositories and user-owned records.";
  }
}

function validInventoryItem(value: ResetInventoryItem): boolean {
  return identifier(value.repositoryId) && typeof value.label === "string" && value.label.length > 0 && value.label.length <= 240 &&
    Number.isSafeInteger(value.recordCount) && value.recordCount >= 0 && Number.isSafeInteger(value.byteLength) && value.byteLength >= 0 &&
    Number.isSafeInteger(value.generation) && value.generation >= 0 && (value.contentHash === null || hash(value.contentHash));
}
function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value) &&
    !["__proto__", "prototype", "constructor"].includes(value);
}
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
