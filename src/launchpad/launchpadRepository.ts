import {
  MAX_ONBOARDING_DOCUMENT_BYTES,
  createOnboardingDocument,
  validateOnboardingDocument,
  type OnboardingDocument,
} from "./onboardingDocument";

export interface LaunchpadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface LaunchpadOnboardingLoadResult {
  readonly document: OnboardingDocument;
  readonly source: "new" | "persisted" | "isolated-corrupt";
  readonly status: string;
}

export function launchpadOnboardingStorageKey(profileId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,159}$/u.test(profileId)) {
    throw new Error("Launchpad profile id is invalid.");
  }
  return `physics-sandbox-os.launchpad-onboarding.v1:${profileId}`;
}

export function loadLaunchpadOnboarding(
  storage: LaunchpadStorage | null,
  profileId: string,
  now: string,
): LaunchpadOnboardingLoadResult {
  const fresh = createOnboardingDocument(profileId, now);
  if (!storage) return { document: fresh, source: "new", status: "Onboarding is volatile because profile storage is unavailable." };
  try {
    const text = storage.getItem(launchpadOnboardingStorageKey(profileId));
    if (text === null) return { document: fresh, source: "new", status: "No onboarding preference exists for this profile." };
    if (new TextEncoder().encode(text).byteLength > MAX_ONBOARDING_DOCUMENT_BYTES) {
      return { document: fresh, source: "isolated-corrupt", status: "Oversized onboarding state was isolated; user documents were not read or changed." };
    }
    const parsed = validateOnboardingDocument(JSON.parse(text) as unknown);
    if (!parsed.ok || parsed.value.profileId !== profileId) {
      return { document: fresh, source: "isolated-corrupt", status: "Invalid or cross-profile onboarding state was isolated; user documents were not read or changed." };
    }
    return { document: parsed.value, source: "persisted", status: "Profile-scoped onboarding preferences restored." };
  } catch {
    return { document: fresh, source: "isolated-corrupt", status: "Unreadable onboarding state was isolated; user documents were not read or changed." };
  }
}

export function saveLaunchpadOnboarding(storage: LaunchpadStorage | null, document: OnboardingDocument): boolean {
  if (!storage) return false;
  const validated = validateOnboardingDocument(document);
  if (!validated.ok) throw new Error(validated.error);
  try {
    storage.setItem(launchpadOnboardingStorageKey(validated.value.profileId), JSON.stringify(validated.value));
    return true;
  } catch {
    return false;
  }
}
