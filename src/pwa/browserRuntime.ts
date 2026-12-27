import {
  MISSION_CONTROL_BUILD_DESCRIPTOR_PATH,
  MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION,
  type MissionControlBuildDescriptor,
} from "./assetGraphVersion";

export const MISSION_CONTROL_ASSET_VERSION = readAssetVersionFromDocument();
export const MISSION_CONTROL_SERVICE_WORKER_PATH = missionControlServiceWorkerPath(MISSION_CONTROL_ASSET_VERSION);
export const MISSION_CONTROL_PRECACHE_MANIFEST_SCHEMA_VERSION = 1 as const;
export const MISSION_CONTROL_PRECACHE_MANIFEST_PATH = precacheManifestPath(MISSION_CONTROL_ASSET_VERSION);
export const MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME = "physics-sandbox-os-pwa-activation-state-v1";
export const MISSION_CONTROL_ACTIVATION_STATE_KEY = "/__physics-sandbox-os__/activation-state";
export const MISSION_CONTROL_INSTALL_STATE_KEY = "/__physics-sandbox-os__/install-state";
export const MISSION_CONTROL_ACTIVATION_STATE_SCHEMA_VERSION = 1 as const;
export const MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE = "MISSION_CONTROL_ACTIVATION_COMMITTED" as const;
export const MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE = "MISSION_CONTROL_WORKER_IDENTITY_REQUEST" as const;
export const MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE = "MISSION_CONTROL_WORKER_IDENTITY" as const;
const MAX_PRECACHE_ASSETS = 512;
const MISSION_CONTROL_ASSET_CACHE_PREFIX = "physics-sandbox-os-assets-";

export interface MissionControlPrecacheManifest {
  readonly schemaVersion: typeof MISSION_CONTROL_PRECACHE_MANIFEST_SCHEMA_VERSION;
  readonly assetVersion: string;
  readonly assets: readonly string[];
}

export type PwaBrowserRuntimeState =
  | { readonly status: "unsupported"; readonly controlled: false; readonly controllerAssetVersion: null; readonly activationCommitSequence: number; readonly runtimeRefreshSequence: number; readonly updateWaiting: false; readonly waitingAssetVersion: null; readonly error: null }
  | { readonly status: "registering"; readonly controlled: boolean; readonly controllerAssetVersion: string | null; readonly activationCommitSequence: number; readonly runtimeRefreshSequence: number; readonly updateWaiting: false; readonly waitingAssetVersion: null; readonly error: null }
  | { readonly status: "registered"; readonly controlled: boolean; readonly controllerAssetVersion: string | null; readonly activationCommitSequence: number; readonly runtimeRefreshSequence: number; readonly updateWaiting: boolean; readonly waitingAssetVersion: string | null; readonly error: null }
  | { readonly status: "failed"; readonly controlled: boolean; readonly controllerAssetVersion: string | null; readonly activationCommitSequence: number; readonly runtimeRefreshSequence: number; readonly updateWaiting: false; readonly waitingAssetVersion: null; readonly error: string };

export interface MissionControlActivationState {
  readonly schemaVersion: typeof MISSION_CONTROL_ACTIVATION_STATE_SCHEMA_VERSION;
  readonly phase: "active" | "pending";
  readonly activeCacheName: string | null;
  readonly previousActiveCacheName: string | null;
  readonly pendingCacheName: string | null;
}

type RuntimeListener = (state: PwaBrowserRuntimeState) => void;

let runtimeState: PwaBrowserRuntimeState = {
  status: "unsupported",
  controlled: false,
  controllerAssetVersion: null,
  activationCommitSequence: 0,
  runtimeRefreshSequence: 0,
  updateWaiting: false,
  waitingAssetVersion: null,
  error: null,
};
let activationCommitSequence = 0;
let runtimeRefreshSequence = 0;
let identifiedController: ServiceWorker | null = null;
let identifiedControllerAssetVersion: string | null = null;
let identifiedWaitingWorker: ServiceWorker | null = null;
let identifiedWaitingAssetVersion: string | null = null;
const listeners = new Set<RuntimeListener>();
let activeRegistration: ServiceWorkerRegistration | null = null;

export function getPwaBrowserRuntimeState(): PwaBrowserRuntimeState {
  return { ...runtimeState };
}

export function subscribePwaBrowserRuntime(listener: RuntimeListener): () => void {
  listeners.add(listener);
  listener(getPwaBrowserRuntimeState());
  return () => listeners.delete(listener);
}

