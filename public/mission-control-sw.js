/* global self, caches, URL, Response, fetch, MessageChannel, setTimeout, clearTimeout */
/* Physics Sandbox OS 3.0 Mission Control: asset-only offline shell. */
const CACHE_PREFIX = "physics-sandbox-os-assets-";
// The production build replaces this canonical placeholder with a digest of
// the complete emitted graph. Embedding it in the Worker script means the
// browser's normal update check detects a new build even when an older app
// shell still registers its prior query URL.
const ASSET_VERSION = "3.0.0-graph-0000000000000000";
if (!ASSET_VERSION || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(ASSET_VERSION)) {
  throw new Error("Mission Control service Worker requires a canonical asset-version token.");
}
const CACHE_NAME = `${CACHE_PREFIX}${ASSET_VERSION}`;
const BUILD_DESCRIPTOR_PATH = "/mission-control-build.json";
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/mission-control-icon.svg"];
const PRECACHE_MANIFEST_PATH = `/assets/catalog/mission-control-precache-${ASSET_VERSION}.json`;
const MAX_PRECACHE_ASSETS = 512;
// Keep the newly activated graph and the immediately preceding graph. Existing
// tabs may still request their prior build's hashed lazy chunks after activation.
const MAX_RETAINED_VERSION_CACHES = 2;
// While activation is pending, preserve the candidate, the browser's actual
// active graph, and that graph's immediate prior. The third graph disappears
// only after claim establishes a new actual active graph.
const MAX_PENDING_VERSION_CACHES = 3;
const ACTIVATION_STATE_CACHE_NAME = "physics-sandbox-os-pwa-activation-state-v1";
const ACTIVATION_STATE_KEY = "/__physics-sandbox-os__/activation-state";
const ACTIVATION_STATE_SCHEMA_VERSION = 1;
const INSTALL_STATE_KEY = "/__physics-sandbox-os__/install-state";
const INSTALL_STATE_SCHEMA_VERSION = 1;
const ACTIVATION_COMMITTED_MESSAGE_TYPE = "MISSION_CONTROL_ACTIVATION_COMMITTED";
const WORKER_IDENTITY_REQUEST_MESSAGE_TYPE = "MISSION_CONTROL_WORKER_IDENTITY_REQUEST";
const WORKER_IDENTITY_MESSAGE_TYPE = "MISSION_CONTROL_WORKER_IDENTITY";
const WORKER_IDENTITY_TIMEOUT_MS = 1_000;
const MUTABLE_PREFIXES = ["/api/", "/exports/", "/recovery/", "/user/", "/documents/", "/indexeddb/", "/script-history/", "/library-backups/"];

self.addEventListener("install", (event) => {
  event.waitUntil(installVersionedShell());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(activateVersionedShell());
});

self.addEventListener("message", (event) => {
  if (!isRecord(event.data) || Object.keys(event.data).length !== 1) return;
  if (event.data.type === "ACTIVATE_UPDATE") {
    event.waitUntil(activateInstalledUpdate());
    return;
  }
  if (event.data.type === WORKER_IDENTITY_REQUEST_MESSAGE_TYPE) {
    const response = { type: WORKER_IDENTITY_MESSAGE_TYPE, assetVersion: ASSET_VERSION };
    try {
      if (event.ports?.length === 1) event.ports[0].postMessage(response);
      else event.source?.postMessage(response);
    } catch {
      // Identity discovery is advisory; activation still verifies cache state.
    }
  }
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !canonicalSafePath(url.pathname)) return;
  if (url.pathname === BUILD_DESCRIPTOR_PATH && !url.search && !url.hash) {
    event.respondWith(fetchBuildDescriptorWithOfflineFallback(request));
    return;
  }
  if (url.pathname === "/favicon.ico" && !url.search && !url.hash) {
    event.respondWith(matchVersioned("/mission-control-icon.svg").then((cached) => cached || Response.error()));
    return;
  }
  if (url.search || url.hash || mutablePath(url.pathname)) return;
  if (request.mode === "navigate") {
    event.respondWith(matchVersioned("/").then((response) => response || Response.error()));
    return;
  }
  if (!cacheableAssetPath(url.pathname)) return;
  event.respondWith(matchVersioned(request).then((cached) => cached || Response.error()));
});

