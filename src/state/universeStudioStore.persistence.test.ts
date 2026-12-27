import { afterEach, describe, expect, it, vi } from "vitest";
import { createExperimentLineage } from "../experiments/lineage";
import { createExperimentDocument } from "../experiments/model/experimentDocument";
import { createComparisonDocument } from "../comparisons/model/comparisonDocument";
import { createComparisonAnalysisDocument } from "../comparisons/analysis/comparisonAnalysisStore";
import { challengeToBuiltInMission, duplicateBuiltInMission } from "../challenges/authoring/missionAuthoring";
import { challengeCatalog } from "../challenges/catalog/challengeCatalog";
import {
  MemoryUniverseStudioRepository,
  type UniverseStudioDocument,
  type UniverseStudioRepository
} from "../experiments/studio";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../simulation/core";
import {
  setUniverseStudioRepository,
  useUniverseStudioStore
} from "./universeStudioStore";

const now = "2026-08-08T00:00:00.000Z";

afterEach(() => {
  vi.useRealTimers();
  setUniverseStudioRepository(new MemoryUniverseStudioRepository());
});

describe("Universe Studio store persistence", () => {
  it("saves and recovers timeline metadata from the exact same repository object", async () => {
    const repository = new MemoryUniverseStudioRepository({ now: () => now });
    setUniverseStudioRepository(repository);
    const input = sessionInput();
    useUniverseStudioStore.getState().beginSession(input, createExperimentLineage(input.sourceDocument));
    useUniverseStudioStore.getState().saveNamedSelection({
      schemaVersion: 1,
      id: "named-selection:pair",
      name: "Binary pair",
      bodyIds: ["anchor", "probe"],
      createdAt: now
    });
    useUniverseStudioStore.getState().createCheckpoint("Start", { id: "checkpoint:start", createdAt: now });
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    expect((await repository.get(`studio:${input.sourceDocument.id}`))?.namedSelections[0].name).toBe("Binary pair");

    useUniverseStudioStore.getState().beginSession(input, createExperimentLineage(input.sourceDocument));
    expect(useUniverseStudioStore.getState().namedSelections).toEqual([]);
    expect(await useUniverseStudioStore.getState().discoverRecovery()).toBe(true);
    expect(await useUniverseStudioStore.getState().recoverSession()).toBe(true);
    expect(useUniverseStudioStore.getState()).toMatchObject({
      persistenceStatus: "saved",
      durable: false,
      namedSelections: [{ id: "named-selection:pair", name: "Binary pair" }]
    });
    expect(useUniverseStudioStore.getState().document?.checkpoints[0].replayHash).toMatch(/^fnv1a32:/);
  });

  it("persists and restores bounded independent comparison-arm history", async () => {
    const repository = new MemoryUniverseStudioRepository({ now: () => now });
    setUniverseStudioRepository(repository);
    const input = sessionInput();
    useUniverseStudioStore.getState().beginSession(input);
    const comparison = createComparisonDocument(input.sourceDocument, { id: "comparison:durable", now });
    const analysis = createComparisonAnalysisDocument(comparison, "probe");
    useUniverseStudioStore.getState().upsertComparisonAnalysis(analysis);
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);

    useUniverseStudioStore.getState().beginSession(input);
    expect(useUniverseStudioStore.getState().comparisonAnalyses).toEqual([]);
    expect(await useUniverseStudioStore.getState().discoverRecovery()).toBe(true);
    expect(await useUniverseStudioStore.getState().recoverSession()).toBe(true);
    expect(useUniverseStudioStore.getState().comparisonAnalyses).toEqual([analysis]);
  });

  it("keeps focused comparison evidence in memory when no Studio session is initialized", () => {
    const input = sessionInput();
    const analysis = createComparisonAnalysisDocument(
      createComparisonDocument(input.sourceDocument, { id: "comparison:standalone", now }),
      "probe"
    );
    useUniverseStudioStore.setState({ document: null, sourceDocument: null, comparisonAnalyses: [], mutationRevision: 0, lastError: null });
    useUniverseStudioStore.getState().upsertComparisonAnalysis(analysis);
    expect(useUniverseStudioStore.getState()).toMatchObject({ comparisonAnalyses: [], mutationRevision: 0, lastError: null });
  });

  it("keeps failed durable saves visibly failed and retryable", async () => {
    let shouldFail = true;
    const memory = new MemoryUniverseStudioRepository();
    const repository: UniverseStudioRepository = {
      storageKind: "indexeddb",
      durable: true,
      list: (options) => memory.list(options),
      get: (id) => memory.get(id),
      save: async (document) => {
        if (shouldFail) throw new DOMException("Studio quota exhausted", "QuotaExceededError");
        return memory.save(document);
      },
      delete: (id) => memory.delete(id),
      setArchived: (id, archived) => memory.setArchived(id, archived),
      estimateStorage: () => memory.estimateStorage(),
      getRecoveryIssues: () => memory.getRecoveryIssues()
    };
    setUniverseStudioRepository(repository);
    const input = sessionInput();
    useUniverseStudioStore.getState().beginSession(input, createExperimentLineage(input.sourceDocument));
    await Promise.resolve();
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(false);
    expect(useUniverseStudioStore.getState()).toMatchObject({
      persistenceStatus: "error",
      durable: true,
      lastError: expect.stringMatching(/quota exhausted/i)
    });
    shouldFail = false;
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    expect(useUniverseStudioStore.getState()).toMatchObject({ persistenceStatus: "saved", lastError: null });
  });

  it.each([
    ["timeline edit", false],
    ["atomic group edit", true],
    ["mission edit", "mission"]
  ])("discovers delayed recovery after a %s without overwriting the edited session", async (_label, mutation) => {
    const memory = new MemoryUniverseStudioRepository({ now: () => now });
    setUniverseStudioRepository(memory);
    const input = sessionInput();
    useUniverseStudioStore.getState().beginSession(input);
    useUniverseStudioStore.getState().createCheckpoint("Persisted", { id: "checkpoint:persisted", createdAt: now });
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    const persisted = await memory.get(`studio:${input.sourceDocument.id}`);
    expect(persisted).not.toBeNull();

    const delayed = deferred<UniverseStudioDocument | null>();
    const repository = repositoryFacade(memory, { durable: true, storageKind: "indexeddb", get: () => delayed.promise });
    setUniverseStudioRepository(repository);
    useUniverseStudioStore.getState().beginSession(input);
    const group = mutation === true;
    const mission = mutation === "mission";
    const editedBodies = input.definition.bodies.map((body, index) => index === 1 ? { ...body, mass: group ? 3 : 2 } : body);
    const editedDefinition = { ...input.definition, bodies: editedBodies };
    const commands = group
      ? editedBodies.map((body, index) => ({ id: `command:group:${index}`, type: "replace-body" as const, body }))
      : [{ id: "command:timeline-edit", type: "replace-body" as const, body: editedBodies[1] }];
    if (mission) {
      useUniverseStudioStore.getState().upsertMission(duplicateBuiltInMission(
        challengeToBuiltInMission(challengeCatalog[0]),
        { id: "mission:delayed-recovery" }
      ));
    } else {
      useUniverseStudioStore.getState().recordCommands({
        commands,
        simulationTime: 0,
        coreStep: 0,
        logicalStep: 0,
        summary: group ? "Atomic group edit" : "Timeline edit",
        definition: editedDefinition,
        snapshot: createSimulationSnapshot(editedDefinition)
      });
    }
    delayed.resolve(persisted);
    await Promise.resolve();
    await Promise.resolve();

    expect(useUniverseStudioStore.getState().document?.entries).toHaveLength(mission ? 0 : group ? 2 : 1);
    expect(useUniverseStudioStore.getState().missions).toHaveLength(mission ? 1 : 0);
    if (!mission) expect(useUniverseStudioStore.getState().latestDefinition?.bodies[1].mass).toBe(group ? 3 : 2);
    expect(useUniverseStudioStore.getState()).toMatchObject({ recoveryCandidate: { id: persisted!.id }, persistenceStatus: "pending" });
  });

  it("invalidates delayed recovery when the user switches experiments", async () => {
    const delayed = deferred<UniverseStudioDocument | null>();
    const memory = new MemoryUniverseStudioRepository();
    setUniverseStudioRepository(repositoryFacade(memory, { durable: true, storageKind: "indexeddb", get: () => delayed.promise }));
    const first = sessionInput("experiment:first");
    const second = sessionInput("experiment:second");
    useUniverseStudioStore.getState().beginSession(first);
    useUniverseStudioStore.getState().beginSession(second);
    delayed.resolve(null);
    await Promise.resolve();
    await Promise.resolve();
    expect(useUniverseStudioStore.getState()).toMatchObject({ sourceDocument: { id: "experiment:second" }, recoveryCandidate: null });
  });

  it("rejects malformed recovered core state atomically and retains the active session", async () => {
    const memory = new MemoryUniverseStudioRepository({ now: () => now });
    const input = sessionInput();
    setUniverseStudioRepository(memory);
    useUniverseStudioStore.getState().beginSession(input);
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    const malformed = structuredClone(await memory.get(`studio:${input.sourceDocument.id}`))!;
    (malformed.latestSnapshot as unknown as { selectedBodyIds: string[] }).selectedBodyIds = ["missing"];
    setUniverseStudioRepository(repositoryFacade(memory, { durable: true, storageKind: "indexeddb", get: async () => malformed }));
    useUniverseStudioStore.getState().beginSession(input);
    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:active"));

    expect(await useUniverseStudioStore.getState().discoverRecovery()).toBe(true);
    expect(await useUniverseStudioStore.getState().recoverSession()).toBe(false);
    expect(useUniverseStudioStore.getState()).toMatchObject({
      sourceDocument: { id: input.sourceDocument.id },
      namedSelections: [{ id: "selection:active" }],
      mutationRevision: 1,
      persistenceStatus: "error",
      lastError: expect.stringMatching(/rejected atomically/i)
    });
  });

  it("dismisses recovery without falsely clearing unsaved mutation state", async () => {
    const memory = new MemoryUniverseStudioRepository({ now: () => now });
    setUniverseStudioRepository(memory);
    const input = sessionInput();
    useUniverseStudioStore.getState().beginSession(input);
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    expect(await useUniverseStudioStore.getState().discoverRecovery()).toBe(true);
    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:pending"));
    useUniverseStudioStore.getState().dismissRecovery();
    expect(useUniverseStudioStore.getState()).toMatchObject({ recoveryCandidate: null, persistenceStatus: "pending", mutationRevision: 1 });
  });

  it("requires an explicit discovered candidate and cannot overwrite an edit made while discovery is delayed", async () => {
    const memory = new MemoryUniverseStudioRepository({ now: () => now });
    const input = sessionInput();
    setUniverseStudioRepository(memory);
    useUniverseStudioStore.getState().beginSession(input);
    useUniverseStudioStore.getState().createCheckpoint("Persisted", { id: "checkpoint:persisted", createdAt: now });
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    const persisted = await memory.get(`studio:${input.sourceDocument.id}`);
    const delayed = deferred<UniverseStudioDocument | null>();
    setUniverseStudioRepository(repositoryFacade(memory, { durable: true, storageKind: "indexeddb", get: () => delayed.promise }));
    useUniverseStudioStore.getState().beginSession(input);

    expect(await useUniverseStudioStore.getState().recoverSession()).toBe(false);
    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:during-discovery"));
    delayed.resolve(persisted);
    await Promise.resolve();
    await Promise.resolve();

    expect(useUniverseStudioStore.getState()).toMatchObject({
      namedSelections: [{ id: "selection:during-discovery" }],
      mutationRevision: 1,
      persistenceStatus: "pending",
      recoveryCandidate: { id: persisted!.id }
    });
  });

  it("cancels a scheduled autosave when switching sessions or deleting the saved session", async () => {
    vi.useFakeTimers();
    const memory = new MemoryUniverseStudioRepository();
    const save = vi.fn((document: UniverseStudioDocument) => memory.save(document));
    setUniverseStudioRepository(repositoryFacade(memory, { save }));
    const first = sessionInput("experiment:first");
    const second = sessionInput("experiment:second");
    useUniverseStudioStore.getState().beginSession(first);
    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:first"));
    useUniverseStudioStore.getState().beginSession(second);
    await vi.advanceTimersByTimeAsync(501);
    expect(save).not.toHaveBeenCalled();

    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:second"));
    await useUniverseStudioStore.getState().deleteCurrentSession();
    await vi.advanceTimersByTimeAsync(501);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps a newer revision pending during an in-flight save and follows with the newer snapshot", async () => {
    vi.useFakeTimers();
    const memory = new MemoryUniverseStudioRepository();
    const firstSave = deferred<UniverseStudioDocument>();
    const savedDocuments: UniverseStudioDocument[] = [];
    const save = vi.fn(async (document: UniverseStudioDocument) => {
      savedDocuments.push(document);
      if (savedDocuments.length === 1) return firstSave.promise;
      return memory.save(document);
    });
    setUniverseStudioRepository(repositoryFacade(memory, { save }));
    useUniverseStudioStore.getState().beginSession(sessionInput());
    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:first"));
    const saving = useUniverseStudioStore.getState().saveSession();
    await Promise.resolve();
    expect(savedDocuments).toHaveLength(1);

    useUniverseStudioStore.getState().saveNamedSelection(namedSelection("selection:second"));
    expect(useUniverseStudioStore.getState()).toMatchObject({ mutationRevision: 2, persistenceStatus: "pending" });
    firstSave.resolve(savedDocuments[0]);
    expect(await saving).toBe(true);
    expect(useUniverseStudioStore.getState()).toMatchObject({ savedRevision: 1, mutationRevision: 2, persistenceStatus: "pending" });

    await vi.advanceTimersByTimeAsync(501);
    await Promise.resolve();
    await Promise.resolve();
    expect(savedDocuments).toHaveLength(2);
    expect(savedDocuments[1].namedSelections.map((selection) => selection.id)).toEqual(["selection:first", "selection:second"]);
    expect(useUniverseStudioStore.getState()).toMatchObject({ savedRevision: 2, mutationRevision: 2, persistenceStatus: "saved" });
  });

  it("keeps volatile mode explicit while still allowing deliberate in-session saves", async () => {
    const repository = new MemoryUniverseStudioRepository();
    setUniverseStudioRepository(repository);
    useUniverseStudioStore.getState().beginSession(sessionInput());
    expect(useUniverseStudioStore.getState()).toMatchObject({ durable: false, storageKind: "memory" });
    expect(await useUniverseStudioStore.getState().saveSession()).toBe(true);
    expect(useUniverseStudioStore.getState()).toMatchObject({ durable: false, storageKind: "memory", persistenceStatus: "saved" });
  });
});

