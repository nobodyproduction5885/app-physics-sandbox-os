import {
  MAX_MISSION_ARTIFACT_BYTES,
  cloneMissionArtifactDocument,
  parseMissionArtifactDocumentText,
  serializeMissionArtifactDocument,
  type MissionArtifactDocument,
} from "./missionArtifactDocument";

const MISSION_ARTIFACT_DATABASE_VERSION = 1;
const MISSION_ARTIFACT_STORE = "mission-artifacts";
const DEFAULT_MISSION_ARTIFACT_DATABASE = "physics-sandbox-mission-artifacts";
export const DEFAULT_MISSION_ARTIFACT_PROFILE_ID = "default";
export const MAX_MISSION_ARTIFACTS_PER_PROFILE = 512;
export const MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE = MAX_MISSION_ARTIFACT_BYTES;
export const MAX_MISSION_ARTIFACT_RECOVERY_ISSUES = 64;
export const MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH = 240;
export const MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ERROR_LENGTH = 512;

const MISSION_ARTIFACT_RECOVERY_OVERFLOW_ID = "mission-artifact-recovery:overflow";
const MISSION_ARTIFACT_RECOVERY_OVERFLOW_ERROR =
  "Additional mission artifact recovery issues were omitted after the bounded recovery ledger filled.";

export interface StoredMissionArtifactRecord {
  readonly id: string;
  readonly missionPlanId: string;
  readonly revision: number;
  readonly updatedAt: string;
  readonly serializedDocument: string;
}

export interface MissionArtifactRecoveryIssue {
  readonly id: string;
  readonly error: string;
}

export interface MissionArtifactRepository {
  readonly storageKind: "memory" | "indexeddb";
  readonly durable: boolean;
  readonly profileId: string;
  forProfile(profileId: string): MissionArtifactRepository;
  list(missionPlanId?: string): Promise<MissionArtifactDocument[]>;
  get(id: string): Promise<MissionArtifactDocument | null>;
  save(document: MissionArtifactDocument, expectedRevision: number | null): Promise<MissionArtifactDocument>;
  delete(id: string, expectedRevision: number): Promise<boolean>;
  /** Optional atomic exact-profile replacement used by explicit backup restore and user-data deletion. */
  replaceAll?(documents: readonly MissionArtifactDocument[]): Promise<readonly MissionArtifactDocument[]>;
  getRecoveryIssues(): readonly MissionArtifactRecoveryIssue[];
}

export interface CreateMissionArtifactRepositoryOptions {
  readonly databaseName?: string;
  readonly indexedDBFactory?: IDBFactory | null;
  readonly preferIndexedDb?: boolean;
  readonly profileId?: string;
  readonly maxSerializedBytesPerProfile?: number;
  readonly initialRecords?: readonly StoredMissionArtifactRecord[];
}

export class MissionArtifactConflictError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "MissionArtifactConflictError";
  }
}

export function createMissionArtifactRepository(
  options: CreateMissionArtifactRepositoryOptions = {},
): MissionArtifactRepository {
  const factory = Object.prototype.hasOwnProperty.call(options, "indexedDBFactory")
    ? options.indexedDBFactory ?? null
    : typeof indexedDB === "undefined" ? null : indexedDB;
  if (options.preferIndexedDb === false || !factory) return new MemoryMissionArtifactRepository(options);
  return new IndexedDbMissionArtifactRepository(
    factory,
    options.databaseName ?? DEFAULT_MISSION_ARTIFACT_DATABASE,
    options,
  );
}

export class MemoryMissionArtifactRepository implements MissionArtifactRepository {
  public readonly storageKind: MissionArtifactRepository["storageKind"] = "memory";
  public readonly durable: boolean = false;
  public readonly profileId: string;
  protected readonly records: Map<string, StoredMissionArtifactRecord>;
  protected readonly issues: MissionArtifactRecoveryIssue[] = [];
  protected readonly maxSerializedBytesPerProfile: number;
  private readonly profileRecords: Map<string, Map<string, StoredMissionArtifactRecord>>;
  private readonly issueIdentities = new Set<string>();
  private issuesOverflowed = false;