async function matchVersioned(request) {
  for (const cacheName of await retainedVersionCacheNames()) {
    const cache = await caches.open(cacheName);
    const match = await cache.match(request, { ignoreVary: true });
    if (match) return match;
  }
  return undefined;
}

async function retainedVersionCacheNames() {
  const available = new Set((await caches.keys()).filter(versionCacheName));
  let activationStateResult;
  try {
    activationStateResult = await readActivationState();
  } catch {
    // A hostile ledger blocks all mutation, but must not brick already-open
    // clients. Serve only this executing Worker's independently verified graph.
    return available.has(CACHE_NAME) && await completeVersionCache(CACHE_NAME) ? [CACHE_NAME] : [];
  }
  const activationState = activationStateResult.status === "valid" ? activationStateResult.value : null;
  const candidates = [CACHE_NAME];
  if (activationState) {
    const authorityCacheNames = activationState.phase === "pending"
      ? [activationState.pendingCacheName, activationState.activeCacheName]
      : [activationState.activeCacheName];
    const recoveredExecutingHistory = await resolveCorroboratedInstalledHistory(
      CACHE_NAME,
      authorityCacheNames.includes(CACHE_NAME) ? [] : authorityCacheNames,
    );
    if (recoveredExecutingHistory?.previousActiveCacheName) {
      candidates.push(recoveredExecutingHistory.previousActiveCacheName);
    }
  }
  if (activationState && activationState.activeCacheName !== CACHE_NAME) candidates.push(activationState.activeCacheName);
  if (activationState?.previousActiveCacheName) candidates.push(activationState.previousActiveCacheName);
  if (activationState?.phase === "pending") {
    const pendingPriorCacheName = await resolvePendingPreviousActiveCacheName(activationState);
    if (pendingPriorCacheName) candidates.push(pendingPriorCacheName);
  }
  const maximum = activationState?.phase === "pending"
    ? MAX_PENDING_VERSION_CACHES
    : MAX_RETAINED_VERSION_CACHES;
  return candidates
    .filter((name, index, names) => available.has(name) && names.indexOf(name) === index)
    .slice(0, maximum);
}

async function retainBoundedVersionCaches(cacheNames, maximum) {
  const retained = new Set(cacheNames);
  if (retained.size > maximum) {
    throw new Error("Mission Control offline cache retention exceeds its version bound.");
  }
  const names = await caches.keys();
  await Promise.all(names
    .filter((name) => versionCacheName(name) && !retained.has(name))
    .map((name) => caches.delete(name)));
  const remainingVersionCacheNames = (await caches.keys()).filter(versionCacheName);
  if (remainingVersionCacheNames.length > maximum ||
      remainingVersionCacheNames.some((name) => !retained.has(name))) {
    throw new Error("Mission Control could not enforce bounded offline cache retention.");
  }
}

async function fetchBuildDescriptorWithOfflineFallback(request) {
  try {
    const response = await fetch(request);
    if (response.ok && (response.type === "basic" || response.type === "default")) return response;
  } catch {
    // A controlled offline reload must not surface a failed-resource console
    // error for update metadata. The embedded graph remains authoritative
    // until a later network-first probe can observe a newer descriptor.
  }
  return new Response(JSON.stringify({ schemaVersion: 1, assetVersion: ASSET_VERSION }), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    },
  });
}

async function installVersionedShell() {
  const priorActiveCacheName = await registeredPriorActiveCacheName();
  try {
    await populateVersionedShell();
    await writeInstallState(priorActiveCacheName);
    await pruneSupersededWaitingVersionCaches(priorActiveCacheName);
  } catch (error) {
    // A failed install must never leave a partially populated cache that a
    // later activation could mistake for a previously usable asset graph.
    await caches.delete(CACHE_NAME);
    throw error;
  }
}

async function activateInstalledUpdate() {
  if (!await completeVersionCache(CACHE_NAME)) {
    throw new Error("Mission Control refused to activate an incomplete installed asset graph.");
  }
  const installState = await readInstallState();
  const activationState = await readActivationState();
  const priorHistory = await resolvePriorActivationHistory(installState, activationState);
  if (priorHistory.activeCacheName === CACHE_NAME) {
    throw new Error("Mission Control refused to replace the incumbent with its already-active graph.");
  }
  const pendingState = createPendingActivationState(priorHistory);
  await writeActivationState(pendingState);
  await retainBoundedVersionCaches([
    CACHE_NAME,
    priorHistory.activeCacheName,
    priorHistory.previousActiveCacheName,
  ].filter(Boolean), MAX_PENDING_VERSION_CACHES);
  await self.skipWaiting();
}

