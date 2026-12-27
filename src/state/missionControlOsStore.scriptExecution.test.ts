import { beforeEach, describe, expect, it } from "vitest";
import { executeMission } from "../missions/execution";
import {
  createMissionArtifactDocument,
  createMissionArtifactRepository,
  type MissionArtifactRepository,
} from "../missions/persistence";
import { planEarthTransferMission } from "../missions/ui";
import {
  LABSCRIPT_EXECUTION_ARTIFACT_PREFIX,
} from "../labscript/missionExecutionAuthority";
import {
  resetMissionControlOsStore,
  useMissionControlOsStore,
  type MissionControlPersistenceStorage,
} from "./missionControlOsStore";

function memoryStorage(): MissionControlPersistenceStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };
}

describe("Mission Control OS LabScript numerical execution", () => {
  beforeEach(() => resetMissionControlOsStore());

  it("executes only the validated MissionExecutionInput, persists/reopens it, and compares compatible manual replay evidence", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    const initialAuthority = useMissionControlOsStore.getState().scriptAuthority;
    const manual = await executeMission(initialAuthority.missionInput, {
      now: () => "2026-08-16T10:00:00.000Z",
    });
    const manualArtifact = createMissionArtifactDocument({
      id: "artifact:execution-result:manual-compatible",
      kind: "execution-result",
      missionPlanId: manual.missionPlanId,
      createdAt: manual.startedAt,
      updatedAt: manual.completedAt!,
      payload: manual,
    });
    await repository.save(manualArtifact, null);
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });

    await expect(useMissionControlOsStore.getState().executeScript()).resolves.toMatchObject({ status: "completed" });
    const evidence = await useMissionControlOsStore.getState().executeScriptMission();

    expect(evidence).toMatchObject({
      executionStatus: "completed",
      persistence: "persisted",
      repositoryStorageKind: "memory",
      repositoryDurable: false,
      parity: {
        status: "match",
        manualArtifactId: manualArtifact.id,
        manualResultHash: manual.resultHash,
        manualReplayHash: manual.replayHash,
      },
      excludedPreparations: {
        bodyDrafts: 1,
        disclosure: expect.stringMatching(/not compiled into that input.*prepared-not-executed/i),
      },
    });
    expect(evidence?.resultHash).toMatch(/^fnv1a32:/);
    expect(evidence?.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(evidence?.executionId).toBe(`labscript-run:${evidence!.runId}`);
    expect(evidence?.replayHash).toBe(manual.replayHash);
    expect(evidence?.resultHash).not.toBe(manual.resultHash);
    expect(evidence?.artifactId.startsWith(LABSCRIPT_EXECUTION_ARTIFACT_PREFIX)).toBe(true);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });

    useMissionControlOsStore.setState({ scriptNumericalExecution: null });
    await expect(useMissionControlOsStore.getState().reopenScriptMissionExecution()).resolves.toBe(true);
    expect(useMissionControlOsStore.getState().scriptNumericalExecution).toMatchObject({
      artifactId: evidence?.artifactId,
      runId: evidence?.runId,
      resultHash: evidence?.resultHash,
      replayHash: evidence?.replayHash,
      persistence: "persisted",
    });
  });

  it("retains repeated durable executions as distinct immutable runs and reopens the latest exact run", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    let saveCalls = 0;
    let signalSecondSave!: () => void;
    let releaseSecondSave!: () => void;
    const secondSaveStarted = new Promise<void>((resolve) => { signalSecondSave = resolve; });
    const secondSaveReleased = new Promise<void>((resolve) => { releaseSecondSave = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: (id) => base.get(id),
      save: async (document, expectedRevision) => {
        saveCalls += 1;
        if (saveCalls === 2) {
          signalSecondSave();
          await secondSaveReleased;
        }
        return base.save(document, expectedRevision);
      },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const first = await useMissionControlOsStore.getState().executeScriptMission();
    expect(first).toMatchObject({ persistence: "persisted", repositoryDurable: true });
    const retainedFirst = await base.get(first!.artifactId);
    expect(retainedFirst).not.toBeNull();

    const pendingSecond = useMissionControlOsStore.getState().executeScriptMission();
    await secondSaveStarted;
    await expect(base.list()).resolves.toHaveLength(1);
    await expect(base.get(first!.artifactId)).resolves.toEqual(retainedFirst);
    releaseSecondSave();
    const second = await pendingSecond;

    expect(second).toMatchObject({ persistence: "persisted", repositoryDurable: true });
    expect(second?.runId).not.toBe(first?.runId);
    expect(second?.executionId).not.toBe(first?.executionId);
    expect(second?.artifactId).not.toBe(first?.artifactId);
    expect(saveCalls).toBe(2);
    const retained = await base.list();
    expect(retained).toHaveLength(2);
    expect(retained.every((artifact) => artifact.revision === 0)).toBe(true);
    await expect(base.get(first!.artifactId)).resolves.toEqual(retainedFirst);
    await expect(base.get(second!.artifactId)).resolves.toMatchObject({
      id: second!.artifactId,
      payloadHash: second!.resultHash,
      revision: 0,
      payload: { id: second!.executionId },
    });

    useMissionControlOsStore.setState({ scriptNumericalExecution: null });
    await expect(useMissionControlOsStore.getState().reopenScriptMissionExecution()).resolves.toBe(true);
    expect(useMissionControlOsStore.getState().scriptNumericalExecution).toMatchObject({
      artifactId: second?.artifactId,
      runId: second?.runId,
      persistence: "persisted",
    });
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
  });

  it("fails a collided or tampered run identity atomically without overwriting prior evidence", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    let saveCalls = 0;
    let injectCollision = false;
    let retainedFirst: Awaited<ReturnType<MissionArtifactRepository["get"]>> = null;
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: async (id) => {
        const actual = await base.get(id);
        if (actual || !injectCollision || !id.startsWith(LABSCRIPT_EXECUTION_ARTIFACT_PREFIX) || !retainedFirst) return actual;
        return { ...retainedFirst, id };
      },
      save: async (document, expectedRevision) => {
        saveCalls += 1;
        return base.save(document, expectedRevision);
      },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();
    const first = await useMissionControlOsStore.getState().executeScriptMission();
    retainedFirst = await base.get(first!.artifactId);
    expect(retainedFirst).not.toBeNull();

    injectCollision = true;
    await expect(useMissionControlOsStore.getState().executeScriptMission()).resolves.toBeNull();

    expect(saveCalls).toBe(1);
    await expect(base.list()).resolves.toEqual([retainedFirst]);
    await expect(base.get(first!.artifactId)).resolves.toEqual(retainedFirst);
    expect(useMissionControlOsStore.getState().scriptNumericalExecution).toBeNull();
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).toMatch(/run identity.*already exists.*not overwritten/i);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
  });

  it("reports latest incompatible manual execution as unavailable instead of comparing preparation hashes", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    const incompatiblePlan = planEarthTransferMission({
      initialRadiusKilometres: 7_000,
      targetRadiusKilometres: 50_000,
      wetMassKilograms: 10_000,
      dryAndPayloadMassKilograms: 3_000,
      specificImpulseSeconds: 450,
    }, "mission-execution:manual-incompatible");
    const manual = await executeMission(incompatiblePlan.executionInput, {
      now: () => "2026-08-16T11:00:00.000Z",
    });
    await repository.save(createMissionArtifactDocument({
      id: "artifact:execution-result:manual-incompatible",
      kind: "execution-result",
      missionPlanId: manual.missionPlanId,
      createdAt: manual.startedAt,
      updatedAt: manual.completedAt!,
      payload: manual,
    }), null);
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });

    await useMissionControlOsStore.getState().executeScript();
    const evidence = await useMissionControlOsStore.getState().executeScriptMission();

    expect(evidence?.parity).toMatchObject({
      status: "unavailable",
      manualArtifactId: "artifact:execution-result:manual-incompatible",
      reason: expect.stringMatching(/incompatible.*mission definition hashes differ/i),
    });
    expect(evidence?.authorityHash).toBe(useMissionControlOsStore.getState().scriptAuthority.authorityHash);
    expect(evidence?.evidenceHash).not.toBe(useMissionControlOsStore.getState().scriptAuthority.manualScientificHash);
    expect(evidence?.evidenceHash).not.toBe(useMissionControlOsStore.getState().scriptAuthority.scriptedScientificHash);
  });

  it("keeps a failed repository write explicit and retryable without a reopen claim", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: (id) => base.get(id),
      save: async () => { throw new Error("controlled durable quota failure"); },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const evidence = await useMissionControlOsStore.getState().executeScriptMission();

    expect(evidence).toMatchObject({
      persistence: "failed",
      persistenceError: "controlled durable quota failure",
      repositoryDurable: true,
    });
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).toMatch(/persistence failed.*no durable\/reopen success is claimed/i);
    expect(await base.list()).toEqual([]);
    await expect(useMissionControlOsStore.getState().reopenScriptMissionExecution()).resolves.toBe(false);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
  });

  it("does not persist an obsolete result when authority changes during the pre-save artifact read", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    let saveCalls = 0;
    let signalArtifactRead!: () => void;
    let releaseArtifactRead!: () => void;
    const artifactReadStarted = new Promise<void>((resolve) => { signalArtifactRead = resolve; });
    const artifactReadReleased = new Promise<void>((resolve) => { releaseArtifactRead = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: async (id) => {
        if (id.startsWith(LABSCRIPT_EXECUTION_ARTIFACT_PREFIX)) {
          signalArtifactRead();
          await artifactReadReleased;
        }
        return base.get(id);
      },
      save: async (document, expectedRevision) => {
        saveCalls += 1;
        return base.save(document, expectedRevision);
      },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();
    const startedRevision = useMissionControlOsStore.getState().scriptAuthorityRevision;

    const pending = useMissionControlOsStore.getState().executeScriptMission();
    await artifactReadStarted;
    useMissionControlOsStore.getState().updateScriptSource(
      useMissionControlOsStore.getState().scriptEditor.current.source
        .replace('body {action: "create"', 'body {action: "replace"')
        .replace('id: "after-run"', 'id: "concurrent-checkpoint"')
        .replace("value: 4", "value: 9")
        .replace('id: "report-1"', 'id: "concurrent-report"'),
    );
    await expect(useMissionControlOsStore.getState().executeScript()).resolves.toMatchObject({ status: "completed" });
    expect(useMissionControlOsStore.getState().scriptAuthorityRevision).toBe(startedRevision + 1);
    releaseArtifactRead();
    await expect(pending).resolves.toBeNull();

    expect(saveCalls).toBe(0);
    await expect(base.list()).resolves.toEqual([]);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
  });

  it("reports parity enumeration failure without claiming that retained manual evidence is absent", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    const authority = useMissionControlOsStore.getState().scriptAuthority;
    const manual = await executeMission(authority.missionInput, {
      now: () => "2026-08-16T12:00:00.000Z",
    });
    const retainedManual = createMissionArtifactDocument({
      id: "artifact:execution-result:manual-hidden-by-read-failure",
      kind: "execution-result",
      missionPlanId: manual.missionPlanId,
      createdAt: manual.startedAt,
      updatedAt: manual.completedAt!,
      payload: manual,
    });
    await base.save(retainedManual, null);
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: async () => { throw new Error("controlled manual artifact list failure"); },
      get: (id) => base.get(id),
      save: (document, expectedRevision) => base.save(document, expectedRevision),
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const evidence = await useMissionControlOsStore.getState().executeScriptMission();

    expect(evidence).toMatchObject({
      persistence: "persisted",
      parity: {
        status: "unavailable",
        manualArtifactId: null,
        reason: expect.stringMatching(/could not be enumerated.*controlled manual artifact list failure/i),
      },
    });
    expect(evidence?.parity.reason).not.toMatch(/no retained manual mission execution is available/i);
    await expect(base.get(retainedManual.id)).resolves.toMatchObject({ id: retainedManual.id });
    await expect(base.get(evidence!.artifactId)).resolves.toMatchObject({ id: evidence!.artifactId });
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
  });

  it("does not mount failed-save evidence after the active profile or storage changes", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    let signalSave!: () => void;
    let releaseSave!: () => void;
    const saveStarted = new Promise<void>((resolve) => { signalSave = resolve; });
    const saveReleased = new Promise<void>((resolve) => { releaseSave = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: (id) => base.get(id),
      save: async () => {
        signalSave();
        await saveReleased;
        throw new Error("controlled stale save failure");
      },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const pending = useMissionControlOsStore.getState().executeScriptMission();
    await saveStarted;
    const replacementStorage = memoryStorage();
    expect(useMissionControlOsStore.getState().persistShell(replacementStorage, "profile-b")).toBe(true);
    releaseSave();

    await expect(pending).resolves.toBeNull();
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: replacementStorage,
      scriptNumericalExecution: null,
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).not.toMatch(/controlled stale save failure/i);
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).toMatch(/execution was detached.*no result was mounted/i);
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).not.toMatch(/^executing\b/i);
  });

  it("does not write a stale lookup error into a replacement profile or storage context", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    let signalLookup!: () => void;
    let releaseLookup!: () => void;
    let saveCalls = 0;
    const lookupStarted = new Promise<void>((resolve) => { signalLookup = resolve; });
    const lookupReleased = new Promise<void>((resolve) => { releaseLookup = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => ({ ...repository, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: async (id) => {
        if (id.startsWith(LABSCRIPT_EXECUTION_ARTIFACT_PREFIX)) {
          signalLookup();
          await lookupReleased;
          throw new Error("controlled stale lookup failure");
        }
        return base.get(id);
      },
      save: async (document, expectedRevision) => {
        saveCalls += 1;
        return base.save(document, expectedRevision);
      },
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const pending = useMissionControlOsStore.getState().executeScriptMission();
    await lookupStarted;
    const replacementStorage = memoryStorage();
    expect(useMissionControlOsStore.getState().persistShell(replacementStorage, "profile-b")).toBe(true);
    releaseLookup();

    await expect(pending).resolves.toBeNull();
    expect(saveCalls).toBe(0);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: replacementStorage,
      scriptNumericalExecution: null,
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).not.toMatch(/controlled stale lookup failure/i);
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).toMatch(/execution was detached.*no result was mounted/i);
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionStatus).not.toMatch(/^executing\b/i);
  });

  it("does not mount a delayed successful reopen after the exact profile context changes", async () => {
    const base = createMissionArtifactRepository({ preferIndexedDb: false });
    useMissionControlOsStore.setState({ guidedEvidenceRepository: base });
    await useMissionControlOsStore.getState().executeScript();
    const executed = await useMissionControlOsStore.getState().executeScriptMission();
    const retained = await base.get(executed!.artifactId);
    expect(retained).not.toBeNull();

    let signalGet!: () => void;
    let releaseGet!: () => void;
    const getStarted = new Promise<void>((resolve) => { signalGet = resolve; });
    const getReleased = new Promise<void>((resolve) => { releaseGet = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => profileId === "default"
        ? repository
        : createMissionArtifactRepository({ preferIndexedDb: false, profileId }),
      list: (missionPlanId) => base.list(missionPlanId),
      get: async (id) => {
        signalGet();
        await getReleased;
        return base.get(id);
      },
      save: (document, expectedRevision) => base.save(document, expectedRevision),
      delete: (id, revision) => base.delete(id, revision),
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({
      guidedEvidenceRepository: repository,
      scriptNumericalExecution: null,
    });
    const pending = useMissionControlOsStore.getState().reopenScriptMissionExecution();
    await getStarted;

    const replacementStorage = memoryStorage();
    expect(useMissionControlOsStore.getState().persistShell(replacementStorage, "profile-b")).toBe(true);
    useMissionControlOsStore.setState({
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: "Profile B reopen baseline.",
    });
    releaseGet();

    await expect(pending).resolves.toBe(false);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: replacementStorage,
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: "Profile B reopen baseline.",
    });
  });

  it("does not publish a delayed empty reopen result into a replacement profile", async () => {
    let signalList!: () => void;
    let releaseList!: () => void;
    const listStarted = new Promise<void>((resolve) => { signalList = resolve; });
    const listReleased = new Promise<void>((resolve) => { releaseList = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => profileId === "default"
        ? repository
        : createMissionArtifactRepository({ preferIndexedDb: false, profileId }),
      list: async () => {
        signalList();
        await listReleased;
        return [];
      },
      get: async () => null,
      save: async (document) => document,
      delete: async () => false,
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    const pending = useMissionControlOsStore.getState().reopenScriptMissionExecution();
    await listStarted;

    const replacementStorage = memoryStorage();
    expect(useMissionControlOsStore.getState().persistShell(replacementStorage, "profile-b")).toBe(true);
    useMissionControlOsStore.setState({ scriptNumericalExecutionStatus: "Profile B empty baseline." });
    releaseList();

    await expect(pending).resolves.toBe(false);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: replacementStorage,
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: "Profile B empty baseline.",
    });
  });

  it("does not publish a delayed reopen error into a replacement profile", async () => {
    let signalList!: () => void;
    let releaseList!: () => void;
    const listStarted = new Promise<void>((resolve) => { signalList = resolve; });
    const listReleased = new Promise<void>((resolve) => { releaseList = resolve; });
    const repository: MissionArtifactRepository = {
      storageKind: "indexeddb",
      durable: true,
      profileId: "default",
      forProfile: (profileId) => profileId === "default"
        ? repository
        : createMissionArtifactRepository({ preferIndexedDb: false, profileId }),
      list: async () => {
        signalList();
        await listReleased;
        throw new Error("controlled stale reopen list failure");
      },
      get: async () => null,
      save: async (document) => document,
      delete: async () => false,
      getRecoveryIssues: () => [],
    };
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    const pending = useMissionControlOsStore.getState().reopenScriptMissionExecution();
    await listStarted;

    const replacementStorage = memoryStorage();
    expect(useMissionControlOsStore.getState().persistShell(replacementStorage, "profile-b")).toBe(true);
    useMissionControlOsStore.setState({ scriptNumericalExecutionStatus: "Profile B error baseline." });
    releaseList();

    await expect(pending).resolves.toBe(false);
    expect(useMissionControlOsStore.getState()).toMatchObject({
      activeProfileId: "profile-b",
      activePersistenceStorage: replacementStorage,
      scriptNumericalExecution: null,
      scriptNumericalExecutionStatus: "Profile B error baseline.",
    });
  });

  it("cancels cooperatively, retains the exact cancelled checkpoint result, and releases all requests", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    useMissionControlOsStore.setState({ guidedEvidenceRepository: repository });
    await useMissionControlOsStore.getState().executeScript();

    const pending = useMissionControlOsStore.getState().executeScriptMission();
    expect(useMissionControlOsStore.getState().scriptNumericalExecutionActiveRequests).toBe(1);
    expect(useMissionControlOsStore.getState().cancelScriptMissionExecution()).toBe(true);
    const evidence = await pending;

    expect(evidence).toMatchObject({ executionStatus: "cancelled", persistence: "persisted" });
    expect(evidence?.parity.status).toBe("unavailable");
    expect(useMissionControlOsStore.getState()).toMatchObject({
      scriptNumericalExecutionBusy: false,
      scriptNumericalExecutionActiveRequests: 0,
    });
    const persisted = await repository.get(evidence!.artifactId);
    expect(persisted?.kind).toBe("execution-result");
    expect((persisted?.payload as { status?: string }).status).toBe("cancelled");
  });
});