function sessionInput(id = "experiment:studio-store") {
  const sourceDocument = createExperimentDocument({
    id,
    title: "Studio store",
    initialUniverse: {
      simulationType: "nbody",
      params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
      bodies: [
        { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, color: "#fff", fixed: true },
        { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 }, color: "#0ff" }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now });
  const definition: SimulationDefinition = {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: `studio-store-definition:${id}`,
    bodies: [
      { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 } }
    ],
    forceModel: { gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" }
  };
  return {
    timelineId: `timeline:${id}`,
    sourceDocument,
    definition,
    snapshot: createSimulationSnapshot(definition),
    logicalStep: 0,
    createdAt: now
  };
}

function namedSelection(id: string) {
  return { schemaVersion: 1 as const, id, name: id, bodyIds: ["anchor", "probe"], createdAt: now };
}

function repositoryFacade(
  memory: MemoryUniverseStudioRepository,
  overrides: Partial<UniverseStudioRepository>
): UniverseStudioRepository {
  return {
    storageKind: "memory",
    durable: false,
    list: (options) => memory.list(options),
    get: (id) => memory.get(id),
    save: (document) => memory.save(document),
    delete: (id) => memory.delete(id),
    setArchived: (id, archived) => memory.setArchived(id, archived),
    estimateStorage: () => memory.estimateStorage(),
    getRecoveryIssues: () => memory.getRecoveryIssues(),
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}
