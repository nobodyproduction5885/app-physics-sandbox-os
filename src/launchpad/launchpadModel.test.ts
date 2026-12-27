import { describe, expect, it } from "vitest";
import { createDefaultLaunchActions } from "./launchpadActions";
import { deriveLaunchpadModel, type DeriveLaunchpadModelInput, type LaunchpadDocumentProjection } from "./launchpadModel";
import { createOnboardingDocument, updateOnboardingDocument } from "./onboardingDocument";

const NOW = "2026-08-27T18:00:00.000Z";

describe("derived Launchpad authority", () => {
  it("keeps a built-in-only profile blank and never copies document bodies", () => {
    const input = baseInput([document({ documentKey: "template:raising", builtIn: true, userOwned: false, mutability: "immutable-content-addressed" })]);
    const model = deriveLaunchpadModel(input);
    expect(model.mode).toBe("blank");
    expect(model.activeUserDocumentCount).toBe(0);
    expect(model.operator.storageMode).toBe("durable");
    expect(JSON.stringify(model)).not.toMatch(/bodies|notes|learnerAnswers|simulationState/iu);
    expect(deriveLaunchpadModel(input)).toEqual(model);
  });

  it("resolves exact recents and pins while rejecting stale hashes and preserving same-title identity", () => {
    const a = document({ documentKey: "scenario:a", title: "Transfer", contentHash: "fnv1a32:aaaaaaaa" });
    const b = document({ documentKey: "scenario:b", title: "Transfer", contentHash: "fnv1a32:bbbbbbbb" });
    const input = baseInput([a, b]);
    input.recentShortcuts = [
      { documentKey: "scenario:b", expectedContentHash: b.contentHash },
      { documentKey: "scenario:a", expectedContentHash: "fnv1a32:00000000" },
    ];
    input.pinnedShortcuts = [{ documentKey: "scenario:a", expectedContentHash: a.contentHash }];
    input.onboarding = updateOnboardingDocument(input.onboarding, { reopenPolicy: "last-exact-document" }, NOW);
    const model = deriveLaunchpadModel(input);
    expect(model.mode).toBe("returning");
    expect(model.preferredEntry).toBe("last-exact-document");
    expect(model.recents.map((entry) => entry.documentKey)).toEqual(["scenario:b"]);
    expect(model.pins.map((entry) => entry.documentKey)).toEqual(["scenario:a"]);
    expect(model.staleShortcutCount).toBe(1);
  });

  it("labels a recoverable-only profile without silently opening recovered work", () => {
    const recoverable = document({ documentKey: "scenario:recover", availability: "recoverable" });
    const input = baseInput([recoverable]);
    input.recentShortcuts = [{ documentKey: recoverable.documentKey, expectedContentHash: recoverable.contentHash }];
    const model = deriveLaunchpadModel(input);
    expect(model.mode).toBe("recovery");
    expect(model.recents).toEqual([]);
    expect(model.recoverableUserDocumentCount).toBe(1);
  });

  it("refuses cross-profile onboarding, duplicate authority, and count overflow", () => {
    const input = baseInput([]);
    input.onboarding = createOnboardingDocument("profile:b", NOW);
    expect(() => deriveLaunchpadModel(input)).toThrow(/another profile/u);
    input.onboarding = createOnboardingDocument("profile:a", NOW);
    input.documents = [document(), document()];
    expect(() => deriveLaunchpadModel(input)).toThrow(/duplicate/u);
  });
});

function baseInput(documents: LaunchpadDocumentProjection[]): DeriveLaunchpadModelInput & {
  documents: LaunchpadDocumentProjection[];
  recentShortcuts: Array<{ documentKey: string; expectedContentHash: string }>;
  pinnedShortcuts: Array<{ documentKey: string; expectedContentHash: string }>;
  onboarding: ReturnType<typeof createOnboardingDocument>;
} {
  return {
    guard: { profileId: "profile:a", storageId: "storage:a", repositoryId: "repository:a", workspaceId: "workspace:a", sessionGeneration: 1 },
    documents,
    recentShortcuts: [],
    pinnedShortcuts: [],
    onboarding: createOnboardingDocument("profile:a", NOW),
    actions: createDefaultLaunchActions({ template: null, book: null, recent: null, pinned: null, recoverable: null, importAvailable: true, restore: { profileId: "profile:a", capabilityHash: "fnv1a32:11111111", canCommit: true, unavailableReason: null } }),
    operator: { installState: "install-available", activeGraph: "3.0.0-development", waitingGraph: null, offlineState: "volatile", storageMode: "durable", recoveryRequired: false },
  };
}

function document(patch: Partial<LaunchpadDocumentProjection> = {}): LaunchpadDocumentProjection {
  return {
    documentKey: "scenario:a",
    title: "Scenario A",
    kind: "scenario",
    revision: 1,
    generation: 1,
    contentHash: "fnv1a32:aaaaaaaa",
    availability: "active",
    mutability: "mutable",
    builtIn: false,
    userOwned: true,
    sourceLabel: "Scenario repository",
    ...patch,
  };
}
