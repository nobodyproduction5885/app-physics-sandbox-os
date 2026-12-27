import { describe, expect, it } from "vitest";
import {
  cacheNameForVersion,
  classifyPwaCacheRequest,
  createPwaCachePolicy,
  isForbiddenMutableUserPath,
  stalePwaCacheNames,
  validatePwaCachePolicy
} from "./cachePolicy";
import { createMissionControlManifest, isSafeAppPath, validateWebAppManifest } from "./manifest";
import { assessOfflineCapability, validateOfflineCapabilityObservation, type OfflineCapabilityObservation } from "./offlineStatus";
import {
  activatePwaUpdate,
  beginPwaCandidateInstall,
  beginPwaUpdateCheck,
  completePwaCandidateInstall,
  createPwaUpdateState,
  planInterruptedPwaInstallRecovery,
  planPwaActivation,
  recordInterruptedPwaInstall,
  validatePwaUpdateState
} from "./updateState";

const now = "2026-08-16T18:00:00.000Z";
const later = "2026-08-16T18:01:00.000Z";

function policy() {
  return createPwaCachePolicy("3.0.0-a1b2c3", [
    { path: "/", kind: "shell", revision: "index-a1" },
    { path: "/assets/app-a1.js", kind: "script", revision: "app-a1" },
    { path: "/assets/app-a1.css", kind: "style", revision: "style-a1" },
    { path: "/assets/icons/icon-192.png", kind: "icon", revision: "icon-a1" },
    { path: "/manifest.webmanifest", kind: "manifest", revision: "manifest-a1" },
    { path: "/assets/catalog/canonical-bodies.v1.json", kind: "immutable-catalog", revision: "catalog-a1" }
  ]);
}

function observation(overrides: Partial<OfflineCapabilityObservation> = {}): OfflineCapabilityObservation {
  const cache = policy();
  return {
    schemaVersion: 3,
    serviceWorkerControlled: true,
    activeCacheName: cache.cacheName,
    cachedAssetPaths: cache.assets.map((asset) => asset.path),
    requiredRuntimeAssetPaths: ["/assets/app-a1.js"],
    runtimeAssetsComplete: true,
    indexedDbStorageAvailable: true,
    indexedDbStorageProbe: "passed",
    localProfileStorageAvailable: true,
    localProfileStorageProbe: "passed",
    volatileSessionAvailable: true,
    observedAt: now,
    ...overrides
  };
}

describe("PWA manifest and explicit asset-cache policy", () => {
  it("defines a strict bounded install manifest with safe same-origin paths", () => {
    const manifest = createMissionControlManifest();
    expect(validateWebAppManifest(manifest)).toMatchObject({ ok: true });
    expect(validateWebAppManifest({ ...manifest, unknown: true })).toMatchObject({ ok: false });
    expect(isSafeAppPath("/assets/icon.png")).toBe(true);
    expect(isSafeAppPath("https://example.com/icon.png")).toBe(false);
    expect(isSafeAppPath("/assets/%2e%2e/private.json")).toBe(false);
    expect(isSafeAppPath("/u%73er/session.html")).toBe(false);
    expect(isSafeAppPath("/asset.js?user=1")).toBe(false);
  });

  it("accepts only strict versioned immutable asset allowlist entries", () => {
    const cache = policy();
    expect(cache.cacheName).toBe(cacheNameForVersion("3.0.0-a1b2c3"));
    expect(validatePwaCachePolicy(cache)).toMatchObject({ ok: true });
    expect(validatePwaCachePolicy({ ...cache, cacheName: "unversioned" })).toMatchObject({ ok: false });
    expect(() => createPwaCachePolicy("3.0.0", [{ path: "/exports/result.csv", kind: "style", revision: "x" }])).toThrow();
    expect(() => createPwaCachePolicy("3.0.0", [{ path: "/assets/data.json", kind: "immutable-catalog", revision: "x" }])).toThrow();
    expect(() => createPwaCachePolicy("3.0.0", [{ path: "/u%73er/session.html", kind: "shell", revision: "x" }])).toThrow();
  });

  it.each([
    "/api/documents/mission.json",
    "/exports/study.csv",
    "/recovery/studio.json",
    "/documents/mission.pslab",
    "/indexeddb/mission",
    "/script-history/run.jsonl",
    "/library-backups/all.zip"
  ])("never asset-caches mutable user path %s", (path) => {
    expect(isForbiddenMutableUserPath(path)).toBe(true);
    expect(classifyPwaCacheRequest({
      requestUrl: `https://app.test${path}`,
      requestMethod: "GET",
      applicationOrigin: "https://app.test",
      policy: policy()
    })).toMatchObject({ action: "network-no-store" });
  });

  it("caches exact same-origin GET allowlist matches and bypasses all other requests", () => {
    const cache = policy();
    expect(classifyPwaCacheRequest({
      requestUrl: "https://app.test/assets/app-a1.js",
      requestMethod: "GET",
      applicationOrigin: "https://app.test",
      policy: cache
    })).toMatchObject({ action: "cache-versioned-asset", asset: { kind: "script" } });
    expect(classifyPwaCacheRequest({
      requestUrl: "https://cdn.test/assets/app-a1.js",
      requestMethod: "GET",
      applicationOrigin: "https://app.test",
      policy: cache
    })).toMatchObject({ action: "network-no-store" });
    expect(classifyPwaCacheRequest({
      requestUrl: "https://app.test/assets/app-a1.js?draft=1",
      requestMethod: "GET",
      applicationOrigin: "https://app.test",
      policy: cache
    })).toMatchObject({ action: "network-no-store" });
    expect(classifyPwaCacheRequest({
      requestUrl: "https://app.test/assets/app-a1.js",
      requestMethod: "POST",
      applicationOrigin: "https://app.test",
      policy: cache
    })).toMatchObject({ action: "network-no-store" });
  });

  it("selects only prior application caches for deterministic post-activation cleanup", () => {
    const current = policy();
    expect(stalePwaCacheNames(current, [
      "unrelated-cache", current.cacheName, "physics-sandbox-os-assets-2.9.0", "physics-sandbox-os-assets-2.9.0"
    ])).toEqual(["physics-sandbox-os-assets-2.9.0"]);
  });
});