async function pruneSupersededWaitingVersionCaches(priorActiveCacheName) {
  let priorState;
  try {
    priorState = await readActivationState();
  } catch {
    // A malformed ledger is an activation blocker, never deletion authority.
    return;
  }
  if (priorState.status === "missing") {
    await pruneMarkedSupersededWaitingVersionCaches(priorActiveCacheName);
    return;
  }
  if (priorState.value.phase === "active" &&
      priorState.value.activeCacheName === CACHE_NAME) return;
  let priorHistory;
  try {
    priorHistory = await resolvePriorActivationHistory(
      { priorActiveCacheName },
      priorState,
    );
  } catch {
    // Missing/contradictory history remains ambiguity-safe until activation.
    return;
  }
  const retainedCacheNames = [
    CACHE_NAME,
    priorHistory.activeCacheName,
    priorHistory.previousActiveCacheName,
  ].filter(Boolean);
  await reconcileActivationStateBeforePruning(priorState.value, priorHistory, retainedCacheNames);
  await retainBoundedVersionCaches(retainedCacheNames, MAX_PENDING_VERSION_CACHES);
}

async function reconcileActivationStateBeforePruning(state, priorHistory, retainedCacheNames) {
  const retained = new Set(retainedCacheNames);
  const referenced = [
    state.activeCacheName,
    state.previousActiveCacheName,
    state.pendingCacheName,
  ].filter(Boolean);
  if (referenced.every((cacheName) => retained.has(cacheName))) return;
  if (priorHistory.activeCacheName === null) {
    throw new Error("Mission Control cannot reconcile an unbounded activation history without an active graph.");
  }
  await writeActivationState({
    schemaVersion: ACTIVATION_STATE_SCHEMA_VERSION,
    phase: "active",
    activeCacheName: priorHistory.activeCacheName,
    previousActiveCacheName: priorHistory.previousActiveCacheName,
    pendingCacheName: null,
  });
}

async function pruneMarkedSupersededWaitingVersionCaches(priorActiveCacheName) {
  if (priorActiveCacheName === null || !await completeVersionCache(priorActiveCacheName)) return;
  const names = (await caches.keys()).filter((name) =>
    versionCacheName(name) && name !== CACHE_NAME && name !== priorActiveCacheName,
  );
  const superseded = [];
  for (const cacheName of names) {
    const marker = await readInstallStateForCache(cacheName);
    if (marker.status === "valid" && marker.value.priorActiveCacheName === priorActiveCacheName) {
      superseded.push(cacheName);
    }
  }
  await Promise.all(superseded.map((cacheName) => caches.delete(cacheName)));
  const remaining = new Set(await caches.keys());
  if (superseded.some((cacheName) => remaining.has(cacheName))) {
    throw new Error("Mission Control could not prune superseded marked waiting asset graphs.");
  }
}

async function activateVersionedShell() {
  const installState = await readInstallState();
  const priorState = await readActivationState();
  const preparedPending = priorState.status === "valid" && priorState.value.phase === "pending" &&
    priorState.value.pendingCacheName === CACHE_NAME;
  const priorHistory = preparedPending
    ? await resolvePreparedPendingHistory(installState, priorState.value)
    : await resolvePriorActivationHistory(installState, priorState);
  if (priorHistory.activeCacheName === CACHE_NAME) {
    throw new Error("Mission Control candidate graph is already recorded as the active graph.");
  }
  // Installation success is not durable proof that the candidate graph is
  // still complete when explicit activation is requested. Re-verify it before
  // recording a transition, deleting any cache, or claiming any client.
  if (!await completeVersionCache(CACHE_NAME)) {
    throw new Error("Mission Control cannot activate an incomplete candidate offline asset graph.");
  }
  const pendingState = createPendingActivationState(priorHistory);
  const nextState = {
    schemaVersion: ACTIVATION_STATE_SCHEMA_VERSION,
    phase: "active",
    activeCacheName: CACHE_NAME,
    previousActiveCacheName: priorHistory.activeCacheName,
    pendingCacheName: null,
  };
  // Resolve and validate the prior active graph before deleting anything. A
  // first-ledger migration with ambiguous complete legacy graphs fails closed
  // instead of claiming clients with an invented cache history. Persist the
  // pending transition before retention or claim. If claim or the final ledger
  // write fails, a later Worker reconciles this record against registration.active
  // and deterministically keeps the graph that the browser actually activated.
  if (!preparedPending) await writeActivationState(pendingState);
  await retainBoundedVersionCaches([
    CACHE_NAME,
    priorHistory.activeCacheName,
    priorHistory.previousActiveCacheName,
  ].filter(Boolean), MAX_PENDING_VERSION_CACHES);
  await self.clients.claim();
  // Claim can make the candidate the browser's actual active graph before the
  // normal two-cache bound is durable. First rewrite the recoverable pending
  // record so an unpruned third cache can be inferred without being required.
  // If this write fails, the earlier pending record still names that cache.
  await writeActivationState({
    ...pendingState,
    previousActiveCacheName: null,
  });
  // Only publish an active ledger after its current + immediate-prior physical
  // bound is verified. A failed prune leaves a pending record that a later
  // Worker can reconcile against registration.active.
  await retainBoundedVersionCaches([
    CACHE_NAME,
    priorHistory.activeCacheName,
  ].filter(Boolean), MAX_RETAINED_VERSION_CACHES);
  await writeActivationState(nextState);
  await notifyActivationCommitted();
}

