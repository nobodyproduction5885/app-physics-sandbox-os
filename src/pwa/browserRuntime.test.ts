import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import {
  MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER,
  MISSION_CONTROL_BUILD_DESCRIPTOR_PATH,
} from "./assetGraphVersion";
import {
  MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE,
  MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME,
  MISSION_CONTROL_ACTIVATION_STATE_KEY,
  MISSION_CONTROL_ASSET_VERSION,
  MISSION_CONTROL_INSTALL_STATE_KEY,
  MISSION_CONTROL_PRECACHE_MANIFEST_PATH,
  MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
  MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE,
  extractRuntimeAssetPathsFromShellHtml,
  getPwaBrowserRuntimeState,
  missionControlControllerAssetVersion,
  missionControlObservableCachedAssetPaths,
  missionControlServiceWorkerPath,
  parseMissionControlActivationStateText,
  parseMissionControlBuildDescriptorText,
  parseMissionControlPrecacheManifestText,
  precacheManifestPath,
  probeMissionControlDurableStorage,
  probeMissionControlIndexedDbStorage,
  probeMissionControlProfileStorage,
  registerMissionControlServiceWorker,
  resolveMissionControlActiveControllerCacheName,
  resolveMissionControlBuildAssetVersion,
  requestPwaUpdateActivation,
} from "./browserRuntime";