export async function registerMissionControlServiceWorker(
  navigatorValue: Pick<Navigator, "serviceWorker"> | null = typeof navigator === "undefined" ? null : navigator,
  fetchValue: typeof fetch | null = typeof window === "undefined" || typeof window.fetch !== "function"
    ? null
    : window.fetch.bind(window),
): Promise<PwaBrowserRuntimeState> {
  if (!navigatorValue?.serviceWorker) {
    identifiedController = null;
    identifiedControllerAssetVersion = null;
    identifiedWaitingWorker = null;
    identifiedWaitingAssetVersion = null;
    publish({ status: "unsupported", controlled: false, controllerAssetVersion: null, activationCommitSequence, runtimeRefreshSequence, updateWaiting: false, waitingAssetVersion: null, error: null });
    return getPwaBrowserRuntimeState();
  }
  synchronizeIdentifiedController(navigatorValue.serviceWorker.controller);
  const registeringControllerVersion = currentIdentifiedControllerAssetVersion(navigatorValue.serviceWorker.controller);
  publish({
    status: "registering",
    controlled: registeringControllerVersion !== null,
    controllerAssetVersion: registeringControllerVersion,
    activationCommitSequence,
    runtimeRefreshSequence,
    updateWaiting: false,
    waitingAssetVersion: null,
    error: null,
  });
  try {
    const latestAssetVersion = await resolveMissionControlBuildAssetVersion(fetchValue);
    const serviceWorkerPath = missionControlServiceWorkerPath(latestAssetVersion);
    const registration = await navigatorValue.serviceWorker.register(serviceWorkerPath, { scope: "/" });
    activeRegistration = registration;
    const refresh = () => {
      synchronizeIdentifiedController(navigatorValue.serviceWorker.controller);
      synchronizeIdentifiedWaitingWorker(registration.waiting);
      const controllerAssetVersion = currentIdentifiedControllerAssetVersion(navigatorValue.serviceWorker.controller);
      publish({
        status: "registered",
        controlled: controllerAssetVersion !== null,
        controllerAssetVersion,
        activationCommitSequence,
        runtimeRefreshSequence,
        updateWaiting: registration.waiting !== null,
        waitingAssetVersion: currentIdentifiedWaitingAssetVersion(registration.waiting),
        error: null,
      });
    };
    const observedWorkerStateChanges = new WeakSet<ServiceWorker>();
    const observeWorkerStateChanges = (worker: ServiceWorker | null): void => {
      if (!worker || observedWorkerStateChanges.has(worker) || typeof worker.addEventListener !== "function") return;
      observedWorkerStateChanges.add(worker);
      worker.addEventListener("statechange", refreshController);
    };
    navigatorValue.serviceWorker.addEventListener("message", (event) => {
      const controller = navigatorValue.serviceWorker.controller;
      if (isWorkerIdentityMessage(event.data)) {
        if (controller !== null && event.source === controller) {
          identifiedController = controller;
          identifiedControllerAssetVersion = event.data.assetVersion;
        } else if (registration.waiting !== null && event.source === registration.waiting) {
          identifiedWaitingWorker = registration.waiting;
          identifiedWaitingAssetVersion = event.data.assetVersion;
        } else {
          return;
        }
        refresh();
        return;
      }
      if (controller !== null && event.source === controller && isActivationCommittedMessage(event.data)) {
        const knownAssetVersion = currentIdentifiedControllerAssetVersion(controller);
        if (knownAssetVersion !== null && event.data.assetVersion !== knownAssetVersion) return;
        identifiedController = controller;
        identifiedControllerAssetVersion = event.data.assetVersion;
        activationCommitSequence = advanceBoundedSequence(activationCommitSequence);
        refresh();
      }
    });
    const refreshController = () => {
      runtimeRefreshSequence = advanceBoundedSequence(runtimeRefreshSequence);
      refresh();
      observeWorkerStateChanges(registration.installing);
      observeWorkerStateChanges(registration.waiting);
      requestWorkerIdentity(navigatorValue.serviceWorker.controller);
      requestWorkerIdentity(registration.waiting);
    };
    registration.addEventListener("updatefound", () => {
      refreshController();
    });
    navigatorValue.serviceWorker.addEventListener("controllerchange", refreshController);
    refreshController();
  } catch (error) {
    activeRegistration = null;
    synchronizeIdentifiedController(navigatorValue.serviceWorker.controller);
    const controllerAssetVersion = currentIdentifiedControllerAssetVersion(navigatorValue.serviceWorker.controller);
    publish({
      status: "failed",
      controlled: controllerAssetVersion !== null,
      controllerAssetVersion,
      activationCommitSequence,
      runtimeRefreshSequence,
      updateWaiting: false,
      waitingAssetVersion: null,
      error: error instanceof Error ? error.message : "Service Worker registration failed.",
    });
  }
  return getPwaBrowserRuntimeState();
}