function createPendingActivationState(priorHistory) {
  return {
    schemaVersion: ACTIVATION_STATE_SCHEMA_VERSION,
    phase: "pending",
    activeCacheName: priorHistory.activeCacheName,
    previousActiveCacheName: priorHistory.previousActiveCacheName,
    pendingCacheName: CACHE_NAME,
  };
}

async function resolvePreparedPendingHistory(installState, state) {
  if (installState.priorActiveCacheName !== state.activeCacheName) {
    throw new Error("Mission Control prepared activation disagrees with its captured incumbent graph.");
  }
  if (state.activeCacheName !== null && !await completeVersionCache(state.activeCacheName)) {
    throw new Error("Mission Control cannot verify the prepared activation's incumbent graph.");
  }
  return {
    activeCacheName: state.activeCacheName,
    previousActiveCacheName: await resolvePendingPreviousActiveCacheName(state),
  };
}

async function notifyActivationCommitted() {
  try {
    const windowClients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windowClients) {
      try {
        client.postMessage({ type: ACTIVATION_COMMITTED_MESSAGE_TYPE, assetVersion: ASSET_VERSION });
      } catch {
        // A disappearing client must not invalidate an already committed graph.
      }
    }
  } catch {
    // Notification is advisory after claim + authoritative ledger commit. A
    // browser enumeration failure must never turn successful activation into
    // a split-brain failure.
  }
}

async function resolvePriorActivationHistory(installState, priorState) {
  if (priorState.status === "missing") {
    return {
      activeCacheName: await resolveFirstLedgerPriorCacheName(installState),
      previousActiveCacheName: null,
    };
  }
  const state = priorState.value;
  const captured = installState.priorActiveCacheName;
  if (state.phase === "active") {
    if (captured !== state.activeCacheName) {
      const recovered = await resolveCorroboratedInstalledHistory(captured, [state.activeCacheName]);
      if (recovered !== null) return recovered;
      throw new Error("Mission Control activation ledger disagrees with the captured prior active graph.");
    }
    if (!await completeVersionCache(state.activeCacheName)) {
      throw new Error("Mission Control cannot verify the ledger's prior active offline asset graph.");
    }
    if (state.previousActiveCacheName !== null && !await completeVersionCache(state.previousActiveCacheName)) {
      throw new Error("Mission Control cannot verify the ledger's retained prior offline asset graph.");
    }
    return {
      activeCacheName: state.activeCacheName,
      previousActiveCacheName: state.previousActiveCacheName,
    };
  }
  // A pending ledger is deliberately recoverable in either direction. The
  // browser's actual active registration decides whether the prior candidate
  // reached active control before its activation lifetime promise failed.
  if (captured === state.pendingCacheName) {
    if (!await completeVersionCache(state.pendingCacheName)) {
      throw new Error("Mission Control cannot verify the pending graph recorded as active by the browser.");
    }
    if (state.activeCacheName !== null && !await completeVersionCache(state.activeCacheName)) {
      throw new Error("Mission Control cannot verify the pending graph's immediate prior offline asset graph.");
    }
    return {
      activeCacheName: state.pendingCacheName,
      previousActiveCacheName: state.activeCacheName,
    };
  }
  if (captured === state.activeCacheName) {
    if (state.activeCacheName !== null && !await completeVersionCache(state.activeCacheName)) {
      throw new Error("Mission Control cannot verify the pending ledger's last active offline asset graph.");
    }
    return {
      activeCacheName: state.activeCacheName,
      previousActiveCacheName: await resolvePendingPreviousActiveCacheName(state),
    };
  }
  const recovered = await resolveCorroboratedInstalledHistory(captured, [
    state.pendingCacheName,
    state.activeCacheName,
  ]);
  if (recovered !== null) return recovered;
  throw new Error("Mission Control pending activation ledger disagrees with the browser's active graph.");
}