  public constructor(
    options: CreateMissionArtifactRepositoryOptions = {},
    profileRecords = new Map<string, Map<string, StoredMissionArtifactRecord>>(),
  ) {
    this.profileId = validateProfileId(options.profileId ?? DEFAULT_MISSION_ARTIFACT_PROFILE_ID);
    this.maxSerializedBytesPerProfile = validateProfileByteLimit(
      options.maxSerializedBytesPerProfile ?? MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE,
    );
    this.profileRecords = profileRecords;
    this.records = profileRecords.get(this.profileId) ?? new Map<string, StoredMissionArtifactRecord>();
    profileRecords.set(this.profileId, this.records);
    for (const rawRecord of options.initialRecords ?? []) {
      if (!isStoredRecord(rawRecord)) {
        this.addIssue("unknown", "Memory recovery contains an invalid mission artifact record.");
        continue;
      }
      this.records.set(rawRecord.id, cloneRecord(rawRecord));
    }
    this.pruneMemoryRecords();
  }

  public forProfile(profileId: string): MissionArtifactRepository {
    const validatedProfileId = validateProfileId(profileId);
    if (validatedProfileId === this.profileId) return this;
    return new MemoryMissionArtifactRepository({
      profileId: validatedProfileId,
      maxSerializedBytesPerProfile: this.maxSerializedBytesPerProfile,
    }, this.profileRecords);
  }

  public async list(missionPlanId?: string): Promise<MissionArtifactDocument[]> {
    const documents: MissionArtifactDocument[] = [];
    for (const record of this.sortedRecords([...this.records.values()])) {
      if (missionPlanId && record.missionPlanId !== missionPlanId) continue;
      const parsed = this.parseRecord(record);
      if (parsed) documents.push(parsed);
    }
    return documents;
  }

  public async get(id: string): Promise<MissionArtifactDocument | null> {
    const record = this.records.get(id);
    return record ? this.parseRecord(record) : null;
  }

  public async save(
    document: MissionArtifactDocument,
    expectedRevision: number | null,
  ): Promise<MissionArtifactDocument> {
    const serializedDocument = serializeMissionArtifactDocument(document);
    const parsed = parseMissionArtifactDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    const existing = this.records.get(document.id);
    assertRevision(existing?.revision ?? null, expectedRevision, parsed.value.revision);
    const nextRecord = recordFor(parsed.value, serializedDocument);
    const retained = this.selectRetainedRecords([
      ...[...this.records.values()].filter((record) => record.id !== nextRecord.id),
      nextRecord,
    ]);
    if (!retained.some((record) => record.id === nextRecord.id)) {
      throw new MissionArtifactConflictError(
        `Mission artifact '${nextRecord.id}' falls outside the bounded retained history.`,
      );
    }
    const retainedIds = new Set(retained.map((record) => record.id));
    this.records.set(document.id, nextRecord);
    for (const record of [...this.records.values()]) {
      if (!retainedIds.has(record.id)) this.records.delete(record.id);
    }
    return cloneMissionArtifactDocument(parsed.value);
  }

  public async delete(id: string, expectedRevision: number): Promise<boolean> {
    const existing = this.records.get(id);
    if (!existing) return false;
    if (existing.revision !== expectedRevision) {
      throw new MissionArtifactConflictError(
        `Mission artifact '${id}' revision ${existing.revision} does not match expected revision ${expectedRevision}.`,
      );
    }
    return this.records.delete(id);
  }

  public async replaceAll(documents: readonly MissionArtifactDocument[]): Promise<readonly MissionArtifactDocument[]> {
    const replacement = this.prepareReplacement(documents);
    this.records.clear();
    for (const record of replacement.records) this.records.set(record.id, cloneRecord(record));
    return replacement.documents.map(cloneMissionArtifactDocument);
  }

  public getRecoveryIssues(): readonly MissionArtifactRecoveryIssue[] {
    return this.issues.map((issue) => ({ ...issue }));
  }

  protected parseRecord(record: StoredMissionArtifactRecord): MissionArtifactDocument | null {
    const document = this.validateRecord(record);
    return document ? cloneMissionArtifactDocument(document) : null;
  }

