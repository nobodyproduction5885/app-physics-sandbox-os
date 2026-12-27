import { describe, expect, it, vi } from "vitest";
import { cacheNameForVersion } from "./cachePolicy";
import { PwaInstallabilityController, type PwaInstallPromptEvent } from "./installability";
import { derivePwaOperatorState } from "./operatorState";
import { beginPwaCandidateInstall, beginPwaUpdateCheck, completePwaCandidateInstall, createPwaUpdateState } from "./updateState";

const NOW = "2026-08-27T18:00:00.000Z";
const GRAPH_A = "3.0.0-graph-aaaaaaaaaaaaaaaa";
const GRAPH_B = "3.0.0-graph-bbbbbbbbbbbbbbbb";

describe("productization PWA operator", () => {
  it("retains a browser install prompt only until explicit local choice and disposes listeners", async () => {
    const controller = new PwaInstallabilityController();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const disconnect = controller.connect(window);
    const prompt = vi.fn(async () => undefined);
    const event = new Event("beforeinstallprompt", { cancelable: true }) as PwaInstallPromptEvent;
    Object.defineProperties(event, {
      prompt: { value: prompt },
      userChoice: { value: Promise.resolve({ outcome: "accepted" as const }) },
    });
    window.dispatchEvent(event);
    expect(controller.snapshot()).toMatchObject({ status: "install-available", promptRetained: true });
    await expect(controller.prompt()).resolves.toMatchObject({ status: "installed", promptRetained: false });
    expect(prompt).toHaveBeenCalledTimes(1);
    disconnect();
    expect(add).toHaveBeenCalledWith("beforeinstallprompt", expect.any(Function));
    expect(remove).toHaveBeenCalledWith("beforeinstallprompt", expect.any(Function));
  });

  it("never reports a waiting candidate as active and distinguishes compatible, dirty, and incompatible states", () => {
    let update = createPwaUpdateState({ id: "update", currentAssetVersion: GRAPH_A, currentCacheName: cacheNameForVersion(GRAPH_A), activeDocumentSchemaVersion: 4, now: NOW });
    update = beginPwaUpdateCheck(update, NOW);
    update = beginPwaCandidateInstall(update, { assetVersion: GRAPH_B, cacheName: cacheNameForVersion(GRAPH_B), minimumDocumentSchemaVersion: 1, maximumDocumentSchemaVersion: 4 }, NOW);
    update = completePwaCandidateInstall(update, NOW);
    const compatible = operator(update, { waitingAssetVersion: GRAPH_B, updateWaiting: true });
    expect(compatible).toMatchObject({ phase: "waiting-compatible", activeControllerGraph: GRAPH_A, waitingGraph: GRAPH_B, candidateGraph: GRAPH_B });

    const dirty = operator({ ...update, blockedDirtyWorkspaceIds: ["workspace:dirty"] }, { waitingAssetVersion: GRAPH_B, updateWaiting: true });
    expect(dirty.phase).toBe("waiting-blocked-dirty");

    const incompatibleUpdate = {
      ...update,
      candidate: update.candidate && { ...update.candidate, compatible: false, compatibilityReason: "Schema 5 is unsupported." },
    };
    expect(operator(incompatibleUpdate, { waitingAssetVersion: GRAPH_B, updateWaiting: true }).phase).toBe("waiting-incompatible");
  });

  it("fails closed for controller/ledger mismatch, incomplete cache, interrupted install, and absent storage", () => {
    const update = createPwaUpdateState({ id: "update", currentAssetVersion: GRAPH_A, currentCacheName: cacheNameForVersion(GRAPH_A), activeDocumentSchemaVersion: 4, now: NOW });
    expect(operator(update, {}, GRAPH_B).phase).toBe("controller-ledger-mismatch");
    expect(operator(update, {}, GRAPH_A, false).phase).toBe("incomplete-cache");
    expect(operator({ ...update, interruptedInstall: true, phase: "failed", error: "interrupted" }).phase).toBe("recovery-required");
    expect(operator(update, {}, GRAPH_A, true, false).phase).toBe("storage-unavailable");
  });
});

function operator(
  update: ReturnType<typeof createPwaUpdateState>,
  runtimePatch: Partial<{ updateWaiting: boolean; waitingAssetVersion: string | null }> = {},
  ledger: string | null = GRAPH_A,
  cacheComplete = true,
  volatile = true,
) {
  return derivePwaOperatorState({
    installability: { status: "installed", promptRetained: false, sequence: 0 },
    runtime: {
      status: "registered",
      controlled: true,
      controllerAssetVersion: GRAPH_A,
      activationCommitSequence: 1,
      runtimeRefreshSequence: 1,
      updateWaiting: runtimePatch.updateWaiting ?? false,
      waitingAssetVersion: runtimePatch.waitingAssetVersion ?? null,
      error: null,
    },
    update,
    observation: {
      schemaVersion: 3,
      serviceWorkerControlled: true,
      activeCacheName: cacheNameForVersion(GRAPH_A),
      cachedAssetPaths: ["/index.html"],
      requiredRuntimeAssetPaths: ["/index.html"],
      runtimeAssetsComplete: cacheComplete,
      indexedDbStorageAvailable: volatile,
      indexedDbStorageProbe: volatile ? "passed" : "failed",
      localProfileStorageAvailable: volatile,
      localProfileStorageProbe: volatile ? "passed" : "failed",
      volatileSessionAvailable: volatile,
      observedAt: NOW,
    },
    offlineStatus: { state: cacheComplete ? "ready" : "degraded", shellAvailable: cacheComplete, durableDocumentsAvailable: volatile, missingAssetPaths: cacheComplete ? [] : ["/index.html"], reasons: [] },
    activeLedgerGraph: ledger,
    online: true,
  });
}