async function resolveCorroboratedInstalledHistory(capturedCacheName, authorityCacheNames) {
  if (capturedCacheName === null) return null;
  const authorities = new Set(authorityCacheNames.filter(Boolean));
  if (authorities.size === 0) return null;
  const chain = [];
  let currentCacheName = capturedCacheName;
  while (chain.length < MAX_PENDING_VERSION_CACHES) {
    if (chain.includes(currentCacheName) || !await completeVersionCache(currentCacheName)) return null;
    chain.push(currentCacheName);
    if (authorities.has(currentCacheName)) {
      return {
        activeCacheName: capturedCacheName,
        previousActiveCacheName: chain[1] ?? null,
      };
    }
    const installState = await readInstallStateForCache(currentCacheName);
    if (installState.status !== "valid" || installState.value.priorActiveCacheName === null) return null;
    currentCacheName = installState.value.priorActiveCacheName;
  }
  return null;
}

async function resolvePendingPreviousActiveCacheName(state) {
  if (state.previousActiveCacheName !== null) {
    if (!await completeVersionCache(state.previousActiveCacheName)) {
      throw new Error("Mission Control cannot verify the pending graph's retained prior offline asset graph.");
    }
    return state.previousActiveCacheName;
  }
  if (state.activeCacheName === null) return null;
  const activeInstallState = await readInstallStateForCache(state.activeCacheName);
  if (activeInstallState.status !== "valid") return null;
  const candidate = activeInstallState.value.priorActiveCacheName;
  if (candidate === null || candidate === state.pendingCacheName || candidate === CACHE_NAME) return null;
  const available = new Set((await caches.keys()).filter(versionCacheName));
  if (!available.has(candidate)) return null;
  if (!await completeVersionCache(candidate)) {
    throw new Error("Mission Control cannot verify the pending graph's retained prior offline asset graph.");
  }
  return candidate;
}

async function resolveFirstLedgerPriorCacheName(installState) {
  const versionCacheNames = (await caches.keys()).filter((name) => versionCacheName(name) && name !== CACHE_NAME);
  const completeCacheNames = [];
  for (const cacheName of versionCacheNames) {
    if (await completeVersionCache(cacheName)) completeCacheNames.push(cacheName);
  }
  if (installState.priorActiveCacheName !== null) {
    if (!completeCacheNames.includes(installState.priorActiveCacheName)) {
      throw new Error("Mission Control cannot verify the prior active offline asset graph.");
    }
    return installState.priorActiveCacheName;
  }
  if (completeCacheNames.length > 1) {
    throw new Error("Mission Control cannot safely choose between multiple complete legacy asset graphs.");
  }
  return completeCacheNames[0] ?? null;
}

async function registeredPriorActiveCacheName() {
  const activeWorker = self.registration?.active;
  if (!activeWorker) return null;
  const describedCacheName = await describeWorkerCacheName(activeWorker);
  if (describedCacheName !== null) return describedCacheName;
  // Migration fallback for an older incumbent that cannot answer the identity
  // protocol. A strict active ledger is authoritative; URL queries never are.
  try {
    const state = await readActivationState();
    return state.status === "valid" && state.value.phase === "active"
      ? state.value.activeCacheName
      : null;
  } catch {
    return null;
  }
}