  protected validateRecord(record: StoredMissionArtifactRecord): MissionArtifactDocument | null {
    const parsed = parseMissionArtifactDocumentText(record.serializedDocument);
    if (!parsed.ok) {
      this.addIssue(record.id, parsed.error);
      return null;
    }
    if (parsed.value.id !== record.id || parsed.value.missionPlanId !== record.missionPlanId ||
        parsed.value.revision !== record.revision || parsed.value.updatedAt !== record.updatedAt) {
      this.addIssue(record.id, "Stored mission artifact index metadata does not match its validated document.");
      return null;
    }
    return parsed.value;
  }

  protected sortedRecords(records: readonly StoredMissionArtifactRecord[]): StoredMissionArtifactRecord[] {
    return [...records].sort((left, right) =>
      compareOrdinal(right.updatedAt, left.updatedAt) || compareOrdinal(left.id, right.id));
  }

  protected selectRetainedRecords(
    records: readonly StoredMissionArtifactRecord[],
  ): StoredMissionArtifactRecord[] {
    const retained: StoredMissionArtifactRecord[] = [];
    let retainedBytes = 0;
    for (const record of this.sortedRecords(records)) {
      if (retained.length >= MAX_MISSION_ARTIFACTS_PER_PROFILE) break;
      const recordBytes = serializedByteLength(record.serializedDocument);
      if (retainedBytes + recordBytes > this.maxSerializedBytesPerProfile) break;
      retained.push(record);
      retainedBytes += recordBytes;
    }
    return retained;
  }

  protected prepareReplacement(documents: readonly MissionArtifactDocument[]): {
    readonly documents: readonly MissionArtifactDocument[];
    readonly records: readonly StoredMissionArtifactRecord[];
  } {
    if (documents.length > MAX_MISSION_ARTIFACTS_PER_PROFILE) {
      throw new MissionArtifactConflictError("Mission artifact replacement exceeds the profile record bound.");
    }
    const validated = documents.map((document) => {
      const serializedDocument = serializeMissionArtifactDocument(document);
      const parsed = parseMissionArtifactDocumentText(serializedDocument);
      if (!parsed.ok) throw new Error(parsed.error);
      return { document: parsed.value, record: recordFor(parsed.value, serializedDocument) };
    });
    if (new Set(validated.map((entry) => entry.document.id)).size !== validated.length) {
      throw new MissionArtifactConflictError("Mission artifact replacement identities must be unique.");
    }
    const records = validated.map((entry) => entry.record);
    if (this.selectRetainedRecords(records).length !== records.length) {
      throw new MissionArtifactConflictError("Mission artifact replacement exceeds the profile byte bound.");
    }
    const orderedRecords = this.sortedRecords(records);
    const documentsById = new Map(validated.map((entry) => [entry.document.id, entry.document]));
    return {
      records: orderedRecords,
      documents: orderedRecords.map((record) => cloneMissionArtifactDocument(documentsById.get(record.id)!)),
    };
  }

  protected addIssue(id: string, error: string): void {
    if (this.issuesOverflowed) return;
    const identity = recoveryIssueIdentity(id, error);
    if (this.issueIdentities.has(identity)) return;
    const issue = {
      id: sanitizeRecoveryIssueId(id),
      error: sanitizeRecoveryIssueError(error),
    };
    if (this.issues.length < MAX_MISSION_ARTIFACT_RECOVERY_ISSUES - 1) {
      this.issueIdentities.add(identity);
      this.issues.push(issue);
      return;
    }
    this.issuesOverflowed = true;
    this.issues.push({
      id: MISSION_ARTIFACT_RECOVERY_OVERFLOW_ID,
      error: MISSION_ARTIFACT_RECOVERY_OVERFLOW_ERROR,
    });
  }

  private pruneMemoryRecords(): void {
    const validRecords: StoredMissionArtifactRecord[] = [];
    for (const record of [...this.records.values()]) {
      if (this.validateRecord(record)) validRecords.push(record);
      else this.records.delete(record.id);
    }
    const retainedIds = new Set(this.selectRetainedRecords(validRecords).map(({ id }) => id));
    for (const record of [...this.records.values()]) {
      if (!retainedIds.has(record.id)) this.records.delete(record.id);
    }
  }
}

class IndexedDbMissionArtifactRepository extends MemoryMissionArtifactRepository {
  public override readonly storageKind = "indexeddb" as const;
  public override readonly durable = true;
  private databasePromise: Promise<IDBDatabase> | null = null;

