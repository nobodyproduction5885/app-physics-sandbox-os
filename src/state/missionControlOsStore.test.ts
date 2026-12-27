import { beforeEach, describe, expect, it, vi } from "vitest";
import { validateWorkspaceLayout } from "../workspaces";
import { createCanonicalGuidedHohmannPlan, hashLabBookDocument } from "../labbooks";
import {
  createMissionArtifactDocument,
  createMissionArtifactRepository,
  type MissionArtifactDocument,
  type MissionArtifactRepository,
} from "../missions/persistence";
import {
  createEarthManeuverTimeline,
  createEarthTransferMissionPlanDocument,
  executeEarthTransferMission,
  planEarthTransferMission,
  qualifyEarthManeuverTimeline,
} from "../missions/ui";
import { validateMissionExecutionCheckpoint } from "../missions/execution";
import { createLabScriptEditorDocument } from "../labscript";
import {
  MemoryLabPackImportTarget,
  authoredLabBookLabPackAdapter,
  evidenceReportLabPackAdapter,
  exportLabPack,
  labScriptLabPackAdapter,
  type LabPackTargetDocument,
} from "../labpacks";
import {
  DEFAULT_MISSION_CONTROL_SCRIPT,
  missionControlActiveRepositoryDocument,
  missionControlLibraryDocumentAvailability,
  missionControlOsStorageKey,
  resetMissionControlOsStore,
  useMissionControlOsStore,
  type MissionControlPersistenceStorage
} from "./missionControlOsStore";

class MemoryStorage implements MissionControlPersistenceStorage {
  private readonly values = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

class DeferredReadPackTarget extends MemoryLabPackImportTarget {
  private nextReadStarted: (() => void) | null = null;
  private nextReadReleased: Promise<void> | null = null;

  public constructor(initial: readonly LabPackTargetDocument[]) {
    super(initial);
  }

  public deferNextRead(): { readonly started: Promise<void>; release(): void } {
    let signalStarted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    this.nextReadStarted = signalStarted;
    this.nextReadReleased = new Promise<void>((resolve) => { release = resolve; });
    return { started, release };
  }

  public override async readInventory() {
    const signalStarted = this.nextReadStarted;
    const released = this.nextReadReleased;
    this.nextReadStarted = null;
    this.nextReadReleased = null;
    if (signalStarted && released) {
      signalStarted();
      await released;
    }
    return super.readInventory();
  }
}

describe("Mission Control OS store", () => {
  beforeEach(() => {
    localStorage.clear();
    resetMissionControlOsStore();
  });

  it("searches the derived library and opens distinct authoritative documents in isolated tabs", () => {
    const store = useMissionControlOsStore.getState();
    store.setLibraryQuery("LabScript");
    const script = useMissionControlOsStore.getState().libraryResults[0]?.entry;
    expect(script).toMatchObject({ documentKind: "script", documentId: "mission-control-script-editor" });
    expect(store.openLibraryDocument(script!.documentKey)).toBe(true);
    expect(store.openLibraryDocument("immutable-catalog:book-guided-hohmann")).toBe(true);

    const next = useMissionControlOsStore.getState();
    expect(next.workspaceLayout.tabs).toHaveLength(3);
    expect(next.workspaceLayout.tabs.map((tab) => tab.document?.id)).toEqual([
      "mission-plan:earth-hohmann",
      "mission-control-script-editor",
      "book-guided-hohmann"
    ]);
    expect(new Set(next.workspaceLayout.tabs.map((tab) => tab.sessionGeneration)).size).toBe(1);
    expect(next.workspaceLayout.activeTabId).toBe("tab:immutable-catalog:book-guided-hohmann");
    expect(next.selectedSection).toBe("books");

    store.toggleLibraryPin(script!.documentKey);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === script!.documentKey)?.pinned).toBe(true);
  });

