import {
  LIBRARY_DESCRIPTOR_SCHEMA_VERSION,
  type AuthoritativeLibraryDescriptor,
} from "../../library";
import {
  cloneScenarioAsMutable,
  cloneScenarioDocument,
  parseScenarioDocumentText,
  reviseScenarioDocument,
  serializeScenarioDocument,
  type ScenarioDocument,
} from "../model";

export const DEFAULT_SCENARIO_REPOSITORY_ID = "scenario-repository:default";
export const MAX_SCENARIOS_PER_REPOSITORY = 512;
export const MAX_SCENARIO_REPOSITORY_BYTES = 32_000_000;
export const MAX_SCENARIO_RECOVERY_ISSUES = 64;

export interface StoredScenarioRecord {
  readonly id: string;
  readonly revision: number;
  readonly generation: number;
  readonly contentHash: string;
  readonly serializedDocument: string;
}

export interface ScenarioRecoveryIssue {
  readonly id: string;
  readonly error: string;
}

export interface ScenarioPersistenceAdapter {
  commit(records: readonly StoredScenarioRecord[]): Promise<void>;
}

export interface CreateScenarioRepositoryOptions {
  readonly repositoryId?: string;
  readonly initialRecords?: readonly StoredScenarioRecord[];
  readonly persistence?: ScenarioPersistenceAdapter;
  readonly maximumBytes?: number;
}

export interface ScenarioRepository {
  readonly repositoryId: string;
  readonly durable: boolean;
  list(options?: { readonly includeRecoverable?: boolean }): Promise<ScenarioDocument[]>;
  get(id: string): Promise<ScenarioDocument | null>;
  save(document: ScenarioDocument, expectedRevision: number | null, expectedGeneration: number | null): Promise<ScenarioDocument>;
  moveToRecovery(id: string, expectedRevision: number, expectedGeneration: number, updatedAt: string): Promise<ScenarioDocument>;
  restore(id: string, expectedRevision: number, expectedGeneration: number, updatedAt: string): Promise<ScenarioDocument>;
  clone(sourceId: string, newId: string, title: string, createdAt: string): Promise<ScenarioDocument>;
  descriptors(options?: { readonly includeRecoverable?: boolean }): Promise<AuthoritativeLibraryDescriptor[]>;
  getRecoveryIssues(): readonly ScenarioRecoveryIssue[];
}

export class ScenarioRepositoryConflictError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ScenarioRepositoryConflictError";
  }
}

export function createScenarioRepository(options: CreateScenarioRepositoryOptions = {}): ScenarioRepository {
  return new MemoryScenarioRepository(options);
}

class MemoryScenarioRepository implements ScenarioRepository {
  public readonly repositoryId: string;
  public readonly durable: boolean;
  private records = new Map<string, StoredScenarioRecord>();
  private readonly issues: ScenarioRecoveryIssue[] = [];
  private readonly issueKeys = new Set<string>();
  private readonly persistence: ScenarioPersistenceAdapter | undefined;
  private readonly maximumBytes: number;

  public constructor(options: CreateScenarioRepositoryOptions) {
    this.repositoryId = requireIdentifier(options.repositoryId ?? DEFAULT_SCENARIO_REPOSITORY_ID, "repository id");
    this.persistence = options.persistence;
    this.durable = Boolean(options.persistence);
    this.maximumBytes = requirePositiveBound(options.maximumBytes ?? MAX_SCENARIO_REPOSITORY_BYTES);
    for (const record of options.initialRecords ?? []) {
      const validated = this.validateRecord(record);
      if (!validated) continue;
      if (this.records.has(record.id)) {
        this.addIssue(record.id, "Duplicate stored scenario id was isolated during recovery.");
        continue;
      }
      this.records.set(record.id, cloneRecord(record));
    }
    this.enforceBounds(this.records);
  }

  public async list(options: { readonly includeRecoverable?: boolean } = {}): Promise<ScenarioDocument[]> {
    const result: ScenarioDocument[] = [];
    for (const record of this.sortedRecords(this.records)) {
      const parsed = this.validateRecord(record);
      if (!parsed) continue;
      if (!options.includeRecoverable && parsed.availability !== "active") continue;
      result.push(parsed);
    }
    return result;
  }