  public constructor(
    private readonly factory: IDBFactory,
    private readonly baseDatabaseName: string,
    options: CreateMissionArtifactRepositoryOptions,
  ) {
    super(options);
  }

  public override forProfile(profileId: string): MissionArtifactRepository {
    const validatedProfileId = validateProfileId(profileId);
    if (validatedProfileId === this.profileId) return this;
    return new IndexedDbMissionArtifactRepository(this.factory, this.baseDatabaseName, {
      profileId: validatedProfileId,
      indexedDBFactory: this.factory,
      maxSerializedBytesPerProfile: this.maxSerializedBytesPerProfile,
    });
  }

  public override async list(missionPlanId?: string): Promise<MissionArtifactDocument[]> {
    const documents = await this.readAndPruneDurableRecords();
    return missionPlanId
      ? documents.filter((document) => document.missionPlanId === missionPlanId)
      : documents;
  }

  public override async get(id: string): Promise<MissionArtifactDocument | null> {
    const documents = await this.readAndPruneDurableRecords(id);
    return documents.find((document) => document.id === id) ?? null;
  }

  public override async save(
    document: MissionArtifactDocument,
    expectedRevision: number | null,
  ): Promise<MissionArtifactDocument> {
    const serializedDocument = serializeMissionArtifactDocument(document);
    const parsed = parseMissionArtifactDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    if (serializedByteLength(serializedDocument) > this.maxSerializedBytesPerProfile) {
      throw new MissionArtifactConflictError(
        `Mission artifact '${document.id}' falls outside the bounded retained history.`,
      );
    }
    const database = await this.getDatabase();
    const transaction = database.transaction(MISSION_ARTIFACT_STORE, "readwrite");
    const store = transaction.objectStore(MISSION_ARTIFACT_STORE);
    const completion = transactionDone(transaction);
    try {
      const [rawExisting, storedCount] = await Promise.all([
        requestResult<unknown | undefined>(store.get(document.id)),
        requestResult<number>(store.count()),
      ]);
      let existing: StoredMissionArtifactRecord | undefined;
      if (rawExisting !== undefined) {
        if (isStoredRecord(rawExisting)) {
          if (this.validateRecord(rawExisting)) existing = rawExisting;
        } else {
          this.addIssue(document.id, "IndexedDB contains an invalid mission artifact record.");
        }
      }
      assertRevision(existing?.revision ?? null, expectedRevision, parsed.value.revision);
      const nextRecord = recordFor(parsed.value, serializedDocument);
      const replacingStoredKey = rawExisting !== undefined;
      const retentionScanRequired = storedCount > (replacingStoredKey ? 1 : 0);
      if (retentionScanRequired) {
        const candidate = retentionEntry(nextRecord.id, nextRecord, true);
        const retained = await this.scanAndPruneDurableRecords(store, candidate, nextRecord.id);
        if (!retained.some(({ candidate: isCandidate }) => isCandidate)) {
          throw new MissionArtifactConflictError(
            `Mission artifact '${nextRecord.id}' falls outside the bounded retained history.`,
          );
        }
      }
      store.put(nextRecord);
      await completion;
      return cloneMissionArtifactDocument(parsed.value);
    } catch (error) {
      abortTransaction(transaction);
      await completion.catch(() => undefined);
      throw error;
    }
  }

  public override async delete(id: string, expectedRevision: number): Promise<boolean> {
    const database = await this.getDatabase();
    const transaction = database.transaction(MISSION_ARTIFACT_STORE, "readwrite");
    const store = transaction.objectStore(MISSION_ARTIFACT_STORE);
    const existing = await requestResult<StoredMissionArtifactRecord | undefined>(store.get(id));
    if (!existing) {
      await transactionDone(transaction);
      return false;
    }
    if (existing.revision !== expectedRevision) {
      await transactionDone(transaction);
      throw new MissionArtifactConflictError(
        `Mission artifact '${id}' revision ${existing.revision} does not match expected revision ${expectedRevision}.`,
      );
    }
    store.delete(id);
    await transactionDone(transaction);
    return true;
  }