describe("Mission Control browser PWA runtime", () => {
  it("keeps activated version caches immutable and resolves assets across the current and prior graphs", async () => {
    const source = await readFile("public/mission-control-sw.js", "utf8");
    const fetchHandler = source.slice(
      source.indexOf('self.addEventListener("fetch"'),
      source.indexOf("async function retainBoundedVersionCaches")
    );
    expect(fetchHandler).toContain('matchVersioned("/")');
    expect(fetchHandler).toContain("retainedVersionCacheNames()");
    expect(fetchHandler).toContain("caches.open(cacheName)");
    expect(fetchHandler).toContain("cache.match(request, { ignoreVary: true })");
    expect(fetchHandler).not.toContain("cache.put");
    expect(fetchHandler).not.toContain("fetch(request)");
  });

  it("retains a bounded prior asset graph when an explicitly accepted update activates", async () => {
    const source = await readFile("public/mission-control-sw.js", "utf8");
    const activationHandler = source.slice(
      source.indexOf('self.addEventListener("activate"'),
      source.indexOf('self.addEventListener("message"')
    );
    const retentionHandler = source.slice(
      source.indexOf("async function retainedVersionCacheNames"),
      source.indexOf("function canonicalSafePath")
    );
    expect(source).toContain("const MAX_RETAINED_VERSION_CACHES = 2");
    expect(source).toContain("const MAX_PENDING_VERSION_CACHES = 3");
    expect(source).toContain("ACTIVATION_STATE_CACHE_NAME");
    expect(activationHandler).toContain("activateVersionedShell()");
    expect(activationHandler).not.toContain("caches.delete");
    expect(retentionHandler).toContain("readActivationState()");
    expect(retentionHandler).toContain("activationState.activeCacheName");
    expect(retentionHandler).toContain("activationState.previousActiveCacheName");
    expect(retentionHandler).toContain("MAX_RETAINED_VERSION_CACHES");
    expect(retentionHandler).toContain("!retained.has(name)");
    expect(retentionHandler).toContain("remainingVersionCacheNames.length > maximum");
    expect(retentionHandler).toContain("resolveFirstLedgerPriorCacheName(installState)");
    expect(retentionHandler).toContain("completeVersionCache(cacheName)");
    expect(retentionHandler).toContain("describeWorkerCacheName(activeWorker)");
    expect(retentionHandler).not.toContain("active?.scriptURL");
    expect(retentionHandler).toContain("captured !== state.activeCacheName");
    expect(retentionHandler).toContain('phase: "pending"');
    expect(retentionHandler).toContain("captured === state.pendingCacheName");
    expect(retentionHandler).toContain("resolvePendingPreviousActiveCacheName(activationState)");
    expect(retentionHandler).toContain("priorHistory.previousActiveCacheName");
    expect(retentionHandler).toContain("MAX_PENDING_VERSION_CACHES");
    expect(source).toContain("await caches.delete(CACHE_NAME)");
  });

  it("embeds the complete graph version in the Worker instead of trusting its registration query", async () => {
    const source = await readFile("public/mission-control-sw.js", "utf8");
    expect(source).toContain(`const ASSET_VERSION = "${MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER}"`);
    expect(source).not.toContain('searchParams.get("asset-version")');
  });

  it("serves non-cached embedded build metadata when the network is offline", async () => {
    const assetVersion = "3.0.0-graph-1010101010101010";
    const cacheStorage = new WorkerCacheStorageDouble();
    const fetchValue = vi.fn(async () => {
      throw new TypeError("offline");
    });
    const worker = await evaluateProductionWorker(assetVersion, cacheStorage, fetchValue);

    const response = await dispatchWorkerFetch(worker, MISSION_CONTROL_BUILD_DESCRIPTOR_PATH);

    expect(response).toBeInstanceOf(Response);
    await expect((response as Response).json()).resolves.toEqual({ schemaVersion: 1, assetVersion });
    expect((response as Response).headers.get("Cache-Control")).toBe("no-store");
    expect(fetchValue).toHaveBeenCalledTimes(1);
    await expect(cacheStorage.keys()).resolves.toEqual([]);
  });

  it("serves Edge's implicit favicon request from the immutable cached application icon", async () => {
    const assetVersion = "3.0.0-graph-2020202020202020";
    const cacheStorage = new WorkerCacheStorageDouble();
    await populateCompleteLegacyGraphCache(cacheStorage, assetVersion);
    const fetchValue = vi.fn(async () => {
      throw new TypeError("offline");
    });
    const worker = await evaluateProductionWorker(assetVersion, cacheStorage, fetchValue);

    const response = await dispatchWorkerFetch(worker, "/favicon.ico");

    expect(response).toBeInstanceOf(Response);
    await expect((response as Response).text()).resolves.toBe("<svg></svg>");
    expect(fetchValue).not.toHaveBeenCalled();
  });

  it("serves an old hashed lazy asset from the retained prior graph", async () => {
    const source = await productionWorkerSource("3.0.0-graph-1111111111111111");
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const opened: string[] = [];
    const oldPath = "/assets/LazyPanel-OLD.js";
    const oldAsset = { version: "prior", path: oldPath };
    const responseError = vi.fn(() => ({ version: "error" }));
    const evaluateWorker = Function("URL", "Response", "self", "caches", "fetch", source);
    evaluateWorker(
      URL,
      { error: responseError },
      {
        location: {
          href: "https://mission.test/mission-control-sw.js?asset-version=3.0.0-graph-0000000000000001",
          origin: "https://mission.test",
        },
        clients: { claim: vi.fn() },
        skipWaiting: vi.fn(),
        addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => {
          listeners.set(type, listener);
        },
      },
      {
        keys: vi.fn(async () => [
          "physics-sandbox-os-assets-3.0.0-graph-0000000000000001",
          "physics-sandbox-os-assets-3.0.0-graph-1111111111111111",
        ]),
        open: vi.fn(async (cacheName: string) => {
          if (cacheName === "physics-sandbox-os-pwa-activation-state-v1") {
            return {
              match: vi.fn(async () => new Response(JSON.stringify({
                schemaVersion: 1,
                phase: "active",
                activeCacheName: "physics-sandbox-os-assets-3.0.0-graph-1111111111111111",
                previousActiveCacheName: "physics-sandbox-os-assets-3.0.0-graph-0000000000000001",
                pendingCacheName: null,
              }))),
            };
          }
          opened.push(cacheName);
          return {
            match: vi.fn(async (request: { readonly url: string } | string) => {
              const path = typeof request === "string" ? request : new URL(request.url).pathname;
              return cacheName.endsWith("0000000000000001") && path === oldPath ? oldAsset : undefined;
            }),
          };
        }),
        delete: vi.fn(),
      },
      vi.fn(),
    );

    let response: Promise<unknown> | undefined;
    listeners.get("fetch")?.({
      request: {
        method: "GET",
        mode: "same-origin",
        url: `https://mission.test${oldPath}`,
      },
      respondWith: (candidate: Promise<unknown>) => { response = candidate; },
    });
    await expect(response).resolves.toBe(oldAsset);
    expect(opened).toEqual([
      "physics-sandbox-os-assets-3.0.0-graph-1111111111111111",
      "physics-sandbox-os-assets-3.0.0-graph-0000000000000001",
    ]);
    expect(responseError).not.toHaveBeenCalled();
  });

  it("serves the current graph when current and prior caches contain the same asset path", async () => {
    const currentVersion = "3.0.0-graph-3333333333333333";
    const priorVersion = "3.0.0-graph-2222222222222222";
    const source = await productionWorkerSource(currentVersion);
    const listeners = new Map<string, (event: Record<string, unknown>) => void>();
    const opened: string[] = [];
    const path = "/assets/index-SAME.css";
    const currentAsset = { version: "current", path };
    const priorAsset = { version: "prior", path };
    Function("URL", "Response", "self", "caches", "fetch", source)(
      URL,
      { error: vi.fn() },
      {
        location: { href: `https://mission.test/mission-control-sw.js?asset-version=${priorVersion}`, origin: "https://mission.test" },
        clients: { claim: vi.fn() },
        skipWaiting: vi.fn(),
        addEventListener: (type: string, listener: (event: Record<string, unknown>) => void) => listeners.set(type, listener),
      },
      {
        keys: vi.fn(async () => [
          `physics-sandbox-os-assets-${priorVersion}`,
          `physics-sandbox-os-assets-${currentVersion}`,
        ]),
        open: vi.fn(async (cacheName: string) => {
          if (cacheName === "physics-sandbox-os-pwa-activation-state-v1") {
            return {
              match: vi.fn(async () => new Response(JSON.stringify({
                schemaVersion: 1,
                phase: "active",
                activeCacheName: `physics-sandbox-os-assets-${currentVersion}`,
                previousActiveCacheName: `physics-sandbox-os-assets-${priorVersion}`,
                pendingCacheName: null,
              }))),
            };
          }
          opened.push(cacheName);
          return { match: vi.fn(async () => cacheName.endsWith(currentVersion) ? currentAsset : priorAsset) };
        }),
        delete: vi.fn(),
      },
      vi.fn(),
    );
    let response: Promise<unknown> | undefined;
    listeners.get("fetch")?.({
      request: { method: "GET", mode: "same-origin", url: `https://mission.test${path}` },
      respondWith: (candidate: Promise<unknown>) => { response = candidate; },
    });
    await expect(response).resolves.toBe(currentAsset);
    expect(opened).toEqual([`physics-sandbox-os-assets-${currentVersion}`]);
  });

  it("keeps the last activated graph across failed and superseded waiting installs", async () => {
    const versionA = "3.0.0-graph-aaaaaaaaaaaaaaaa";
    const failedVersionB = "3.0.0-graph-bbbbbbbbbbbbbbbb";
    const waitingVersionB = "3.0.0-graph-bbbbbbbbbbbbbbbc";
    const versionC = "3.0.0-graph-cccccccccccccccc";
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerA = await evaluateProductionWorker(versionA, cacheStorage, graphFetch(versionA));
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const failedWorkerB = await evaluateProductionWorker(
      failedVersionB,
      cacheStorage,
      graphFetch(failedVersionB, "/index.html"),
      { activeAssetVersion: versionA },
    );
    await expect(dispatchWorkerLifetimeEvent(failedWorkerB, "install")).rejects.toThrow(
      `Mission Control offline asset '/index.html' could not be fetched.`,
    );
    expect(await cacheStorage.keys()).not.toContain(assetCacheName(failedVersionB));
    expect(cacheStorage.deletedNames.filter((name) => name === assetCacheName(failedVersionB))).toHaveLength(1);

    const waitingWorkerB = await evaluateProductionWorker(
      waitingVersionB,
      cacheStorage,
      graphFetch(waitingVersionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(waitingWorkerB, "install");
    expect(await cacheStorage.keys()).toContain(assetCacheName(waitingVersionB));

    const workerC = await evaluateProductionWorker(
      versionC,
      cacheStorage,
      graphFetch(versionC),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    await dispatchWorkerLifetimeEvent(workerC, "activate");

    const retainedVersionCaches = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    expect(retainedVersionCaches.sort()).toEqual([
      assetCacheName(versionA),
      assetCacheName(versionC),
    ].sort());
    expect(retainedVersionCaches).not.toContain(assetCacheName(waitingVersionB));

    cacheStorage.openedAssetCacheNames.length = 0;
    for (const oldPath of graphRuntimePaths(versionA)) {
      const response = await dispatchWorkerFetch(workerC, oldPath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(versionA);
    }
    expect(cacheStorage.openedAssetCacheNames).not.toContain(assetCacheName(waitingVersionB));
  });

  it("migrates the first activation ledger from the complete physical prior-active graph", async () => {
    const priorVersion = "3.0.0-graph-1111111111111111";
    const partialVersion = "3.0.0-graph-2222222222222222";
    const currentVersion = "3.0.0-graph-3333333333333333";
    const cacheStorage = new WorkerCacheStorageDouble();

    // Model the cache left by the pre-ledger active Worker without creating an
    // activation-state record, plus an incomplete legacy install that is not
    // eligible to stand in for the prior active graph.
    await populateCompleteLegacyGraphCache(cacheStorage, priorVersion);
    const partialCache = await cacheStorage.open(assetCacheName(partialVersion));
    await partialCache.put("/", new Response("partial"));

    const currentWorker = await evaluateProductionWorker(
      currentVersion,
      cacheStorage,
      graphFetch(currentVersion),
      { activeAssetVersion: priorVersion },
    );
    await dispatchWorkerLifetimeEvent(currentWorker, "install");
    await dispatchWorkerLifetimeEvent(currentWorker, "activate");

    const retained = (await cacheStorage.keys()).filter((name) => name.startsWith("physics-sandbox-os-assets-"));
    expect(retained.sort()).toEqual([assetCacheName(priorVersion), assetCacheName(currentVersion)].sort());
    expect(retained).not.toContain(assetCacheName(partialVersion));
    expect(currentWorker.clientsClaim).toHaveBeenCalledTimes(1);
    const activationCache = await cacheStorage.open("physics-sandbox-os-pwa-activation-state-v1");
    const activationState = await activationCache.match("/__physics-sandbox-os__/activation-state");
    await expect(activationState?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(currentVersion),
      previousActiveCacheName: assetCacheName(priorVersion),
      pendingCacheName: null,
    });

    cacheStorage.openedAssetCacheNames.length = 0;
    for (const oldPath of graphRuntimePaths(priorVersion)) {
      const response = await dispatchWorkerFetch(currentWorker, oldPath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(priorVersion);
    }
    expect(cacheStorage.openedAssetCacheNames).toEqual([
      assetCacheName(currentVersion),
      assetCacheName(priorVersion),
      assetCacheName(currentVersion),
      assetCacheName(priorVersion),
    ]);
    expect(cacheStorage.openedAssetCacheNames).not.toContain(assetCacheName(partialVersion));
  });

  it("fails a first-ledger activation closed when complete legacy graphs are ambiguous", async () => {
    const versionA = "3.0.0-graph-aaaaaaaaaaaaaaa1";
    const versionB = "3.0.0-graph-bbbbbbbbbbbbbbb2";
    const currentVersion = "3.0.0-graph-ccccccccccccccc3";
    const cacheStorage = new WorkerCacheStorageDouble();
    await populateCompleteLegacyGraphCache(cacheStorage, versionA);
    await populateCompleteLegacyGraphCache(cacheStorage, versionB);

    const currentWorker = await evaluateProductionWorker(currentVersion, cacheStorage, graphFetch(currentVersion));
    await dispatchWorkerLifetimeEvent(currentWorker, "install");
    const versionCachesBeforeActivation = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    await expect(dispatchWorkerMessage(currentWorker, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "Mission Control cannot safely choose between multiple complete legacy asset graphs.",
    );
    expect(currentWorker.skipWaiting).not.toHaveBeenCalled();
    await expect(dispatchWorkerLifetimeEvent(currentWorker, "activate")).rejects.toThrow(
      "Mission Control cannot safely choose between multiple complete legacy asset graphs.",
    );
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    )).toEqual(versionCachesBeforeActivation);
    expect(cacheStorage.deletedNames).toEqual([]);
    expect(currentWorker.clientsClaim).not.toHaveBeenCalled();
  });

  it("fails before deletion or claim when a valid ledger contradicts the captured active graph", async () => {
    const actualActiveVersion = "3.0.0-graph-aaaaaaaaaaaaaaa4";
    const hostileLedgerVersion = "3.0.0-graph-bbbbbbbbbbbbbbb5";
    const currentVersion = "3.0.0-graph-ccccccccccccccc6";
    const cacheStorage = new WorkerCacheStorageDouble();
    await populateCompleteLegacyGraphCache(cacheStorage, actualActiveVersion);
    await populateCompleteLegacyGraphCache(cacheStorage, hostileLedgerVersion);
    const activationCache = await cacheStorage.open("physics-sandbox-os-pwa-activation-state-v1");
    await activationCache.put("/__physics-sandbox-os__/activation-state", new Response(JSON.stringify({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(hostileLedgerVersion),
      previousActiveCacheName: assetCacheName(actualActiveVersion),
      pendingCacheName: null,
    })));

    const currentWorker = await evaluateProductionWorker(
      currentVersion,
      cacheStorage,
      graphFetch(currentVersion),
      { activeAssetVersion: actualActiveVersion },
    );
    await dispatchWorkerLifetimeEvent(currentWorker, "install");
    const versionCachesBeforeActivation = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    expect([...versionCachesBeforeActivation].sort()).toEqual([
      assetCacheName(actualActiveVersion),
      assetCacheName(hostileLedgerVersion),
      assetCacheName(currentVersion),
    ].sort());

    await expect(dispatchWorkerMessage(currentWorker, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "Mission Control activation ledger disagrees with the captured prior active graph.",
    );
    expect(currentWorker.skipWaiting).not.toHaveBeenCalled();

    await expect(dispatchWorkerLifetimeEvent(currentWorker, "activate")).rejects.toThrow(
      "Mission Control activation ledger disagrees with the captured prior active graph.",
    );
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    )).toEqual(versionCachesBeforeActivation);
    expect(cacheStorage.deletedNames).toEqual([]);
    expect(currentWorker.clientsClaim).not.toHaveBeenCalled();
    const unchangedLedger = await activationCache.match("/__physics-sandbox-os__/activation-state");
    await expect(unchangedLedger?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(hostileLedgerVersion),
      previousActiveCacheName: assetCacheName(actualActiveVersion),
      pendingCacheName: null,
    });
    const actualActiveCache = await cacheStorage.open(assetCacheName(actualActiveVersion));
    for (const path of graphRuntimePaths(actualActiveVersion)) {
      await expect((await actualActiveCache.match(path))?.text()).resolves.toContain(actualActiveVersion);
    }
  });

  it("recovers deterministically on the next update after clients.claim rejects", async () => {
    const versionA = "3.0.0-graph-aaaaaaaaaaaaaaa7";
    const rejectedVersionB = "3.0.0-graph-bbbbbbbbbbbbbbb8";
    const versionC = "3.0.0-graph-ccccccccccccccc9";
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerA = await evaluateProductionWorker(versionA, cacheStorage, graphFetch(versionA));
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const rejectedWorkerB = await evaluateProductionWorker(
      rejectedVersionB,
      cacheStorage,
      graphFetch(rejectedVersionB),
      { activeAssetVersion: versionA, claimFailure: new Error("claim rejected") },
    );
    await dispatchWorkerLifetimeEvent(rejectedWorkerB, "install");
    await expect(dispatchWorkerLifetimeEvent(rejectedWorkerB, "activate")).rejects.toThrow("claim rejected");
    expect(rejectedWorkerB.clientsClaim).toHaveBeenCalledTimes(1);

    const activationCache = await cacheStorage.open("physics-sandbox-os-pwa-activation-state-v1");
    const pendingState = await activationCache.match("/__physics-sandbox-os__/activation-state");
    await expect(pendingState?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: assetCacheName(rejectedVersionB),
    });

    const workerC = await evaluateProductionWorker(
      versionC,
      cacheStorage,
      graphFetch(versionC),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    await dispatchWorkerLifetimeEvent(workerC, "activate");

    expect(workerC.clientsClaim).toHaveBeenCalledTimes(1);
    const retained = (await cacheStorage.keys()).filter((name) => name.startsWith("physics-sandbox-os-assets-"));
    expect(retained.sort()).toEqual([assetCacheName(versionA), assetCacheName(versionC)].sort());
    expect(retained).not.toContain(assetCacheName(rejectedVersionB));
    const recoveredState = await activationCache.match("/__physics-sandbox-os__/activation-state");
    await expect(recoveredState?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(versionC),
      previousActiveCacheName: assetCacheName(versionA),
      pendingCacheName: null,
    });

    for (const oldPath of graphRuntimePaths(versionA)) {
      const response = await dispatchWorkerFetch(workerC, oldPath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(versionA);
    }
  });

  it("bounds repeated deferred installs to the latest waiting graph plus active history", async () => {
    const versionZ = "3.0.0-graph-100000000000000a";
    const versionA = "3.0.0-graph-200000000000000a";
    const waitingVersions = [
      "3.0.0-graph-300000000000000b",
      "3.0.0-graph-400000000000000c",
      "3.0.0-graph-500000000000000d",
    ];
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerZ = await evaluateProductionWorker(versionZ, cacheStorage, graphFetch(versionZ));
    await dispatchWorkerLifetimeEvent(workerZ, "install");
    await dispatchWorkerLifetimeEvent(workerZ, "activate");
    const workerA = await evaluateProductionWorker(
      versionA,
      cacheStorage,
      graphFetch(versionA),
      { activeAssetVersion: versionZ },
    );
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    for (const [index, waitingVersion] of waitingVersions.entries()) {
      const waitingWorker = await evaluateProductionWorker(
        waitingVersion,
        cacheStorage,
        graphFetch(waitingVersion),
        { activeAssetVersion: versionA },
      );
      await dispatchWorkerLifetimeEvent(waitingWorker, "install");
      expect(waitingWorker.clientsClaim).not.toHaveBeenCalled();
      const retained = (await cacheStorage.keys()).filter((name) =>
        name.startsWith("physics-sandbox-os-assets-"),
      );
      expect(retained.sort()).toEqual([
        assetCacheName(versionZ),
        assetCacheName(versionA),
        assetCacheName(waitingVersion),
      ].sort());
      expect(retained).toHaveLength(3);
      for (const supersededVersion of waitingVersions.slice(0, index)) {
        expect(retained).not.toContain(assetCacheName(supersededVersion));
      }
    }

    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: assetCacheName(versionZ),
      pendingCacheName: null,
    });
    expect(cacheStorage.deletedNames).toEqual(expect.arrayContaining(
      waitingVersions.slice(0, -1).map(assetCacheName),
    ));
  });

  it("bounds superseded installs while a rejected skip leaves a prepared pending transition", async () => {
    const versionZ = "3.0.0-graph-510000000000000a";
    const versionA = "3.0.0-graph-520000000000000a";
    const failedWaitingVersionB = "3.0.0-graph-530000000000000b";
    const replacementVersions = [
      "3.0.0-graph-540000000000000c",
      "3.0.0-graph-550000000000000d",
    ];
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerZ = await evaluateProductionWorker(versionZ, cacheStorage, graphFetch(versionZ));
    await dispatchWorkerLifetimeEvent(workerZ, "install");
    await dispatchWorkerLifetimeEvent(workerZ, "activate");
    const workerA = await evaluateProductionWorker(
      versionA,
      cacheStorage,
      graphFetch(versionA),
      { activeAssetVersion: versionZ },
    );
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const workerB = await evaluateProductionWorker(
      failedWaitingVersionB,
      cacheStorage,
      graphFetch(failedWaitingVersionB),
      { activeAssetVersion: versionA, skipWaitingFailure: new Error("skip waiting rejected") },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    await expect(dispatchWorkerMessage(workerB, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "skip waiting rejected",
    );
    expect(workerB.skipWaiting).toHaveBeenCalledTimes(1);

    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: assetCacheName(versionZ),
      pendingCacheName: assetCacheName(failedWaitingVersionB),
    });

    let finalWorker: EvaluatedProductionWorker | null = null;
    for (const replacementVersion of replacementVersions) {
      finalWorker = await evaluateProductionWorker(
        replacementVersion,
        cacheStorage,
        graphFetch(replacementVersion),
        { activeAssetVersion: versionA },
      );
      await dispatchWorkerLifetimeEvent(finalWorker, "install");
      const retained = (await cacheStorage.keys()).filter((name) =>
        name.startsWith("physics-sandbox-os-assets-"),
      );
      expect(retained.sort()).toEqual([
        assetCacheName(versionZ),
        assetCacheName(versionA),
        assetCacheName(replacementVersion),
      ].sort());
      expect(retained).toHaveLength(3);
    }

    expect(finalWorker).not.toBeNull();
    await dispatchWorkerMessage(finalWorker as EvaluatedProductionWorker, { type: "ACTIVATE_UPDATE" });
    await dispatchWorkerLifetimeEvent(finalWorker as EvaluatedProductionWorker, "activate");
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(versionA),
      assetCacheName(replacementVersions[1]),
    ].sort());
  });

  it("prunes only marker-owned superseded waiting graphs before the first activation ledger", async () => {
    const ambiguousLegacyVersion = "3.0.0-graph-6100000000000000";
    const activeVersion = "3.0.0-graph-6200000000000000";
    const waitingVersions = [
      "3.0.0-graph-630000000000000b",
      "3.0.0-graph-640000000000000c",
      "3.0.0-graph-650000000000000d",
    ];
    const cacheStorage = new WorkerCacheStorageDouble();
    await populateCompleteLegacyGraphCache(cacheStorage, ambiguousLegacyVersion);
    await populateCompleteLegacyGraphCache(cacheStorage, activeVersion);

    for (const [index, waitingVersion] of waitingVersions.entries()) {
      const waitingWorker = await evaluateProductionWorker(
        waitingVersion,
        cacheStorage,
        graphFetch(waitingVersion),
        { activeAssetVersion: activeVersion },
      );
      await dispatchWorkerLifetimeEvent(waitingWorker, "install");
      const retained = (await cacheStorage.keys()).filter((name) =>
        name.startsWith("physics-sandbox-os-assets-"),
      );
      expect(retained.sort()).toEqual([
        assetCacheName(ambiguousLegacyVersion),
        assetCacheName(activeVersion),
        assetCacheName(waitingVersion),
      ].sort());
      for (const supersededVersion of waitingVersions.slice(0, index)) {
        expect(retained).not.toContain(assetCacheName(supersededVersion));
      }
    }

    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    expect(await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY)).toBeUndefined();
    expect(cacheStorage.deletedNames).toEqual(expect.arrayContaining(
      waitingVersions.slice(0, -1).map(assetCacheName),
    ));
  });

  it("preserves the active graph's prior generation across rejected claim and later recovery", async () => {
    const versionZ = "3.0.0-graph-00000000000000aa";
    const versionA = "3.0.0-graph-00000000000000ab";
    const rejectedVersionB = "3.0.0-graph-00000000000000bc";
    const recoveryVersionC = "3.0.0-graph-00000000000000cd";
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerZ = await evaluateProductionWorker(versionZ, cacheStorage, graphFetch(versionZ));
    await dispatchWorkerLifetimeEvent(workerZ, "install");
    await dispatchWorkerLifetimeEvent(workerZ, "activate");

    const workerA = await evaluateProductionWorker(
      versionA,
      cacheStorage,
      graphFetch(versionA),
      { activeAssetVersion: versionZ },
    );
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const rejectedWorkerB = await evaluateProductionWorker(
      rejectedVersionB,
      cacheStorage,
      graphFetch(rejectedVersionB),
      { activeAssetVersion: versionA, claimFailure: new Error("claim rejected with prior history") },
    );
    await dispatchWorkerLifetimeEvent(rejectedWorkerB, "install");
    await expect(dispatchWorkerLifetimeEvent(rejectedWorkerB, "activate")).rejects.toThrow(
      "claim rejected with prior history",
    );

    const pendingCaches = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    expect(pendingCaches.sort()).toEqual([
      assetCacheName(versionZ),
      assetCacheName(versionA),
      assetCacheName(rejectedVersionB),
    ].sort());
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: assetCacheName(versionZ),
      pendingCacheName: assetCacheName(rejectedVersionB),
    });
    for (const priorPath of graphRuntimePaths(versionZ)) {
      const response = await dispatchWorkerFetch(rejectedWorkerB, priorPath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(versionZ);
    }

    const recoveryWorkerC = await evaluateProductionWorker(
      recoveryVersionC,
      cacheStorage,
      graphFetch(recoveryVersionC),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(recoveryWorkerC, "install");
    await dispatchWorkerLifetimeEvent(recoveryWorkerC, "activate");

    const recoveredCaches = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    expect(recoveredCaches.sort()).toEqual([
      assetCacheName(versionA),
      assetCacheName(recoveryVersionC),
    ].sort());
    expect(cacheStorage.deletedNames).toEqual(expect.arrayContaining([
      assetCacheName(rejectedVersionB),
      assetCacheName(versionZ),
    ]));
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(recoveryVersionC),
      previousActiveCacheName: assetCacheName(versionA),
      pendingCacheName: null,
    });
    for (const priorPath of graphRuntimePaths(versionA)) {
      const response = await dispatchWorkerFetch(recoveryWorkerC, priorPath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(versionA);
    }
  });

  it("rejects a candidate graph damaged after install before ledger mutation, retention, or client claim", async () => {
    const versionA = "3.0.0-graph-aaaaaaaaaaaaaa12";
    const versionB = "3.0.0-graph-bbbbbbbbbbbbbb13";
    const cacheStorage = new WorkerCacheStorageDouble();

    const workerA = await evaluateProductionWorker(versionA, cacheStorage, graphFetch(versionA));
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");
    expect(workerA.clientPostMessage).toHaveBeenCalledWith({
      type: MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE,
      assetVersion: versionA,
    });

    const workerB = await evaluateProductionWorker(
      versionB,
      cacheStorage,
      graphFetch(versionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    const candidateCache = await cacheStorage.open(assetCacheName(versionB));
    expect(await candidateCache.delete(graphRuntimePaths(versionB)[0])).toBe(true);
    const versionCachesBeforeActivation = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    const deletedBeforeActivation = [...cacheStorage.deletedNames];

    await expect(dispatchWorkerMessage(workerB, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "Mission Control refused to activate an incomplete installed asset graph.",
    );
    expect(workerB.skipWaiting).not.toHaveBeenCalled();
    await expect(dispatchWorkerLifetimeEvent(workerB, "activate")).rejects.toThrow(
      "Mission Control cannot activate an incomplete candidate offline asset graph.",
    );

    expect(workerB.clientsClaim).not.toHaveBeenCalled();
    expect(workerB.clientPostMessage).not.toHaveBeenCalled();
    expect(cacheStorage.deletedNames).toEqual(deletedBeforeActivation);
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    )).toEqual(versionCachesBeforeActivation);
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    const activationState = await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY);
    await expect(activationState?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: null,
    });
  });

  it("recovers when the final active-ledger write fails after claim", async () => {
    const versionZ = "3.0.0-graph-7000000000000009";
    const versionA = "3.0.0-graph-710000000000000a";
    const failedFinalVersionB = "3.0.0-graph-720000000000000b";
    const recoveryVersionC = "3.0.0-graph-730000000000000c";
    const cacheStorage = new WorkerCacheStorageDouble();
    const workerZ = await evaluateProductionWorker(versionZ, cacheStorage, graphFetch(versionZ));
    await dispatchWorkerLifetimeEvent(workerZ, "install");
    await dispatchWorkerLifetimeEvent(workerZ, "activate");
    const workerA = await evaluateProductionWorker(
      versionA,
      cacheStorage,
      graphFetch(versionA),
      { activeAssetVersion: versionZ },
    );
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    activationCache.failPutAfter(
      MISSION_CONTROL_ACTIVATION_STATE_KEY,
      2,
      new Error("final activation ledger write failed"),
    );
    const workerB = await evaluateProductionWorker(
      failedFinalVersionB,
      cacheStorage,
      graphFetch(failedFinalVersionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    await expect(dispatchWorkerLifetimeEvent(workerB, "activate")).rejects.toThrow(
      "final activation ledger write failed",
    );
    expect(workerB.clientsClaim).toHaveBeenCalledTimes(1);
    expect(workerB.clientPostMessage).not.toHaveBeenCalled();
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: assetCacheName(failedFinalVersionB),
    });
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(versionA),
      assetCacheName(failedFinalVersionB),
    ].sort());
    for (const priorPath of graphRuntimePaths(versionA)) {
      await expect((await dispatchWorkerFetch(workerB, priorPath) as Response).text()).resolves.toContain(versionA);
    }

    const workerC = await evaluateProductionWorker(
      recoveryVersionC,
      cacheStorage,
      graphFetch(recoveryVersionC),
      { activeAssetVersion: failedFinalVersionB },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    await dispatchWorkerLifetimeEvent(workerC, "activate");
    expect((await cacheStorage.keys()).filter((name) => name.startsWith("physics-sandbox-os-assets-")).sort()).toEqual([
      assetCacheName(failedFinalVersionB),
      assetCacheName(recoveryVersionC),
    ].sort());
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(recoveryVersionC),
      previousActiveCacheName: assetCacheName(failedFinalVersionB),
      pendingCacheName: null,
    });
    for (const priorPath of graphRuntimePaths(failedFinalVersionB)) {
      await expect((await dispatchWorkerFetch(workerC, priorPath) as Response).text()).resolves.toContain(failedFinalVersionB);
    }
  });

  it("keeps complete recovery authority when post-claim cache pruning fails", async () => {
    const versionZ = "3.0.0-graph-7400000000000009";
    const versionA = "3.0.0-graph-750000000000000a";
    const failedPruneVersionB = "3.0.0-graph-760000000000000b";
    const recoveryVersionC = "3.0.0-graph-770000000000000c";
    const cacheStorage = new WorkerCacheStorageDouble();
    const workerZ = await evaluateProductionWorker(versionZ, cacheStorage, graphFetch(versionZ));
    await dispatchWorkerLifetimeEvent(workerZ, "install");
    await dispatchWorkerLifetimeEvent(workerZ, "activate");
    const workerA = await evaluateProductionWorker(
      versionA,
      cacheStorage,
      graphFetch(versionA),
      { activeAssetVersion: versionZ },
    );
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");

    const workerB = await evaluateProductionWorker(
      failedPruneVersionB,
      cacheStorage,
      graphFetch(failedPruneVersionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    cacheStorage.failNextDelete(assetCacheName(versionZ));
    await expect(dispatchWorkerLifetimeEvent(workerB, "activate")).rejects.toThrow(
      "Mission Control could not enforce bounded offline cache retention.",
    );
    expect(workerB.clientsClaim).toHaveBeenCalledTimes(1);

    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: assetCacheName(failedPruneVersionB),
    });
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(versionZ),
      assetCacheName(versionA),
      assetCacheName(failedPruneVersionB),
    ].sort());
    for (const retainedPath of graphRuntimePaths(versionZ)) {
      await expect((await dispatchWorkerFetch(workerB, retainedPath) as Response).text()).resolves.toContain(versionZ);
    }

    const workerC = await evaluateProductionWorker(
      recoveryVersionC,
      cacheStorage,
      graphFetch(recoveryVersionC),
      { activeAssetVersion: failedPruneVersionB },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    cacheStorage.openedAssetCacheNames.length = 0;
    const waitingOnlyResponse = await dispatchWorkerFetch(workerB, graphRuntimePaths(recoveryVersionC)[0]);
    expect(waitingOnlyResponse).toBeInstanceOf(Response);
    expect((waitingOnlyResponse as Response).type).toBe("error");
    expect(cacheStorage.openedAssetCacheNames).not.toContain(assetCacheName(recoveryVersionC));
    await dispatchWorkerLifetimeEvent(workerC, "activate");
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(failedPruneVersionB),
      assetCacheName(recoveryVersionC),
    ].sort());
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(recoveryVersionC),
      previousActiveCacheName: assetCacheName(failedPruneVersionB),
      pendingCacheName: null,
    });
  });

  it("uses embedded Worker identity instead of a stale registration query for prior authority", async () => {
    const staleQueryVersion = "3.0.0-graph-810000000000000a";
    const embeddedActiveVersion = "3.0.0-graph-820000000000000b";
    const candidateVersion = "3.0.0-graph-830000000000000c";
    const cacheStorage = new WorkerCacheStorageDouble();
    const activeWorker = await evaluateProductionWorker(
      embeddedActiveVersion,
      cacheStorage,
      graphFetch(embeddedActiveVersion),
    );
    await dispatchWorkerLifetimeEvent(activeWorker, "install");
    await dispatchWorkerLifetimeEvent(activeWorker, "activate");

    const candidateWorker = await evaluateProductionWorker(
      candidateVersion,
      cacheStorage,
      graphFetch(candidateVersion),
      {
        activeAssetVersion: embeddedActiveVersion,
        activeScriptUrlAssetVersion: staleQueryVersion,
      },
    );
    await dispatchWorkerLifetimeEvent(candidateWorker, "install");
    expect(candidateWorker.activeWorkerPostMessage).toHaveBeenCalledWith(
      { type: MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE },
      expect.any(Array),
    );
    const candidateCache = await cacheStorage.open(assetCacheName(candidateVersion));
    await expect((await candidateCache.match("/__physics-sandbox-os__/install-state"))?.json()).resolves.toEqual({
      schemaVersion: 1,
      priorActiveCacheName: assetCacheName(embeddedActiveVersion),
    });
    await dispatchWorkerLifetimeEvent(candidateWorker, "activate");
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(candidateVersion),
      previousActiveCacheName: assetCacheName(embeddedActiveVersion),
      pendingCacheName: null,
    });
  });

  it.each([
    ["client enumeration", { matchAllFailure: new Error("enumeration failed") }],
    ["client messaging", { postMessageFailure: new Error("postMessage failed") }],
  ])("keeps an activation committed when post-commit %s fails", async (_case, notificationFailure) => {
    const assetVersion = "3.0.0-graph-cccccccccccccc16";
    const cacheStorage = new WorkerCacheStorageDouble();
    const worker = await evaluateProductionWorker(
      assetVersion,
      cacheStorage,
      graphFetch(assetVersion),
      notificationFailure,
    );

    await dispatchWorkerLifetimeEvent(worker, "install");
    await expect(dispatchWorkerLifetimeEvent(worker, "activate")).resolves.toBeUndefined();

    expect(worker.clientsClaim).toHaveBeenCalledTimes(1);
    expect(worker.clientsMatchAll).toHaveBeenCalledTimes(1);
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(assetVersion),
      previousActiveCacheName: null,
      pendingCacheName: null,
    });
  });

  it.each([
    ["invalid JSON", "{"],
    ["an extra key", JSON.stringify({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName("3.0.0-graph-aaaaaaaaaaaaaa10"),
      previousActiveCacheName: null,
      pendingCacheName: null,
      hostile: true,
    })],
    ["an unsupported schema", JSON.stringify({
      schemaVersion: 99,
      phase: "active",
      activeCacheName: assetCacheName("3.0.0-graph-aaaaaaaaaaaaaa10"),
      previousActiveCacheName: null,
      pendingCacheName: null,
    })],
    ["an invalid cache name", JSON.stringify({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: "physics-sandbox-os-assets-../hostile",
      previousActiveCacheName: null,
      pendingCacheName: null,
    })],
  ])("fails closed without deletion or claim when the activation ledger contains %s", async (_case, ledgerText) => {
    const actualActiveVersion = "3.0.0-graph-aaaaaaaaaaaaaa10";
    const currentVersion = "3.0.0-graph-bbbbbbbbbbbbbb11";
    const cacheStorage = new WorkerCacheStorageDouble();
    await populateCompleteLegacyGraphCache(cacheStorage, actualActiveVersion);
    const activationCache = await cacheStorage.open("physics-sandbox-os-pwa-activation-state-v1");
    await activationCache.put("/__physics-sandbox-os__/activation-state", new Response(ledgerText));

    const currentWorker = await evaluateProductionWorker(
      currentVersion,
      cacheStorage,
      graphFetch(currentVersion),
      { activeAssetVersion: actualActiveVersion },
    );
    await dispatchWorkerLifetimeEvent(currentWorker, "install");
    const versionCachesBeforeActivation = (await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    );
    await expect(dispatchWorkerLifetimeEvent(currentWorker, "activate")).rejects.toThrow(
      "Mission Control offline activation state is malformed.",
    );
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    )).toEqual(versionCachesBeforeActivation);
    expect(cacheStorage.deletedNames).toEqual([]);
    expect(currentWorker.clientsClaim).not.toHaveBeenCalled();
    await expect((await activationCache.match("/__physics-sandbox-os__/activation-state"))?.text()).resolves.toBe(ledgerText);
  });

  it("serves only the verified executing graph when a malformed ledger blocks mutation", async () => {
    const assetVersion = "3.0.0-graph-910000000000000a";
    const cacheStorage = new WorkerCacheStorageDouble();
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await activationCache.put(MISSION_CONTROL_ACTIVATION_STATE_KEY, new Response("{"));
    const worker = await evaluateProductionWorker(assetVersion, cacheStorage, graphFetch(assetVersion));
    await dispatchWorkerLifetimeEvent(worker, "install");

    for (const runtimePath of graphRuntimePaths(assetVersion)) {
      const response = await dispatchWorkerFetch(worker, runtimePath);
      expect(response).toBeInstanceOf(Response);
      await expect((response as Response).text()).resolves.toContain(assetVersion);
    }
    await expect(dispatchWorkerMessage(worker, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "Mission Control offline activation state is malformed.",
    );
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    expect(worker.clientsClaim).not.toHaveBeenCalled();
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.text()).resolves.toBe("{");
  });

  it("keeps a complete update waiting until an exact explicit activation request passes preflight", async () => {
    const assetVersion = "3.0.0-graph-920000000000000b";
    const cacheStorage = new WorkerCacheStorageDouble();
    const worker = await evaluateProductionWorker(assetVersion, cacheStorage, graphFetch(assetVersion));
    await dispatchWorkerLifetimeEvent(worker, "install");
    expect(worker.skipWaiting).not.toHaveBeenCalled();

    await dispatchWorkerMessage(worker, { type: "ACTIVATE_UPDATE", unexpected: true });
    expect(worker.skipWaiting).not.toHaveBeenCalled();
    await dispatchWorkerMessage(worker, { type: "ACTIVATE_UPDATE" });
    expect(worker.skipWaiting).toHaveBeenCalledTimes(1);
  });

  it("does not skip waiting when the durable pending-ledger write fails", async () => {
    const activeVersion = "3.0.0-graph-a600000000000000";
    const waitingVersion = "3.0.0-graph-b700000000000000";
    const cacheStorage = new WorkerCacheStorageDouble();
    const activeWorker = await evaluateProductionWorker(activeVersion, cacheStorage, graphFetch(activeVersion));
    await dispatchWorkerLifetimeEvent(activeWorker, "install");
    await dispatchWorkerLifetimeEvent(activeWorker, "activate");
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    activationCache.failPutAfter(
      MISSION_CONTROL_ACTIVATION_STATE_KEY,
      0,
      new Error("pending activation ledger write failed"),
    );
    const waitingWorker = await evaluateProductionWorker(
      waitingVersion,
      cacheStorage,
      graphFetch(waitingVersion),
      { activeAssetVersion: activeVersion },
    );
    await dispatchWorkerLifetimeEvent(waitingWorker, "install");

    await expect(dispatchWorkerMessage(waitingWorker, { type: "ACTIVATE_UPDATE" })).rejects.toThrow(
      "pending activation ledger write failed",
    );
    expect(waitingWorker.skipWaiting).not.toHaveBeenCalled();
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(activeVersion),
      previousActiveCacheName: null,
      pendingCacheName: null,
    });
  });

  it("recovers a bounded strict marker chain after repeated platform-autoactivation ledger failures", async () => {
    const versionA = "3.0.0-graph-b800000000000000";
    const autoactivatedVersionB = "3.0.0-graph-c900000000000000";
    const autoactivatedVersionC = "3.0.0-graph-da00000000000000";
    const recoveryVersionD = "3.0.0-graph-eb00000000000000";
    const cacheStorage = new WorkerCacheStorageDouble();
    const workerA = await evaluateProductionWorker(versionA, cacheStorage, graphFetch(versionA));
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);

    const workerB = await evaluateProductionWorker(
      autoactivatedVersionB,
      cacheStorage,
      graphFetch(autoactivatedVersionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    activationCache.failPutAfter(
      MISSION_CONTROL_ACTIVATION_STATE_KEY,
      0,
      new Error("autoactivation pending ledger write failed"),
    );
    await expect(dispatchWorkerLifetimeEvent(workerB, "activate")).rejects.toThrow(
      "autoactivation pending ledger write failed",
    );
    expect(workerB.clientsClaim).not.toHaveBeenCalled();
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: null,
    });

    const workerC = await evaluateProductionWorker(
      autoactivatedVersionC,
      cacheStorage,
      graphFetch(autoactivatedVersionC),
      { activeAssetVersion: autoactivatedVersionB },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(versionA),
      assetCacheName(autoactivatedVersionB),
      assetCacheName(autoactivatedVersionC),
    ].sort());
    activationCache.failPutAfter(
      MISSION_CONTROL_ACTIVATION_STATE_KEY,
      0,
      new Error("second autoactivation pending ledger write failed"),
    );
    await expect(dispatchWorkerLifetimeEvent(workerC, "activate")).rejects.toThrow(
      "second autoactivation pending ledger write failed",
    );
    expect(workerC.clientsClaim).not.toHaveBeenCalled();
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: null,
    });
    cacheStorage.openedAssetCacheNames.length = 0;
    const priorResponse = await dispatchWorkerFetch(workerC, graphRuntimePaths(autoactivatedVersionB)[0]);
    expect(priorResponse).toBeInstanceOf(Response);
    await expect((priorResponse as Response).text()).resolves.toContain(autoactivatedVersionB);
    expect(cacheStorage.openedAssetCacheNames).toContain(assetCacheName(autoactivatedVersionB));

    const workerD = await evaluateProductionWorker(
      recoveryVersionD,
      cacheStorage,
      graphFetch(recoveryVersionD),
      { activeAssetVersion: autoactivatedVersionC },
    );
    await dispatchWorkerLifetimeEvent(workerD, "install");
    await dispatchWorkerLifetimeEvent(workerD, "activate");
    expect((await cacheStorage.keys()).filter((name) =>
      name.startsWith("physics-sandbox-os-assets-"),
    ).sort()).toEqual([
      assetCacheName(autoactivatedVersionC),
      assetCacheName(recoveryVersionD),
    ].sort());
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(recoveryVersionD),
      previousActiveCacheName: assetCacheName(autoactivatedVersionC),
      pendingCacheName: null,
    });
  });

  it("recovers a prepared pending transition after skipWaiting but before activate dispatch", async () => {
    const versionA = "3.0.0-graph-c800000000000000";
    const preparedVersionB = "3.0.0-graph-d900000000000000";
    const recoveryVersionC = "3.0.0-graph-ea00000000000000";
    const cacheStorage = new WorkerCacheStorageDouble();
    const workerA = await evaluateProductionWorker(versionA, cacheStorage, graphFetch(versionA));
    await dispatchWorkerLifetimeEvent(workerA, "install");
    await dispatchWorkerLifetimeEvent(workerA, "activate");
    const workerB = await evaluateProductionWorker(
      preparedVersionB,
      cacheStorage,
      graphFetch(preparedVersionB),
      { activeAssetVersion: versionA },
    );
    await dispatchWorkerLifetimeEvent(workerB, "install");
    await dispatchWorkerMessage(workerB, { type: "ACTIVATE_UPDATE" });
    expect(workerB.skipWaiting).toHaveBeenCalledTimes(1);
    const activationCache = await cacheStorage.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName: assetCacheName(versionA),
      previousActiveCacheName: null,
      pendingCacheName: assetCacheName(preparedVersionB),
    });

    const workerC = await evaluateProductionWorker(
      recoveryVersionC,
      cacheStorage,
      graphFetch(recoveryVersionC),
      { activeAssetVersion: preparedVersionB },
    );
    await dispatchWorkerLifetimeEvent(workerC, "install");
    await dispatchWorkerMessage(workerC, { type: "ACTIVATE_UPDATE" });
    await dispatchWorkerLifetimeEvent(workerC, "activate");
    expect(workerC.skipWaiting).toHaveBeenCalledTimes(1);
    expect((await cacheStorage.keys()).filter((name) => name.startsWith("physics-sandbox-os-assets-")).sort()).toEqual([
      assetCacheName(preparedVersionB),
      assetCacheName(recoveryVersionC),
    ].sort());
    await expect((await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY))?.json()).resolves.toEqual({
      schemaVersion: 1,
      phase: "active",
      activeCacheName: assetCacheName(recoveryVersionC),
      previousActiveCacheName: assetCacheName(preparedVersionB),
      pendingCacheName: null,
    });
  });

  it("resolves Vite's root-relative dependency map without duplicating the assets segment", async () => {
    const source = await readFile("public/mission-control-sw.js", "utf8");
    const extractionHandler = source.slice(
      source.indexOf("function extractAssetReferences"),
      source.indexOf("function isRecord")
    );
    expect(extractionHandler).toContain('match[0].startsWith("assets/")');
    expect(extractionHandler).toContain('`/${match[0]}`');
    expect(extractionHandler).toContain("new URL(match[0], new URL(sourcePath, self.location.origin)).pathname");
  });

  it("reports unsupported environments without claiming offline control", async () => {
    await expect(registerMissionControlServiceWorker(null, null)).resolves.toMatchObject({
      status: "unsupported",
      controlled: false,
    });
  });

  it("registers the bounded same-origin Worker without activating a waiting update automatically", async () => {
    const latestVersion = "3.0.0-graph-2222222222222222";
    const latestWorkerPath = missionControlServiceWorkerPath(latestVersion);
    const postMessage = vi.fn();
    const waitingWorker = { postMessage, scriptURL: latestWorkerPath } as unknown as ServiceWorker;
    const registration = {
      waiting: waitingWorker,
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerRegistration;
    let runtimeMessage: ((event: MessageEvent) => void) | null = null;
    const serviceWorker = {
      controller: null,
      register: vi.fn().mockResolvedValue(registration),
      addEventListener: vi.fn((type: string, listener: (event: MessageEvent) => void) => {
        if (type === "message") runtimeMessage = listener;
      }),
    } as unknown as ServiceWorkerContainer;
    const fetchValue = vi.fn(async () => new Response(JSON.stringify({ schemaVersion: 1, assetVersion: latestVersion })));
    await expect(registerMissionControlServiceWorker({ serviceWorker }, fetchValue)).resolves.toMatchObject({
      status: "registered",
      updateWaiting: true,
      waitingAssetVersion: null,
    });
    expect(fetchValue).toHaveBeenCalledWith(MISSION_CONTROL_BUILD_DESCRIPTOR_PATH, {
      cache: "no-store",
      credentials: "same-origin",
    });
    expect(serviceWorker.register).toHaveBeenCalledWith(latestWorkerPath, { scope: "/" });
    expect(postMessage).toHaveBeenCalledWith({ type: MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE });
    dispatchBrowserWorkerMessage(runtimeMessage, waitingWorker, {
      type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
      assetVersion: latestVersion,
    });
    expect(getPwaBrowserRuntimeState()).toMatchObject({
      updateWaiting: true,
      waitingAssetVersion: latestVersion,
    });
    postMessage.mockClear();
    expect(requestPwaUpdateActivation(latestVersion)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith({ type: "ACTIVATE_UPDATE" });
  });

  it("uses exact Worker identities when controller and waiting script queries are stale", async () => {
    const staleControllerQuery = "3.0.0-graph-a100000000000000";
    const embeddedControllerVersion = "3.0.0-graph-b200000000000000";
    const waitingVersion = "3.0.0-graph-c300000000000000";
    const descriptorVersion = "3.0.0-graph-d400000000000000";
    const controller = {
      scriptURL: missionControlServiceWorkerPath(staleControllerQuery),
      postMessage: vi.fn(),
    } as unknown as ServiceWorker;
    const waiting = {
      scriptURL: missionControlServiceWorkerPath(staleControllerQuery),
      postMessage: vi.fn(),
    } as unknown as ServiceWorker;
    const updateFoundListeners: Array<() => void> = [];
    const mutableRegistration = {
      waiting: waiting as ServiceWorker | null,
      installing: null,
      addEventListener: vi.fn((type: string, listener: () => void) => {
        if (type === "updatefound") updateFoundListeners.push(listener);
      }),
    };
    const registration = mutableRegistration as unknown as ServiceWorkerRegistration;
    let runtimeMessage: ((event: MessageEvent) => void) | null = null;
    const serviceWorker = {
      controller,
      register: vi.fn(async () => registration),
      addEventListener: vi.fn((type: string, listener: (event: MessageEvent) => void) => {
        if (type === "message") runtimeMessage = listener;
      }),
    } as unknown as ServiceWorkerContainer;

    await registerMissionControlServiceWorker(
      { serviceWorker },
      vi.fn(async () => new Response(JSON.stringify({ schemaVersion: 1, assetVersion: descriptorVersion }))),
    );
    expect(getPwaBrowserRuntimeState()).toMatchObject({
      controlled: false,
      controllerAssetVersion: null,
      updateWaiting: true,
      waitingAssetVersion: null,
    });
    expect(requestPwaUpdateActivation(waitingVersion)).toBe(false);

    dispatchBrowserWorkerMessage(runtimeMessage, controller, {
      type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
      assetVersion: embeddedControllerVersion,
    });
    dispatchBrowserWorkerMessage(runtimeMessage, waiting, {
      type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
      assetVersion: waitingVersion,
    });
    expect(getPwaBrowserRuntimeState()).toMatchObject({
      controlled: true,
      controllerAssetVersion: embeddedControllerVersion,
      updateWaiting: true,
      waitingAssetVersion: waitingVersion,
    });
    expect(serviceWorker.register).toHaveBeenCalledWith(missionControlServiceWorkerPath(descriptorVersion), { scope: "/" });

    const supersedingVersion = "3.0.0-graph-e500000000000000";
    const supersedingWaiting = {
      scriptURL: missionControlServiceWorkerPath(staleControllerQuery),
      postMessage: vi.fn(),
    } as unknown as ServiceWorker;
    mutableRegistration.waiting = supersedingWaiting;
    updateFoundListeners[0]?.();
    expect(getPwaBrowserRuntimeState()).toMatchObject({
      updateWaiting: true,
      waitingAssetVersion: null,
    });
    expect(requestPwaUpdateActivation(waitingVersion)).toBe(false);
    dispatchBrowserWorkerMessage(runtimeMessage, supersedingWaiting, {
      type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
      assetVersion: supersedingVersion,
    });
    expect(getPwaBrowserRuntimeState().waitingAssetVersion).toBe(supersedingVersion);
    expect(requestPwaUpdateActivation(waitingVersion)).toBe(false);
    expect(requestPwaUpdateActivation(supersedingVersion)).toBe(true);
    expect(supersedingWaiting.postMessage).toHaveBeenLastCalledWith({ type: "ACTIVATE_UPDATE" });
  });

  it("extracts the exact hashed runtime asset set and refuses an unprobed durable store", async () => {
    expect(extractRuntimeAssetPathsFromShellHtml(`
      <link rel="stylesheet" href="/assets/index-B.css">
      <script type="module" src="/assets/index-A.js"></script>
      <script type="module" src="/assets/index-A.js"></script>
    `)).toEqual(["/assets/index-A.js", "/assets/index-B.css"]);
    await expect(probeMissionControlDurableStorage(null)).resolves.toBe(false);
  });

  it("resolves readiness only when an exact Mission Control controller agrees with an active ledger", () => {
    const activeVersion = "3.0.0-graph-aaaaaaaaaaaaaa14";
    const activeCacheName = assetCacheName(activeVersion);
    const controller = { scriptURL: `https://mission.test${missionControlServiceWorkerPath(activeVersion)}` };
    const activeState = parseMissionControlActivationStateText(JSON.stringify({
      schemaVersion: 1,
      phase: "active",
      activeCacheName,
      previousActiveCacheName: null,
      pendingCacheName: null,
    }));

    expect(missionControlControllerAssetVersion(controller)).toBe(activeVersion);
    expect(resolveMissionControlActiveControllerCacheName(activeVersion, activeState)).toBe(activeCacheName);
    expect(resolveMissionControlActiveControllerCacheName("3.0.0-graph-bbbbbbbbbbbbbb15", activeState)).toBeNull();
    expect(resolveMissionControlActiveControllerCacheName(activeVersion, parseMissionControlActivationStateText(JSON.stringify({
      schemaVersion: 1,
      phase: "pending",
      activeCacheName,
      previousActiveCacheName: null,
      pendingCacheName: assetCacheName("3.0.0-graph-bbbbbbbbbbbbbb15"),
    })))).toBeNull();
    expect(missionControlControllerAssetVersion({
      scriptURL: `${controller.scriptURL}&unexpected=true`,
    })).toBeNull();
  });

  it("requires writable local profile storage even when IndexedDB transactions succeed", async () => {
    const indexedDb = readyIndexedDbFactory();
    const values = new Map<string, string>();
    const readyStorage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
      removeItem: vi.fn((key: string) => { values.delete(key); }),
    };
    await expect(probeMissionControlDurableStorage(indexedDb.factory, readyStorage)).resolves.toBe(true);
    expect(values.size).toBe(0);

    const quotaBlockedStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); }),
      removeItem: vi.fn(),
    };
    await expect(probeMissionControlDurableStorage(indexedDb.factory, quotaBlockedStorage)).resolves.toBe(false);
    expect(indexedDb.open).toHaveBeenCalledTimes(2);
    expect(quotaBlockedStorage.setItem).toHaveBeenCalledTimes(1);
    expect(probeMissionControlProfileStorage(quotaBlockedStorage)).toBe(false);
  });

  it("settles IndexedDB capability probes when open or cleanup deletion throws synchronously", async () => {
    const openFailure = new DOMException("IndexedDB blocked", "SecurityError");
    const throwingOpen = vi.fn(() => { throw openFailure; });
    const throwingOpenFactory = {
      open: throwingOpen,
      deleteDatabase: vi.fn(),
    } as unknown as IDBFactory;
    await expect(probeMissionControlIndexedDbStorage(throwingOpenFactory)).resolves.toBe(false);
    expect(throwingOpen).toHaveBeenCalledTimes(1);

    const ready = readyIndexedDbFactory();
    const throwingDelete = vi.fn(() => { throw new DOMException("Delete blocked", "InvalidStateError"); });
    const throwingDeleteFactory = {
      open: ready.open,
      deleteDatabase: throwingDelete,
    } as unknown as IDBFactory;
    await expect(probeMissionControlIndexedDbStorage(throwingDeleteFactory)).resolves.toBe(true);
    expect(throwingDelete).toHaveBeenCalledTimes(1);

    const throwingClose = readyIndexedDbFactory({ closeFailure: new Error("close failed") });
    await expect(probeMissionControlIndexedDbStorage(throwingClose.factory)).resolves.toBe(true);

    const createObjectStore = vi.fn(() => { throw new DOMException("Upgrade blocked", "InvalidStateError"); });
    const abort = vi.fn(() => { throw new DOMException("Abort blocked", "InvalidStateError"); });
    const close = vi.fn(() => { throw new DOMException("Close blocked", "InvalidStateError"); });
    const upgradeOpen = vi.fn(() => {
      const request = {
        result: {
          objectStoreNames: { contains: vi.fn(() => false) },
          createObjectStore,
          close,
        },
        transaction: { abort },
        error: null,
        onerror: null,
        onblocked: null,
        onupgradeneeded: null,
        onsuccess: null,
      } as unknown as IDBOpenDBRequest;
      queueMicrotask(() => request.onupgradeneeded?.({} as IDBVersionChangeEvent));
      return request;
    });
    await expect(probeMissionControlIndexedDbStorage({
      open: upgradeOpen,
      deleteDatabase: vi.fn(),
    } as unknown as IDBFactory)).resolves.toBe(false);
    expect(createObjectStore).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("strictly resolves the latest no-store build descriptor with an offline current-build fallback", async () => {
    const latestVersion = "3.0.0-graph-4444444444444444";
    const text = JSON.stringify({ schemaVersion: 1, assetVersion: latestVersion });
    expect(parseMissionControlBuildDescriptorText(text)).toEqual({ schemaVersion: 1, assetVersion: latestVersion });
    expect(parseMissionControlBuildDescriptorText(JSON.stringify({
      schemaVersion: 1,
      assetVersion: latestVersion,
      unknown: true,
    }))).toBeNull();
    await expect(resolveMissionControlBuildAssetVersion(
      vi.fn(async () => new Response(text)),
    )).resolves.toBe(latestVersion);
    await expect(resolveMissionControlBuildAssetVersion(null)).resolves.toBe(MISSION_CONTROL_ASSET_VERSION);
  });

  it("accepts only the exact bounded transitive precache manifest for the current build", () => {
    const assets = [
      "/assets/index-A.js",
      "/assets/MissionControlOsPage-B.js",
      "/assets/dedicatedMissionWorker-C.js",
      "/assets/index-D.css",
    ];
    expect(MISSION_CONTROL_PRECACHE_MANIFEST_PATH).toBe(precacheManifestPath(MISSION_CONTROL_ASSET_VERSION));
    expect(parseMissionControlPrecacheManifestText(JSON.stringify({
      schemaVersion: 1,
      assetVersion: MISSION_CONTROL_ASSET_VERSION,
      assets,
    }))).toEqual({
      schemaVersion: 1,
      assetVersion: MISSION_CONTROL_ASSET_VERSION,
      assets: [...assets].sort(),
    });
    expect(parseMissionControlPrecacheManifestText(JSON.stringify({
      schemaVersion: 1,
      assetVersion: "stale-build",
      assets,
    }))).toBeNull();
    expect(parseMissionControlPrecacheManifestText(JSON.stringify({
      schemaVersion: 1,
      assetVersion: MISSION_CONTROL_ASSET_VERSION,
      assets: ["/assets/index-A.js", "/assets/index-A.js"],
    }))).toBeNull();
    expect(parseMissionControlPrecacheManifestText(JSON.stringify({
      schemaVersion: 1,
      assetVersion: MISSION_CONTROL_ASSET_VERSION,
      assets: ["/assets/../private.js"],
    }))).toBeNull();
  });

  it("observes a maximum-size graph without counting its two internal metadata records", () => {
    const assetVersion = "3.0.0-graph-fe00000000000000";
    const appPaths = [
      "/",
      "/index.html",
      "/manifest.webmanifest",
      "/mission-control-icon.svg",
      ...Array.from({ length: 508 }, (_, index) => `/assets/runtime-${index}.js`),
    ];
    const requests = [
      ...appPaths,
      precacheManifestPath(assetVersion),
      MISSION_CONTROL_INSTALL_STATE_KEY,
    ].map((path) => ({ url: `https://mission.test${path}` }));

    expect(missionControlObservableCachedAssetPaths(requests, assetVersion)).toEqual(appPaths);
    expect(missionControlObservableCachedAssetPaths([
      ...requests,
      { url: "https://mission.test/assets/overflow.js" },
    ], assetVersion)).toEqual([]);
  });

  it("surfaces registration failure instead of claiming offline readiness", async () => {
    const serviceWorker = {
      controller: null,
      register: vi.fn().mockRejectedValue(new Error("registration blocked")),
      addEventListener: vi.fn(),
    } as unknown as ServiceWorkerContainer;
    await expect(registerMissionControlServiceWorker({ serviceWorker }, null)).resolves.toMatchObject({
      status: "failed",
      error: "registration blocked",
    });
  });
});

