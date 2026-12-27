import { describe, expect, it } from "vitest";
import {
  LaunchActionRegistry,
  createDefaultLaunchActions,
  type LaunchActionExecutionResult,
  type LaunchpadAuthorityGuard,
} from "./launchpadActions";
import { createGuidedStartCatalog, resolveGuidedStart } from "./guidedStartCatalog";

const GUARD: LaunchpadAuthorityGuard = {
  profileId: "profile:a",
  storageId: "scenario-storage:profile:a",
  repositoryId: "scenario-repository:profile:a",
  workspaceId: "scenario-workspace:profile:a",
  sessionGeneration: 7,
};

describe("allowlisted Launchpad actions and guided starts", () => {
  it("binds immutable templates and books by exact ID, version, and hash", () => {
    const catalog = createGuidedStartCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(7);
    expect(catalog.every((entry) => entry.immutable)).toBe(true);
    expect(new Set(catalog.map((entry) => entry.id)).size).toBe(catalog.length);
    const first = catalog[0];
    expect(resolveGuidedStart(catalog, first.id, first.sourceHash)).toEqual(first);
    expect(resolveGuidedStart(catalog, first.id, "fnv1a32:00000000")).toBeNull();
    expect(JSON.stringify(catalog)).not.toMatch(/callback|function|javascript|https?:\/\//iu);
  });

  it("exposes every required blank and returning action with deterministic descriptors", () => {
    const actions = defaults();
    expect(actions.map((action) => action.id)).toEqual([
      "launchpad.new-scenario", "launchpad.clone-qualified-template", "launchpad.begin-guided-book",
      "launchpad.import-lab-pack", "launchpad.restore-backup", "launchpad.open-recent",
      "launchpad.open-pinned", "launchpad.recover-document", "launchpad.inspect-install-update",
    ]);
    expect(defaults()).toEqual(actions);
    expect(actions.every((action) => action.available === (action.unavailableReason === null))).toBe(true);
  });

  it("rejects forged descriptors and stale authority before and after asynchronous product commands", async () => {
    let current = { ...GUARD };
    let complete: (value: LaunchActionExecutionResult) => void = () => {
      throw new Error("No pending launch command exists.");
    };
    const actions = defaults();
    const registry = new LaunchActionRegistry(actions, {
      "launchpad.new-scenario": () => new Promise((resolve) => { complete = resolve; }),
    }, () => current);
    const action = actions[0];

    await expect(registry.execute({ id: action.id, actionHash: "fnv1a32:00000000" }, GUARD)).rejects.toThrow(/forged|stale/u);
    await expect(registry.execute(action, { ...GUARD, sessionGeneration: 6 })).rejects.toThrow(/authority/u);

    const pending = registry.execute(action, GUARD);
    current = { ...GUARD, profileId: "profile:b" };
    complete({ status: "completed", announcement: "Created through Scenario Foundry." });
    await expect(pending).rejects.toThrow(/authority changed/u);
  });
});

function defaults() {
  const catalog = createGuidedStartCatalog();
  const template = catalog.find((entry) => entry.sourceKind === "scenario-template")!;
  const book = catalog.find((entry) => entry.sourceKind === "lab-book")!;
  return createDefaultLaunchActions({
    template: { id: template.sourceId, hash: template.sourceHash },
    book: { id: book.sourceId, hash: book.sourceHash },
    recent: { id: "scenario:recent", hash: "fnv1a32:11111111" },
    pinned: { id: "scenario:pinned", hash: "fnv1a32:22222222" },
    recoverable: { id: "scenario:recover", hash: "fnv1a32:33333333" },
    importAvailable: true,
    restore: { profileId: "profile:a", capabilityHash: "fnv1a32:11111111", canCommit: true, unavailableReason: null },
  });
}