async function describeWorkerCacheName(worker) {
  if (typeof MessageChannel !== "function" || typeof worker.postMessage !== "function") return null;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { channel.port1.close(); } catch { /* best-effort port cleanup */ }
      try { channel.port2.close(); } catch { /* best-effort port cleanup */ }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), WORKER_IDENTITY_TIMEOUT_MS);
    channel.port1.onmessage = (event) => {
      const value = event.data;
      if (!isRecord(value) || Object.keys(value).sort().join(",") !== "assetVersion,type" ||
          value.type !== WORKER_IDENTITY_MESSAGE_TYPE ||
          typeof value.assetVersion !== "string") {
        finish(null);
        return;
      }
      const cacheName = `${CACHE_PREFIX}${value.assetVersion}`;
      finish(cacheName !== CACHE_NAME && versionCacheName(cacheName) ? cacheName : null);
    };
    try {
      worker.postMessage({ type: WORKER_IDENTITY_REQUEST_MESSAGE_TYPE }, [channel.port2]);
    } catch {
      finish(null);
    }
  });
}

async function writeInstallState(priorActiveCacheName) {
  const cache = await caches.open(CACHE_NAME);
  await cache.put(INSTALL_STATE_KEY, new Response(JSON.stringify({
    schemaVersion: INSTALL_STATE_SCHEMA_VERSION,
    priorActiveCacheName,
  }), { headers: { "Content-Type": "application/json" } }));
}

async function readInstallState() {
  const result = await readInstallStateForCache(CACHE_NAME);
  if (result.status === "missing") throw new Error("Mission Control offline installation state is missing.");
  if (result.status === "malformed") throw new Error("Mission Control offline installation state is malformed.");
  return result.value;
}

async function readInstallStateForCache(cacheName) {
  try {
    const cache = await caches.open(cacheName);
    const response = await cache.match(INSTALL_STATE_KEY);
    if (!response) return { status: "missing" };
    const value = JSON.parse(await response.text());
    if (!isRecord(value) || Object.keys(value).sort().join(",") !== "priorActiveCacheName,schemaVersion" ||
        value.schemaVersion !== INSTALL_STATE_SCHEMA_VERSION ||
        (value.priorActiveCacheName !== null && !versionCacheName(value.priorActiveCacheName)) ||
        value.priorActiveCacheName === cacheName) {
      return { status: "malformed" };
    }
    return { status: "valid", value };
  } catch {
    return { status: "malformed" };
  }
}