async function productionWorkerSource(assetVersion: string): Promise<string> {
  return (await readFile("public/mission-control-sw.js", "utf8"))
    .replace(MISSION_CONTROL_ASSET_VERSION_PLACEHOLDER, assetVersion);
}

function dispatchBrowserWorkerMessage(
  listener: ((event: MessageEvent) => void) | null,
  source: ServiceWorker,
  data: unknown,
): void {
  if (!listener) throw new Error("Browser runtime message listener was not registered.");
  const event = new MessageEvent("message", { data });
  Object.defineProperty(event, "source", { configurable: true, value: source });
  listener(event);
}

type WorkerEvent = Record<string, unknown>;

interface EvaluatedProductionWorker {
  readonly listeners: Map<string, (event: WorkerEvent) => void>;
  readonly clientsClaim: ReturnType<typeof vi.fn>;
  readonly clientsMatchAll: ReturnType<typeof vi.fn>;
  readonly clientPostMessage: ReturnType<typeof vi.fn>;
  readonly skipWaiting: ReturnType<typeof vi.fn>;
  readonly activeWorkerPostMessage: ReturnType<typeof vi.fn>;
}

class WorkerCacheDouble {
  private readonly responses = new Map<string, Response>();
  private readonly putFailures = new Map<string, { remainingSuccessfulPuts: number; readonly error: Error }>();

