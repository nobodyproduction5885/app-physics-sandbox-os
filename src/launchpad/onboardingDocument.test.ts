import { describe, expect, it } from "vitest";
import {
  MAX_ONBOARDING_DOCUMENT_BYTES,
  createOnboardingDocument,
  resetOnboardingDocument,
  updateOnboardingDocument,
  validateOnboardingDocument,
} from "./onboardingDocument";
import {
  launchpadOnboardingStorageKey,
  loadLaunchpadOnboarding,
  saveLaunchpadOnboarding,
  type LaunchpadStorage,
} from "./launchpadRepository";

const NOW = "2026-08-27T18:00:00.000Z";

describe("profile-scoped Launchpad onboarding", () => {
  it("stores only bounded preferences and progress with deterministic content identity", () => {
    const initial = createOnboardingDocument("profile:a", NOW);
    const updated = updateOnboardingDocument(initial, {
      dismissGuideId: "guide:intro",
      completeGuideId: "guide:authority",
      lastSelectedActionId: "launchpad.new-scenario",
      reopenPolicy: "last-exact-document",
      showAuthorityDetails: true,
    }, "2026-08-27T18:01:00.000Z");

    expect(validateOnboardingDocument(updated)).toEqual({ ok: true, value: updated });
    expect(JSON.stringify(updated)).not.toMatch(/simulation|documentBody|evidence|learnerAnswer|telemetry|externalService/iu);
    expect(updateOnboardingDocument(initial, {
      dismissGuideId: "guide:intro",
      completeGuideId: "guide:authority",
      lastSelectedActionId: "launchpad.new-scenario",
      reopenPolicy: "last-exact-document",
      showAuthorityDetails: true,
    }, "2026-08-27T18:01:00.000Z")).toEqual(updated);

    const reset = resetOnboardingDocument(updated, "2026-08-27T18:02:00.000Z");
    expect(reset.revision).toBe(2);
    expect(reset.dismissedGuideIds).toEqual([]);
    expect(reset.preferences.reopenPolicy).toBe("launchpad");
  });

  it("rejects unsupported schemas, extra or unsafe keys, forged hashes, and oversized state", () => {
    const document = createOnboardingDocument("profile:a", NOW);
    expect(validateOnboardingDocument({ ...document, schemaVersion: 41 })).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported/u) });
    expect(validateOnboardingDocument({ ...document, simulation: { bodies: [] } })).toMatchObject({ ok: false });
    expect(validateOnboardingDocument(JSON.parse(`{"${"__proto__"}":{},"schemaVersion":1}`))).toMatchObject({ ok: false });
    expect(validateOnboardingDocument({ ...document, contentHash: "fnv1a32:00000000" })).toMatchObject({ ok: false });
    expect(validateOnboardingDocument({
      ...document,
      dismissedGuideIds: Array.from({ length: 17 }, (_, index) => `guide:${index}`),
    })).toMatchObject({ ok: false });
    expect(MAX_ONBOARDING_DOCUMENT_BYTES).toBeLessThan(20_000);
  });

  it("partitions storage by profile and isolates malformed or cross-profile state", () => {
    const storage = memoryStorage();
    const a = updateOnboardingDocument(createOnboardingDocument("profile:a", NOW), { dismissGuideId: "guide:intro" }, NOW);
    expect(saveLaunchpadOnboarding(storage, a)).toBe(true);
    expect(loadLaunchpadOnboarding(storage, "profile:a", NOW)).toMatchObject({ source: "persisted", document: a });
    expect(loadLaunchpadOnboarding(storage, "profile:b", NOW)).toMatchObject({ source: "new", document: { profileId: "profile:b" } });

    storage.setItem(launchpadOnboardingStorageKey("profile:b"), JSON.stringify(a));
    expect(loadLaunchpadOnboarding(storage, "profile:b", NOW)).toMatchObject({ source: "isolated-corrupt", document: { profileId: "profile:b" } });
    storage.setItem(launchpadOnboardingStorageKey("profile:a"), "not-json");
    expect(loadLaunchpadOnboarding(storage, "profile:a", NOW)).toMatchObject({ source: "isolated-corrupt" });
    expect(loadLaunchpadOnboarding(null, "profile:a", NOW).status).toMatch(/volatile/u);
  });

  it("treats quota and security failures as volatile instead of blocking valid product actions", () => {
    const document = createOnboardingDocument("profile:a", NOW);
    const throwingStorage: LaunchpadStorage = {
      getItem: () => null,
      setItem: () => { throw new DOMException("blocked", "SecurityError"); },
    };
    expect(saveLaunchpadOnboarding(throwingStorage, document)).toBe(false);
  });
});

function memoryStorage(): LaunchpadStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: (key) => { values.delete(key); },
  };
}
