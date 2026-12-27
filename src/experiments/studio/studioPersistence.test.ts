import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  advanceSimulationMicrosteps,
  createSimulationSnapshot,
  type SimulationDefinition
} from "../../simulation/core";
import { createExperimentDocument } from "../model/experimentDocument";
import { branchExperimentFromReplay, createExperimentLineage } from "../lineage/experimentLineage";
import { createTimelineDocument } from "../timeline/timelineDocument";
import { replayTimeline } from "../timeline/timelineReplay";
import { createComparisonDocument } from "../../comparisons/model/comparisonDocument";
import { createComparisonAnalysisDocument } from "../../comparisons/analysis/comparisonAnalysisStore";
import { SI_UNIT_CONTEXT } from "../../units";
import {
  MAX_STUDIO_DOCUMENT_BYTES,
  createUniverseStudioDocument,
  parseUniverseStudioDocumentText,
  retainComparisonAnalysesWithinStudioBudget,
  serializeUniverseStudioDocument,
  validateUniverseStudioDocument,
  type UniverseStudioDocument
} from "./studioDocument";
import {
  createUniverseStudioRepository,
  type StoredStudioRecord
} from "./studioRepository";

const now = "2026-08-08T00:00:00.000Z";

function fixture(): UniverseStudioDocument {
  const source = createExperimentDocument({
    id: "experiment:studio",
    title: "Durable Studio source",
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
    id: "studio-definition",
    bodies: [
      { id: "anchor", mass: 100, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "probe", mass: 1, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 3 } }
    ],
    forceModel: { gravity: { kind: "gravity", strength: 1, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.01, substeps: 2 }
  };
  const baseline = createSimulationSnapshot(definition);
  const latest = advanceSimulationMicrosteps(baseline, definition, 2).snapshot;
  return createUniverseStudioDocument({
    id: "studio:experiment:studio",
    sourceExperimentId: source.id,
    title: "Durable Studio source",
    sourceDocument: source,
    timeline: createTimelineDocument({ id: "timeline:studio", sourceExperimentId: source.id, createdAt: now }),
    lineage: createExperimentLineage(source),
    baselineDefinition: definition,
    baselineSnapshot: baseline,
    latestDefinition: definition,
    latestSnapshot: latest,
    latestLogicalStep: 1,
    namedSelections: [],
    cameraBookmarks: [],
    stories: [],
    studyDefinitions: [],
    studyExecutions: [],
    comparisonAnalyses: [createComparisonAnalysisDocument(createComparisonDocument(source, { id: "comparison:studio", now }), "probe")],
    missions: [],
    createdAt: now,
    updatedAt: now
  });
}

function objectField(value: unknown, key: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Expected object containing ${key}.`);
  const field = (value as Record<string, unknown>)[key];
  if (typeof field !== "object" || field === null || Array.isArray(field)) throw new Error(`Expected object field ${key}.`);
  return field as Record<string, unknown>;
}

function arrayField(value: unknown, key: string): unknown[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`Expected object containing ${key}.`);
  const field = (value as Record<string, unknown>)[key];
  if (!Array.isArray(field)) throw new Error(`Expected array field ${key}.`);
  return field;
}

function activeBurnRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: "burn:studio",
    maneuverId: "maneuver:studio",
    executionId: "execution:studio",
    bodyId: "probe",
    inertialThrust: { x: 1, y: 0 },
    massFlowRate: 0.01,
    minimumMass: 0.9,
    startStep: 2,
    endStepExclusive: 3,
    ...overrides
  };
}

describe("Universe Studio durable document and repository", () => {
  it.each([
    ["snapshot schema version", (value: unknown) => { objectField(value, "latestSnapshot").schemaVersion = 99; }],
    ["nonfinite metrics", (value: unknown) => { objectField(objectField(value, "latestSnapshot"), "metrics").energyDrift = Number.POSITIVE_INFINITY; }],
    ["infinite conservation momentum", (value: unknown) => { objectField(objectField(objectField(objectField(value, "latestSnapshot"), "metrics"), "conservation"), "linearMomentum").x = Number.POSITIVE_INFINITY; }],
    ["malformed conservation baseline", (value: unknown) => { objectField(objectField(objectField(objectField(value, "latestSnapshot"), "metrics"), "baseline"), "linearMomentum").x = Number.NaN; }],
    ["negative drift", (value: unknown) => { objectField(objectField(value, "latestSnapshot"), "metrics").momentumDrift = -1; }],
    ["nonexistent selected body", (value: unknown) => { objectField(value, "latestSnapshot").selectedBodyIds = ["missing"]; }],
    ["duplicate selected body", (value: unknown) => { objectField(value, "latestSnapshot").selectedBodyIds = ["probe", "probe"]; }],
    ["invalid detector pair", (value: unknown) => { objectField(objectField(objectField(value, "latestSnapshot"), "eventDetectorState"), "pairs")["anchor\u0000missing"] = { distance: 1, radialVelocity: 0 }; }],
    ["malformed escaped IDs", (value: unknown) => { objectField(objectField(value, "latestSnapshot"), "eventDetectorState").escapedBodyIds = ["probe", "probe"]; }],
    ["malformed captured IDs", (value: unknown) => { objectField(objectField(value, "latestSnapshot"), "eventDetectorState").capturedBodyIds = ["missing"]; }],
    ["invalid trail key", (value: unknown) => { const trails = objectField(objectField(value, "latestSnapshot"), "trails"); trails.missing = trails.probe; delete trails.probe; }],
    ["invalid trail head", (value: unknown) => { const trail = objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"); trail.head = trail.capacity; }],
    ["invalid trail size", (value: unknown) => { const trail = objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"); trail.size = Number(trail.capacity) + 1; }],
    ["mismatched trail capacity", (value: unknown) => { const trail = objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"); trail.capacity = Number(trail.capacity) - 1; }],
    ["mismatched trail points length", (value: unknown) => { arrayField(objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"), "points").pop(); }],
    ["nonfinite trail position", (value: unknown) => { const point = arrayField(objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"), "points")[0]; objectField(point, "position").x = Number.NaN; }],
    ["backward trail time", (value: unknown) => { const points = arrayField(objectField(objectField(objectField(value, "latestSnapshot"), "trails"), "probe"), "points"); if (typeof points[0] !== "object" || points[0] === null || Array.isArray(points[0]) || typeof points[1] !== "object" || points[1] === null || Array.isArray(points[1])) throw new Error("Expected trail points."); (points[0] as Record<string, unknown>).time = 0.01; (points[1] as Record<string, unknown>).time = 0; }],
    ["unsupported accuracy mode", (value: unknown) => { objectField(objectField(value, "latestDefinition"), "runtime").accuracyMode = "balanced"; }],
    ["unsupported integrator", (value: unknown) => { objectField(objectField(value, "latestDefinition"), "integrator").id = "euler"; }],
    ["contradictory integrator metadata", (value: unknown) => { objectField(objectField(value, "latestDefinition"), "integrator").order = 4; }],
    ["malformed collision policy", (value: unknown) => { objectField(value, "latestDefinition").collisionPolicy = { type: "merge", survivor: "random" }; }],
    ["invalid drag model", (value: unknown) => { objectField(objectField(value, "latestDefinition"), "forceModel").drag = { kind: "drag", coefficient: 1, model: "cubic" }; }],
    ["unknown nested keys", (value: unknown) => { objectField(objectField(objectField(value, "latestSnapshot"), "metrics"), "conservation").secret = true; }]
    ,["invalid active-burn schema", (value: unknown) => { arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns").push(activeBurnRecord({ schemaVersion: 99 })); }]
    ,["nonexistent active-burn body", (value: unknown) => { arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns").push(activeBurnRecord({ bodyId: "missing" })); }]
    ,["nonfinite active-burn thrust", (value: unknown) => { arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns").push(activeBurnRecord({ inertialThrust: { x: Number.POSITIVE_INFINITY, y: 0 } })); }]
    ,["active-burn mass floor above body mass", (value: unknown) => { arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns").push(activeBurnRecord({ minimumMass: 1 })); }]
    ,["inactive active-burn core range", (value: unknown) => { arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns").push(activeBurnRecord({ startStep: 3, endStepExclusive: 4 })); }]
    ,["duplicate active burn for one body", (value: unknown) => { const burns = arrayField(objectField(value, "latestSnapshot"), "activeFiniteBurns"); burns.push(activeBurnRecord(), activeBurnRecord({ id: "burn:duplicate" })); }]
    ,["malformed comparison analysis", (value: unknown) => { (arrayField(value, "comparisonAnalyses")[0] as Record<string, unknown>).unexpected = true; }]
    ,["malformed unit context", (value: unknown) => { objectField(objectField(value, "unitContext"), "system").lengthScale = Number.NaN; }]
    ,["source unit-system disagreement", (value: unknown) => { if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Expected Studio object."); (value as Record<string, unknown>).unitContext = structuredClone(SI_UNIT_CONTEXT); }]
  ])("atomically rejects a persisted record with %s", (_label, corrupt) => {
    const candidate: unknown = structuredClone(fixture());
    corrupt(candidate);
    expect(validateUniverseStudioDocument(candidate)).toEqual(expect.objectContaining({ ok: false }));
  });

  it("does not partially replace a valid repository record when strict validation rejects an update", async () => {
    const repository = createUniverseStudioRepository({ indexedDBFactory: null });
    const valid = fixture();
    await repository.save(valid);
    const invalid: unknown = structuredClone(valid);
    objectField(invalid, "latestSnapshot").selectedBodyIds = ["missing"];

    await expect(repository.save(invalid as UniverseStudioDocument)).rejects.toThrow(/selectedBodyIds|simulation latest snapshot/i);
    expect(await repository.get(valid.id)).toEqual(valid);
  });

  it("round-trips strict bounded data and migrates the legacy schema atomically", () => {
    const document = fixture();
    expect(parseUniverseStudioDocumentText(serializeUniverseStudioDocument(document))).toEqual({ ok: true, value: document });
    const schemaTwo = structuredClone(document) as unknown as Record<string, unknown>;
    schemaTwo.schemaVersion = 2;
    delete schemaTwo.unitContext;
    const legacySource = objectField(schemaTwo, "sourceDocument");
    legacySource.schemaVersion = 3;
    delete legacySource.unitContext;
    for (const key of ["baselineDefinition", "latestDefinition"] as const) {
      objectField(schemaTwo, key).schemaVersion = 1;
    }
    for (const key of ["baselineSnapshot", "latestSnapshot"] as const) {
      const snapshot = objectField(schemaTwo, key);
      snapshot.schemaVersion = 1;
      delete snapshot.activeFiniteBurns;
    }
    expect(parseUniverseStudioDocumentText(JSON.stringify(schemaTwo))).toEqual({
      ok: true,
      value: document,
    });
    const schemaOne = structuredClone(document) as unknown as Record<string, unknown>;
    schemaOne.schemaVersion = 1;
    delete schemaOne.unitContext;
    const schemaOneSource = objectField(schemaOne, "sourceDocument");
    schemaOneSource.schemaVersion = 3;
    delete schemaOneSource.unitContext;
    delete (schemaOne as Partial<UniverseStudioDocument>).comparisonAnalyses;
    expect(parseUniverseStudioDocumentText(JSON.stringify(schemaOne))).toEqual({ ok: true, value: { ...document, comparisonAnalyses: [] } });
    const legacy = { ...schemaOne, schemaVersion: 0 };
    expect(parseUniverseStudioDocumentText(JSON.stringify(legacy))).toEqual({ ok: true, value: { ...document, comparisonAnalyses: [] } });
    expect(parseUniverseStudioDocumentText(JSON.stringify({ ...document, unknown: true }))).toEqual(
      expect.objectContaining({ ok: false })
    );
    expect(parseUniverseStudioDocumentText(JSON.stringify({ ...document, schemaVersion: 99 }))).toEqual(
      expect.objectContaining({ ok: false })
    );
    expect(parseUniverseStudioDocumentText(`{"padding":"${"x".repeat(MAX_STUDIO_DOCUMENT_BYTES)}"}`)).toEqual(
      expect.objectContaining({ ok: false, error: expect.stringMatching(/size bound/i) })
    );
  });

  it("deterministically tail-decimates maximum comparison evidence to the durable byte envelope", () => {
    const base = { ...fixture(), comparisonAnalyses: [] };
    const seed = fixture().comparisonAnalyses[0];
    const maximum = {
      ...seed,
      latestExecutionId: "execution:maximum",
      eventMarkers: [],
      series: seed.series.map((series) => ({
        ...series,
        samples: Array.from({ length: 2_000 }, (_, index) => ({
          ...series.samples[0],
          simulationTime: index,
          value: series.samples[0].value === null ? null : index,
          executionId: "execution:maximum",
          bodyIds: [...series.samples[0].bodyIds]
        }))
      }))
    };
    expect(JSON.stringify({ ...base, comparisonAnalyses: [maximum] }).length).toBeGreaterThan(MAX_STUDIO_DOCUMENT_BYTES);

    const retained = retainComparisonAnalysesWithinStudioBudget(base, [maximum]);
    expect(retained).toHaveLength(1);
    expect(retained[0].series.every((series) => series.samples.length > 0 && series.samples.length < 2_000)).toBe(true);
    expect(retained[0].series.every((series) => series.samples.at(-1)?.simulationTime === 1_999)).toBe(true);
    const serialized = serializeUniverseStudioDocument({ ...base, comparisonAnalyses: retained });
    expect(new TextEncoder().encode(serialized).byteLength).toBeLessThanOrEqual(MAX_STUDIO_DOCUMENT_BYTES);
  });

  it("isolates a corrupt record while retaining a valid volatile session", async () => {
    const valid = fixture();
    const repository = createUniverseStudioRepository({
      indexedDBFactory: null,
      initialRecords: [
        { id: valid.id, serializedDocument: serializeUniverseStudioDocument(valid), updatedAt: valid.updatedAt },
        { id: "studio:corrupt", serializedDocument: "{not-json", updatedAt: valid.updatedAt }
      ]
    });
    expect(repository.durable).toBe(false);
    expect(repository.storageKind).toBe("memory");
    expect(await repository.list()).toEqual([valid]);
    expect(repository.getRecoveryIssues()).toEqual([
      expect.objectContaining({ id: "studio:corrupt", error: expect.stringMatching(/valid JSON/i) })
    ]);
    expect((await repository.estimateStorage()).usage).toBeGreaterThan(0);
  });

  it("discovers persisted branch lineage and independently archives and deletes sessions", async () => {
    const base = fixture();
    const replay = replayTimeline(
      base.baselineDefinition,
      base.baselineSnapshot,
      base.timeline,
      { coreStep: 0 }
    );
    const branch = branchExperimentFromReplay(base.sourceDocument, base.lineage, replay, {
      id: "experiment:child",
      title: "Child",
      timelineEntryId: null,
      logicalStep: 0,
      createdAt: "2026-08-08T00:01:00.000Z"
    });
    const withBranch = createUniverseStudioDocument({ ...base, lineage: branch.lineage });
    const repository = createUniverseStudioRepository({ indexedDBFactory: null, now: () => "2026-08-08T00:02:00.000Z" });
    await repository.save(withBranch);
    const reopened = await repository.get(withBranch.id);
    expect(reopened?.lineage.nodes.map((node) => node.experimentId)).toEqual([
      "experiment:studio", "experiment:child"
    ]);
    expect((await repository.setArchived(withBranch.id, true))?.archived).toBe(true);
    expect(await repository.list()).toEqual([]);
    expect(await repository.list({ includeArchived: true })).toHaveLength(1);
    expect(await repository.delete(withBranch.id)).toBe(true);
    expect(await repository.get(withBranch.id)).toBeNull();
  });

  it("persists atomically across newly created durable repository instances and retries open failure", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.failNextOpen(new DOMException("temporary Studio outage", "UnknownError"));
    const first = createUniverseStudioRepository({ indexedDBFactory: indexedDb.factory, databaseName: "studio-reload" });
    expect(first.durable).toBe(true);
    await expect(first.save(fixture())).rejects.toThrow(/temporary Studio outage/i);
    await first.save(fixture());

    const reloaded = createUniverseStudioRepository({ indexedDBFactory: indexedDb.factory, databaseName: "studio-reload" });
    expect((await reloaded.get(fixture().id))?.timeline.id).toBe("timeline:studio");
    expect((await reloaded.get(fixture().id))?.comparisonAnalyses[0]).toMatchObject({
      comparisonId: "comparison:studio",
      controlExperimentId: "comparison:studio:control",
      variantExperimentId: "comparison:studio:variant"
    });
    indexedDb.failNextTransaction(new DOMException("Studio quota exceeded", "QuotaExceededError"));
    await expect(reloaded.save(fixture())).rejects.toMatchObject({ name: "QuotaExceededError" });
    expect((await reloaded.get(fixture().id))?.id).toBe(fixture().id);
  });
});

interface DatabaseState {
  stores: Map<string, Map<string, StoredStudioRecord>>;
}

class ControlledIndexedDb {
  private readonly databases = new Map<string, DatabaseState>();
  private readonly openFailures: Error[] = [];
  private readonly transactionFailures: Error[] = [];

  public readonly factory = { open: (name: string) => this.open(name) } as unknown as IDBFactory;

  public failNextOpen(error: Error): void { this.openFailures.push(error); }
  public failNextTransaction(error: Error): void { this.transactionFailures.push(error); }

  private open(name: string): IDBOpenDBRequest {
    const request = {} as IDBOpenDBRequest;
    queueMicrotask(() => {
      const failure = this.openFailures.shift();
      if (failure) {
        defineValue(request, "error", failure);
        request.onerror?.(new Event("error"));
        return;
      }
      let state = this.databases.get(name);
      const upgrade = !state;
      if (!state) {
        state = { stores: new Map() };
        this.databases.set(name, state);
      }
      const database = this.database(state);
      defineValue(request, "result", database);
      if (upgrade) request.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
      request.onsuccess?.(new Event("success"));
    });
    return request;
  }

  private database(state: DatabaseState): IDBDatabase {
    return {
      objectStoreNames: { contains: (name: string) => state.stores.has(name) },
      createObjectStore: (name: string) => {
        state.stores.set(name, new Map());
        return {} as IDBObjectStore;
      },
      transaction: (storeName: string | string[]) => {
        const name = typeof storeName === "string" ? storeName : storeName[0];
        const records = state.stores.get(name);
        if (!records) throw new DOMException("Missing Studio store.", "NotFoundError");
        return this.transaction(records);
      },
      close: () => undefined
    } as unknown as IDBDatabase;
  }

  private transaction(records: Map<string, StoredStudioRecord>): IDBTransaction {
    const transaction = {} as IDBTransaction;
    defineValue(transaction, "error", null);
    const store = {
      put: (record: StoredStudioRecord) => {
        queueMicrotask(() => {
          const failure = this.transactionFailures.shift();
          if (failure) {
            defineValue(transaction, "error", failure);
            transaction.onerror?.(new Event("error"));
            return;
          }
          records.set(record.id, { ...record });
          transaction.oncomplete?.(new Event("complete"));
        });
        return {} as IDBRequest;
      },
      delete: (id: string) => {
        queueMicrotask(() => {
          records.delete(id);
          transaction.oncomplete?.(new Event("complete"));
        });
        return {} as IDBRequest;
      },
      get: (id: string) => readRequest(() => {
        const record = records.get(id);
        return record ? { ...record } : undefined;
      }),
      getAll: () => readRequest(() => [...records.values()].map((record) => ({ ...record })))
    } as unknown as IDBObjectStore;
    transaction.objectStore = () => store;
    return transaction;
  }
}

function readRequest<T>(read: () => T): IDBRequest<T> {
  const request = {} as IDBRequest<T>;
  queueMicrotask(() => {
    defineValue(request, "result", read());
    request.onsuccess?.(new Event("success"));
  });
  return request;
}

function defineValue(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, value });
}