  public async match(request: unknown): Promise<Response | undefined> {
    return this.responses.get(workerRequestPath(request))?.clone();
  }

  public async put(request: unknown, response: Response): Promise<void> {
    const path = workerRequestPath(request);
    const failure = this.putFailures.get(path);
    if (failure) {
      if (failure.remainingSuccessfulPuts === 0) {
        this.putFailures.delete(path);
        throw failure.error;
      }
      failure.remainingSuccessfulPuts -= 1;
    }
    this.responses.set(path, response.clone());
  }

  public async delete(request: unknown): Promise<boolean> {
    return this.responses.delete(workerRequestPath(request));
  }

  public failPutAfter(request: unknown, remainingSuccessfulPuts: number, error: Error): void {
    this.putFailures.set(workerRequestPath(request), { remainingSuccessfulPuts, error });
  }
}

class WorkerCacheStorageDouble {
  private readonly values = new Map<string, WorkerCacheDouble>();
  private readonly failedDeletes = new Set<string>();
  public readonly openedAssetCacheNames: string[] = [];
  public readonly deletedNames: string[] = [];

  public async keys(): Promise<string[]> {
    return [...this.values.keys()];
  }

  public async open(name: string): Promise<WorkerCacheDouble> {
    if (name.startsWith("physics-sandbox-os-assets-")) this.openedAssetCacheNames.push(name);
    const existing = this.values.get(name);
    if (existing) return existing;
    const created = new WorkerCacheDouble();
    this.values.set(name, created);
    return created;
  }