  public async get(id: string): Promise<ScenarioDocument | null> {
    const record = this.records.get(id);
    return record ? this.validateRecord(record) : null;
  }

  public async save(
    document: ScenarioDocument,
    expectedRevision: number | null,
    expectedGeneration: number | null,
  ): Promise<ScenarioDocument> {
    const serializedDocument = serializeScenarioDocument(document);
    const parsed = parseScenarioDocumentText(serializedDocument);
    if (!parsed.ok) throw new Error(parsed.error);
    const existingRecord = this.records.get(parsed.value.id);
    const existing = existingRecord ? this.validateRecord(existingRecord) : null;
    if (existingRecord && !existing) throw new ScenarioRepositoryConflictError(`Scenario '${parsed.value.id}' has corrupt retained authority.`);
    if (!existing) {
      if (expectedRevision !== null || expectedGeneration !== null || parsed.value.revision !== 0 || parsed.value.generation !== 0) {
        throw new ScenarioRepositoryConflictError("New scenarios require null expected authority and revision/generation 0/0.");
      }
    } else {
      if (existing.mutability !== "mutable") throw new ScenarioRepositoryConflictError("Immutable scenario authority cannot be replaced in place.");
      if (expectedRevision !== existing.revision || expectedGeneration !== existing.generation ||
          parsed.value.revision !== existing.revision + 1 || parsed.value.generation < existing.generation) {
        throw new ScenarioRepositoryConflictError(
          `Scenario '${existing.id}' has stale revision or authority generation.`,
        );
      }
    }
    const candidate = new Map(this.records);
    candidate.set(parsed.value.id, recordFor(parsed.value, serializedDocument));
    await this.commitCandidate(candidate);
    return cloneScenarioDocument(parsed.value);
  }

  public async moveToRecovery(
    id: string,
    expectedRevision: number,
    expectedGeneration: number,
    updatedAt: string,
  ): Promise<ScenarioDocument> {
    return this.changeAvailability(id, "recoverable", expectedRevision, expectedGeneration, updatedAt);
  }

  public async restore(
    id: string,
    expectedRevision: number,
    expectedGeneration: number,
    updatedAt: string,
  ): Promise<ScenarioDocument> {
    return this.changeAvailability(id, "active", expectedRevision, expectedGeneration, updatedAt);
  }

  public async clone(sourceId: string, newId: string, title: string, createdAt: string): Promise<ScenarioDocument> {
    const source = await this.get(sourceId);
    if (!source) throw new ScenarioRepositoryConflictError(`Scenario '${sourceId}' is unavailable or corrupt.`);
    const clone = cloneScenarioAsMutable(source, newId, title, createdAt);
    return this.save(clone, null, null);
  }

  public async descriptors(options: { readonly includeRecoverable?: boolean } = {}): Promise<AuthoritativeLibraryDescriptor[]> {
    const documents = await this.list(options);
    return documents.map((document) => descriptorFor(this.repositoryId, document));
  }

  public getRecoveryIssues(): readonly ScenarioRecoveryIssue[] {
    return this.issues.map((issue) => ({ ...issue }));
  }

  private async changeAvailability(
    id: string,
    availability: "active" | "recoverable",
    expectedRevision: number,
    expectedGeneration: number,
    updatedAt: string,
  ): Promise<ScenarioDocument> {
    const current = await this.get(id);
    if (!current) throw new ScenarioRepositoryConflictError(`Scenario '${id}' is unavailable or corrupt.`);
    const base = { ...current } as unknown as Record<string, unknown>;
    delete base.revision;
    delete base.generation;
    delete base.updatedAt;
    delete base.downstream;
    delete base.scientificDefinitionHash;
    delete base.contentHash;
    const next = reviseScenarioDocument(
      current,
      { ...base, availability } as Omit<ScenarioDocument, "revision" | "generation" | "updatedAt" | "downstream" | "scientificDefinitionHash" | "contentHash">,
      expectedRevision,
      expectedGeneration,
      updatedAt,
      false,
    );
    return this.save(next, expectedRevision, expectedGeneration);
  }

