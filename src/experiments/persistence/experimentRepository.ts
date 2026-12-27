import {
  cloneExperimentDocument,
  type ExperimentDocument
} from "../model/experimentDocument";
import {
  parseExperimentDocumentText,
  serializeExperimentDocument
} from "../serialization/experimentSerialization";

const DATABASE_VERSION = 1;
const DEFAULT_DATABASE_NAME = "orbital-laboratory-experiments";
const STORE_NAME = "experiments";

export interface StoredExperimentRecord {
  id: string;
  serializedDocument: string;
  updatedAt: string;
}

export interface PersistenceRecoveryIssue {
  id: string;
  error: string;
}

export interface ExperimentListOptions {
  includeArchived?: boolean;
}

export interface ExperimentRepository {
  readonly storageKind: "memory" | "indexeddb";
  /** True only when a successful save is expected to survive page reload. */
  readonly durable: boolean;
  list(options?: ExperimentListOptions): Promise<ExperimentDocument[]>;
  get(id: string): Promise<ExperimentDocument | null>;
  save(document: ExperimentDocument): Promise<ExperimentDocument>;
  delete(id: string): Promise<boolean>;
  duplicate(id: string, title?: string): Promise<ExperimentDocument | null>;
  rename(id: string, title: string): Promise<ExperimentDocument | null>;
  setArchived(id: string, archived: boolean): Promise<ExperimentDocument | null>;
  getRecoveryIssues(): readonly PersistenceRecoveryIssue[];
}

export interface CreateRepositoryOptions {
  databaseName?: string;
  indexedDBFactory?: IDBFactory | null;
  preferIndexedDb?: boolean;
  now?: () => string;
  idFactory?: () => string;
  initialRecords?: readonly StoredExperimentRecord[];
}

/**
 * Uses durable IndexedDB when the platform provides it. If IndexedDB is
 * unavailable before repository creation, the app receives an explicitly
 * volatile in-memory repository. IndexedDB failures are never retried as a
 * successful memory save.
 */
export function createExperimentRepository(
  options: CreateRepositoryOptions = {}
): ExperimentRepository {
  const factory = Object.prototype.hasOwnProperty.call(options, "indexedDBFactory")
    ? options.indexedDBFactory ?? null
    : getIndexedDbFactory();
  if (options.preferIndexedDb === false || !factory) {
    return new MemoryExperimentRepository(options);
  }
  return new IndexedDbExperimentRepository(
    factory,
    options.databaseName ?? DEFAULT_DATABASE_NAME,
    options
  );
}

export class MemoryExperimentRepository implements ExperimentRepository {
  readonly storageKind: ExperimentRepository["storageKind"] = "memory";
  readonly durable: boolean = false;
  private readonly records = new Map<string, StoredExperimentRecord>();
  private readonly issues: PersistenceRecoveryIssue[] = [];
  private readonly now: () => string;
  private readonly idFactory: () => string;

  constructor(options: CreateRepositoryOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    this.idFactory = options.idFactory ?? createRepositoryId;
    for (const record of options.initialRecords ?? []) {
      this.records.set(record.id, { ...record });
    }
  }