  public async delete(name: string): Promise<boolean> {
    this.deletedNames.push(name);
    if (this.failedDeletes.delete(name)) return false;
    return this.values.delete(name);
  }

  public failNextDelete(name: string): void {
    this.failedDeletes.add(name);
  }
}

async function evaluateProductionWorker(
  assetVersion: string,
  cacheStorage: WorkerCacheStorageDouble,
  fetchValue: (request: unknown) => Promise<Response>,
  options: {
    readonly activeAssetVersion?: string | null;
    readonly claimFailure?: Error;
    readonly matchAllFailure?: Error;
    readonly postMessageFailure?: Error;
    readonly skipWaitingFailure?: Error;
    readonly activeScriptUrlAssetVersion?: string;
  } = {},
): Promise<EvaluatedProductionWorker> {
  const source = await productionWorkerSource(assetVersion);
  const listeners = new Map<string, (event: WorkerEvent) => void>();
  const clientsClaim = vi.fn(async () => {
    if (options.claimFailure) throw options.claimFailure;
  });
  const clientPostMessage = vi.fn(() => {
    if (options.postMessageFailure) throw options.postMessageFailure;
  });
  const clientsMatchAll = vi.fn(async () => {
    if (options.matchAllFailure) throw options.matchAllFailure;
    return [{ postMessage: clientPostMessage }];
  });
  const skipWaiting = vi.fn(async () => {
    if (options.skipWaitingFailure) throw options.skipWaitingFailure;
  });
  const activeWorkerPostMessage = vi.fn((data: unknown, ports?: readonly MessagePort[]) => {
    if (!options.activeAssetVersion || !ports || ports.length !== 1 ||
        typeof data !== "object" || data === null || !("type" in data) ||
        data.type !== MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE) return;
    ports[0].postMessage({
      type: MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE,
      assetVersion: options.activeAssetVersion,
    });
  });
  Function("URL", "Response", "self", "caches", "fetch", source)(
    URL,
    Response,
    {
      location: {
        href: `https://mission.test/mission-control-sw.js?asset-version=${assetVersion}`,
        origin: "https://mission.test",
      },
      registration: {
        active: options.activeAssetVersion
          ? {
            scriptURL: `https://mission.test${missionControlServiceWorkerPath(
              options.activeScriptUrlAssetVersion ?? options.activeAssetVersion,
            )}`,
            postMessage: activeWorkerPostMessage,
          }
          : null,
      },
      clients: {
        claim: clientsClaim,
        matchAll: clientsMatchAll,
      },
      skipWaiting,
      addEventListener: (type: string, listener: (event: WorkerEvent) => void) => listeners.set(type, listener),
    },
    cacheStorage,
    fetchValue,
  );
  return { listeners, clientsClaim, clientsMatchAll, clientPostMessage, skipWaiting, activeWorkerPostMessage };
}