  public override async replaceAll(documents: readonly MissionArtifactDocument[]): Promise<readonly MissionArtifactDocument[]> {
    const replacement = this.prepareReplacement(documents);
    const database = await this.getDatabase();
    const transaction = database.transaction(MISSION_ARTIFACT_STORE, "readwrite");
    const store = transaction.objectStore(MISSION_ARTIFACT_STORE);
    const completion = transactionDone(transaction);
    try {
      store.clear();
      for (const record of replacement.records) store.put(cloneRecord(record));
      await completion;
      return replacement.documents.map(cloneMissionArtifactDocument);
    } catch (error) {
      abortTransaction(transaction);
      await completion.catch(() => undefined);
      throw error;
    }
  }

  private getDatabase(): Promise<IDBDatabase> {
    if (!this.databasePromise) {
      this.databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        const request = this.factory.open(
          databaseNameForProfile(this.baseDatabaseName, this.profileId),
          MISSION_ARTIFACT_DATABASE_VERSION,
        );
        let rejected = false;
        const rejectOpen = (reason: unknown): void => {
          rejected = true;
          reject(reason);
        };
        request.onerror = () => rejectOpen(request.error ?? new Error("Unable to open durable mission artifact storage."));
        request.onblocked = () => rejectOpen(new Error("Durable mission artifact storage is blocked."));
        request.onupgradeneeded = () => {
          if (!request.result.objectStoreNames.contains(MISSION_ARTIFACT_STORE)) {
            request.result.createObjectStore(MISSION_ARTIFACT_STORE, { keyPath: "id" });
          }
        };
        request.onsuccess = () => {
          if (rejected) request.result.close();
          else resolve(request.result);
        };
      }).catch((error) => {
        this.databasePromise = null;
        throw error;
      });
    }
    return this.databasePromise;
  }

  private async readAndPruneDurableRecords(id?: string): Promise<MissionArtifactDocument[]> {
    const database = await this.getDatabase();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const transaction = database.transaction(MISSION_ARTIFACT_STORE, "readwrite");
      const store = transaction.objectStore(MISSION_ARTIFACT_STORE);
      const completion = transactionDone(transaction);
      let retained: DurableRetentionEntry[];
      try {
        retained = await this.scanAndPruneDurableRecords(store);
        await completion;
      } catch (error) {
        abortTransaction(transaction);
        await completion.catch(() => undefined);
        throw error;
      }
      try {
        const selected = id === undefined ? retained : retained.filter((entry) => entry.id === id);
        return await this.materializeDurableRecords(database, selected);
      } catch (error) {
        if (!(error instanceof MissionArtifactMaterializationChangedError) || attempt === 2) throw error;
      }
    }
    throw new MissionArtifactMaterializationChangedError();
  }

  private async scanAndPruneDurableRecords(
    store: IDBObjectStore,
    candidate?: DurableRetentionEntry,
    replacedId?: string,
  ): Promise<DurableRetentionEntry[]> {
    const newest = candidate ? [candidate] : [];
    await iterateCursor(store, (key, rawRecord) => {
      if (replacedId !== undefined && key === replacedId) return;
      if (!isStoredRecord(rawRecord)) {
        this.addIssue(
          recoveryIssueId(rawRecord, key),
          "IndexedDB contains an invalid mission artifact record.",
        );
        store.delete(key);
        return;
      }
      if (!this.validateRecord(rawRecord)) {
        store.delete(key);
        return;
      }
      newest.push(retentionEntry(key, rawRecord, false));
      newest.sort(compareRetentionEntries);
      if (newest.length > MAX_MISSION_ARTIFACTS_PER_PROFILE) {
        const overflow = newest.pop();
        if (overflow && !overflow.candidate) store.delete(overflow.key);
      }
    });

    newest.sort(compareRetentionEntries);
    let retainedBytes = 0;
    let retainedCount = 0;
    for (const entry of newest) {
      if (retainedBytes + entry.serializedBytes > this.maxSerializedBytesPerProfile) break;
      retainedBytes += entry.serializedBytes;
      retainedCount += 1;
    }
    // Byte retention is a newest-first prefix. Once the next entry cannot fit,
    // it and every older entry are evicted; smaller old entries are never skipped in.
    const retained = newest.slice(0, retainedCount);
    for (const overflow of newest.slice(retainedCount)) {
      if (!overflow.candidate) store.delete(overflow.key);
    }
    return retained;
  }

  private async materializeDurableRecords(
    database: IDBDatabase,
    retained: readonly DurableRetentionEntry[],
  ): Promise<MissionArtifactDocument[]> {
    if (retained.length === 0) return [];
    const transaction = database.transaction(MISSION_ARTIFACT_STORE, "readonly");
    const store = transaction.objectStore(MISSION_ARTIFACT_STORE);
    const completion = transactionDone(transaction);
    const documents: MissionArtifactDocument[] = [];
    let materializedBytes = 0;
    try {
      await readRecordsSequentially(store, retained, (entry, rawRecord) => {
        if (!isStoredRecord(rawRecord)) {
          this.addIssue(
            recoveryIssueId(rawRecord, entry.key),
            "IndexedDB contains an invalid mission artifact record.",
          );
          throw new MissionArtifactMaterializationChangedError();
        }
        if (rawRecord.id !== entry.id || rawRecord.updatedAt !== entry.updatedAt) {
          throw new MissionArtifactMaterializationChangedError();
        }
        const recordBytes = serializedByteLength(rawRecord.serializedDocument);
        if (materializedBytes + recordBytes > this.maxSerializedBytesPerProfile) {
          throw new MissionArtifactMaterializationChangedError();
        }
        const document = this.parseRecord(rawRecord);
        if (!document) throw new MissionArtifactMaterializationChangedError();
        documents.push(document);
        materializedBytes += recordBytes;
        return true;
      });
      await completion;
      return documents;
    } catch (error) {
      await completion.catch(() => undefined);
      throw error;
    }
  }
}