export function extractRuntimeAssetPathsFromShellHtml(html: string): string[] {
  if (typeof html !== "string" || html.length > 2_000_000) return [];
  return [...html.matchAll(/(?:src|href)=["'](\/assets\/[A-Za-z0-9._/-]+)["']/gu)]
    .map((match) => match[1])
    .filter((path, index, values) => values.indexOf(path) === index)
    .sort();
}

export function parseMissionControlPrecacheManifestText(
  text: string,
  expectedAssetVersion = MISSION_CONTROL_ASSET_VERSION,
): MissionControlPrecacheManifest | null {
  if (typeof text !== "string" || text.length > 256 * 1024 || !versionToken(expectedAssetVersion)) return null;
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!record(value) || !exactKeys(value, ["schemaVersion", "assetVersion", "assets"]) ||
      value.schemaVersion !== MISSION_CONTROL_PRECACHE_MANIFEST_SCHEMA_VERSION ||
      value.assetVersion !== expectedAssetVersion || !Array.isArray(value.assets) ||
      value.assets.length === 0 || value.assets.length > MAX_PRECACHE_ASSETS ||
      !value.assets.every(runtimeAssetPath) || new Set(value.assets).size !== value.assets.length ||
      !value.assets.some((path) => /\.(?:js|mjs)$/u.test(path))) {
    return null;
  }
  return {
    schemaVersion: MISSION_CONTROL_PRECACHE_MANIFEST_SCHEMA_VERSION,
    assetVersion: expectedAssetVersion,
    assets: [...value.assets].sort(),
  };
}

export function precacheManifestPath(assetVersion: string): string {
  if (!versionToken(assetVersion)) throw new Error("Mission Control precache manifest version is invalid.");
  return `/assets/catalog/mission-control-precache-${assetVersion}.json`;
}

export function missionControlControllerAssetVersion(
  controller: Pick<ServiceWorker, "scriptURL"> | null,
): string | null {
  if (!controller || typeof controller.scriptURL !== "string") return null;
  try {
    const url = new URL(controller.scriptURL, "https://mission-control.invalid");
    const values = url.searchParams.getAll("asset-version");
    if (url.pathname !== "/mission-control-sw.js" || url.hash !== "" || values.length !== 1 ||
        [...url.searchParams.keys()].some((key) => key !== "asset-version") || !versionToken(values[0])) {
      return null;
    }
    return values[0];
  } catch {
    return null;
  }
}

export function parseMissionControlActivationStateText(text: string): MissionControlActivationState | null {
  if (typeof text !== "string" || text.length > 4_096) return null;
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "phase", "activeCacheName", "previousActiveCacheName", "pendingCacheName",
  ]) || value.schemaVersion !== MISSION_CONTROL_ACTIVATION_STATE_SCHEMA_VERSION ||
      (value.phase !== "active" && value.phase !== "pending") ||
      (value.activeCacheName !== null && !missionControlAssetCacheName(value.activeCacheName)) ||
      (value.previousActiveCacheName !== null && !missionControlAssetCacheName(value.previousActiveCacheName)) ||
      (value.pendingCacheName !== null && !missionControlAssetCacheName(value.pendingCacheName))) return null;
  if (value.phase === "active") {
    if (value.activeCacheName === null || value.pendingCacheName !== null ||
        value.previousActiveCacheName === value.activeCacheName) return null;
  } else if (value.pendingCacheName === null || value.pendingCacheName === value.activeCacheName ||
      (value.previousActiveCacheName !== null &&
        (value.previousActiveCacheName === value.activeCacheName ||
          value.previousActiveCacheName === value.pendingCacheName))) {
    return null;
  }
  return {
    schemaVersion: MISSION_CONTROL_ACTIVATION_STATE_SCHEMA_VERSION,
    phase: value.phase,
    activeCacheName: value.activeCacheName,
    previousActiveCacheName: value.previousActiveCacheName,
    pendingCacheName: value.pendingCacheName,
  };
}

export function resolveMissionControlActiveControllerCacheName(
  controllerAssetVersion: string | null,
  activationState: MissionControlActivationState | null,
): string | null {
  if (!controllerAssetVersion || !versionToken(controllerAssetVersion) || activationState?.phase !== "active") return null;
  const expected = `${MISSION_CONTROL_ASSET_CACHE_PREFIX}${controllerAssetVersion}`;
  return activationState.activeCacheName === expected ? expected : null;
}