  async list(options: ExperimentListOptions = {}): Promise<ExperimentDocument[]> {
    const documents: ExperimentDocument[] = [];
    const records = [...this.records.values()].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id)
    );
    for (const record of records) {
      const document = this.parseRecord(record);
      if (document && (options.includeArchived || !document.archived)) {
        documents.push(document);
      }
    }
    return documents;
  }

  async get(id: string): Promise<ExperimentDocument | null> {
    const record = this.records.get(id);
    return record ? this.parseRecord(record) : null;
  }

  async save(document: ExperimentDocument): Promise<ExperimentDocument> {
    const serializedDocument = serializeExperimentDocument(document);
    const validated = parseExperimentDocumentText(serializedDocument);
    if (!validated.ok) throw new Error(validated.error);
    const copied = cloneExperimentDocument(validated.value);
    this.records.set(copied.id, {
      id: copied.id,
      serializedDocument,
      updatedAt: copied.updatedAt
    });
    return copied;
  }

  async delete(id: string): Promise<boolean> {
    return this.records.delete(id);
  }

  async duplicate(id: string, title?: string): Promise<ExperimentDocument | null> {
    const source = await this.get(id);
    if (!source) return null;
    const now = this.now();
    const duplicate = cloneExperimentDocument(source);
    duplicate.id = this.idFactory();
    duplicate.title = title ?? `${source.title} copy`;
    duplicate.createdAt = now;
    duplicate.updatedAt = now;
    duplicate.archived = false;
    return this.save(duplicate);
  }

  async rename(id: string, title: string): Promise<ExperimentDocument | null> {
    const document = await this.get(id);
    if (!document) return null;
    document.title = title;
    document.updatedAt = this.now();
    return this.save(document);
  }

  async setArchived(id: string, archived: boolean): Promise<ExperimentDocument | null> {
    const document = await this.get(id);
    if (!document) return null;
    document.archived = archived;
    document.updatedAt = this.now();
    return this.save(document);
  }

  getRecoveryIssues(): readonly PersistenceRecoveryIssue[] {
    return this.issues.map((issue) => ({ ...issue }));
  }

  protected parseRecord(record: StoredExperimentRecord): ExperimentDocument | null {
    const parsed = parseExperimentDocumentText(record.serializedDocument);
    if (!parsed.ok) {
      this.addIssue(record.id, parsed.error);
      return null;
    }
    if (parsed.value.id !== record.id) {
      this.addIssue(record.id, "Stored record id does not match its experiment document id.");
      return null;
    }
    return cloneExperimentDocument(parsed.value);
  }

  protected addIssue(id: string, error: string): void {
    if (!this.issues.some((issue) => issue.id === id && issue.error === error)) {
      this.issues.push({ id, error });
    }
  }
}

class IndexedDbExperimentRepository extends MemoryExperimentRepository {
  readonly storageKind = "indexeddb" as const;
  readonly durable: boolean = true;
  private databasePromise: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly factory: IDBFactory,
    private readonly databaseName: string,
    options: CreateRepositoryOptions
  ) {
    super(options);
  }

  override async list(options: ExperimentListOptions = {}): Promise<ExperimentDocument[]> {
    const database = await this.getDatabase();
    const records = await this.runRequest<StoredExperimentRecord[]>(
      database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll()
    );
    const documents: ExperimentDocument[] = [];
    for (const record of records.sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id)
    )) {
      if (!isStoredRecord(record)) {
        this.addIssue("unknown", "IndexedDB contains an invalid experiment record.");
        continue;
      }
      const document = this.parseRecord(record);
      if (document && (options.includeArchived || !document.archived)) {
        documents.push(document);
      }
    }
    return documents;
  }

  override async get(id: string): Promise<ExperimentDocument | null> {
    const database = await this.getDatabase();
    const record = await this.runRequest<StoredExperimentRecord | undefined>(
      database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).get(id)
    );
    if (record === undefined) return null;
    if (!isStoredRecord(record)) {
      this.addIssue(id, "IndexedDB contains an invalid experiment record.");
      return null;
    }
    return this.parseRecord(record);
  }

  override async save(document: ExperimentDocument): Promise<ExperimentDocument> {
    const serializedDocument = serializeExperimentDocument(document);
    const parsed = parseExperimentDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    const database = await this.getDatabase();
    const record: StoredExperimentRecord = {
      id: parsed.value.id,
      serializedDocument,
      updatedAt: parsed.value.updatedAt
    };
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).put(record);
    await transactionDone(transaction);
    return cloneExperimentDocument(parsed.value);
  }

  override async delete(id: string): Promise<boolean> {
    const database = await this.getDatabase();
    const existing = await this.get(id);
    if (!existing) return false;
    const transaction = database.transaction(STORE_NAME, "readwrite");
    transaction.objectStore(STORE_NAME).delete(id);
    await transactionDone(transaction);
    return true;
  }

  private getDatabase(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = this.factory.open(this.databaseName, DATABASE_VERSION);
        let openRejected = false;
        const rejectOpen = (error: unknown) => {
          openRejected = true;
          reject(error);
        };
        request.onerror = () => rejectOpen(
          request.error ?? new Error("Unable to open durable experiment storage.")
        );
        request.onblocked = () => rejectOpen(
          new Error("Durable experiment storage is blocked by another browser context.")
        );
        request.onupgradeneeded = () => {
          const database = request.result;
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            database.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        request.onsuccess = () => {
          const database = request.result;
          if (openRejected) {
            database.close();
            return;
          }
          resolve(database);
        };
      }).catch((error) => {
        this.databasePromise = null;
        throw error;
      });
    }
    const databasePromise = this.databasePromise;
    return databasePromise;
  }

  private runRequest<Value>(request: IDBRequest<Value>): Promise<Value> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed."));
    });
  }
}