async function dispatchWorkerLifetimeEvent(
  worker: EvaluatedProductionWorker,
  type: "install" | "activate",
): Promise<void> {
  let work: Promise<unknown> | undefined;
  worker.listeners.get(type)?.({
    waitUntil: (candidate: Promise<unknown>) => { work = candidate; },
  });
  if (!work) throw new Error(`Worker did not register a ${type} lifetime promise.`);
  await work;
}

async function dispatchWorkerFetch(worker: EvaluatedProductionWorker, path: string): Promise<unknown> {
  let response: Promise<unknown> | undefined;
  worker.listeners.get("fetch")?.({
    request: { method: "GET", mode: "same-origin", url: `https://mission.test${path}` },
    respondWith: (candidate: Promise<unknown>) => { response = candidate; },
  });
  if (!response) throw new Error("Worker did not handle the versioned asset request.");
  return response;
}

async function dispatchWorkerMessage(worker: EvaluatedProductionWorker, data: unknown): Promise<void> {
  let work: Promise<unknown> | undefined;
  worker.listeners.get("message")?.({
    data,
    ports: [],
    source: null,
    waitUntil: (candidate: Promise<unknown>) => { work = candidate; },
  });
  if (work) await work;
}

function graphFetch(assetVersion: string, failedPath: string | null = null) {
  const runtimePaths = graphRuntimePaths(assetVersion);
  return vi.fn(async (request: unknown) => {
    const path = workerRequestPath(request);
    if (path === failedPath) return new Response("failed", { status: 503 });
    if (path === "/" || path === "/index.html") {
      return new Response(runtimePaths.map((runtimePath) => `<script src="${runtimePath}"></script>`).join("\n"));
    }
    if (runtimePaths.includes(path)) return new Response(`export const assetGraph = "${assetVersion}";`);
    return new Response(path === "/manifest.webmanifest" ? "{}" : "<svg></svg>");
  });
}