  it("centrally rejects cross-kind workspace documents", () => {
    const layout = useMissionControlOsStore.getState().workspaceLayout;
    const corrupted = {
      ...layout,
      tabs: layout.tabs.map((tab) => ({ ...tab, workspaceType: "script" as const }))
    };
    expect(validateWorkspaceLayout(corrupted)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/incompatible/u)
    });
  });

  it("dry-runs and commits LabScript once while assertion failures expose no partial state", async () => {
    const store = useMissionControlOsStore.getState();
    const initialAuthorityHash = store.scriptAuthority.authorityHash;
    expect(store.analyzeScript()).toBe(true);
    expect(useMissionControlOsStore.getState().scriptDryRun).toMatchObject({ operationCount: 6 });

    const completed = await store.executeScript();
    expect(completed?.error).toBeNull();
    expect(completed).toMatchObject({ status: "completed", operationsApplied: 6, resultingRevision: 1 });
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptAuthority: {
        missionPlanId: "mission-plan:earth-hohmann",
        commandCount: 5,
        bodyCount: 1,
        checkpointCount: 1,
        reportCount: 1,
      },
      scriptAuthorityRevision: 1
    });
    const committedAuthority = useMissionControlOsStore.getState().scriptAuthority;
    expect(committedAuthority.authorityHash).not.toBe(initialAuthorityHash);
    expect(committedAuthority.declaredBodies).toEqual([
      expect.objectContaining({ id: "mission-probe", mass: 1, fixed: false }),
    ]);
    expect(committedAuthority.checkpoints[0]).toMatchObject({
      id: "after-run",
      missionPlanId: committedAuthority.missionPlanId,
      checkpointHash: committedAuthority.baselineCheckpoint.hash,
    });
    expect(committedAuthority.reports[0]).toMatchObject({
      id: "report-1",
      format: "json",
      sourceCheckpointHash: committedAuthority.baselineCheckpoint.hash,
    });
    expect(validateMissionExecutionCheckpoint(
      committedAuthority.baselineCheckpoint,
      committedAuthority.missionInput,
    )).toMatchObject({ ok: true });

    store.updateScriptSource(DEFAULT_MISSION_CONTROL_SCRIPT
      .replace('body {action: "create"', 'body {action: "replace"')
      .replace('id: "after-run"', 'id: "after-run-2"')
      .replace("value: 4", "value: 999"));
    const failed = await store.executeScript();
    expect(failed).toMatchObject({ status: "assertion-failed" });
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptAuthority: { commandCount: 5, authorityHash: committedAuthority.authorityHash },
      scriptAuthorityRevision: 1
    });
    expect(useMissionControlOsStore.getState().scriptEditor.runHistory).toHaveLength(2);

    store.updateScriptSource("labscript 1;\nrun {");
    await expect(store.executeScript()).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptAuthority: { commandCount: 5, authorityHash: committedAuthority.authorityHash },
      scriptAuthorityRevision: 1
    });
  });

  it("retains bounded export evidence and rejects excessive or stale transactions without partial authority", async () => {
    const store = useMissionControlOsStore.getState();
    const initial = store.scriptAuthority;
    store.updateScriptSource(DEFAULT_MISSION_CONTROL_SCRIPT.replace(
      'report {id: "report-1", format: "json"};',
      'export {id: "pack-1", kind: "lab-pack"};',
    ));
    await expect(store.executeScript()).resolves.toMatchObject({ status: "completed" });
    const exportedAuthority = useMissionControlOsStore.getState().scriptAuthority;
    expect(exportedAuthority.exports).toEqual([expect.objectContaining({ id: "pack-1", kind: "lab-pack" })]);
    expect(exportedAuthority).not.toEqual(initial);
    expect(useMissionControlOsStore.getState().scriptAuthorityRevision).toBe(1);

    const units = DEFAULT_MISSION_CONTROL_SCRIPT.split("\n")[2];
    const excessiveReports = Array.from({ length: 513 }, (_, index) =>
      `report {id: "report-${index}", format: "json"};`).join("\n");
    store.updateScriptSource(`labscript 1;\n${units}\n${excessiveReports}`);
    await expect(store.executeScript()).resolves.toBeNull();
    expect(useMissionControlOsStore.getState().scriptAuthority).toEqual(exportedAuthority);

    resetMissionControlOsStore();
    const fresh = useMissionControlOsStore.getState();
    const freshInitial = fresh.scriptAuthority;
    fresh.updateScriptSource(DEFAULT_MISSION_CONTROL_SCRIPT);
    const pending = fresh.executeScript();
    useMissionControlOsStore.setState({ scriptAuthorityRevision: 1 });
    await expect(pending).resolves.toBeNull();
    expect(useMissionControlOsStore.getState().scriptAuthority).toEqual(freshInitial);
    expect(useMissionControlOsStore.getState().scriptEditor.runHistory).toEqual([]);
    expect(useMissionControlOsStore.getState().lastScriptEvidence).toBeNull();
  });

  it("detaches a compiled LabScript transaction when its exact profile context changes", async () => {
    const storage = new MemoryStorage();
    const initial = useMissionControlOsStore.getState();
    const inventoryBefore = initial.packInventoryDocuments;
    const pending = initial.executeScript();

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-b")).toBe(true);
    const profileB = useMissionControlOsStore.getState();
    expect(profileB.activeProfileId).toBe("profile-b");
    expect(profileB.activePersistenceStorage).toBe(storage);

    await expect(pending).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: storage,
      scriptAuthorityRevision: 0,
      lastScriptEvidence: null,
      packInventoryDocuments: inventoryBefore,
    });
    expect(useMissionControlOsStore.getState().scriptEditor.runHistory).toEqual([]);
  });

  it("does not commit or append evidence compiled from a superseded editor source", async () => {
    const store = useMissionControlOsStore.getState();
    const pending = store.executeScript();
    const replacementSource = DEFAULT_MISSION_CONTROL_SCRIPT.replace("seed: 42", "seed: 43");
    store.updateScriptSource(replacementSource);

    await expect(pending).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptAuthorityRevision: 0,
      lastScriptEvidence: null,
    });
    expect(useMissionControlOsStore.getState().scriptEditor.current.source).toBe(replacementSource);
    expect(useMissionControlOsStore.getState().scriptEditor.runHistory).toEqual([]);
  });

  it("evaluates declarative extensions with disclosed unavailable behavior", () => {
    const store = useMissionControlOsStore.getState();
    store.evaluateBuiltInExtension(10, 2);
    expect(useMissionControlOsStore.getState().extensionEvaluation).toMatchObject({
      status: "available",
      value: 5
    });
    store.evaluateBuiltInExtension(10, 0);
    expect(useMissionControlOsStore.getState().extensionEvaluation).toMatchObject({
      status: "unavailable",
      value: null
    });
  });

  it("requires real retained mission evidence before completing a guided scientific step", async () => {
    const store = useMissionControlOsStore.getState();
    const sourceBookHash = hashLabBookDocument(store.guidedBook);
    const exported = store.exportGuidedPack();
    expect(exported.filename).toMatch(/\.pslab$/u);
    expect(exported.integrityNotice).toMatch(/not.*authentic/u);
    await expect(store.stagePackImport()).resolves.toBe(true);
    expect(useMissionControlOsStore.getState().stagedPack).toMatchObject({ readyToCommit: true });
    const committed = await store.commitPackImport();
    expect(committed, `${useMissionControlOsStore.getState().packStatus} | ${useMissionControlOsStore.getState().persistenceStatus}`).toBe(true);
    expect(useMissionControlOsStore.getState().importedPackDocuments).toBe(0);
    expect(useMissionControlOsStore.getState().packInventoryDocuments).toHaveLength(3);

    await expect(store.advanceGuidedBook()).resolves.toBe(true);
    await expect(store.advanceGuidedBook()).resolves.toBe(false);
    expect(useMissionControlOsStore.getState().learnerProgress.stepStates[1]).toMatchObject({
      status: "available",
      explanation: "Required event evidence is unavailable."
    });

    useMissionControlOsStore.setState({ guidedEvidenceRepository: await repositoryWithApoapsisEvidence() });
    await expect(useMissionControlOsStore.getState().advanceGuidedBook()).resolves.toBe(true);
    await expect(useMissionControlOsStore.getState().advanceGuidedBook()).resolves.toBe(true);
    const learned = useMissionControlOsStore.getState();
    expect(learned.learnerProgress.revision).toBe(4);
    expect(learned.learnerProgress.stepStates.map((step) => step.status)).toEqual([
      "acknowledged",
      "completed",
      "acknowledged"
    ]);
    expect(hashLabBookDocument(learned.guidedBook)).toBe(sourceBookHash);

    useMissionControlOsStore.setState({ guidedEvidenceRepository: await repositoryWithExecutedMission() });
    const report = await store.buildTraceableReport();
    expect(report).not.toBeNull();
    if (!report) return;
    expect(report.references[0]).toMatchObject({ kind: "mission-artifact" });
    expect(report.references[0].documentId).toBe("artifact:execution:random-report");
    expect(useMissionControlOsStore.getState().reportStatus).toMatch(/newest compatible completed execution/u);
    const csv = store.renderReport("csv");
    expect(csv?.content).toContain("source_hashes");
    expect(csv?.content).toContain(report.references[0].hash);
    expect(csv?.reportHash).toMatch(/^fnv1a32:/u);
  });

  it("selects the newest strictly validated compatible execution deterministically and rejects unsafe candidates", async () => {
    const older = await completedEarthMissionArtifacts({
      key: "older",
      missionPlanId: "mission-plan:report-older",
      executionId: "mission-execution:report-older",
      timestamp: "2026-08-16T12:00:00.000Z",
    });
    const tiedA = await completedEarthMissionArtifacts({
      key: "a",
      missionPlanId: "mission-plan:report-a",
      executionId: "mission-execution:report-a",
      timestamp: "2026-08-16T13:00:00.000Z",
    });
    const tiedB = await completedEarthMissionArtifacts({
      key: "b",
      missionPlanId: "mission-plan:report-b",
      executionId: "mission-execution:report-b",
      timestamp: "2026-08-16T13:00:00.000Z",
    });
    const wrongPlan = await completedEarthMissionArtifacts({
      key: "wrong-plan",
      missionPlanId: "mission-plan:report-wrong",
      executionId: "mission-execution:report-wrong-plan",
      timestamp: "2026-08-16T14:00:00.000Z",
      targetRadiusKilometres: 8_000,
    });
    const wrongExecution = await completedEarthMissionArtifacts({
      key: "wrong-execution",
      missionPlanId: "mission-plan:report-wrong",
      executionId: "mission-execution:report-wrong-definition",
      timestamp: "2026-08-16T14:00:00.000Z",
      targetRadiusKilometres: 12_000,
    });
    const cancelled = await cancelledEarthMissionArtifacts({
      key: "cancelled",
      missionPlanId: "mission-plan:report-cancelled",
      executionId: "mission-execution:report-cancelled",
      timestamp: "2026-08-16T15:00:00.000Z",
    });
    const malformed = {
      ...wrongExecution[1],
      id: "artifact:execution:malformed-newest",
      payloadHash: "fnv1a32:forged",
      updatedAt: "2026-08-16T16:00:00.000Z",
    } as MissionArtifactDocument;
    const unsafeCandidates = [
      malformed,
      wrongPlan[0],
      wrongExecution[1],
      ...cancelled,
    ];
    const repository = repositoryFromArtifacts([
      malformed,
      tiedB[1],
      wrongExecution[1],
      older[0],
      cancelled[1],
      tiedA[0],
      wrongPlan[0],
      tiedB[0],
      older[1],
      cancelled[0],
      tiedA[1],
    ]);
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });

    const report = await useMissionControlOsStore.getState().buildTraceableReport();
    expect(report?.references[0]).toMatchObject({
      kind: "mission-artifact",
      documentId: "artifact:execution:a",
      hash: tiedA[1].payloadHash,
    });
    expect(useMissionControlOsStore.getState().reportStatus).toContain("artifact:execution:a");

    useMissionControlOsStore.setState({ guidedEvidenceRepository: repositoryFromArtifacts(unsafeCandidates) });
    const fallback = await useMissionControlOsStore.getState().buildTraceableReport();
    expect(fallback?.references[0]).toMatchObject({
      kind: "mission-plan",
      documentId: useMissionControlOsStore.getState().scriptAuthority.missionPlanId,
    });
    expect(useMissionControlOsStore.getState().reportStatus).toMatch(
      /No compatible strictly validated completed mission execution.*makes no numerical execution claim/u,
    );
  });

  it("fails closed instead of scanning an unbounded retained artifact inventory", async () => {
    const pair = await completedEarthMissionArtifacts({
      key: "bounded",
      missionPlanId: "mission-plan:report-bounded",
      executionId: "mission-execution:report-bounded",
      timestamp: "2026-08-16T12:00:00.000Z",
    });
    useMissionControlOsStore.setState({
      guidedEvidenceRepository: repositoryFromArtifacts(Array.from({ length: 513 }, () => pair[0])),
    });
    await expect(useMissionControlOsStore.getState().buildTraceableReport()).resolves.toBeNull();
    expect(useMissionControlOsStore.getState().reportStatus).toMatch(/bounded 512-artifact report scan/u);
  });

  it("opens validated kinds without specialized editors in an isolated read-only repository inspector", () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(missionControlLibraryDocumentAvailability("comparison")).toEqual({ available: true, reason: null });
    expect(missionControlLibraryDocumentAvailability("extension")).toEqual({ available: true, reason: null });
    expect(store.openLibraryDocument("extension:builtin.speed")).toBe(true);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs).toHaveLength(2);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.at(-1)).toMatchObject({
      workspaceType: "library",
      document: { kind: "repository", id: "builtin.speed", repositoryId: "repository:extension" },
    });
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "extension",
      id: "builtin.speed",
      contentHash: expect.stringMatching(/^fnv1a32:/u),
    });
    expect(useMissionControlOsStore.getState().selectedSection).toBe("library");
    expect(useMissionControlOsStore.getState().libraryStatus).toMatch(/read-only repository inspector/u);
    expect(store.openLibraryDocument("comparison:missing")).toBe(false);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.some((entry) => entry.documentKind === "comparison")).toBe(false);

    expect(store.persistShell(storage, "inspector-profile")).toBe(true);
    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "inspector-profile")).toBe(true);
    expect(useMissionControlOsStore.getState().selectedSection).toBe("library");
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "extension",
      id: "builtin.speed",
    });
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.at(-1)?.document).toEqual({
      kind: "repository",
      id: "builtin.speed",
      repositoryId: "repository:extension",
    });
  });

  it("durably restores LabScript authority, run history, and committed Lab Pack inventory", async () => {
    const storage = new MemoryStorage();
    const marker = "# persisted-authority-marker\n";
    const store = useMissionControlOsStore.getState();
    store.updateScriptSource(`${marker}${DEFAULT_MISSION_CONTROL_SCRIPT}`);
    await expect(store.executeScript()).resolves.toMatchObject({ status: "completed" });
    store.exportGuidedPack();
    await expect(store.stagePackImport()).resolves.toBe(true);
    const committed = await store.commitPackImport();
    expect(committed, `${useMissionControlOsStore.getState().packStatus} | ${useMissionControlOsStore.getState().persistenceStatus}`).toBe(true);
    expect(store.persistShell(storage, "durable-profile")).toBe(true);

    resetMissionControlOsStore();
    const restored = useMissionControlOsStore.getState();
    expect(restored.restoreShell(storage, "durable-profile")).toBe(true);
    const next = useMissionControlOsStore.getState();
    expect(next.scriptEditor.current.source).toContain(marker.trim());
    expect(next.scriptEditor.runHistory).toHaveLength(1);
    expect(next.scriptAuthority).toMatchObject({
      missionPlanId: "mission-plan:earth-hohmann",
      commandCount: 5,
      checkpointCount: 1,
      reportCount: 1,
    });
    expect(next.scriptAuthorityRevision).toBe(1);
    expect(next.lastScriptEvidence).toMatchObject({ status: "completed" });
    expect(next.importedPackDocuments).toBe(0);
    await expect(next.packTarget.readInventory()).resolves.toMatchObject({ documents: expect.arrayContaining([expect.objectContaining({ id: "book-guided-hohmann" })]) });
  });

  it("atomically rejects hash-inconsistent persisted LabScript mission authority", async () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    await expect(store.executeScript()).resolves.toMatchObject({ status: "completed" });
    expect(store.persistShell(storage, "tampered-authority")).toBe(true);
    const key = missionControlOsStorageKey("tampered-authority");
    const tampered = JSON.parse(storage.getItem(key)!) as {
      scriptAuthority: { commandCount: number };
    };
    tampered.scriptAuthority.commandCount += 1;
    storage.setItem(key, JSON.stringify(tampered));

    resetMissionControlOsStore();
    const before = useMissionControlOsStore.getState().scriptAuthority;
    expect(useMissionControlOsStore.getState().restoreShell(storage, "tampered-authority")).toBe(false);
    expect(useMissionControlOsStore.getState().scriptAuthority).toEqual(before);
    expect(useMissionControlOsStore.getState().persistenceStatus).toMatch(/counts|authority/iu);
  });

  it("namespaces persistence and atomically rejects cross-profile, stale-id, and cross-kind restores", () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(store.openLibraryDocument("labscript:mission-control-script-editor")).toBe(true);
    store.selectSection("script");
    expect(store.persistShell(storage, "profile-a")).toBe(true);
    expect(storage.getItem(missionControlOsStorageKey("profile-a"))).not.toBeNull();
    expect(storage.getItem(missionControlOsStorageKey("profile-b"))).toBeNull();

    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-b")).toBe(false);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs).toHaveLength(1);
    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-a")).toBe(true);
    expect(useMissionControlOsStore.getState().selectedSection).toBe("script");
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs).toHaveLength(2);

    const key = missionControlOsStorageKey("profile-a");
    const valid = JSON.parse(storage.getItem(key)!) as {
      workspaceLayout: { tabs: Array<{ workspaceType: string; document: { id: string } | null }> };
    };
    valid.workspaceLayout.tabs[1].document!.id = "missing-script";
    storage.setItem(key, JSON.stringify(valid));
    const beforeStale = useMissionControlOsStore.getState().workspaceLayout;
    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-a")).toBe(false);
    expect(useMissionControlOsStore.getState().workspaceLayout).toEqual(beforeStale);
    expect(useMissionControlOsStore.getState().persistenceStatus).toMatch(/stale or unauthorized/u);

    expect(store.persistShell(storage, "profile-cross-kind")).toBe(true);
    const crossKey = missionControlOsStorageKey("profile-cross-kind");
    const cross = JSON.parse(storage.getItem(crossKey)!) as {
      workspaceLayout: { tabs: Array<{ workspaceType: string }> };
    };
    cross.workspaceLayout.tabs[0].workspaceType = "script";
    storage.setItem(crossKey, JSON.stringify(cross));
    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-cross-kind")).toBe(false);
    expect(useMissionControlOsStore.getState().persistenceStatus).toMatch(/incompatible/u);
  });

  it("switches retained mission evidence with the active profile authority", async () => {
    const storage = new MemoryStorage();
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-a")).toBe(true);
    const artifacts = await completedEarthMissionArtifacts({
      key: "profile-isolation",
      missionPlanId: "mission-plan:profile-isolation",
      executionId: "mission-execution:profile-isolation",
      timestamp: "2026-08-16T12:30:00.000Z",
    });
    const profileARepository = useMissionControlOsStore.getState().guidedEvidenceRepository;
    for (const artifact of artifacts) await profileARepository.save(artifact, null);
    await expect(profileARepository.list()).resolves.toHaveLength(2);
    await expect(useMissionControlOsStore.getState().buildTraceableReport()).resolves.not.toBeNull();
    expect(useMissionControlOsStore.getState().renderReport("json")).not.toBeNull();
    useMissionControlOsStore.setState({
      scriptNumericalExecution: { profileMarker: "profile-a" } as never,
      scriptNumericalExecutionStatus: "Profile A numerical evidence is mounted.",
    });

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-b")).toBe(true);
    const profileBRepository = useMissionControlOsStore.getState().guidedEvidenceRepository;
    expect(profileBRepository.profileId).toBe("profile-b");
    await expect(profileBRepository.list()).resolves.toEqual([]);
    await expect(profileBRepository.get(artifacts[1].id)).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecution: null,
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
      report: null,
      renderedReport: null,
      reportStatus: expect.stringContaining("profile-b"),
    });

    useMissionControlOsStore.setState({
      scriptNumericalExecution: { profileMarker: "profile-b" } as never,
      report: { profileMarker: "profile-b" } as never,
      renderedReport: { profileMarker: "profile-b" } as never,
    });

    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-a")).toBe(true);
    const restoredProfileARepository = useMissionControlOsStore.getState().guidedEvidenceRepository;
    expect(restoredProfileARepository.profileId).toBe("profile-a");
    await expect(restoredProfileARepository.list()).resolves.toEqual(
      [...artifacts].sort((left, right) => left.id.localeCompare(right.id)),
    );
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecution: null,
      report: null,
      renderedReport: null,
      reportStatus: expect.stringContaining("restored profile 'profile-a'"),
    });
  });

  it("discards delayed guided and report evidence after the active profile changes", async () => {
    const artifacts = await completedEarthMissionArtifacts({
      key: "delayed-profile-a",
      missionPlanId: "mission-plan:delayed-profile-a",
      executionId: "mission-execution:delayed-profile-a",
      timestamp: "2026-08-16T12:45:00.000Z",
    });
    const profileBRepository = createMissionArtifactRepository({
      preferIndexedDb: false,
      profileId: "profile-b",
    });

    const delayedGuided = deferredRepositoryFromArtifacts([artifacts[1]], "profile-a");
    useMissionControlOsStore.setState({
      activeProfileId: "profile-a",
      guidedEvidenceRepository: delayedGuided.repository,
    });
    const learnerBefore = useMissionControlOsStore.getState().learnerProgress;
    const pendingGuided = useMissionControlOsStore.getState().advanceGuidedBook();
    useMissionControlOsStore.setState({
      activeProfileId: "profile-b",
      guidedEvidenceRepository: profileBRepository,
    });
    delayedGuided.release();
    await expect(pendingGuided).resolves.toBe(false);
    expect(useMissionControlOsStore.getState().learnerProgress).toEqual(learnerBefore);

    const delayedReport = deferredRepositoryFromArtifacts(artifacts, "profile-a");
    useMissionControlOsStore.setState({
      activeProfileId: "profile-a",
      guidedEvidenceRepository: delayedReport.repository,
      report: null,
      renderedReport: null,
      reportStatus: "profile-a report pending",
    });
    const pendingReport = useMissionControlOsStore.getState().buildTraceableReport();
    useMissionControlOsStore.setState({
      activeProfileId: "profile-b",
      guidedEvidenceRepository: profileBRepository,
      report: null,
      renderedReport: null,
      reportStatus: "profile-b report baseline",
    });
    delayedReport.release();
    await expect(pendingReport).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      report: null,
      renderedReport: null,
      reportStatus: "profile-b report baseline",
    });
  });

  it("builds a delayed fallback report from the current LabScript authority", async () => {
    const delayed = deferredRepositoryFromArtifacts([], "default");
    useMissionControlOsStore.setState({ guidedEvidenceRepository: delayed.repository });
    const pendingReport = useMissionControlOsStore.getState().buildTraceableReport();

    await expect(useMissionControlOsStore.getState().executeScript()).resolves.toMatchObject({
      status: "completed",
      resultingRevision: 1,
    });
    delayed.release();

    const report = await pendingReport;
    expect(report?.evidence).toContainEqual(expect.objectContaining({
      id: "labscript-authority-revision",
      value: expect.objectContaining({
        quantity: expect.objectContaining({ value: 1 }),
      }),
    }));
    expect(useMissionControlOsStore.getState().report).toEqual(report);
  });

  it("allows only the newest same-profile report request to mount evidence", async () => {
    const older = await completedEarthMissionArtifacts({
      key: "superseded-report",
      missionPlanId: "mission-plan:superseded-report",
      executionId: "mission-execution:superseded-report",
      timestamp: "2026-08-16T12:46:00.000Z",
    });
    const newer = await completedEarthMissionArtifacts({
      key: "current-report",
      missionPlanId: "mission-plan:current-report",
      executionId: "mission-execution:current-report",
      timestamp: "2026-08-16T12:47:00.000Z",
    });
    const delayed = sequencedDeferredRepositoryFromArtifacts([older, newer], "default");
    useMissionControlOsStore.setState({ guidedEvidenceRepository: delayed.repository });

    const supersededRequest = useMissionControlOsStore.getState().buildTraceableReport();
    await delayed.started(0);
    const currentRequest = useMissionControlOsStore.getState().buildTraceableReport();
    await delayed.started(1);
    delayed.release(1);

    const currentReport = await currentRequest;
    expect(currentReport?.references[0]).toMatchObject({
      kind: "mission-artifact",
      documentId: "artifact:execution:current-report",
    });
    delayed.release(0);

    await expect(supersededRequest).resolves.toBeNull();
    const current = useMissionControlOsStore.getState();
    expect(current.report).toEqual(currentReport);
    expect(current.reportStatus).toContain("artifact:execution:current-report");
    expect(current.packInventoryDocuments.filter(({ kind }) => kind === "evidence-report")).toEqual([
      expect.objectContaining({ id: currentReport?.id }),
    ]);
  });

  it("allows only the newest same-profile guided-book request to advance progress", async () => {
    const delayed = sequencedDeferredRepositoryFromArtifacts([[], []], "default");
    useMissionControlOsStore.setState({ guidedEvidenceRepository: delayed.repository });

    const supersededRequest = useMissionControlOsStore.getState().advanceGuidedBook();
    await delayed.started(0);
    const currentRequest = useMissionControlOsStore.getState().advanceGuidedBook();
    await delayed.started(1);
    delayed.release(0);
    await expect(supersededRequest).resolves.toBe(false);
    expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(0);
    delayed.release(1);
    await expect(currentRequest).resolves.toBe(true);

    const progress = useMissionControlOsStore.getState().learnerProgress;
    expect(progress.revision).toBe(1);
    expect(progress.stepStates[0]).toMatchObject({ status: "acknowledged" });
    expect(progress.stepStates[1]).toMatchObject({ status: "available" });
  });

  it("persists exact guided progress without clearing unrelated dirty work and reopens it after reload", async () => {
    const store = useMissionControlOsStore.getState();
    expect(store.openLibraryDocument("immutable-catalog:book-guided-hohmann")).toBe(true);
    await expect(store.advanceGuidedBook()).resolves.toBe(true);

    const advanced = useMissionControlOsStore.getState();
    expect(advanced.learnerProgress.revision).toBe(1);
    expect(advanced.workspaceLayout.tabs.find((tab) => tab.document?.id === "book-guided-hohmann")?.dirtyState).toBe("dirty");
    expect(JSON.parse(localStorage.getItem(missionControlOsStorageKey("default")) ?? "null")).toMatchObject({
      profileId: "default",
      learnerProgress: { revision: 1, bookId: "book-guided-hohmann" },
    });

    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(0);
    expect(useMissionControlOsStore.getState().restoreGuidedProgress()).toBe(true);
    expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(1);
  });

  it("keeps guided progress usable and truthful when automatic persistence throws", async () => {
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    try {
      await expect(useMissionControlOsStore.getState().advanceGuidedBook()).resolves.toBe(true);
      expect(useMissionControlOsStore.getState().learnerProgress.revision).toBe(1);
      expect(useMissionControlOsStore.getState().persistenceStatus).toMatch(/progress remains available only in this session/iu);
    } finally {
      write.mockRestore();
    }
  });

  it("reports offline runtime status only from validated observations and labels update work as a preview", () => {
    const store = useMissionControlOsStore.getState();
    expect(store.observeOfflineCapability({
      schemaVersion: 3,
      serviceWorkerControlled: false,
      activeCacheName: null,
      cachedAssetPaths: [],
      requiredRuntimeAssetPaths: [],
      runtimeAssetsComplete: false,
      indexedDbStorageAvailable: false,
      indexedDbStorageProbe: "failed",
      localProfileStorageAvailable: false,
      localProfileStorageProbe: "failed",
      volatileSessionAvailable: true,
      observedAt: "2026-08-16T12:00:00.000Z"
    }, false)).toBe(true);
    expect(useMissionControlOsStore.getState().offlineStatus).toMatchObject({ state: "unavailable", shellAvailable: false });
    expect(store.observeOfflineCapability({
      schemaVersion: 99 as 3,
      serviceWorkerControlled: true,
      activeCacheName: null,
      cachedAssetPaths: [],
      requiredRuntimeAssetPaths: [],
      runtimeAssetsComplete: false,
      indexedDbStorageAvailable: false,
      indexedDbStorageProbe: "failed",
      localProfileStorageAvailable: false,
      localProfileStorageProbe: "failed",
      volatileSessionAvailable: true,
      observedAt: "2026-08-16T12:00:00.000Z"
    }, true)).toBe(false);
    store.previewPwaUpdateSafety();
    expect(useMissionControlOsStore.getState().pwaUpdateState.phase).toBe("reload-ready");
    expect(useMissionControlOsStore.getState().pwaRuntimeWired).toBe(false);
  });

  it("drives close and update guards from real authoritative edits, then clears only persisted revisions", () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(store.openLibraryDocument("labscript:mission-control-script-editor")).toBe(true);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.every((tab) => tab.dirtyState === "clean")).toBe(true);

    store.updateScriptSource(`# authoritative-edit\n${DEFAULT_MISSION_CONTROL_SCRIPT}`);
    const dirty = useMissionControlOsStore.getState().workspaceLayout.tabs
      .filter((tab) => tab.dirtyState === "dirty");
    expect(dirty.map((tab) => tab.id).sort()).toEqual([
      "tab-mission-control",
      "tab:labscript:mission-control-script-editor",
    ]);
    expect(store.closeWorkspaceTab("tab:labscript:mission-control-script-editor")).toBe(false);

    store.previewPwaUpdateSafety();
    expect(useMissionControlOsStore.getState().pwaUpdateState).toMatchObject({
      phase: "activation-requested",
      blockedDirtyWorkspaceIds: [
        "tab-mission-control",
        "tab:labscript:mission-control-script-editor",
      ],
    });

    expect(store.persistShell(storage, "dirty-guard-profile")).toBe(true);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.every((tab) =>
      tab.dirtyState === "clean" && tab.saveState === "saved")).toBe(true);
    expect(store.closeWorkspaceTab("tab:labscript:mission-control-script-editor")).toBe(true);
  });

  it("does not clear a newer authoritative revision that arrives during persistence", () => {
    const firstSource = `# first-save\n${DEFAULT_MISSION_CONTROL_SCRIPT}`;
    const newerSource = `# newer-during-save\n${DEFAULT_MISSION_CONTROL_SCRIPT}`;
    const storage = new ReentrantStorage(() => {
      useMissionControlOsStore.getState().updateScriptSource(newerSource);
    });
    const store = useMissionControlOsStore.getState();
    store.updateScriptSource(firstSource);

    expect(store.persistShell(storage, "revision-guard-profile")).toBe(true);
    const afterFirstSave = useMissionControlOsStore.getState();
    expect(afterFirstSave.scriptEditor.current.source).toBe(newerSource);
    expect(afterFirstSave.workspaceLayout.tabs.find((tab) => tab.id === "tab-mission-control")).toMatchObject({
      dirtyState: "dirty",
      saveState: "pending",
      mutationRevision: 2,
    });
    const firstPersisted = JSON.parse(storage.getItem(missionControlOsStorageKey("revision-guard-profile"))!) as {
      scriptSource: string;
    };
    expect(firstPersisted.scriptSource).toBe(firstSource);

    expect(store.persistShell(storage, "revision-guard-profile")).toBe(true);
    expect(useMissionControlOsStore.getState().workspaceLayout.tabs.find((tab) => tab.id === "tab-mission-control")).toMatchObject({
      dirtyState: "clean",
      saveState: "saved",
      mutationRevision: 2,
    });
    const secondPersisted = JSON.parse(storage.getItem(missionControlOsStorageKey("revision-guard-profile"))!) as {
      scriptSource: string;
    };
    expect(secondPersisted.scriptSource).toBe(newerSource);
  });

  it("derives descriptors from real repository documents and mounts organization workflows", () => {
    const store = useMissionControlOsStore.getState();
    const scriptTarget = store.packInventoryDocuments.find((document) => document.kind === "labscript")!;
    const scriptEntry = store.libraryIndex.entries.find((entry) => entry.documentKey === `labscript:${scriptTarget.id}`)!;
    expect(scriptEntry).toMatchObject({
      documentId: scriptTarget.id,
      contentHash: scriptTarget.contentHash,
      repositoryId: "repository:labscript",
    });
    expect(store.setLibraryTags(scriptEntry.documentKey, ["science", "transfer", "science"])).toBe(true);
    expect(store.addLibraryDocumentToCoreCollection(scriptEntry.documentKey)).toBe(true);
    expect(store.openLibraryDocument(scriptEntry.documentKey)).toBe(true);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === scriptEntry.documentKey)).toMatchObject({
      tags: ["science", "transfer"],
      collectionIds: ["collection:mission-core"],
      recentRank: 0,
    });
    expect(store.setLibraryArchived(scriptEntry.documentKey, true)).toBe(true);
    expect(useMissionControlOsStore.getState().libraryResults.some((result) => result.entry.documentKey === scriptEntry.documentKey)).toBe(false);
    store.setLibraryIncludeArchived(true);
    expect(useMissionControlOsStore.getState().libraryResults.some((result) => result.entry.documentKey === scriptEntry.documentKey)).toBe(true);
  });

  it("stages a profile-isolated whole-library restore and rolls back failed durable commits", () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    const key = "labscript:mission-control-script-editor";
    expect(store.setLibraryTags(key, ["backup-source"])).toBe(true);
    const backup = store.exportWholeLibraryBackup("profile-a");
    expect(backup).toContain("backup-source");
    store.updateScriptSource(`# newer-script\n${DEFAULT_MISSION_CONTROL_SCRIPT}`);
    expect(store.setLibraryTags(key, ["newer-live-state"])).toBe(true);
    expect(store.stageWholeLibraryRestore("profile-b")).toBe(false);
    expect(useMissionControlOsStore.getState().libraryStatus).toMatch(/belongs to profile/u);
    expect(store.stageWholeLibraryRestore("profile-a")).toBe(true);
    expect(store.commitWholeLibraryRestore(storage, "profile-a")).toBe(true);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === key)?.tags).toEqual(["backup-source"]);
    expect(useMissionControlOsStore.getState().scriptEditor.current.source).not.toContain("newer-script");
    expect(storage.getItem(missionControlOsStorageKey("profile-a"))).not.toBeNull();

    expect(store.exportWholeLibraryBackup("profile-a")).not.toBeNull();
    expect(store.setLibraryTags(key, ["retained-after-failure"])).toBe(true);
    expect(store.stageWholeLibraryRestore("profile-a")).toBe(true);
    expect(store.commitWholeLibraryRestore(new FailingStorage(), "profile-a")).toBe(false);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === key)?.tags).toEqual(["retained-after-failure"]);
    expect(useMissionControlOsStore.getState().libraryStatus).toMatch(/rolled back/u);
  });

  it("exports heterogeneous repository evidence and durably imports, duplicates, deletes, and restores mutable documents", async () => {
    const store = useMissionControlOsStore.getState();
    await expect(store.buildTraceableReport()).resolves.not.toBeNull();
    const repositoryPack = store.exportRepositoryPack();
    expect(repositoryPack).not.toBeNull();
    const kinds = (JSON.parse(repositoryPack!.text) as { manifest: { entries: Array<{ kind: string }> } }).manifest.entries.map((entry) => entry.kind);
    expect(kinds).toEqual(expect.arrayContaining(["labscript", "extension", "immutable-catalog", "evidence-report"]));

    const imported = createLabScriptEditorDocument("imported-script", "labscript 1;\nrun {duration: 2, seed: 7};\n");
    const pack = exportLabPack({
      id: "pack-imported-script",
      title: "Imported script",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    store.setPackImportText(pack.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    await expect(store.commitPackImport()).resolves.toBe(true);
    expect(useMissionControlOsStore.getState().importedPackDocuments).toBe(2);
    expect(store.duplicateLibraryDocument("labscript:imported-script", "imported-script-copy")).toBe(true);
    expect(store.deleteLibraryDocument("labscript:imported-script-copy")).toBe(true);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === "labscript:imported-script-copy")?.availability).toBe("recoverable");
    expect(store.restoreLibraryDocument("labscript:imported-script-copy")).toBe(true);
    expect(useMissionControlOsStore.getState().libraryIndex.entries.find((entry) => entry.documentKey === "labscript:imported-script-copy")?.availability).toBe("active");

    const storage = new MemoryStorage();
    expect(store.persistShell(storage, "repository-reload")).toBe(true);
    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "repository-reload")).toBe(true);
    expect(useMissionControlOsStore.getState().packInventoryDocuments.some((document) => document.id === "imported-script-copy")).toBe(true);
  });

  it("discards delayed Lab Pack staging after the profile, repository, and storage context changes", async () => {
    const storage = new MemoryStorage();
    const initial = useMissionControlOsStore.getState();
    const target = new DeferredReadPackTarget(initial.packInventoryDocuments);
    useMissionControlOsStore.setState({ packTarget: target });
    const imported = createLabScriptEditorDocument(
      "delayed-stage-script",
      "labscript 1;\nrun {duration: 2, seed: 17};\n",
    );
    const pack = exportLabPack({
      id: "pack-delayed-stage",
      title: "Delayed stage",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:10:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    useMissionControlOsStore.getState().setPackImportText(pack.text);
    const deferred = target.deferNextRead();
    const pending = useMissionControlOsStore.getState().stagePackImport();
    await deferred.started;

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-b")).toBe(true);
    useMissionControlOsStore.setState({
      stagedPack: null,
      packStatus: "Profile B pack baseline.",
    });
    deferred.release();

    await expect(pending).resolves.toBe(false);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: storage,
      stagedPack: null,
      packStatus: "Profile B pack baseline.",
    });
    expect(useMissionControlOsStore.getState().packInventoryDocuments.some(
      (document) => document.id === imported.id,
    )).toBe(false);
  });

  it("invalidates a completed Lab Pack stage when the active profile changes", async () => {
    const storage = new MemoryStorage();
    const imported = createLabScriptEditorDocument(
      "profile-a-staged-script",
      "labscript 1;\nrun {duration: 2, seed: 19};\n",
    );
    const pack = exportLabPack({
      id: "pack-profile-a-stage",
      title: "Profile A staged pack",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:15:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    const store = useMissionControlOsStore.getState();
    store.setPackImportText(pack.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    expect(useMissionControlOsStore.getState().stagedPack).toMatchObject({ readyToCommit: true });

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-b")).toBe(true);
    const profileB = useMissionControlOsStore.getState();
    expect(profileB).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: storage,
      stagedPack: null,
      packStatus: expect.stringMatching(/profile changed.*restage/u),
    });
    await expect(profileB.commitPackImport()).resolves.toBe(false);
    expect(useMissionControlOsStore.getState().packInventoryDocuments.some(
      (document) => document.id === imported.id,
    )).toBe(false);
    const persisted = JSON.parse(storage.getItem(missionControlOsStorageKey("profile-b"))!) as {
      packInventoryDocuments: LabPackTargetDocument[];
    };
    expect(persisted.packInventoryDocuments.some((document) => document.id === imported.id)).toBe(false);
  });

  it("keeps a delayed Lab Pack commit from mutating inventory, persisting, or switching the replacement profile", async () => {
    const storage = new MemoryStorage();
    const initial = useMissionControlOsStore.getState();
    const target = new DeferredReadPackTarget(initial.packInventoryDocuments);
    useMissionControlOsStore.setState({ packTarget: target });
    const imported = createLabScriptEditorDocument(
      "delayed-commit-script",
      "labscript 1;\nrun {duration: 2, seed: 23};\n",
    );
    const pack = exportLabPack({
      id: "pack-delayed-commit",
      title: "Delayed commit",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:20:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    useMissionControlOsStore.getState().setPackImportText(pack.text);
    await expect(useMissionControlOsStore.getState().stagePackImport()).resolves.toBe(true);
    let signalIsolatedCommit!: () => void;
    const isolatedCommitCompleted = new Promise<void>((resolve) => { signalIsolatedCommit = resolve; });
    const unsubscribe = useMissionControlOsStore.subscribe((state) => {
      if (state.packStatus.startsWith("Lab Pack commit validated in an isolated transaction")) {
        signalIsolatedCommit();
      }
    });
    const pending = useMissionControlOsStore.getState().commitPackImport();
    await isolatedCommitCompleted;
    unsubscribe();

    expect(useMissionControlOsStore.getState().persistShell(storage, "profile-b")).toBe(true);
    useMissionControlOsStore.setState({
      stagedPack: null,
      packStatus: "Profile B commit baseline.",
    });

    await expect(pending).resolves.toBe(false);
    const current = useMissionControlOsStore.getState();
    expect(current).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: storage,
      stagedPack: null,
      packStatus: "Profile B commit baseline.",
    });
    expect(current.packInventoryDocuments.some((document) => document.id === imported.id)).toBe(false);
    expect((await target.readInventory()).documents.some((document) => document.id === imported.id)).toBe(false);
    const persisted = JSON.parse(storage.getItem(missionControlOsStorageKey("profile-b"))!) as {
      packInventoryDocuments: LabPackTargetDocument[];
    };
    expect(persisted.packInventoryDocuments.some((document) => document.id === imported.id)).toBe(false);
    expect(storage.getItem(missionControlOsStorageKey("default"))).toBeNull();
  });

  it("requires an explicit same-repository skip before a durable zero-operation Lab Pack commit", async () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "same-repository-pack")).toBe(true);
    const before = await store.packTarget.readInventory();
    expect(store.exportRepositoryPack()).not.toBeNull();

    await expect(store.stagePackImport()).resolves.toBe(false);
    let staged = useMissionControlOsStore.getState().stagedPack;
    expect(staged).toMatchObject({
      readyToCommit: false,
      operations: [],
      deduplicated: { length: 2 },
      conflicts: [{
        key: "labscript:mission-control-script-editor",
        allowedResolutions: ["clone", "skip", "cancel"],
      }],
    });
    expect(staged?.conflicts[0]?.existingHash).toBe(staged?.conflicts[0]?.importedHash);
    expect(useMissionControlOsStore.getState().packStatus).toMatch(/1 conflict.*explicit allowed resolution/u);

    await expect(store.stagePackImport({
      resolutions: { "labscript:mission-control-script-editor": "skip" },
    })).resolves.toBe(true);
    staged = useMissionControlOsStore.getState().stagedPack;
    expect(staged).toMatchObject({
      readyToCommit: true,
      operations: [],
      skipped: ["labscript:mission-control-script-editor"],
      deduplicated: { length: 2 },
    });
    expect(useMissionControlOsStore.getState().packStatus).toMatch(/0 atomic operation.*1 explicit skip.*2 exact immutable deduplication/u);

    await expect(store.commitPackImport()).resolves.toBe(true);
    const after = await store.packTarget.readInventory();
    expect(after).toEqual(before);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      importedPackDocuments: 0,
      packStatus: expect.stringMatching(/committed durably.*same-repository-pack.*generation 0/u),
    });
    const persisted = JSON.parse(storage.getItem(missionControlOsStorageKey("same-repository-pack"))!) as {
      packInventoryDocuments: unknown;
    };
    expect(persisted.packInventoryDocuments).toEqual(before.documents);
  });

  it("keeps repository mutations and whole-library authority bound to the restored profile", async () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "profile-a")).toBe(true);
    resetMissionControlOsStore();
    expect(useMissionControlOsStore.getState().restoreShell(storage, "profile-a")).toBe(true);
    expect(useMissionControlOsStore.getState().activeProfileId).toBe("profile-a");

    const imported = createLabScriptEditorDocument("profile-a-script", "labscript 1;\nrun {duration: 3, seed: 19};\n");
    const pack = exportLabPack({
      id: "pack-profile-a-script",
      title: "Profile A script",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:30:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    const restored = useMissionControlOsStore.getState();
    restored.setPackImportText(pack.text);
    await expect(restored.stagePackImport()).resolves.toBe(true);
    await expect(restored.commitPackImport()).resolves.toBe(true);
    expect(restored.duplicateLibraryDocument("labscript:profile-a-script", "profile-a-script-copy")).toBe(true);
    expect(restored.deleteLibraryDocument("labscript:profile-a-script-copy")).toBe(true);
    expect(restored.restoreLibraryDocument("labscript:profile-a-script-copy")).toBe(true);

    const backup = restored.exportWholeLibraryBackup();
    expect(backup).not.toBeNull();
    expect(JSON.parse(backup!) as { profileId: string }).toMatchObject({ profileId: "profile-a" });
    expect(storage.getItem(missionControlOsStorageKey("default"))).toBeNull();
    const persisted = JSON.parse(storage.getItem(missionControlOsStorageKey("profile-a"))!) as {
      profileId: string;
      packInventoryDocuments: Array<{ id: string }>;
    };
    expect(persisted.profileId).toBe("profile-a");
    expect(persisted.packInventoryDocuments.map((document) => document.id)).toEqual(expect.arrayContaining([
      "profile-a-script",
      "profile-a-script-copy",
    ]));
  });

  it("reopens exact validated heterogeneous repository documents after durable restore", async () => {
    const storage = new MemoryStorage();
    const store = useMissionControlOsStore.getState();
    expect(store.persistShell(storage, "heterogeneous-profile")).toBe(true);
    const report = await store.buildTraceableReport();
    expect(report).not.toBeNull();
    if (!report) return;
    const importedScript = createLabScriptEditorDocument(
      "exact-imported-script",
      "# exact imported marker\nlabscript 1;\nrun {duration: 5, seed: 23};\n",
    );
    const importedBook = {
      ...store.guidedBook,
      id: "exact-imported-book",
      title: "Exact imported book",
      origin: "authored" as const,
    };
    const importedReport = {
      ...report,
      id: "exact-imported-report",
      title: "Exact imported report",
    };
    const pack = exportLabPack({
      id: "pack-exact-heterogeneous",
      title: "Exact heterogeneous repository",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T14:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [
        { kind: "labscript", adapter: labScriptLabPackAdapter, document: importedScript },
        { kind: "lab-book", adapter: authoredLabBookLabPackAdapter, document: importedBook },
        { kind: "evidence-report", adapter: evidenceReportLabPackAdapter, document: importedReport },
      ],
    });
    store.setPackImportText(pack.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    await expect(store.commitPackImport()).resolves.toBe(true);

    expect(store.openLibraryDocument("labscript:exact-imported-script")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "labscript",
      id: "exact-imported-script",
      document: { current: { source: expect.stringContaining("exact imported marker") } },
    });
    expect(store.openLibraryDocument("lab-book:exact-imported-book")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "lab-book",
      id: "exact-imported-book",
      document: { title: "Exact imported book" },
    });
    expect(store.openLibraryDocument("evidence-report:exact-imported-report")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "evidence-report",
      id: "exact-imported-report",
      document: { title: "Exact imported report" },
    });
    expect(store.persistShell()).toBe(true);

    resetMissionControlOsStore();
    const recovered = useMissionControlOsStore.getState();
    expect(recovered.restoreShell(storage, "heterogeneous-profile")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      kind: "evidence-report",
      id: "exact-imported-report",
      document: { title: "Exact imported report" },
    });
    expect(recovered.renderReport("json")?.content).toContain("exact-imported-report");
    expect(recovered.activateWorkspaceTab("tab:lab-book:exact-imported-book")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      id: "exact-imported-book",
      document: { title: "Exact imported book" },
    });
    expect(recovered.activateWorkspaceTab("tab:labscript:exact-imported-script")).toBe(true);
    expect(missionControlActiveRepositoryDocument(useMissionControlOsStore.getState())).toMatchObject({
      id: "exact-imported-script",
      document: { current: { source: expect.stringContaining("exact imported marker") } },
    });
  });

  it("rolls back a validated Lab Pack import when durable browser persistence is unavailable", async () => {
    const store = useMissionControlOsStore.getState();
    const imported = createLabScriptEditorDocument("volatile-only-script", "labscript 1;\nrun {duration: 2, seed: 7};\n");
    const pack = exportLabPack({
      id: "pack-volatile-only",
      title: "Volatile only",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T13:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: "labscript", adapter: labScriptLabPackAdapter, document: imported }],
    });
    store.setPackImportText(pack.text);
    await expect(store.stagePackImport()).resolves.toBe(true);
    const originalStorage = globalThis.localStorage;
    vi.stubGlobal("localStorage", undefined);
    try {
      await expect(store.commitPackImport()).resolves.toBe(false);
    } finally {
      vi.stubGlobal("localStorage", originalStorage);
    }
    expect(useMissionControlOsStore.getState().packInventoryDocuments.some((document) => document.id === "volatile-only-script")).toBe(false);
    expect(useMissionControlOsStore.getState().packStatus).toMatch(/rolled back.*durable/u);
  });
});