export interface ExperimentAutosaveStatus {
  pending: boolean;
  saving: boolean;
  lastError: string | null;
}

export class ExperimentAutosaveController {
  private pendingDocument: ExperimentDocument | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;
  private lastError: string | null = null;
  private lastSavedDocument: ExperimentDocument | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly repository: ExperimentRepository,
    private readonly delayMs = 750
  ) {
    if (!Number.isFinite(delayMs) || delayMs < 0) {
      throw new Error("Autosave delay must be a finite non-negative number.");
    }
  }

  schedule(document: ExperimentDocument): void {
    this.pendingDocument = cloneExperimentDocument(document);
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush().catch(() => undefined);
    }, this.delayMs);
    this.notify();
  }

  async flush(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.flushing) return this.flushing;
    this.flushing = this.flushPending();
    this.notify();
    try {
      await this.flushing;
    } finally {
      this.flushing = null;
      this.notify();
    }
  }

  cancelTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.notify();
  }

  discardPending(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.pendingDocument = null;
    this.lastError = null;
    this.notify();
  }

  getPendingDocument(): ExperimentDocument | null {
    return this.pendingDocument ? cloneExperimentDocument(this.pendingDocument) : null;
  }

  getStatus(): ExperimentAutosaveStatus {
    return {
      pending: this.pendingDocument !== null,
      saving: this.flushing !== null,
      lastError: this.lastError
    };
  }

  getLastSavedDocument(): ExperimentDocument | null {
    return this.lastSavedDocument
      ? cloneExperimentDocument(this.lastSavedDocument)
      : null;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private async flushPending(): Promise<void> {
    while (this.pendingDocument) {
      const document = this.pendingDocument;
      this.pendingDocument = null;
      this.notify();
      try {
        this.lastSavedDocument = await this.repository.save(document);
        this.lastError = null;
        this.notify();
      } catch (error) {
        if (!this.pendingDocument) this.pendingDocument = document;
        this.lastError = getErrorMessage(error, "Autosave failed.");
        this.notify();
        throw error;
      }
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(
      transaction.error ?? new Error("IndexedDB transaction aborted.")
    );
    transaction.onerror = () => reject(
      transaction.error ?? new Error("IndexedDB transaction failed.")
    );
  });
}

function isStoredRecord(value: unknown): value is StoredExperimentRecord {
  return typeof value === "object" && value !== null &&
    typeof (value as StoredExperimentRecord).id === "string" &&
    typeof (value as StoredExperimentRecord).serializedDocument === "string" &&
    typeof (value as StoredExperimentRecord).updatedAt === "string";
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}

function getIndexedDbFactory(): IDBFactory | null {
  return typeof indexedDB === "undefined" ? null : indexedDB;
}

let repositoryIdSequence = 0;

function createRepositoryId(): string {
  repositoryIdSequence += 1;
  return `experiment-copy-${Date.now().toString(36)}-${repositoryIdSequence}`;
}