function graphRuntimePaths(assetVersion: string): string[] {
  return [
    `/assets/LazyPanel-${assetVersion}.js`,
    `/assets/dedicatedWorker-${assetVersion}.js`,
  ];
}

function assetCacheName(assetVersion: string): string {
  return `physics-sandbox-os-assets-${assetVersion}`;
}

async function populateCompleteLegacyGraphCache(
  cacheStorage: WorkerCacheStorageDouble,
  assetVersion: string,
): Promise<void> {
  const cache = await cacheStorage.open(assetCacheName(assetVersion));
  const fetchValue = graphFetch(assetVersion);
  for (const path of ["/", "/index.html", "/manifest.webmanifest", "/mission-control-icon.svg"]) {
    await cache.put(path, await fetchValue(path));
  }
  for (const path of graphRuntimePaths(assetVersion)) {
    await cache.put(path, await fetchValue(path));
  }
  await cache.put(precacheManifestPath(assetVersion), new Response(JSON.stringify({
    schemaVersion: 1,
    assetVersion,
    assets: graphRuntimePaths(assetVersion),
  })));
}

function workerRequestPath(request: unknown): string {
  if (typeof request === "string") return new URL(request, "https://mission.test").pathname;
  if (typeof request === "object" && request !== null && "url" in request && typeof request.url === "string") {
    return new URL(request.url, "https://mission.test").pathname;
  }
  throw new Error("Unsupported Worker cache request.");
}

function readyIndexedDbFactory(
  options: { readonly closeFailure?: Error } = {},
): { readonly factory: IDBFactory; readonly open: ReturnType<typeof vi.fn> } {
  const open = vi.fn(() => {
    const store = { put: vi.fn(), delete: vi.fn() };
    const transaction = {
      objectStore: vi.fn(() => store),
      oncomplete: null,
      onerror: null,
      onabort: null,
      error: null,
    } as unknown as IDBTransaction;
    const database = {
      objectStoreNames: { contains: vi.fn(() => true) },
      transaction: vi.fn(() => {
        queueMicrotask(() => transaction.oncomplete?.(new Event("complete")));
        return transaction;
      }),
      createObjectStore: vi.fn(),
      close: vi.fn(() => {
        if (options.closeFailure) throw options.closeFailure;
      }),
    } as unknown as IDBDatabase;
    const request = {
      result: database,
      error: null,
      onerror: null,
      onblocked: null,
      onupgradeneeded: null,
      onsuccess: null,
    } as unknown as IDBOpenDBRequest;
    queueMicrotask(() => request.onsuccess?.(new Event("success")));
    return request;
  });
  return {
    factory: { open, deleteDatabase: vi.fn() } as unknown as IDBFactory,
    open,
  };
}
