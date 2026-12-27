import { hashCanonical } from "../simulation/replay";

export const ONBOARDING_DOCUMENT_SCHEMA_VERSION = 1 as const;
export const MAX_ONBOARDING_GUIDES = 16;
export const MAX_ONBOARDING_DOCUMENT_BYTES = 16_384;

export type LaunchpadReopenPolicy = "launchpad" | "last-exact-document";

export interface OnboardingDocument {
  readonly schemaVersion: typeof ONBOARDING_DOCUMENT_SCHEMA_VERSION;
  readonly profileId: string;
  readonly revision: number;
  readonly dismissedGuideIds: readonly string[];
  readonly completedGuideIds: readonly string[];
  readonly lastSelectedActionId: string | null;
  readonly preferences: {
    readonly reopenPolicy: LaunchpadReopenPolicy;
    readonly showAuthorityDetails: boolean;
  };
  readonly updatedAt: string;
  readonly contentHash: string;
}

export type OnboardingValidationResult =
  | { readonly ok: true; readonly value: OnboardingDocument }
  | { readonly ok: false; readonly error: string };

export function createOnboardingDocument(profileId: string, updatedAt: string): OnboardingDocument {
  return seal({
    schemaVersion: ONBOARDING_DOCUMENT_SCHEMA_VERSION,
    profileId: requireIdentifier(profileId, "profile id"),
    revision: 0,
    dismissedGuideIds: [],
    completedGuideIds: [],
    lastSelectedActionId: null,
    preferences: { reopenPolicy: "launchpad", showAuthorityDetails: false },
    updatedAt: requireTimestamp(updatedAt),
  });
}

export function updateOnboardingDocument(
  current: OnboardingDocument,
  patch: {
    readonly dismissGuideId?: string;
    readonly completeGuideId?: string;
    readonly lastSelectedActionId?: string | null;
    readonly reopenPolicy?: LaunchpadReopenPolicy;
    readonly showAuthorityDetails?: boolean;
  },
  updatedAt: string,
): OnboardingDocument {
  const validated = validateOnboardingDocument(current);
  if (!validated.ok) throw new Error(validated.error);
  const dismissed = patch.dismissGuideId
    ? appendUnique(validated.value.dismissedGuideIds, requireIdentifier(patch.dismissGuideId, "guide id"))
    : [...validated.value.dismissedGuideIds];
  const completed = patch.completeGuideId
    ? appendUnique(validated.value.completedGuideIds, requireIdentifier(patch.completeGuideId, "guide id"))
    : [...validated.value.completedGuideIds];
  return seal({
    ...withoutHash(validated.value),
    revision: validated.value.revision + 1,
    dismissedGuideIds: dismissed,
    completedGuideIds: completed,
    lastSelectedActionId: patch.lastSelectedActionId === undefined
      ? validated.value.lastSelectedActionId
      : patch.lastSelectedActionId === null
        ? null
        : requireIdentifier(patch.lastSelectedActionId, "launch action id"),
    preferences: {
      reopenPolicy: patch.reopenPolicy ?? validated.value.preferences.reopenPolicy,
      showAuthorityDetails: patch.showAuthorityDetails ?? validated.value.preferences.showAuthorityDetails,
    },
    updatedAt: requireTimestamp(updatedAt),
  });
}

export function resetOnboardingDocument(current: OnboardingDocument, updatedAt: string): OnboardingDocument {
  const validated = validateOnboardingDocument(current);
  if (!validated.ok) throw new Error(validated.error);
  return seal({
    ...withoutHash(createOnboardingDocument(validated.value.profileId, updatedAt)),
    revision: validated.value.revision + 1,
  });
}

export function validateOnboardingDocument(value: unknown): OnboardingValidationResult {
  if (!record(value) || containsUnsafeKey(value) || !exactKeys(value, [
    "schemaVersion", "profileId", "revision", "dismissedGuideIds", "completedGuideIds",
    "lastSelectedActionId", "preferences", "updatedAt", "contentHash",
  ])) return failure("Onboarding document keys are invalid or unsafe.");
  if (value.schemaVersion !== ONBOARDING_DOCUMENT_SCHEMA_VERSION) {
    return failure(`unsupported onboarding schema '${String(value.schemaVersion)}'; no predecessor migration exists.`);
  }
  if (!identifier(value.profileId) || !nonnegativeInteger(value.revision) ||
      !identifierArray(value.dismissedGuideIds) || !identifierArray(value.completedGuideIds) ||
      (value.lastSelectedActionId !== null && !identifier(value.lastSelectedActionId)) ||
      !timestamp(value.updatedAt) || !hashToken(value.contentHash) || !record(value.preferences) ||
      !exactKeys(value.preferences, ["reopenPolicy", "showAuthorityDetails"]) ||
      !["launchpad", "last-exact-document"].includes(String(value.preferences.reopenPolicy)) ||
      typeof value.preferences.showAuthorityDetails !== "boolean") {
    return failure("Onboarding document identity, bounds, preferences, or hash fields are invalid.");
  }
  const text = JSON.stringify(value);
  if (new TextEncoder().encode(text).byteLength > MAX_ONBOARDING_DOCUMENT_BYTES) {
    return failure("Onboarding document exceeds its byte bound.");
  }
  const document = value as unknown as OnboardingDocument;
  const expected = seal(withoutHash(document));
  if (expected.contentHash !== document.contentHash) return failure("Onboarding document hash is forged or stale.");
  return { ok: true, value: structuredClone(document) };
}

function seal(value: Omit<OnboardingDocument, "contentHash">): OnboardingDocument {
  return {
    ...structuredClone(value),
    contentHash: hashCanonical({ version: "physics-sandbox-os.onboarding/1", document: value }),
  };
}

function withoutHash(value: OnboardingDocument): Omit<OnboardingDocument, "contentHash"> {
  const { contentHash, ...document } = structuredClone(value);
  void contentHash;
  return document;
}

function appendUnique(values: readonly string[], value: string): readonly string[] {
  return values.includes(value) ? [...values] : [...values, value].slice(-MAX_ONBOARDING_GUIDES);
}

function identifierArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= MAX_ONBOARDING_GUIDES && value.every(identifier) &&
    new Set(value).size === value.length;
}

function containsUnsafeKey(value: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (Array.isArray(value)) return value.some((entry) => containsUnsafeKey(entry, depth + 1));
  if (!record(value)) return false;
  return Object.keys(value).some((key) => ["__proto__", "prototype", "constructor"].includes(key) ||
    containsUnsafeKey(value[key], depth + 1));
}

function requireIdentifier(value: string, label: string): string {
  if (!identifier(value)) throw new Error(`Onboarding ${label} is invalid.`);
  return value;
}

function requireTimestamp(value: string): string {
  if (!timestamp(value)) throw new Error("Onboarding timestamp is invalid.");
  return value;
}

function identifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,159}$/u.test(value) &&
    !["__proto__", "prototype", "constructor"].includes(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hashToken(value: unknown): value is string {
  return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}

function failure(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}