  private validateRecord(record: StoredScenarioRecord): ScenarioDocument | null {
    if (!recordShape(record)) {
      this.addIssue("unknown", "Stored scenario record is malformed.");
      return null;
    }
    const parsed = parseScenarioDocumentText(record.serializedDocument);
    if (!parsed.ok) {
      this.addIssue(record.id, parsed.error);
      return null;
    }
    if (parsed.value.id !== record.id || parsed.value.revision !== record.revision ||
        parsed.value.generation !== record.generation || parsed.value.contentHash !== record.contentHash) {
      this.addIssue(record.id, "Stored scenario index metadata does not match the validated document.");
      return null;
    }
    return cloneScenarioDocument(parsed.value);
  }

  private async commitCandidate(candidate: Map<string, StoredScenarioRecord>): Promise<void> {
    this.enforceBounds(candidate);
    const records = this.sortedRecords(candidate).map(cloneRecord);
    if (this.persistence) await this.persistence.commit(records);
    this.records = candidate;
  }

  private enforceBounds(records: ReadonlyMap<string, StoredScenarioRecord>): void {
    if (records.size > MAX_SCENARIOS_PER_REPOSITORY) throw new ScenarioRepositoryConflictError("Scenario repository count bound exceeded.");
    const bytes = [...records.values()].reduce((sum, record) => sum + byteLength(record.serializedDocument), 0);
    if (bytes > this.maximumBytes) throw new ScenarioRepositoryConflictError("Scenario repository byte bound exceeded.");
  }

  private sortedRecords(records: ReadonlyMap<string, StoredScenarioRecord>): StoredScenarioRecord[] {
    return [...records.values()].sort((left, right) => left.id.localeCompare(right.id));
  }

  private addIssue(id: string, error: string): void {
    const key = `${id}\u0000${error}`;
    if (this.issueKeys.has(key) || this.issues.length >= MAX_SCENARIO_RECOVERY_ISSUES) return;
    this.issueKeys.add(key);
    this.issues.push({ id: id.slice(0, 240), error: error.slice(0, 512) });
  }
}

function descriptorFor(repositoryId: string, document: ScenarioDocument): AuthoritativeLibraryDescriptor {
  return {
    schemaVersion: LIBRARY_DESCRIPTOR_SCHEMA_VERSION,
    documentKey: `${repositoryId}:${document.id}`,
    repositoryId,
    documentKind: "scenario",
    documentId: document.id,
    title: document.title,
    summary: document.summary,
    createdAt: document.createdAt,
    updatedAt: document.updatedAt,
    revision: document.revision,
    contentHash: document.contentHash,
    byteLength: byteLength(serializeScenarioDocument(document)),
    mutability: document.mutability,
    availability: document.availability === "unavailable" ? "deleted" : document.availability,
    facets: {
      bodies: document.missionPlan.baseline.definition.bodies.map((body) => body.label ?? body.id).sort(),
      spacecraft: document.missionPlan.spacecraft.map((craft) => craft.label).sort(),
      objectives: document.missionPlan.objectives.map((objective) => objective.metric).sort(),
      scripts: [],
      times: [document.updatedAt],
    },
  };
}

function recordFor(document: ScenarioDocument, serializedDocument: string): StoredScenarioRecord {
  return {
    id: document.id,
    revision: document.revision,
    generation: document.generation,
    contentHash: document.contentHash,
    serializedDocument,
  };
}

function cloneRecord(record: StoredScenarioRecord): StoredScenarioRecord {
  return { ...record };
}

function recordShape(value: unknown): value is StoredScenarioRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Partial<StoredScenarioRecord>;
  return typeof candidate.id === "string" && Number.isSafeInteger(candidate.revision) &&
    Number.isSafeInteger(candidate.generation) && typeof candidate.contentHash === "string" &&
    typeof candidate.serializedDocument === "string";
}

function requireIdentifier(value: string, label: string): string {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:+-]{0,239}$/u.test(value)) throw new Error(`Scenario ${label} is invalid.`);
  return value;
}

function requirePositiveBound(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value > MAX_SCENARIO_REPOSITORY_BYTES) {
    throw new Error("Scenario repository byte limit is invalid.");
  }
  return value;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