interface DurableRetentionEntry {
  readonly candidate: boolean;
  readonly id: string;
  readonly key: IDBValidKey;
  readonly serializedBytes: number;
  readonly updatedAt: string;
}

class MissionArtifactMaterializationChangedError extends Error {
  public constructor() {
    super("Mission artifact retention changed during bounded materialization.");
    this.name = "MissionArtifactMaterializationChangedError";
  }
}

function retentionEntry(
  key: IDBValidKey,
  record: StoredMissionArtifactRecord,
  candidate: boolean,
): DurableRetentionEntry {
  return {
    candidate,
    id: record.id,
    key,
    serializedBytes: serializedByteLength(record.serializedDocument),
    updatedAt: record.updatedAt,
  };
}

function compareRetentionEntries(left: DurableRetentionEntry, right: DurableRetentionEntry): number {
  return compareOrdinal(right.updatedAt, left.updatedAt) || compareOrdinal(left.id, right.id);
}

function compareOrdinal(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function iterateCursor(
  store: IDBObjectStore,
  visit: (key: IDBValidKey, value: unknown) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = store.openCursor();
    request.onerror = () => reject(request.error ?? new Error("IndexedDB mission artifact cursor failed."));
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve();
        return;
      }
      try {
        visit(cursor.primaryKey, cursor.value as unknown);
        cursor.continue();
      } catch (error) {
        reject(error);
      }
    };
  });
}

function readRecordsSequentially(
  store: IDBObjectStore,
  retained: readonly DurableRetentionEntry[],
  visit: (entry: DurableRetentionEntry, value: unknown) => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    let index = 0;
    const readNext = (): void => {
      const entry = retained[index];
      if (!entry) {
        resolve();
        return;
      }
      index += 1;
      const request = store.get(entry.key);
      request.onerror = () => reject(request.error ?? new Error("IndexedDB mission artifact request failed."));
      request.onsuccess = () => {
        try {
          if (visit(entry, request.result as unknown)) readNext();
          else resolve();
        } catch (error) {
          reject(error);
        }
      };
    };
    readNext();
  });
}

function assertRevision(
  storedRevision: number | null,
  expectedRevision: number | null,
  nextRevision: number,
): void {
  if (storedRevision !== expectedRevision) {
    throw new MissionArtifactConflictError(
      `Stored revision ${String(storedRevision)} does not match expected revision ${String(expectedRevision)}.`,
    );
  }
  const required = storedRevision === null ? 0 : storedRevision + 1;
  if (nextRevision !== required) {
    throw new MissionArtifactConflictError(`Next mission artifact revision must be ${required}.`);
  }
}