describe("user-controlled PWA updates and actual offline capability", () => {
  it("installs a compatible update but blocks activation and reload while workspaces are dirty", () => {
    let state = createPwaUpdateState({
      id: "update-state", currentAssetVersion: "3.0.0", currentCacheName: cacheNameForVersion("3.0.0"),
      activeDocumentSchemaVersion: 3, now
    });
    state = beginPwaUpdateCheck(state, later);
    state = beginPwaCandidateInstall(state, {
      assetVersion: "3.0.1", cacheName: cacheNameForVersion("3.0.1"), minimumDocumentSchemaVersion: 2, maximumDocumentSchemaVersion: 4
    }, later);
    state = completePwaCandidateInstall(state, later);
    const blocked = planPwaActivation(state, ["workspace-dirty"], later);
    expect(blocked).toMatchObject({ status: "blocked-dirty", state: { phase: "activation-requested", activationRequestedByUser: true } });
    if (blocked.status !== "blocked-dirty") throw new Error("Expected dirty update blocker.");
    expect(blocked.state.currentCacheName).toBe(cacheNameForVersion("3.0.0"));
    const ready = planPwaActivation(blocked.state, [], later);
    expect(ready).toMatchObject({ status: "ready", state: { phase: "reload-ready" } });
    if (ready.status !== "ready") throw new Error("Expected ready activation plan.");
    const activated = activatePwaUpdate(ready.state, later);
    expect(activated).toMatchObject({ phase: "idle", currentAssetVersion: "3.0.1", candidate: null });
  });

  it("refuses incompatible document-schema activation with a disclosed reason", () => {
    let state = beginPwaUpdateCheck(createPwaUpdateState({
      id: "update-incompatible", currentAssetVersion: "3.0.0", currentCacheName: cacheNameForVersion("3.0.0"),
      activeDocumentSchemaVersion: 5, now
    }), later);
    state = completePwaCandidateInstall(beginPwaCandidateInstall(state, {
      assetVersion: "3.1.0", cacheName: cacheNameForVersion("3.1.0"), minimumDocumentSchemaVersion: 2, maximumDocumentSchemaVersion: 4
    }, later), later);
    expect(planPwaActivation(state, [], later)).toMatchObject({ status: "unavailable", state: { currentAssetVersion: "3.0.0" } });
  });

  it("keeps the current cache active after an interrupted install and validates exact state", () => {
    let state = beginPwaUpdateCheck(createPwaUpdateState({
      id: "update-interrupted", currentAssetVersion: "3.0.0", currentCacheName: cacheNameForVersion("3.0.0"),
      activeDocumentSchemaVersion: 3, now
    }), later);
    state = beginPwaCandidateInstall(state, {
      assetVersion: "3.0.1", cacheName: cacheNameForVersion("3.0.1"), minimumDocumentSchemaVersion: 2, maximumDocumentSchemaVersion: 4
    }, later);
    const interrupted = recordInterruptedPwaInstall(state, "Cache population interrupted", later);
    expect(interrupted).toMatchObject({
      phase: "failed", interruptedInstall: true, currentCacheName: "physics-sandbox-os-assets-3.0.0"
    });
    expect(validatePwaUpdateState(interrupted)).toMatchObject({ ok: true });
    expect(planInterruptedPwaInstallRecovery(interrupted)).toEqual({
      keepCacheName: "physics-sandbox-os-assets-3.0.0",
      discardCandidateCacheName: "physics-sandbox-os-assets-3.0.1",
      resumeWithGeneration: interrupted.generation + 1
    });
    expect(validatePwaUpdateState({ ...interrupted, unknown: true })).toMatchObject({ ok: false });
  });

  it("derives offline readiness from Worker control, current cache, complete assets, and durable storage", () => {
    const cache = policy();
    expect(validateOfflineCapabilityObservation(observation())).toMatchObject({ ok: true });
    expect(assessOfflineCapability(cache, observation())).toEqual({
      state: "ready", shellAvailable: true, durableDocumentsAvailable: true, missingAssetPaths: [], reasons: []
    });
    expect(assessOfflineCapability(cache, observation({
      indexedDbStorageAvailable: false,
      indexedDbStorageProbe: "failed",
      volatileSessionAvailable: true
    }))).toMatchObject({ state: "degraded", shellAvailable: true, durableDocumentsAvailable: false });
    expect(assessOfflineCapability(cache, observation({
      serviceWorkerControlled: false,
      cachedAssetPaths: [],
      runtimeAssetsComplete: false,
      activeCacheName: null
    }))).toMatchObject({ state: "unavailable", shellAvailable: false });
  });

  it("refuses offline readiness when a hashed runtime asset or durability transaction is missing", () => {
    const cache = policy();
    expect(assessOfflineCapability(cache, observation({
      requiredRuntimeAssetPaths: ["/assets/index-hash.js", "/assets/index-hash.css"],
      cachedAssetPaths: [...cache.assets.map((asset) => asset.path), "/assets/index-hash.css"],
      runtimeAssetsComplete: false,
    }))).toMatchObject({ state: "unavailable", shellAvailable: false, missingAssetPaths: ["/assets/index-hash.js"] });
    expect(validateOfflineCapabilityObservation(observation({
      indexedDbStorageAvailable: true,
      indexedDbStorageProbe: "failed",
    }))).toMatchObject({ ok: false });
    expect(validateOfflineCapabilityObservation(observation({
      requiredRuntimeAssetPaths: [],
      runtimeAssetsComplete: true,
    }))).toMatchObject({ ok: false });
    expect(validateOfflineCapabilityObservation(observation({
      requiredRuntimeAssetPaths: ["/assets/index-hash.css"],
      cachedAssetPaths: [...cache.assets.map((asset) => asset.path), "/assets/index-hash.css"],
      runtimeAssetsComplete: true,
    }))).toMatchObject({ ok: false });
  });

  it("reports durable documents unavailable when local profile writes fail despite ready IndexedDB", () => {
    const cache = policy();
    const status = assessOfflineCapability(cache, observation({
      indexedDbStorageAvailable: true,
      indexedDbStorageProbe: "passed",
      localProfileStorageAvailable: false,
      localProfileStorageProbe: "failed",
    }));

    expect(status).toMatchObject({
      state: "degraded",
      shellAvailable: true,
      durableDocumentsAvailable: false,
    });
    expect(status.reasons.join(" ")).toMatch(/local profile persistence probe failed.*shell, library, Lab Pack, and whole-restore/iu);
    expect(validateOfflineCapabilityObservation(observation({
      localProfileStorageAvailable: true,
      localProfileStorageProbe: "failed",
    }))).toMatchObject({ ok: false });
  });

  it("does not treat network status alone as offline readiness and exposes missing assets", () => {
    const cache = policy();
    const observed = observation({ cachedAssetPaths: cache.assets.slice(1).map((asset) => asset.path) });
    const status = assessOfflineCapability(cache, observed);
    expect(status.state).toBe("unavailable");
    expect(status.missingAssetPaths).toEqual(["/"]);
    expect(status.reasons.join(" ")).toMatch(/missing/u);
  });
});