class FailingStorage implements MissionControlPersistenceStorage {
  public getItem(): string | null { return null; }
  public setItem(): void { throw new Error("quota-style durable write failure"); }
}

class ReentrantStorage implements MissionControlPersistenceStorage {
  private readonly values = new Map<string, string>();
  private invoked = false;

  public constructor(private readonly duringFirstWrite: () => void) {}

  public getItem(key: string): string | null { return this.values.get(key) ?? null; }

  public setItem(key: string, value: string): void {
    this.values.set(key, value);
    if (this.invoked) return;
    this.invoked = true;
    this.duringFirstWrite();
  }
}

async function repositoryWithApoapsisEvidence(): Promise<MissionArtifactRepository> {
  const plan = createCanonicalGuidedHohmannPlan(
    "mission-execution:guided-store-fixture",
    "mission-plan:guided-store-fixture",
  );
  const evidence = await executeEarthTransferMission(plan, {
    now: () => "2026-08-16T11:30:00.000Z",
  });
  const artifact = createMissionArtifactDocument({
    id: "artifact:guided-store-fixture",
    kind: "execution-result",
    missionPlanId: evidence.execution.missionPlanId,
    createdAt: "2026-08-16T11:30:00.000Z",
    payload: evidence.execution,
  });
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId: "default",
    forProfile: (profileId) => ({ ...repository, profileId }),
    list: async () => [artifact],
    get: async (id) => id === artifact.id ? artifact : null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => []
  };
  return repository;
}