async function completeVersionCache(cacheName) {
  if (!versionCacheName(cacheName)) return false;
  const assetVersion = cacheName.slice(CACHE_PREFIX.length);
  const manifestPath = `/assets/catalog/mission-control-precache-${assetVersion}.json`;
  const cache = await caches.open(cacheName);
  const response = await cache.match(manifestPath);
  if (!response) return false;
  try {
    const text = await response.text();
    if (text.length > 256 * 1024) return false;
    const value = JSON.parse(text);
    if (!isRecord(value) || Object.keys(value).sort().join(",") !== "assetVersion,assets,schemaVersion" ||
        value.schemaVersion !== 1 || value.assetVersion !== assetVersion || !Array.isArray(value.assets) ||
        value.assets.length === 0 || value.assets.length > MAX_PRECACHE_ASSETS ||
        !value.assets.every((path) => typeof path === "string" && path.startsWith("/assets/") && cacheableAssetPath(path)) ||
        new Set(value.assets).size !== value.assets.length ||
        !value.assets.some((path) => /\.(?:js|mjs)$/u.test(path))) return false;
    for (const path of [...SHELL, manifestPath, ...value.assets]) {
      if (!await cache.match(path)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function readActivationState() {
  const cache = await caches.open(ACTIVATION_STATE_CACHE_NAME);
  const response = await cache.match(ACTIVATION_STATE_KEY);
  if (!response) return { status: "missing" };
  try {
    const value = JSON.parse(await response.text());
    if (!validActivationState(value)) throw new Error("Mission Control offline activation state is malformed.");
    return { status: "valid", value };
  } catch {
    throw new Error("Mission Control offline activation state is malformed.");
  }
}

async function writeActivationState(value) {
  if (!validActivationState(value)) {
    throw new Error("Mission Control refused to write malformed offline activation state.");
  }
  const cache = await caches.open(ACTIVATION_STATE_CACHE_NAME);
  await cache.put(ACTIVATION_STATE_KEY, new Response(JSON.stringify(value), {
    headers: { "Content-Type": "application/json" },
  }));
}

function validActivationState(value) {
  if (!isRecord(value) || Object.keys(value).sort().join(",") !==
      "activeCacheName,pendingCacheName,phase,previousActiveCacheName,schemaVersion" ||
      value.schemaVersion !== ACTIVATION_STATE_SCHEMA_VERSION ||
      (value.phase !== "active" && value.phase !== "pending") ||
      (value.activeCacheName !== null && !versionCacheName(value.activeCacheName)) ||
      (value.previousActiveCacheName !== null && !versionCacheName(value.previousActiveCacheName)) ||
      (value.pendingCacheName !== null && !versionCacheName(value.pendingCacheName))) return false;
  if (value.phase === "active") {
    return value.activeCacheName !== null && value.pendingCacheName === null &&
      value.previousActiveCacheName !== value.activeCacheName;
  }
  return value.pendingCacheName !== null && value.pendingCacheName !== value.activeCacheName &&
    (value.previousActiveCacheName === null ||
      (value.previousActiveCacheName !== value.activeCacheName &&
        value.previousActiveCacheName !== value.pendingCacheName));
}

function versionCacheName(value) {
  return typeof value === "string" && value.startsWith(CACHE_PREFIX) &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(value.slice(CACHE_PREFIX.length));
}

function canonicalSafePath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes("?") || path.includes("#")) return false;
  let decoded;
  try { decoded = decodeURIComponent(path); } catch { return false; }
  return decoded === path && !decoded.split("/").some((part) => part === "." || part === "..") && !decoded.includes("\0");
}

function mutablePath(path) {
  const lower = path.toLowerCase();
  return MUTABLE_PREFIXES.some((prefix) => lower.startsWith(prefix)) ||
    (/\.(?:pslab|csv|tsv|json|jsonl|zip)$/u.test(lower) && !lower.startsWith("/assets/catalog/"));
}

function cacheableAssetPath(path) {
  const lower = path.toLowerCase();
  return SHELL.includes(path) || (/^\/assets\/[a-z0-9._/-]+$/u.test(lower) &&
    (/\.(?:js|mjs|css|png|svg|ico|webp|woff2?)$/u.test(lower) ||
      (lower.startsWith("/assets/catalog/") && lower.endsWith(".json"))));
}

async function populateVersionedShell() {
  const cache = await caches.open(CACHE_NAME);
  const queued = [...SHELL];
  const discovered = new Set(SHELL);
  const runtimeAssets = new Set();
  while (queued.length > 0) {
    const path = queued.shift();
    const response = await fetch(path, { cache: "no-store" });
    if (!response.ok || (response.type !== "basic" && response.type !== "default")) {
      throw new Error(`Mission Control offline asset '${path}' could not be fetched.`);
    }
    await cache.put(path, response.clone());
    if (!discoverableTextPath(path)) continue;
    const text = await response.text();
    for (const asset of extractAssetReferences(path, text)) {
      if (discovered.has(asset)) continue;
      if (discovered.size >= MAX_PRECACHE_ASSETS) {
        throw new Error("Mission Control offline asset graph exceeds its retention bound.");
      }
      discovered.add(asset);
      runtimeAssets.add(asset);
      queued.push(asset);
    }
  }
  const assets = [...runtimeAssets].sort();
  if (assets.length === 0 || !assets.some((path) => /\.(?:js|mjs)$/u.test(path))) {
    throw new Error("Mission Control offline installation did not discover an executable production asset graph.");
  }
  await cache.put(PRECACHE_MANIFEST_PATH, new Response(JSON.stringify({
    schemaVersion: 1,
    assetVersion: ASSET_VERSION,
    assets,
  }), { headers: { "Content-Type": "application/json" } }));
}

function discoverableTextPath(path) {
  return path === "/" || path.endsWith(".html") || path.endsWith(".js") || path.endsWith(".mjs") || path.endsWith(".css");
}

function extractAssetReferences(sourcePath, text) {
  if (typeof text !== "string" || text.length > 16 * 1024 * 1024) {
    throw new Error(`Mission Control offline asset '${sourcePath}' exceeds its discovery bound.`);
  }
  const references = [];
  const pattern = /(?:\/assets\/|\.{1,2}\/|assets\/)[A-Za-z0-9._/-]+\.(?:js|mjs|css|png|svg|ico|webp|woff2?)/gu;
  for (const match of text.matchAll(pattern)) {
    let path;
    try {
      path = match[0].startsWith("assets/")
        ? `/${match[0]}`
        : new URL(match[0], new URL(sourcePath, self.location.origin)).pathname;
    } catch {
      continue;
    }
    if (cacheableAssetPath(path) && !references.includes(path)) references.push(path);
  }
  return references;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
