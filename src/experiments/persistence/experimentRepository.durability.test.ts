import { describe, expect, it } from "vitest";
import {
  createExperimentRepository,
  ExperimentAutosaveController,
  type StoredExperimentRecord
} from "./experimentRepository";
import {
  createExperimentDocument,
  type ExperimentUniverseSnapshot
} from "../model/experimentDocument";

function makeExperiment() {
  const initialUniverse: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: { G: 1, gravityExponent: 2, dt: 0.01, softening: 0 },
    bodies: [
      {
        id: "primary",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 1000,
        radius: 4,
        color: "#ffffff"
      }
    ],
    simulationTime: 0,
    stepCount: 0
  };
  return createExperimentDocument(
    {
      id: "durability-test",
      title: "Durability test",
      initialUniverse
    },
    { now: "2026-08-01T00:00:00.000Z" }
  );
}

type OpenOutcome =
  | { kind: "error"; error: Error }
  | { kind: "blocked"; lateSuccess: boolean }
  | { kind: "success" };

type WriteOutcome =
  | { kind: "throw"; error: Error }
  | { kind: "error"; error: Error }
  | { kind: "abort"; error: Error };

interface ControlledDatabaseState {
  objectStores: Map<string, Map<string, StoredExperimentRecord>>;
}

/**
 * Minimal deterministic IndexedDB double. It models the async boundaries the
 * repository relies on while keeping one database map shared across newly
 * created repository instances, like a browser origin would.
 */
class ControlledIndexedDb {
  private readonly databases = new Map<string, ControlledDatabaseState>();
  private readonly openOutcomes: OpenOutcome[] = [];
  private readonly writeOutcomes: WriteOutcome[] = [];
  private readonly readFailures: Error[] = [];
  readonly createdObjectStoreNames: string[] = [];
  closedConnectionCount = 0;

  readonly factory = {
    open: (name: string) => this.open(name)
  } as unknown as IDBFactory;

  failNextOpen(error: Error): void {
    this.openOutcomes.push({ kind: "error", error });
  }

  blockNextOpen(): void {
    this.openOutcomes.push({ kind: "blocked", lateSuccess: false });
  }

  blockNextOpenThenSucceed(): void {
    this.openOutcomes.push({ kind: "blocked", lateSuccess: true });
  }

  throwOnNextWrite(error: Error): void {
    this.writeOutcomes.push({ kind: "throw", error });
  }

  failNextTransaction(error: Error): void {
    this.writeOutcomes.push({ kind: "error", error });
  }

  abortNextTransaction(error: Error): void {
    this.writeOutcomes.push({ kind: "abort", error });
  }

  failNextRead(error: Error): void {
    this.readFailures.push(error);
  }

  private open(name: string): IDBOpenDBRequest {
    const request = {} as IDBOpenDBRequest;
    queueMicrotask(() => {
      const outcome = this.openOutcomes.shift() ?? { kind: "success" as const };
      if (outcome.kind === "error") {
        defineValue(request, "error", outcome.error);
        request.onerror?.(new Event("error"));
        return;
      }
      if (outcome.kind === "blocked") {
        request.onblocked?.(new Event("blocked") as IDBVersionChangeEvent);
        if (outcome.lateSuccess) {
          queueMicrotask(() => this.completeOpen(name, request));
        }
        return;
      }

      this.completeOpen(name, request);
    });
    return request;
  }

  private completeOpen(name: string, request: IDBOpenDBRequest): void {
    let state = this.databases.get(name);
    const needsUpgrade = !state;
    if (!state) {
      state = { objectStores: new Map() };
      this.databases.set(name, state);
    }
    const database = this.createDatabase(state);
    defineValue(request, "result", database);
    if (needsUpgrade) {
      request.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
    }
    request.onsuccess?.(new Event("success"));
  }

  private createDatabase(state: ControlledDatabaseState): IDBDatabase {
    return {
      objectStoreNames: {
        contains: (name: string) => state.objectStores.has(name)
      },
      createObjectStore: (name: string) => {
        if (state.objectStores.has(name)) {
          throw new DOMException(`Object store '${name}' already exists.`, "ConstraintError");
        }
        state.objectStores.set(name, new Map());
        this.createdObjectStoreNames.push(name);
        return {} as IDBObjectStore;
      },
      transaction: (storeNames: string | string[]) => {
        const name = typeof storeNames === "string" ? storeNames : storeNames[0];
        const records = name ? state.objectStores.get(name) : undefined;
        if (!records) {
          throw new DOMException(`Object store '${name ?? ""}' does not exist.`, "NotFoundError");
        }
        return this.createTransaction(records);
      },
      close: () => {
        this.closedConnectionCount += 1;
      }
    } as unknown as IDBDatabase;
  }

