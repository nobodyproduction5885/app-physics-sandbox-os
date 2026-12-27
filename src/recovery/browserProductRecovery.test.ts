import { beforeEach, describe, expect, it, vi } from "vitest";
import { createOnboardingDocument, saveLaunchpadOnboarding } from "../launchpad";
import { createMissionArtifactRepository } from "../missions/persistence";
import { createScenarioFoundryController } from "../orchestration/scenario/scenarioFoundryController";
import { MemoryScenarioFoundryPersistence } from "../orchestration/scenario/scenarioFoundryStorage";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { missionControlOsStorageKey, resetMissionControlOsStore, useMissionControlOsStore } from "../state/missionControlOsStore";
import {
  BROWSER_PRODUCT_REPOSITORY_IDS,
  collectBrowserProductInventory,
  commitBrowserProductRestore,
  createBrowserProductBackup,
  createBrowserResetExecutor,
  prepareBrowserProductRestore,
  type BrowserProductRecoveryDependencies,
} from "./browserProductRecovery";
import { createResetPlan, executeResetPlan } from "./resetPlans";

const PROFILE = "default";
const NOW = "2026-08-27T20:00:00.000Z";

describe("browser product recovery integration", () => {
  beforeEach(() => {
    resetMissionControlOsStore();
    useLaboratoryUiStore.setState({ activeWorkspace: "launchpad", launchpadIntent: null, presentationMode: false });
  });

  it("backs up every registered profile authority and restores a prior absent Scenario atomically", async () => {
    const fixture = dependencies();
    const result = await createBrowserProductBackup({ id: "backup:default:blank", profileId: PROFILE, createdAt: NOW, dependencies: fixture.values });
    expect(result.backup.repositories.map((entry) => entry.repositoryId)).toEqual([
      BROWSER_PRODUCT_REPOSITORY_IDS.onboarding,
      BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts,
      BROWSER_PRODUCT_REPOSITORY_IDS.missionControl,
      BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry,
    ]);
    expect(result.backup.repositories.find((entry) => entry.repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.missionControl)?.serializedDocument)
      .toContain('"learnerProgress"');
    expect(result.backup.repositories.find((entry) => entry.repositoryId === BROWSER_PRODUCT_REPOSITORY_IDS.missionControl)?.serializedDocument)
      .toContain('"recoverablePackDocuments"');
    expect(result.inventory.every((entry) => Number.isSafeInteger(entry.generation) && (entry.contentHash === null || /^fnv1a32:[0-9a-f]{8}$/u.test(entry.contentHash)))).toBe(true);

    const controller = createScenarioFoundryController({ profileId: PROFILE, persistence: fixture.scenario });
    await controller.initialize();
    await controller.createScenario({ id: "scenario:after-backup", title: "After backup", summary: "Must be removed by exact restore.", preset: "raising-transfer" });
    expect(await fixture.scenario.load(PROFILE)).not.toBeNull();

    const prepared = await prepareBrowserProductRestore({
      sourceText: result.text,
      targetProfileId: PROFILE,
      resolutions: replaceAllResolutions(),
      dependencies: fixture.values,
    });
    await expect(commitBrowserProductRestore(prepared)).resolves.toMatchObject({ ok: true });
    expect(await fixture.scenario.load(PROFILE)).toBeNull();
    expect(useMissionControlOsStore.getState().activeProfileId).toBe(PROFILE);
  });

  it.each([false, true])("collects inventory read-only with previously persisted shell %s", async (persistedShell) => {
    const fixture = dependencies();
    if (persistedShell) expect(useMissionControlOsStore.getState().persistShell(fixture.storage, PROFILE)).toBe(true);
    const store = useMissionControlOsStore.getState();
    expect(store.openLibraryDocument("labscript:mission-control-script-editor")).toBe(true);
    store.updateScriptSource("labscript 1;\n# dirty inventory inspection must not save this\n");
    const beforeStorage = fixture.storage.getItem(missionControlOsStorageKey(PROFILE));
    const beforeDirty = useMissionControlOsStore.getState().workspaceLayout.tabs.filter((tab) => tab.dirtyState === "dirty").map((tab) => tab.id);
    expect(beforeDirty.length).toBeGreaterThan(0);
    const write = vi.spyOn(fixture.storage, "setItem");

    const inventory = await collectBrowserProductInventory(PROFILE, fixture.values);

    expect(write).not.toHaveBeenCalled();
    expect(fixture.storage.getItem(missionControlOsStorageKey(PROFILE))).toBe(beforeStorage);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.filter((tab) => tab.dirtyState === "dirty").map((tab) => tab.id)).toEqual(beforeDirty);
    expect(inventory.map((entry) => entry.repositoryId)).toEqual([
      BROWSER_PRODUCT_REPOSITORY_IDS.onboarding,
      BROWSER_PRODUCT_REPOSITORY_IDS.missionArtifacts,
      BROWSER_PRODUCT_REPOSITORY_IDS.missionControl,
      BROWSER_PRODUCT_REPOSITORY_IDS.scenarioFoundry,
    ]);
    expect(inventory.every((entry) => Number.isSafeInteger(entry.generation) && entry.generation >= 0)).toBe(true);
  });

  it.each([false, true])("uses the same live reset authority after backup with persisted onboarding %s", async (persistedOnboarding) => {
    const fixture = dependencies();
    if (persistedOnboarding) {
      expect(saveLaunchpadOnboarding(fixture.storage, createOnboardingDocument(PROFILE, NOW))).toBe(true);
    }
    const result = await createBrowserProductBackup({ id: "backup:default:inventory", profileId: PROFILE, createdAt: NOW, dependencies: fixture.values });
    const executor = createBrowserResetExecutor(PROFILE, fixture.values);

    expect(result.inventory).toEqual(await executor.inventory(PROFILE));
    await expect(executeResetPlan(createResetPlan(PROFILE, "application-cache", result.inventory), null, executor)).resolves.toBeUndefined();
    expect(fixture.deletedCaches).toEqual([
      "physics-sandbox-os-assets-graph-a",
      "physics-sandbox-os-pwa-activation-state-v1",
    ]);
  });

  it("rejects cross-profile and stale-generation restores without publishing stale state", async () => {
    const fixture = dependencies();
    const backup = await createBrowserProductBackup({ id: "backup:default:stale", profileId: PROFILE, createdAt: NOW, dependencies: fixture.values });
    await expect(prepareBrowserProductRestore({
      sourceText: backup.text,
      targetProfileId: "profile:other",
      resolutions: replaceAllResolutions(),
      dependencies: fixture.values,
    })).rejects.toThrow(/cross-profile/iu);

    const prepared = await prepareBrowserProductRestore({
      sourceText: backup.text,
      targetProfileId: PROFILE,
      resolutions: replaceAllResolutions(),
      dependencies: fixture.values,
    });
    useMissionControlOsStore.getState().updateScriptSource("labscript 1;\n# changed after staging\n");
    expect(useMissionControlOsStore.getState().persistShell(fixture.storage, PROFILE)).toBe(true);
    const result = await commitBrowserProductRestore(prepared);
    expect(result).toMatchObject({ ok: false, error: expect.stringMatching(/changed after staging/u) });
    expect(fixture.storage.getItem(missionControlOsStorageKey(PROFILE))).toContain("changed after staging");
  });

  it("keeps cache reset non-destructive and requires the exact destructive profile inventory", async () => {
    const fixture = dependencies();
    expect(useMissionControlOsStore.getState().persistShell(fixture.storage, PROFILE)).toBe(true);
    const persistedBeforeReset = fixture.storage.getItem(missionControlOsStorageKey(PROFILE));
    const executor = createBrowserResetExecutor(PROFILE, fixture.values);
    const inventory = await executor.inventory(PROFILE);
    const cachePlan = createResetPlan(PROFILE, "application-cache", inventory);
    await executeResetPlan(cachePlan, null, executor);
    expect(fixture.deletedCaches).toEqual([
      "physics-sandbox-os-assets-graph-a",
      "physics-sandbox-os-pwa-activation-state-v1",
    ]);
    expect(fixture.storage.getItem(missionControlOsStorageKey(PROFILE))).toBe(persistedBeforeReset);

    const destructive = createResetPlan(PROFILE, "user-data", await executor.inventory(PROFILE));
    await expect(executeResetPlan(destructive, "DELETE", executor)).rejects.toThrow(/exact confirmation/u);
    await executeResetPlan(destructive, destructive.confirmationPhrase, executor);
    expect(fixture.storage.getItem(missionControlOsStorageKey(PROFILE))).toBeNull();
    expect(await fixture.scenario.load(PROFILE)).toBeNull();
    expect(await fixture.artifacts.list()).toEqual([]);
    expect(useLaboratoryUiStore.getState().activeWorkspace).toBe("launchpad");
  });
});

function replaceAllResolutions(): Record<string, "replace"> {
  return Object.fromEntries(Object.values(BROWSER_PRODUCT_REPOSITORY_IDS).map((id) => [id, "replace"]));
}

function dependencies() {
  const storage = new MapStorage();
  const scenario = new MemoryScenarioFoundryPersistence();
  const artifacts = createMissionArtifactRepository({ preferIndexedDb: false, profileId: PROFILE });
  const deletedCaches: string[] = [];
  const cacheNames = ["physics-sandbox-os-assets-graph-a", "physics-sandbox-os-pwa-activation-state-v1", "unrelated-user-cache"];
  const values: BrowserProductRecoveryDependencies = {
    storage,
    scenarioPersistence: scenario,
    missionArtifactRepository: artifacts,
    cacheStorage: {
      keys: async () => [...cacheNames],
      delete: async (name) => { deletedCaches.push(name); return true; },
    },
  };
  return { storage, scenario, artifacts, deletedCaches, values };
}

class MapStorage {
  private readonly values = new Map<string, string>();
  public getItem(key: string): string | null { return this.values.get(key) ?? null; }
  public setItem(key: string, value: string): void { this.values.set(key, value); }
  public removeItem(key: string): void { this.values.delete(key); }
}
