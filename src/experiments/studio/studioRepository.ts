import {
  cloneUniverseStudioDocument,
  parseUniverseStudioDocumentText,
  serializeUniverseStudioDocument,
  type UniverseStudioDocument
} from "./studioDocument";

const STUDIO_DATABASE_VERSION = 1;
const DEFAULT_STUDIO_DATABASE_NAME = "orbital-laboratory-universe-studio";
const STUDIO_STORE_NAME = "studio-documents";

export interface StoredStudioRecord {
  id: string;
  serializedDocument: string;
  updatedAt: string;
}

export interface StudioRecoveryIssue {
  id: string;
  error: string;
}

export interface StudioStorageEstimate {
  usage: number | null;
  quota: number | null;
}

export interface UniverseStudioRepository {
  readonly storageKind: "memory" | "indexeddb";
  readonly durable: boolean;
  list(options?: { includeArchived?: boolean }): Promise<UniverseStudioDocument[]>;
  get(id: string): Promise<UniverseStudioDocument | null>;
  save(document: UniverseStudioDocument): Promise<UniverseStudioDocument>;
  delete(id: string): Promise<boolean>;
  setArchived(id: string, archived: boolean): Promise<UniverseStudioDocument | null>;
  estimateStorage(): Promise<StudioStorageEstimate>;
  getRecoveryIssues(): readonly StudioRecoveryIssue[];
}

export interface CreateStudioRepositoryOptions {
  databaseName?: string;
  indexedDBFactory?: IDBFactory | null;
  preferIndexedDb?: boolean;
  now?: () => string;
  initialRecords?: readonly StoredStudioRecord[];
}

export function createUniverseStudioRepository(
  options: CreateStudioRepositoryOptions = {}
): UniverseStudioRepository {
  const factory = Object.prototype.hasOwnProperty.call(options, "indexedDBFactory")
    ? options.indexedDBFactory ?? null
    : typeof indexedDB === "undefined" ? null : indexedDB;
  if (options.preferIndexedDb === false || !factory) {
    return new MemoryUniverseStudioRepository(options);
  }
  return new IndexedDbUniverseStudioRepository(
    factory,
    options.databaseName ?? DEFAULT_STUDIO_DATABASE_NAME,
    options
  );
}

export class MemoryUniverseStudioRepository implements UniverseStudioRepository {
  public readonly storageKind: UniverseStudioRepository["storageKind"] = "memory";
  public readonly durable: boolean = false;
  protected readonly records = new Map<string, StoredStudioRecord>();
  protected readonly issues: StudioRecoveryIssue[] = [];
  protected readonly now: () => string;

  public constructor(options: CreateStudioRepositoryOptions = {}) {
    this.now = options.now ?? (() => new Date().toISOString());
    for (const record of options.initialRecords ?? []) this.records.set(record.id, { ...record });
  }

  public async list(options: { includeArchived?: boolean } = {}): Promise<UniverseStudioDocument[]> {
    const result: UniverseStudioDocument[] = [];
    for (const record of this.sortedRecords()) {
      const document = this.parseRecord(record);
      if (document && (options.includeArchived || !document.archived)) result.push(document);
    }
    return result;
  }

  public async get(id: string): Promise<UniverseStudioDocument | null> {
    const record = this.records.get(id);
    return record ? this.parseRecord(record) : null;
  }

  public async save(document: UniverseStudioDocument): Promise<UniverseStudioDocument> {
    const serializedDocument = serializeUniverseStudioDocument(document);
    const parsed = parseUniverseStudioDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    this.records.set(parsed.value.id, {
      id: parsed.value.id,
      serializedDocument,
      updatedAt: parsed.value.updatedAt
    });
    return cloneUniverseStudioDocument(parsed.value);
  }

  public async delete(id: string): Promise<boolean> {
    return this.records.delete(id);
  }

  public async setArchived(id: string, archived: boolean): Promise<UniverseStudioDocument | null> {
    const document = await this.get(id);
    if (!document) return null;
    document.archived = archived;
    document.updatedAt = this.now();
    return this.save(document);
  }

  public async estimateStorage(): Promise<StudioStorageEstimate> {
    return {
      usage: [...this.records.values()].reduce(
        (sum, record) => sum + new TextEncoder().encode(record.serializedDocument).byteLength,
        0
      ),
      quota: null
    };
  }

  public getRecoveryIssues(): readonly StudioRecoveryIssue[] {
    return this.issues.map((issue) => ({ ...issue }));
  }

  protected sortedRecords(records: readonly StoredStudioRecord[] = [...this.records.values()]): StoredStudioRecord[] {
    return [...records].sort((left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id)
    );
  }