function recordFor(document: MissionArtifactDocument, serializedDocument: string): StoredMissionArtifactRecord {
  return {
    id: document.id,
    missionPlanId: document.missionPlanId,
    revision: document.revision,
    updatedAt: document.updatedAt,
    serializedDocument,
  };
}

function cloneRecord(record: StoredMissionArtifactRecord): StoredMissionArtifactRecord {
  return { ...record };
}

function isStoredRecord(value: unknown): value is StoredMissionArtifactRecord {
  return typeof value === "object" && value !== null &&
    typeof (value as StoredMissionArtifactRecord).id === "string" &&
    typeof (value as StoredMissionArtifactRecord).missionPlanId === "string" &&
    Number.isSafeInteger((value as StoredMissionArtifactRecord).revision) &&
    typeof (value as StoredMissionArtifactRecord).updatedAt === "string" &&
    typeof (value as StoredMissionArtifactRecord).serializedDocument === "string";
}

function recoveryIssueId(value: unknown, key: IDBValidKey): string {
  if (typeof value === "object" && value !== null &&
      typeof (value as { readonly id?: unknown }).id === "string") {
    return (value as { readonly id: string }).id;
  }
  return typeof key === "string" ? key : `indexeddb-key:${String(key)}`;
}

function sanitizeRecoveryIssueId(value: string): string {
  const requiresDisambiguator = value.length > MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH ||
    /[^A-Za-z0-9._:/-]/u.test(value) || !/^[A-Za-z0-9]/u.test(value);
  const disambiguator = requiresDisambiguator ? `-h${recoveryIssueTextFingerprint(value)}` : "";
  const maximumBaseLength = MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH - disambiguator.length;
  const bounded = truncateRecoveryIssueText(value, maximumBaseLength);
  const sanitized = bounded.replace(/[^A-Za-z0-9._:/-]/gu, "_");
  const prefixed = /^[A-Za-z0-9]/u.test(sanitized) ? sanitized : `invalid:${sanitized}`;
  return `${truncateRecoveryIssueText(prefixed, maximumBaseLength)}${disambiguator}`;
}

function sanitizeRecoveryIssueError(value: string): string {
  const bounded = truncateRecoveryIssueText(value, MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ERROR_LENGTH);
  const sanitized = [...bounded].map((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || (codePoint >= 127 && codePoint <= 159) ? " " : character;
  }).join("").trim();
  return sanitized || "Mission artifact recovery failed without diagnostic detail.";
}

function truncateRecoveryIssueText(value: string, maximumLength: number): string {
  const truncated = value.length > maximumLength;
  const copiedLength = truncated ? maximumLength - 3 : value.length;
  const characters: string[] = [];
  for (let index = 0; index < copiedLength; index += 1) characters.push(value.charAt(index));
  if (truncated) characters.push(".", ".", ".");
  return characters.join("");
}

function recoveryIssueIdentity(id: string, error: string): string {
  return `${id.length}:${recoveryIssueTextFingerprint(id)}:${error.length}:${recoveryIssueTextFingerprint(error)}`;
}

function recoveryIssueTextFingerprint(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    first = Math.imul(first ^ codeUnit, 0x01000193);
    second = Math.imul(second ^ codeUnit, 0x85ebca6b);
    second ^= second >>> 13;
  }
  return `${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

function serializedByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function validateProfileByteLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 ||
      value > MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE) {
    throw new Error(
      `Mission artifact profile byte limit must be an integer from 1 through ${MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE}.`,
    );
  }
  return value;
}

function validateProfileId(value: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,239}$/u.test(value)) {
    throw new Error("Mission artifact profile identity is invalid.");
  }
  return value;
}

function databaseNameForProfile(baseDatabaseName: string, profileId: string): string {
  return profileId === DEFAULT_MISSION_ARTIFACT_PROFILE_ID
    ? baseDatabaseName
    : `${baseDatabaseName}:profile:${encodeURIComponent(profileId)}`;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB mission artifact request failed."));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB mission artifact transaction failed."));
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB mission artifact transaction aborted."));
  });
}

function abortTransaction(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {
    // The transaction already completed or aborted; preserve the original error.
  }
}