export function missionControlServiceWorkerPath(assetVersion: string): string {
  if (!versionToken(assetVersion)) throw new Error("Mission Control service Worker version is invalid.");
  return `/mission-control-sw.js?asset-version=${assetVersion}`;
}

export function parseMissionControlBuildDescriptorText(text: string): MissionControlBuildDescriptor | null {
  if (typeof text !== "string" || text.length > 4_096) return null;
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!record(value) || !exactKeys(value, ["schemaVersion", "assetVersion"]) ||
      value.schemaVersion !== MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION || !graphVersionToken(value.assetVersion)) {
    return null;
  }
  return {
    schemaVersion: MISSION_CONTROL_BUILD_DESCRIPTOR_SCHEMA_VERSION,
    assetVersion: value.assetVersion,
  };
}

export async function resolveMissionControlBuildAssetVersion(fetchValue: typeof fetch | null): Promise<string> {
  if (!fetchValue) return MISSION_CONTROL_ASSET_VERSION;
  try {
    const response = await fetchValue(MISSION_CONTROL_BUILD_DESCRIPTOR_PATH, {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return MISSION_CONTROL_ASSET_VERSION;
    return parseMissionControlBuildDescriptorText(await response.text())?.assetVersion ?? MISSION_CONTROL_ASSET_VERSION;
  } catch {
    return MISSION_CONTROL_ASSET_VERSION;
  }
}

export interface MissionControlLocalStorageProbe {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

let localStorageProbeSequence = 0;

export async function probeMissionControlDurableStorage(
  factory: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB,
  storage: MissionControlLocalStorageProbe | null = browserLocalStorage(),
): Promise<boolean> {
  const [indexedDbAvailable, localStorageAvailable] = await Promise.all([
    probeMissionControlIndexedDbStorage(factory),
    Promise.resolve(probeMissionControlProfileStorage(storage)),
  ]);
  return indexedDbAvailable && localStorageAvailable;
}

export async function probeMissionControlIndexedDbStorage(
  factory: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB,
): Promise<boolean> {
  if (!factory) return false;
  return new Promise((resolve) => {
    const databaseName = "physics-sandbox-os-capability-probe";
    let settled = false;
    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const closeDatabase = (database: IDBDatabase | null) => {
      if (!database) return;
      try { database.close(); } catch { /* capability probes must not surface cleanup exceptions */ }
    };
    let request: IDBOpenDBRequest;
    try {
      request = factory.open(databaseName, 1);
    } catch {
      finish(false);
      return;
    }
    request.onerror = () => finish(false);
    request.onblocked = () => finish(false);
    request.onupgradeneeded = () => {
      try {
        if (!request.result.objectStoreNames.contains("probe")) {
          request.result.createObjectStore("probe", { keyPath: "id" });
        }
      } catch {
        try { request.transaction?.abort(); } catch { /* best-effort rollback */ }
        let database: IDBDatabase | null = null;
        try { database = request.result; } catch { /* inaccessible failed upgrade result */ }
        closeDatabase(database);
        finish(false);
      }
    };
    request.onsuccess = () => {
      let database: IDBDatabase | null = null;
      try {
        database = request.result;
        if (settled) {
          closeDatabase(database);
          return;
        }
        const transaction = database.transaction("probe", "readwrite");
        const store = transaction.objectStore("probe");
        store.put({ id: "durability", value: 1 });
        store.delete("durability");
        transaction.oncomplete = () => {
          closeDatabase(database);
          try {
            factory.deleteDatabase(databaseName);
          } catch {
            // Cleanup failure cannot undo the completed read/write transaction.
          }
          finish(true);
        };
        transaction.onerror = () => { closeDatabase(database); finish(false); };
        transaction.onabort = () => { closeDatabase(database); finish(false); };
      } catch {
        closeDatabase(database);
        finish(false);
      }
    };
  });
}

export function probeMissionControlProfileStorage(
  storage: MissionControlLocalStorageProbe | null = browserLocalStorage(),
): boolean {
  if (!storage) return false;
  localStorageProbeSequence += 1;
  const key = `physics-sandbox-os:capability-probe:${Date.now()}:${localStorageProbeSequence}`;
  const value = `probe:${localStorageProbeSequence}`;
  let wrote = false;
  let roundTripped = false;
  try {
    if (storage.getItem(key) !== null) return false;
    storage.setItem(key, value);
    wrote = true;
    roundTripped = storage.getItem(key) === value;
  } catch {
    try { storage.removeItem(key); } catch { /* best-effort cleanup after a blocked or quota-failed write */ }
    return false;
  }
  try {
    storage.removeItem(key);
    return wrote && roundTripped && storage.getItem(key) === null;
  } catch {
    return false;
  }
}

function browserLocalStorage(): MissionControlLocalStorageProbe | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function requestPwaUpdateActivation(expectedAssetVersion: string): boolean {
  const waiting = activeRegistration?.waiting;
  if (!versionToken(expectedAssetVersion) || !waiting || waiting !== identifiedWaitingWorker ||
      identifiedWaitingAssetVersion !== expectedAssetVersion) return false;
  waiting.postMessage({ type: "ACTIVATE_UPDATE" });
  return true;
}

export function missionControlObservableCachedAssetPaths(
  requests: readonly { readonly url: string }[],
  assetVersion: string,
): string[] {
  if (!versionToken(assetVersion)) return [];
  const internalMetadataPaths = new Set([
    precacheManifestPath(assetVersion),
    MISSION_CONTROL_INSTALL_STATE_KEY,
  ]);
  const paths: string[] = [];
  for (const request of requests) {
    let path: string;
    try {
      path = new URL(request.url).pathname;
    } catch {
      continue;
    }
    if (internalMetadataPaths.has(path) || paths.includes(path)) continue;
    paths.push(path);
    if (paths.length > MAX_PRECACHE_ASSETS) return [];
  }
  return paths;
}

function publish(next: PwaBrowserRuntimeState): void {
  runtimeState = next;
  for (const listener of listeners) listener(getPwaBrowserRuntimeState());
}

function readAssetVersionFromDocument(): string {
  try {
    if (typeof document === "undefined") return "3.0.0-development";
    const value = document.querySelector<HTMLMetaElement>('meta[name="mission-control-asset-version"]')?.content;
    return value && graphVersionToken(value) ? value : "3.0.0-development";
  } catch {
    return "3.0.0-development";
  }
}

function advanceBoundedSequence(value: number): number {
  return value >= Number.MAX_SAFE_INTEGER ? 1 : value + 1;
}

function isActivationCommittedMessage(value: unknown): value is {
  readonly type: typeof MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE;
  readonly assetVersion: string;
} {
  return record(value) && exactKeys(value, ["type", "assetVersion"]) &&
    value.type === MISSION_CONTROL_ACTIVATION_COMMITTED_MESSAGE_TYPE && versionToken(value.assetVersion);
}

function isWorkerIdentityMessage(value: unknown): value is {
  readonly type: typeof MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE;
  readonly assetVersion: string;
} {
  return record(value) && exactKeys(value, ["type", "assetVersion"]) &&
    value.type === MISSION_CONTROL_WORKER_IDENTITY_MESSAGE_TYPE && versionToken(value.assetVersion);
}

function synchronizeIdentifiedController(controller: ServiceWorker | null): void {
  if (controller === identifiedController) return;
  identifiedController = null;
  identifiedControllerAssetVersion = null;
}

function currentIdentifiedControllerAssetVersion(controller: ServiceWorker | null): string | null {
  return controller !== null && controller === identifiedController ? identifiedControllerAssetVersion : null;
}

function synchronizeIdentifiedWaitingWorker(waiting: ServiceWorker | null): void {
  if (waiting === identifiedWaitingWorker) return;
  identifiedWaitingWorker = null;
  identifiedWaitingAssetVersion = null;
}

function currentIdentifiedWaitingAssetVersion(waiting: ServiceWorker | null): string | null {
  return waiting !== null && waiting === identifiedWaitingWorker ? identifiedWaitingAssetVersion : null;
}

function requestWorkerIdentity(worker: ServiceWorker | null): void {
  if (!worker) return;
  try {
    worker.postMessage({ type: MISSION_CONTROL_WORKER_IDENTITY_REQUEST_MESSAGE_TYPE });
  } catch {
    // Readiness remains unavailable until the controlling Worker identifies.
  }
}

function runtimeAssetPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= 512 && /^\/assets\/[A-Za-z0-9._/-]+$/u.test(value) &&
    /\.(?:js|mjs|css|png|svg|ico|webp|woff2?)$/u.test(value) && !value.split("/").some((part) => part === "." || part === "..");
}

function versionToken(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/u.test(value);
}

function missionControlAssetCacheName(value: unknown): value is string {
  return typeof value === "string" && value.startsWith(MISSION_CONTROL_ASSET_CACHE_PREFIX) &&
    versionToken(value.slice(MISSION_CONTROL_ASSET_CACHE_PREFIX.length));
}

function graphVersionToken(value: unknown): value is string {
  return typeof value === "string" && /^3\.0\.0-graph-[0-9a-f]{16}$/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}