  protected parseRecord(record: StoredStudioRecord): UniverseStudioDocument | null {
    const parsed = parseUniverseStudioDocumentText(record.serializedDocument);
    if (!parsed.ok) {
      this.addIssue(record.id, parsed.error);
      return null;
    }
    if (parsed.value.id !== record.id) {
      this.addIssue(record.id, "Stored Studio record id does not match its document id.");
      return null;
    }
    return cloneUniverseStudioDocument(parsed.value);
  }

  protected addIssue(id: string, error: string): void {
    if (!this.issues.some((issue) => issue.id === id && issue.error === error)) {
      this.issues.push({ id, error });
    }
  }
}

class IndexedDbUniverseStudioRepository extends MemoryUniverseStudioRepository {
  public override readonly storageKind = "indexeddb" as const;
  public override readonly durable = true;
  private databasePromise: Promise<IDBDatabase> | null = null;

  public constructor(
    private readonly factory: IDBFactory,
    private readonly databaseName: string,
    options: CreateStudioRepositoryOptions
  ) {
    super(options);
  }

  public override async list(
    options: { includeArchived?: boolean } = {}
  ): Promise<UniverseStudioDocument[]> {
    const database = await this.getDatabase();
    const records = await requestResult<StoredStudioRecord[]>(
      database.transaction(STUDIO_STORE_NAME, "readonly").objectStore(STUDIO_STORE_NAME).getAll()
    );
    const result: UniverseStudioDocument[] = [];
    for (const record of this.sortedRecords(records)) {
      if (!isStoredStudioRecord(record)) {
        this.addIssue("unknown", "IndexedDB contains an invalid Studio record.");
        continue;
      }
      const document = this.parseRecord(record);
      if (document && (options.includeArchived || !document.archived)) result.push(document);
    }
    return result;
  }

  public override async get(id: string): Promise<UniverseStudioDocument | null> {
    const database = await this.getDatabase();
    const record = await requestResult<StoredStudioRecord | undefined>(
      database.transaction(STUDIO_STORE_NAME, "readonly").objectStore(STUDIO_STORE_NAME).get(id)
    );
    if (record === undefined) return null;
    if (!isStoredStudioRecord(record)) {
      this.addIssue(id, "IndexedDB contains an invalid Studio record.");
      return null;
    }
    return this.parseRecord(record);
  }

  public override async save(document: UniverseStudioDocument): Promise<UniverseStudioDocument> {
    const serializedDocument = serializeUniverseStudioDocument(document);
    const parsed = parseUniverseStudioDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    const database = await this.getDatabase();
    const transaction = database.transaction(STUDIO_STORE_NAME, "readwrite");
    transaction.objectStore(STUDIO_STORE_NAME).put({
      id: parsed.value.id,
      serializedDocument,
      updatedAt: parsed.value.updatedAt
    } satisfies StoredStudioRecord);
    await transactionDone(transaction);
    return cloneUniverseStudioDocument(parsed.value);
  }

  public override async delete(id: string): Promise<boolean> {
    const database = await this.getDatabase();
    const existing = await this.get(id);
    if (!existing) return false;
    const transaction = database.transaction(STUDIO_STORE_NAME, "readwrite");
    transaction.objectStore(STUDIO_STORE_NAME).delete(id);
    await transactionDone(transaction);
    return true;
  }

  public override async estimateStorage(): Promise<StudioStorageEstimate> {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) {
      return { usage: null, quota: null };
    }
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? null, quota: estimate.quota ?? null };
  }

  private getDatabase(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = this.factory.open(this.databaseName, STUDIO_DATABASE_VERSION);
        let rejected = false;
        const rejectOpen = (reason: unknown) => {
          rejected = true;
          reject(reason);
        };
        request.onerror = () => rejectOpen(request.error ?? new Error("Unable to open durable Studio storage."));
        request.onblocked = () => rejectOpen(new Error("Durable Studio storage is blocked by another browser context."));
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(STUDIO_STORE_NAME)) {
            request.result.createObjectStore(STUDIO_STORE_NAME, { keyPath: "id" });
          }
        };
        request.onsuccess = () => {
          if (rejected) {
            request.result.close();
          } else {
            resolve(request.result);
          }
        };
      }).catch((error) => {
        this.databasePromise = null;
        throw error;
      });
    }
    return this.databasePromise;
  }
}

export const universeStudioRepository = createUniverseStudioRepository();

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB Studio request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB Studio transaction failed."));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB Studio transaction aborted."));
  });
}

function isStoredStudioRecord(value: unknown): value is StoredStudioRecord {
  return typeof value === "object" && value !== null &&
    typeof (value as StoredStudioRecord).id === "string" &&
    typeof (value as StoredStudioRecord).serializedDocument === "string" &&
    typeof (value as StoredStudioRecord).updatedAt === "string";
}