async function repositoryWithExecutedMission(): Promise<MissionArtifactRepository> {
  const repository = createMissionArtifactRepository({ preferIndexedDb: false });
  const artifacts = await completedEarthMissionArtifacts({
    key: "random-report",
    missionPlanId: "mission-plan:random-7f682ed8",
    executionId: "mission-execution:random-7f682ed8",
    timestamp: "2026-08-16T12:00:00.000Z",
  });
  for (const artifact of artifacts) await repository.save(artifact, null);
  return repository;
}

interface EarthMissionArtifactFixtureOptions {
  readonly key: string;
  readonly missionPlanId: string;
  readonly executionId: string;
  readonly timestamp: string;
  readonly targetRadiusKilometres?: number;
}

async function completedEarthMissionArtifacts(
  options: EarthMissionArtifactFixtureOptions,
): Promise<readonly [MissionArtifactDocument, MissionArtifactDocument]> {
  const source = planEarthTransferMission({
    initialRadiusKilometres: 7_000,
    targetRadiusKilometres: options.targetRadiusKilometres ?? 8_000,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 3_000,
    specificImpulseSeconds: 450,
  });
  const qualification = qualifyEarthManeuverTimeline(
    source,
    createEarthManeuverTimeline(source),
    options.executionId,
    options.missionPlanId,
  );
  if (!qualification.ok) throw new Error(qualification.error);
  const plan = qualification.value;
  const planDocument = createEarthTransferMissionPlanDocument(
    plan,
    createEarthManeuverTimeline(plan),
    options.timestamp,
  );
  const evidence = await executeEarthTransferMission(plan, { now: () => options.timestamp });
  return [
    createMissionArtifactDocument({
      id: `artifact:mission-plan:${options.key}`,
      kind: "mission-plan",
      missionPlanId: options.missionPlanId,
      createdAt: options.timestamp,
      updatedAt: options.timestamp,
      payload: planDocument,
    }),
    createMissionArtifactDocument({
      id: `artifact:execution:${options.key}`,
      kind: "execution-result",
      missionPlanId: options.missionPlanId,
      createdAt: options.timestamp,
      updatedAt: options.timestamp,
      payload: evidence.execution,
    }),
  ];
}