  private createTransaction(records: Map<string, StoredExperimentRecord>): IDBTransaction {
    const transaction = {} as IDBTransaction;
    defineValue(transaction, "error", null);

    const scheduleWrite = <Value>(
      mutation: () => void,
      result: Value
    ): IDBRequest<Value> => {
      const outcome = this.writeOutcomes.shift();
      if (outcome?.kind === "throw") throw outcome.error;

      const request = {} as IDBRequest<Value>;
      queueMicrotask(() => {
        if (outcome?.kind === "error" || outcome?.kind === "abort") {
          defineValue(transaction, "error", outcome.error);
          if (outcome.kind === "abort") transaction.onabort?.(new Event("abort"));
          else transaction.onerror?.(new Event("error"));
          return;
        }
        mutation();
        defineValue(request, "result", result);
        request.onsuccess?.(new Event("success"));
        transaction.oncomplete?.(new Event("complete"));
      });
      return request;
    };

    const objectStore = {
      put: (record: StoredExperimentRecord) => scheduleWrite(
        () => records.set(record.id, { ...record }),
        record.id
      ),
      delete: (id: string) => scheduleWrite(() => records.delete(id), undefined),
      get: (id: string) => this.createReadRequest(() => {
        const record = records.get(id);
        return record ? { ...record } : undefined;
      }),
      getAll: () => this.createReadRequest(() =>
        [...records.values()].map((record) => ({ ...record }))
      )
    } as unknown as IDBObjectStore;

    transaction.objectStore = () => objectStore;
    return transaction;
  }

  private createReadRequest<Value>(read: () => Value): IDBRequest<Value> {
    const request = {} as IDBRequest<Value>;
    queueMicrotask(() => {
      const error = this.readFailures.shift();
      if (error) {
        defineValue(request, "error", error);
        request.onerror?.(new Event("error"));
        return;
      }
      defineValue(request, "result", read());
      request.onsuccess?.(new Event("success"));
    });
    return request;
  }
}

function defineValue(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, value });
}

describe("experiment repository durability", () => {
  it("uses an explicitly volatile repository only when IndexedDB is unavailable", () => {
    const repository = createExperimentRepository({ indexedDBFactory: null });

    expect(repository.storageKind).toBe("memory");
    expect(repository.durable).toBe(false);
  });

  it("rejects a database open failure instead of returning a successful memory save", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.failNextOpen(new DOMException("durable storage unavailable", "UnknownError"));
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    expect(repository.storageKind).toBe("indexeddb");
    expect(repository.durable).toBe(true);
    await expect(repository.save(makeExperiment())).rejects.toThrow(
      /durable storage unavailable/i
    );
  });

  it("rejects when database opening is blocked by another browser context", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.blockNextOpen();
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    await expect(repository.save(makeExperiment())).rejects.toThrow(/blocked by another browser context/i);
  });

  it("closes an unobserved connection when a rejected blocked open later succeeds", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.blockNextOpenThenSucceed();
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    await expect(repository.save(makeExperiment())).rejects.toThrow(/blocked by another browser context/i);
    await new Promise<void>((resolve) => queueMicrotask(resolve));

    expect(indexedDb.closedConnectionCount).toBe(1);
    expect(indexedDb.createdObjectStoreNames).toEqual(["experiments"]);

    await repository.save(makeExperiment());
    expect((await repository.get("durability-test"))?.title).toBe("Durability test");
    expect(indexedDb.closedConnectionCount).toBe(1);
  });

  it("rejects a synchronous object-store write failure", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.throwOnNextWrite(new DOMException("record write rejected", "DataError"));
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    await expect(repository.save(makeExperiment())).rejects.toThrow(/record write rejected/i);
  });

  it("rejects an aborted durable transaction", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.abortNextTransaction(new DOMException("transaction deliberately aborted", "AbortError"));
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    await expect(repository.save(makeExperiment())).rejects.toThrow(/deliberately aborted/i);
  });

  it("rejects a quota-style transaction failure", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.failNextTransaction(new DOMException("origin quota exceeded", "QuotaExceededError"));
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });

    await expect(repository.save(makeExperiment())).rejects.toMatchObject({
      name: "QuotaExceededError",
      message: "origin quota exceeded"
    });
  });

  it("rejects a read failure after a prior successful save", async () => {
    const indexedDb = new ControlledIndexedDb();
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });
    await repository.save(makeExperiment());
    indexedDb.failNextRead(new DOMException("stored record cannot be read", "UnknownError"));

    await expect(repository.get("durability-test")).rejects.toThrow(/cannot be read/i);
  });

  it("retains failed autosave data and retries after a transient open failure", async () => {
    const indexedDb = new ControlledIndexedDb();
    indexedDb.failNextOpen(new DOMException("temporary durable storage outage", "UnknownError"));
    const repository = createExperimentRepository({ indexedDBFactory: indexedDb.factory });
    const autosave = new ExperimentAutosaveController(repository, 10_000);
    autosave.schedule(makeExperiment());

    await expect(autosave.flush()).rejects.toThrow(/temporary durable storage outage/i);
    expect(autosave.getStatus()).toMatchObject({
      pending: true,
      saving: false,
      lastError: expect.stringMatching(/temporary durable storage outage/i)
    });
    expect(autosave.getPendingDocument()?.id).toBe("durability-test");

    await autosave.flush();
    expect(autosave.getStatus()).toEqual({ pending: false, saving: false, lastError: null });
    expect((await repository.get("durability-test"))?.title).toBe("Durability test");
  });

  it("makes a durable save readable from a newly created repository instance", async () => {
    const indexedDb = new ControlledIndexedDb();
    const databaseName = "cross-instance-durability";
    const firstRepository = createExperimentRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName
    });
    await firstRepository.save(makeExperiment());
    expect(indexedDb.createdObjectStoreNames).toEqual(["experiments"]);

    const reloadedRepository = createExperimentRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName
    });
    expect(reloadedRepository).not.toBe(firstRepository);
    expect(reloadedRepository.durable).toBe(true);
    expect(await reloadedRepository.get("durability-test")).toMatchObject({
      id: "durability-test",
      title: "Durability test"
    });
    expect(indexedDb.createdObjectStoreNames).toEqual(["experiments"]);
  });
});