async function cancelledEarthMissionArtifacts(
  options: EarthMissionArtifactFixtureOptions,
): Promise<readonly [MissionArtifactDocument, MissionArtifactDocument]> {
  const source = planEarthTransferMission({
    initialRadiusKilometres: 7_000,
    targetRadiusKilometres: options.targetRadiusKilometres ?? 8_000,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 3_000,
    specificImpulseSeconds: 450,
  }, options.executionId, options.missionPlanId);
  const planDocument = createEarthTransferMissionPlanDocument(
    source,
    createEarthManeuverTimeline(source),
    options.timestamp,
  );
  const controller = new AbortController();
  controller.abort();
  const evidence = await executeEarthTransferMission(source, {
    signal: controller.signal,
    now: () => options.timestamp,
  });
  return [
    createMissionArtifactDocument({
      id: `artifact:mission-plan:${options.key}`,
      kind: "mission-plan",
      missionPlanId: options.missionPlanId,
      createdAt: options.timestamp,
      updatedAt: options.timestamp,
      payload: planDocument,
    }),
    createMissionArtifactDocument({
      id: `artifact:execution:${options.key}`,
      kind: "execution-result",
      missionPlanId: options.missionPlanId,
      createdAt: options.timestamp,
      updatedAt: options.timestamp,
      payload: evidence.execution,
    }),
  ];
}

function repositoryFromArtifacts(artifacts: readonly MissionArtifactDocument[]): MissionArtifactRepository {
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId: "default",
    forProfile: (profileId) => ({ ...repository, profileId }),
    list: async (missionPlanId) => artifacts.filter((artifact) =>
      missionPlanId === undefined || artifact.missionPlanId === missionPlanId),
    get: async (id) => artifacts.find((artifact) => artifact.id === id) ?? null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => [],
  };
  return repository;
}

function deferredRepositoryFromArtifacts(
  artifacts: readonly MissionArtifactDocument[],
  profileId: string,
): { readonly repository: MissionArtifactRepository; release(): void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId,
    forProfile: (nextProfileId) => nextProfileId === profileId
      ? repository
      : createMissionArtifactRepository({ preferIndexedDb: false, profileId: nextProfileId }),
    list: async (missionPlanId) => {
      await gate;
      return artifacts.filter((artifact) =>
        missionPlanId === undefined || artifact.missionPlanId === missionPlanId);
    },
    get: async (id) => artifacts.find((artifact) => artifact.id === id) ?? null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => [],
  };
  return { repository, release };
}

function sequencedDeferredRepositoryFromArtifacts(
  results: readonly (readonly MissionArtifactDocument[])[],
  profileId: string,
): {
  readonly repository: MissionArtifactRepository;
  started(index: number): Promise<void>;
  release(index: number): void;
} {
  const controls = results.map(() => {
    let signalStarted: () => void = () => undefined;
    let release: () => void = () => undefined;
    const started = new Promise<void>((resolve) => { signalStarted = resolve; });
    const released = new Promise<void>((resolve) => { release = resolve; });
    return { signalStarted, started, released, release };
  });
  let callIndex = 0;
  const repository: MissionArtifactRepository = {
    storageKind: "memory",
    durable: false,
    profileId,
    forProfile: (nextProfileId) => nextProfileId === profileId
      ? repository
      : createMissionArtifactRepository({ preferIndexedDb: false, profileId: nextProfileId }),
    list: async (missionPlanId) => {
      const index = callIndex;
      callIndex += 1;
      const control = controls[index];
      const artifacts = results[index];
      if (!control || !artifacts) throw new Error("Unexpected deferred report repository read.");
      control.signalStarted();
      await control.released;
      return artifacts.filter((artifact) =>
        missionPlanId === undefined || artifact.missionPlanId === missionPlanId);
    },
    get: async (id) => results.flat().find((artifact) => artifact.id === id) ?? null,
    save: async (document) => document,
    delete: async () => false,
    getRecoveryIssues: () => [],
  };
  return {
    repository,
    started(index) {
      const control = controls[index];
      if (!control) throw new Error("Deferred report repository read index is invalid.");
      return control.started;
    },
    release(index) {
      const control = controls[index];
      if (!control) throw new Error("Deferred report repository read index is invalid.");
      control.release();
    },
  };
}
