import { describe, expect, it } from "vitest";
import { unitQualifiedScalar } from "../../units/quantity";
import {
  MISSION_UNCERTAINTY_SCHEMA_VERSION,
  MISSION_UNCERTAINTY_SEED_ALGORITHM,
  type MissionUncertaintyDefinition,
} from "../uncertainty";
import {
  MAX_MISSION_ARTIFACT_BYTES,
  createMissionArtifactDocument,
  parseMissionArtifactDocumentText,
  serializeMissionArtifactDocument,
} from "./missionArtifactDocument";
import {
  MAX_MISSION_ARTIFACTS_PER_PROFILE,
  MAX_MISSION_ARTIFACT_RECOVERY_ISSUES,
  MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ERROR_LENGTH,
  MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH,
  MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE,
  MissionArtifactConflictError,
  createMissionArtifactRepository,
  type StoredMissionArtifactRecord,
} from "./missionArtifactRepository";

const createdAt = "2026-08-16T00:00:00.000Z";
const updatedAt = "2026-08-16T00:01:00.000Z";

describe("mission artifact persistence", () => {
  it("is explicitly volatile in memory and reloads only from an explicit copied record", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    expect(repository).toMatchObject({ storageKind: "memory", durable: false });
    const document = artifact(uncertainty(), 0, createdAt);
    await expect(repository.save(document, null)).resolves.toEqual(document);
    const loaded = await repository.get(document.id);
    expect(loaded).toEqual(document);
    expect(loaded).not.toBe(document);

    const serializedDocument = serializeMissionArtifactDocument(document);
    const record: StoredMissionArtifactRecord = {
      id: document.id,
      missionPlanId: document.missionPlanId,
      revision: document.revision,
      updatedAt: document.updatedAt,
      serializedDocument,
    };
    const reopened = createMissionArtifactRepository({ preferIndexedDb: false, initialRecords: [record] });
    await expect(reopened.get(document.id)).resolves.toEqual(document);
  });

  it("uses revision CAS and retains the last valid artifact after a stale write", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    const initial = artifact(uncertainty("seed:initial"), 0, createdAt);
    await repository.save(initial, null);
    const replacement = artifact(uncertainty("seed:new"), 1, updatedAt);
    await expect(repository.save(replacement, 7)).rejects.toBeInstanceOf(MissionArtifactConflictError);
    await expect(repository.get(initial.id)).resolves.toEqual(initial);
    await expect(repository.save(replacement, 0)).resolves.toEqual(replacement);
    await expect(repository.get(initial.id)).resolves.toEqual(replacement);
    await expect(repository.delete(initial.id, 0)).rejects.toBeInstanceOf(MissionArtifactConflictError);
    await expect(repository.delete(initial.id, 1)).resolves.toBe(true);
  });

  it("atomically replaces an exact profile inventory and validates the full replacement before mutation", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false, profileId: "profile:restore" });
    const original = artifact(uncertainty("seed:original"), 0, createdAt);
    const replacementPayload = { ...uncertainty("seed:replacement"), id: "uncertainty:replacement", missionPlanId: "mission:replacement" };
    const replacement = createMissionArtifactDocument({
      id: "artifact:replacement",
      kind: "uncertainty-definition",
      missionPlanId: replacementPayload.missionPlanId,
      revision: 0,
      createdAt,
      updatedAt,
      payload: replacementPayload,
    });
    await repository.save(original, null);
    await expect(repository.replaceAll?.([replacement])).resolves.toEqual([replacement]);
    await expect(repository.list()).resolves.toEqual([replacement]);

    await expect(repository.replaceAll?.([replacement, replacement])).rejects.toThrow(/duplicate|unique/iu);
    await expect(repository.list()).resolves.toEqual([replacement]);
  });

  it("rejects corrupt payload hashes atomically and reports malformed recovery records", async () => {
    const valid = artifact(uncertainty(), 0, createdAt);
    const corrupt = JSON.parse(serializeMissionArtifactDocument(valid)) as Record<string, unknown>;
    corrupt.payloadHash = "fnv1a32:corrupt";
    expect(parseMissionArtifactDocumentText(JSON.stringify(corrupt))).toMatchObject({
      ok: false,
      error: expect.stringMatching(/hash/i),
    });
    const repository = createMissionArtifactRepository({
      preferIndexedDb: false,
      initialRecords: [{
        id: valid.id,
        missionPlanId: valid.missionPlanId,
        revision: valid.revision,
        updatedAt: valid.updatedAt,
        serializedDocument: JSON.stringify(corrupt),
      }],
    });
    await expect(repository.list()).resolves.toEqual([]);
    expect(repository.getRecoveryIssues()).toEqual([{
      id: valid.id,
      error: expect.stringMatching(/hash/i),
    }]);
  });

  it("sorts and filters recovered memory records while rejecting mismatched index metadata", async () => {
    const first = artifact(uncertainty("seed:first"), 0, createdAt);
    const secondPayload = { ...uncertainty("seed:second"), id: "uncertainty:other", missionPlanId: "mission:other" };
    const second = createMissionArtifactDocument({
      id: "artifact:other",
      kind: "uncertainty-definition",
      missionPlanId: secondPayload.missionPlanId,
      revision: 0,
      createdAt,
      updatedAt,
      payload: secondPayload,
    });
    const mismatched: StoredMissionArtifactRecord = {
      id: "artifact:mismatched-index",
      missionPlanId: first.missionPlanId,
      revision: first.revision,
      updatedAt: first.updatedAt,
      serializedDocument: serializeMissionArtifactDocument(first),
    };
    const repository = createMissionArtifactRepository({
      preferIndexedDb: false,
      initialRecords: [record(first), record(second), mismatched],
    });
    await expect(repository.list()).resolves.toEqual([second, first]);
    await expect(repository.list(first.missionPlanId)).resolves.toEqual([first]);
    await expect(repository.get("missing")).resolves.toBeNull();
    await expect(repository.get(mismatched.id)).resolves.toBeNull();
    await expect(repository.get(mismatched.id)).resolves.toBeNull();
    expect(repository.getRecoveryIssues()).toEqual([{
      id: mismatched.id,
      error: expect.stringMatching(/index metadata/u),
    }]);
    await expect(repository.delete("missing", 0)).resolves.toBe(false);
  });

  it("uses ordinal artifact identity order for equal-timestamp memory retention", async () => {
    const upper = artifactWithId("artifact:Ordinal-case");
    const lower = artifactWithId("artifact:ordinal-case");
    const upperBytes = new TextEncoder().encode(serializeMissionArtifactDocument(upper)).byteLength;
    const lowerBytes = new TextEncoder().encode(serializeMissionArtifactDocument(lower)).byteLength;
    expect(lowerBytes).toBe(upperBytes);
    const repository = createMissionArtifactRepository({
      preferIndexedDb: false,
      initialRecords: [record(lower), record(upper)],
      maxSerializedBytesPerProfile: upperBytes,
    });

    await expect(repository.list()).resolves.toEqual([upper]);
    await expect(repository.get(upper.id)).resolves.toEqual(upper);
    await expect(repository.get(lower.id)).resolves.toBeNull();
  });

  it("validates corrupt memory recovery records before applying retention", async () => {
    const validDocuments = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE },
      (_, index) => boundedArtifact("valid-memory-legacy", index),
    );
    const corruptDocument = boundedArtifact("corrupt-memory-legacy", MAX_MISSION_ARTIFACTS_PER_PROFILE + 1);
    const corruptRecord = { ...record(corruptDocument), updatedAt: "zzzz" };
    const repository = createMissionArtifactRepository({
      preferIndexedDb: false,
      initialRecords: [
        ...validDocuments.map((document) => record(document)),
        corruptRecord,
      ],
    });

    const retained = await repository.list();

    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained.map(({ id }) => id)).toContain(validDocuments[0]!.id);
    expect(repository.getRecoveryIssues()).toEqual([{
      id: corruptRecord.id,
      error: "Stored mission artifact index metadata does not match its validated document.",
    }]);
  });

  it("requires an exact monotonic revision for inserts and replacements", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    const initial = artifact(uncertainty(), 0, createdAt);
    await expect(repository.save(artifact(uncertainty(), 1, createdAt), null)).rejects.toBeInstanceOf(MissionArtifactConflictError);
    await repository.save(initial, null);
    await expect(repository.save(artifact(uncertainty(), 2, updatedAt), 0)).rejects.toBeInstanceOf(MissionArtifactConflictError);
  });

  it("isolates identical artifact identities by explicit profile authority", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false });
    const profileA = repository.forProfile("profile-a");
    const profileB = repository.forProfile("profile-b");
    const artifactA = artifact(uncertainty("seed:profile-a"), 0, createdAt);
    const artifactB = artifact(uncertainty("seed:profile-b"), 0, createdAt);

    await profileA.save(artifactA, null);
    await expect(profileB.get(artifactA.id)).resolves.toBeNull();
    await profileB.save(artifactB, null);

    await expect(profileA.get(artifactA.id)).resolves.toEqual(artifactA);
    await expect(profileB.get(artifactB.id)).resolves.toEqual(artifactB);
    expect(profileA.profileId).toBe("profile-a");
    expect(profileB.profileId).toBe("profile-b");
  });

  it("retains only the newest bounded artifact history per profile", async () => {
    const repository = createMissionArtifactRepository({ preferIndexedDb: false }).forProfile("bounded-profile");
    for (let index = 0; index <= MAX_MISSION_ARTIFACTS_PER_PROFILE; index += 1) {
      const payload = {
        ...uncertainty(`seed:bounded-${index}`),
        id: `uncertainty:bounded-${index}`,
        missionPlanId: `mission:bounded-${index}`,
      };
      const timestamp = new Date(Date.parse(createdAt) + index * 1_000).toISOString();
      await repository.save(createMissionArtifactDocument({
        id: `artifact:bounded-${index}`,
        kind: "uncertainty-definition",
        missionPlanId: payload.missionPlanId,
        createdAt,
        updatedAt: timestamp,
        payload,
      }), null);
    }

    const retained = await repository.list();
    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained[0]?.id).toBe(`artifact:bounded-${MAX_MISSION_ARTIFACTS_PER_PROFILE}`);
    expect(retained.some((document) => document.id === "artifact:bounded-0")).toBe(false);
  });

  it("persists durable records across repository instances and supports list/get/delete", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: "mission-artifact-reload",
    });
    expect(repository).toMatchObject({ storageKind: "indexeddb", durable: true });
    const initial = artifact(uncertainty(), 0, createdAt);
    await expect(repository.save(initial, null)).resolves.toEqual(initial);

    const reopened = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: "mission-artifact-reload",
    });
    await expect(reopened.get(initial.id)).resolves.toEqual(initial);
    await expect(reopened.get("missing")).resolves.toBeNull();
    await expect(reopened.list(initial.missionPlanId)).resolves.toEqual([initial]);
    await expect(reopened.list("mission:other")).resolves.toEqual([]);
    await expect(reopened.delete("missing", 0)).resolves.toBe(false);
    await expect(reopened.delete(initial.id, 1)).rejects.toBeInstanceOf(MissionArtifactConflictError);
    await expect(reopened.delete(initial.id, 0)).resolves.toBe(true);
    await expect(reopened.get(initial.id)).resolves.toBeNull();
  });

  it("uses separate durable databases for separate profile authorities", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: "mission-artifact-profile-isolation",
    });
    const profileA = repository.forProfile("profile-a");
    const profileB = repository.forProfile("profile-b");
    const document = artifact(uncertainty("seed:durable-profile"), 0, createdAt);

    await profileA.save(document, null);
    await expect(profileA.get(document.id)).resolves.toEqual(document);
    await expect(profileB.get(document.id)).resolves.toBeNull();
  });

  it("prunes durable profile history to the same newest-artifact bound", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-bounded-history:profile:bounded-profile";
    const seeded = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE },
      (_, index) => boundedArtifact("durable-bounded", index),
    );
    indexedDb.seedRecords(databaseName, seeded.map((document) => [document.id, record(document)]));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: "mission-artifact-bounded-history",
      profileId: "bounded-profile",
    });
    const newest = boundedArtifact("durable-bounded", MAX_MISSION_ARTIFACTS_PER_PROFILE);
    await repository.save(newest, null);

    const retained = await repository.list();
    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained[0]?.id).toBe(newest.id);
    await expect(repository.get("artifact:durable-bounded-0")).resolves.toBeNull();
  });

  it("uses ordinal artifact identity order for equal-timestamp durable retention", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-ordinal-case-retention";
    const upper = artifactWithId("artifact:Ordinal-case");
    const lower = artifactWithId("artifact:ordinal-case");
    const upperBytes = new TextEncoder().encode(serializeMissionArtifactDocument(upper)).byteLength;
    const lowerBytes = new TextEncoder().encode(serializeMissionArtifactDocument(lower)).byteLength;
    expect(lowerBytes).toBe(upperBytes);
    indexedDb.seedRecords(databaseName, [
      [lower.id, record(lower)],
      [upper.id, record(upper)],
    ]);
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
      maxSerializedBytesPerProfile: upperBytes,
    });

    await expect(repository.list()).resolves.toEqual([upper]);
    expect(indexedDb.storedRecordCount(databaseName)).toBe(1);
    await expect(repository.get(lower.id)).resolves.toBeNull();
  });

  it("prunes count and aggregate-byte legacy overflow during durable get", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const countDatabaseName = "mission-artifact-get-count-retention";
    const countDocuments = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE + 1 },
      (_, index) => boundedArtifact("get-count-retention", index),
    );
    indexedDb.seedRecords(
      countDatabaseName,
      countDocuments.map((document) => [document.id, record(document)]),
    );
    const countRepository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: countDatabaseName,
    });

    await expect(countRepository.get(countDocuments.at(-1)!.id)).resolves.toEqual(countDocuments.at(-1));
    expect(indexedDb.storedRecordCount(countDatabaseName)).toBe(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    await expect(countRepository.get(countDocuments[0]!.id)).resolves.toBeNull();

    const byteDatabaseName = "mission-artifact-get-byte-retention";
    const older = boundedArtifact("get-byte-retention", 0);
    const newer = boundedArtifact("get-byte-retention", 1);
    const olderBytes = new TextEncoder().encode(serializeMissionArtifactDocument(older)).byteLength;
    const newerBytes = new TextEncoder().encode(serializeMissionArtifactDocument(newer)).byteLength;
    indexedDb.seedRecords(byteDatabaseName, [
      [older.id, record(older)],
      [newer.id, record(newer)],
    ]);
    const byteRepository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: byteDatabaseName,
      maxSerializedBytesPerProfile: olderBytes + newerBytes - 1,
    });

    await expect(byteRepository.get(newer.id)).resolves.toEqual(newer);
    expect(indexedDb.storedRecordCount(byteDatabaseName)).toBe(1);
    await expect(byteRepository.get(older.id)).resolves.toBeNull();
  });

  it("bounds aggregate profile bytes to one maximum-sized legal artifact budget", async () => {
    expect(MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE).toBe(MAX_MISSION_ARTIFACT_BYTES);
    expect(() => createMissionArtifactRepository({
      preferIndexedDb: false,
      maxSerializedBytesPerProfile: MAX_MISSION_ARTIFACT_SERIALIZED_BYTES_PER_PROFILE + 1,
    })).toThrow(/profile byte limit/u);

    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-byte-bounded-retention";
    const older = boundedArtifact("byte-bounded", 0);
    const newer = boundedArtifact("byte-bounded", 1);
    const newerBytes = new TextEncoder().encode(serializeMissionArtifactDocument(newer)).byteLength;
    const olderBytes = new TextEncoder().encode(serializeMissionArtifactDocument(older)).byteLength;
    const rejectingRepository = createMissionArtifactRepository({
      preferIndexedDb: false,
      maxSerializedBytesPerProfile: newerBytes - 1,
    });
    await expect(rejectingRepository.save(newer, null)).rejects.toBeInstanceOf(MissionArtifactConflictError);
    indexedDb.seedRecords(databaseName, [
      [older.id, record(older)],
      [newer.id, record(newer)],
    ]);
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
      maxSerializedBytesPerProfile: newerBytes + olderBytes - 1,
    });

    await expect(repository.list()).resolves.toEqual([newer]);
    await expect(repository.get(older.id)).resolves.toBeNull();
  });

  it("validates corrupt legacy records before choosing the durable retention set", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-corrupt-legacy-retention";
    const validDocuments = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE },
      (_, index) => boundedArtifact("valid-legacy", index),
    );
    const corruptDocument = boundedArtifact("corrupt-legacy", MAX_MISSION_ARTIFACTS_PER_PROFILE + 1);
    const corruptRecord = {
      ...record(corruptDocument),
      updatedAt: new Date(Date.parse(corruptDocument.updatedAt) + 1_000).toISOString(),
    };
    indexedDb.seedRecords(databaseName, [
      ...validDocuments.map((document) => [document.id, record(document)] as const),
      [corruptRecord.id, corruptRecord],
    ]);
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });

    const retained = await repository.list();

    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained.map((document) => document.id)).toContain("artifact:valid-legacy-0");
    expect(repository.getRecoveryIssues()).toEqual([{
      id: corruptRecord.id,
      error: "Stored mission artifact index metadata does not match its validated document.",
    }]);
    await expect(repository.get(corruptRecord.id)).resolves.toBeNull();
  });

  it("validates corrupt legacy records inside an atomic durable save", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-corrupt-save-retention";
    const validDocuments = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE },
      (_, index) => boundedArtifact("valid-save", index),
    );
    const corruptDocument = boundedArtifact("corrupt-save", MAX_MISSION_ARTIFACTS_PER_PROFILE + 1);
    const corruptRecord = { ...record(corruptDocument), updatedAt: "zzzz" };
    indexedDb.seedRecords(databaseName, [
      ...validDocuments.map((document) => [document.id, record(document)] as const),
      [corruptRecord.id, corruptRecord],
    ]);
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const next = boundedArtifact("valid-save", MAX_MISSION_ARTIFACTS_PER_PROFILE);
    const bulkReadsBeforeSave = indexedDb.bulkReadCallCount;

    await expect(repository.save(next, null)).resolves.toEqual(next);

    const retained = await repository.list();
    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained[0]?.id).toBe(next.id);
    expect(retained.at(-1)?.id).toBe("artifact:valid-save-1");
    expect(retained.some((document) => document.id === corruptRecord.id)).toBe(false);
    await expect(repository.get(corruptRecord.id)).resolves.toBeNull();
    expect(repository.getRecoveryIssues()).toContainEqual({
      id: corruptRecord.id,
      error: "Stored mission artifact index metadata does not match its validated document.",
    });
    expect(indexedDb.bulkReadCallCount - bulkReadsBeforeSave).toBe(0);
  });

  it("rolls back streamed pruning when a save falls outside retention", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-streamed-prune-rollback";
    const existing = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE + 1 },
      (_, index) => boundedArtifact("rollback-existing", index + 1),
    );
    indexedDb.seedRecords(databaseName, existing.map((document) => [document.id, record(document)]));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const tooOld = boundedArtifact("rollback-candidate", 0);

    await expect(repository.save(tooOld, null)).rejects.toBeInstanceOf(MissionArtifactConflictError);

    expect(indexedDb.storedRecordCount(databaseName)).toBe(existing.length);
    await expect(repository.get(existing[1]!.id)).resolves.toEqual(existing[1]);
    await expect(repository.get(tooOld.id)).resolves.toBeNull();
    expect(indexedDb.bulkReadCallCount).toBe(0);
  });

  it("removes a non-string legacy record without throwing or hiding valid evidence", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-non-string-legacy";
    const valid = boundedArtifact("valid-non-string", 0);
    indexedDb.seedRecords(databaseName, [
      [valid.id, record(valid)],
      [17, {
        id: 17,
        missionPlanId: "mission:invalid-non-string",
        revision: 0,
        updatedAt: 17,
        serializedDocument: serializeMissionArtifactDocument(valid),
      }],
    ]);
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });

    await expect(repository.list()).resolves.toEqual([valid]);
    expect(repository.getRecoveryIssues()).toEqual([{
      id: "indexeddb-key:17",
      error: "IndexedDB contains an invalid mission artifact record.",
    }]);
    await expect(repository.list()).resolves.toEqual([valid]);
    expect(repository.getRecoveryIssues()).toHaveLength(1);
  });

  it("prunes arbitrary large legacy overflow in one readwrite transaction", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-large-legacy-retention";
    const legacyCount = MAX_MISSION_ARTIFACTS_PER_PROFILE * 2 + 37;
    const legacyDocuments = Array.from(
      { length: legacyCount },
      (_, index) => boundedArtifact("large-legacy", index),
    );
    indexedDb.seedRecords(databaseName, legacyDocuments
      .slice()
      .reverse()
      .map((document) => [document.id, record(document)] as const));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const transactionsBeforeList = indexedDb.readwriteTransactionCount;
    const cursorVisitsBeforeList = indexedDb.cursorValueVisitCount;
    const bulkReadsBeforeList = indexedDb.bulkReadCallCount;

    const retained = await repository.list();

    expect(indexedDb.readwriteTransactionCount - transactionsBeforeList).toBe(1);
    expect(indexedDb.bulkReadCallCount - bulkReadsBeforeList).toBe(0);
    expect(indexedDb.cursorValueVisitCount - cursorVisitsBeforeList).toBe(legacyCount);
    expect(indexedDb.maximumLiveCursorValues).toBe(1);
    expect(retained).toHaveLength(MAX_MISSION_ARTIFACTS_PER_PROFILE);
    expect(retained[0]?.id).toBe(`artifact:large-legacy-${legacyCount - 1}`);
    expect(retained.at(-1)?.id).toBe(
      `artifact:large-legacy-${legacyCount - MAX_MISSION_ARTIFACTS_PER_PROFILE}`,
    );
    await expect(repository.get("artifact:large-legacy-0")).resolves.toBeNull();
  });

  it("bounds corrupt legacy recovery diagnostics while streaming one cursor value at a time", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-large-corrupt-legacy";
    const legacyCount = MAX_MISSION_ARTIFACT_RECOVERY_ISSUES * 4 + 17;
    const oversizedSuffix = "x".repeat(MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH * 2);
    indexedDb.seedRecords(databaseName, Array.from(
      { length: legacyCount },
      (_, index) => {
        const id = `\ncorrupt-${String(index).padStart(4, "0")}-${oversizedSuffix}`;
        return [id, {
          id,
          missionPlanId: "mission:corrupt-legacy",
          revision: 0,
          updatedAt: createdAt,
          serializedDocument: "{",
        }] as const;
      },
    ));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const cursorVisitsBeforeList = indexedDb.cursorValueVisitCount;
    const bulkReadsBeforeList = indexedDb.bulkReadCallCount;

    await expect(repository.list()).resolves.toEqual([]);

    const issues = repository.getRecoveryIssues();
    expect(indexedDb.cursorValueVisitCount - cursorVisitsBeforeList).toBe(legacyCount);
    expect(indexedDb.bulkReadCallCount - bulkReadsBeforeList).toBe(0);
    expect(indexedDb.maximumLiveCursorValues).toBe(1);
    expect(issues).toHaveLength(MAX_MISSION_ARTIFACT_RECOVERY_ISSUES);
    expect(issues[0]).toEqual({
      id: expect.stringMatching(/^invalid:_corrupt-0000-/u),
      error: "Mission artifact text is not valid JSON.",
    });
    expect(issues.at(-1)).toEqual({
      id: "mission-artifact-recovery:overflow",
      error: "Additional mission artifact recovery issues were omitted after the bounded recovery ledger filled.",
    });
    expect(issues.filter(({ id }) => id === "mission-artifact-recovery:overflow")).toHaveLength(1);
    expect(Math.max(...issues.map(({ id }) => id.length))).toBeLessThanOrEqual(
      MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH,
    );
    expect(Math.max(...issues.map(({ error }) => error.length))).toBeLessThanOrEqual(
      MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ERROR_LENGTH,
    );

    await expect(repository.list()).resolves.toEqual([]);
    expect(repository.getRecoveryIssues()).toEqual(issues);
  });

  it("keeps distinct diagnostics for long corrupt identities with the same bounded prefix", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-distinct-long-corrupt-identities";
    const sharedPrefix = `corrupt-${"x".repeat(MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH * 2)}`;
    const ids = [`${sharedPrefix}-first`, `${sharedPrefix}-second`];
    indexedDb.seedRecords(databaseName, ids.map((id) => [id, {
      id,
      missionPlanId: "mission:distinct-long-corrupt-identities",
      revision: 0,
      updatedAt: createdAt,
      serializedDocument: "{",
    }] as const));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });

    await expect(repository.list()).resolves.toEqual([]);

    const issues = repository.getRecoveryIssues();
    expect(issues).toHaveLength(2);
    expect(new Set(issues.map(({ id }) => id)).size).toBe(2);
    expect(issues.every(({ id }) => id.length <= MAX_MISSION_ARTIFACT_RECOVERY_ISSUE_ID_LENGTH)).toBe(true);
    expect(issues.every(({ id }) => /-h[0-9a-f]{16}$/u.test(id))).toBe(true);
    expect(issues.map(({ error }) => error)).toEqual([
      "Mission artifact text is not valid JSON.",
      "Mission artifact text is not valid JSON.",
    ]);
  });

  it("retries instead of returning a partial list when retention changes before materialization", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-materialization-retry";
    const older = boundedArtifact("materialization-retry", 0);
    const newer = boundedArtifact("materialization-retry", 1);
    const changedNewer = createMissionArtifactDocument({
      id: newer.id,
      kind: "uncertainty-definition",
      missionPlanId: newer.missionPlanId,
      revision: newer.revision,
      createdAt: newer.createdAt,
      updatedAt: new Date(Date.parse(newer.updatedAt) + 1_000).toISOString(),
      payload: newer.payload,
    });
    indexedDb.seedRecords(databaseName, [
      [older.id, record(older)],
      [newer.id, record(newer)],
    ]);
    indexedDb.mutateAfterNextReadwriteCommit(newer.id, record(changedNewer));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const readwriteTransactionsBeforeList = indexedDb.readwriteTransactionCount;

    await expect(repository.list()).resolves.toEqual([changedNewer, older]);
    expect(indexedDb.readwriteTransactionCount - readwriteTransactionsBeforeList).toBe(2);
  });

  it("does not persist a durable artifact when retention enumeration fails", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    const databaseName = "mission-artifact-atomic-retention";
    const retainedDocuments = Array.from(
      { length: MAX_MISSION_ARTIFACTS_PER_PROFILE },
      (_, index) => boundedArtifact("retained-before-failure", index),
    );
    indexedDb.seedRecords(databaseName, retainedDocuments.map((document) => [document.id, record(document)]));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName,
    });
    const rejectedPayload = {
      ...uncertainty("seed:rejected-retention"),
      id: "uncertainty:rejected-retention",
      missionPlanId: "mission:rejected-retention",
    };
    const rejected = createMissionArtifactDocument({
      id: "artifact:rejected-retention",
      kind: "uncertainty-definition",
      missionPlanId: rejectedPayload.missionPlanId,
      createdAt,
      updatedAt,
      payload: rejectedPayload,
    });

    indexedDb.failNextCursor(new DOMException("retention read failed", "UnknownError"));
    await expect(repository.save(rejected, null)).rejects.toThrow("retention read failed");

    await expect(repository.get(retainedDocuments[0]!.id)).resolves.toEqual(retainedDocuments[0]);
    await expect(repository.get(rejected.id)).resolves.toBeNull();
  });

  it("rejects durable open and transaction failures and retries a transient open", async () => {
    const indexedDb = new ControlledMissionIndexedDb();
    indexedDb.failNextOpen(new Error("transient open"));
    const repository = createMissionArtifactRepository({
      indexedDBFactory: indexedDb.factory,
      databaseName: "mission-artifact-failures",
    });
    const document = artifact(uncertainty(), 0, createdAt);
    await expect(repository.get(document.id)).rejects.toThrow(/transient open/u);
    await expect(repository.save(document, null)).resolves.toEqual(document);

    const replacement = artifact(uncertainty("seed:replacement"), 1, updatedAt);
    indexedDb.failNextTransaction(new DOMException("quota exhausted", "QuotaExceededError"));
    await expect(repository.save(replacement, 0)).rejects.toThrow(/quota exhausted/u);
    await expect(repository.get(document.id)).resolves.toEqual(document);
  });
});

function uncertainty(seed = "seed:persistence"): MissionUncertaintyDefinition {
  return {
    schemaVersion: MISSION_UNCERTAINTY_SCHEMA_VERSION,
    id: "uncertainty:persistence",
    missionPlanId: "mission:persistence",
    missionDefinitionHash: "fnv1a32:mission",
    unitSystemHash: "fnv1a32:units",
    seed,
    seedAlgorithm: MISSION_UNCERTAINTY_SEED_ALGORITHM,
    sampleCount: 8,
    variables: [{
      id: "mass",
      target: { kind: "body-state", bodyId: "vehicle", component: "mass" },
      dimension: "mass",
      unitId: "simulation.mass-unit",
      distribution: {
        kind: "uniform",
        minimum: unitQualifiedScalar(900, "mass", "simulation.mass-unit"),
        maximum: unitQualifiedScalar(1_100, "mass", "simulation.mass-unit"),
      },
    }],
    createdAt,
  };
}

function artifact(payload: MissionUncertaintyDefinition, revision: number, timestamp: string) {
  return createMissionArtifactDocument({
    id: "artifact:uncertainty:persistence",
    kind: "uncertainty-definition",
    missionPlanId: payload.missionPlanId,
    revision,
    createdAt,
    updatedAt: timestamp,
    payload,
  });
}

function record(document: ReturnType<typeof artifact>): StoredMissionArtifactRecord {
  return {
    id: document.id,
    missionPlanId: document.missionPlanId,
    revision: document.revision,
    updatedAt: document.updatedAt,
    serializedDocument: serializeMissionArtifactDocument(document),
  };
}

function boundedArtifact(prefix: string, index: number): ReturnType<typeof artifact> {
  const payload = {
    ...uncertainty(`seed:${prefix}-${index}`),
    id: `uncertainty:${prefix}-${index}`,
    missionPlanId: `mission:${prefix}-${index}`,
  };
  return createMissionArtifactDocument({
    id: `artifact:${prefix}-${index}`,
    kind: "uncertainty-definition",
    missionPlanId: payload.missionPlanId,
    createdAt,
    updatedAt: new Date(Date.parse(createdAt) + index * 1_000).toISOString(),
    payload,
  });
}

function artifactWithId(id: string): ReturnType<typeof artifact> {
  const payload = {
    ...uncertainty("seed:ordinal-case"),
    id: "uncertainty:ordinal-case",
    missionPlanId: "mission:ordinal-case",
  };
  return createMissionArtifactDocument({
    id,
    kind: "uncertainty-definition",
    missionPlanId: payload.missionPlanId,
    createdAt,
    updatedAt: createdAt,
    payload,
  });
}

interface MissionDatabaseState {
  stores: Map<string, Map<IDBValidKey, StoredMissionArtifactRecord | unknown>>;
}

class ControlledMissionIndexedDb {
  private readonly databases = new Map<string, MissionDatabaseState>();
  private readonly openFailures: Error[] = [];
  private readonly cursorFailures: Error[] = [];
  private readonly transactionFailures: Error[] = [];
  private readonly readwriteCommitMutations: Array<(
    records: Map<IDBValidKey, StoredMissionArtifactRecord | unknown>,
  ) => void> = [];
  private liveCursorValues = 0;
  public bulkReadCallCount = 0;
  public cursorValueVisitCount = 0;
  public maximumLiveCursorValues = 0;
  public readwriteTransactionCount = 0;

  public readonly factory = { open: (name: string) => this.open(name) } as unknown as IDBFactory;

  public failNextOpen(error: Error): void { this.openFailures.push(error); }
  public failNextCursor(error: Error): void { this.cursorFailures.push(error); }
  public failNextTransaction(error: Error): void { this.transactionFailures.push(error); }
  public storedRecordCount(databaseName: string): number {
    return this.databases.get(databaseName)?.stores.get("mission-artifacts")?.size ?? 0;
  }
  public mutateAfterNextReadwriteCommit(
    key: IDBValidKey,
    value: StoredMissionArtifactRecord | unknown,
  ): void {
    this.readwriteCommitMutations.push((records) => {
      records.set(key, value && typeof value === "object" ? { ...value } : value);
    });
  }
  public seedRecords(
    databaseName: string,
    entries: readonly (readonly [IDBValidKey, StoredMissionArtifactRecord | unknown])[],
  ): void {
    this.databases.set(databaseName, {
      stores: new Map([["mission-artifacts", new Map(entries)]]),
    });
  }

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

  private database(state: MissionDatabaseState): IDBDatabase {
    return {
      objectStoreNames: { contains: (name: string) => state.stores.has(name) },
      createObjectStore: (name: string) => {
        state.stores.set(name, new Map());
        return {} as IDBObjectStore;
      },
      transaction: (storeName: string | string[], mode: IDBTransactionMode = "readonly") => {
        const name = typeof storeName === "string" ? storeName : storeName[0];
        const records = state.stores.get(name);
        if (!records) throw new DOMException("Missing mission artifact store.", "NotFoundError");
        if (mode === "readwrite") this.readwriteTransactionCount += 1;
        return this.transaction(records, mode);
      },
      close: () => undefined,
    } as unknown as IDBDatabase;
  }

  private transaction(
    records: Map<IDBValidKey, StoredMissionArtifactRecord | unknown>,
    mode: IDBTransactionMode,
  ): IDBTransaction {
    const transaction = {} as IDBTransaction;
    defineValue(transaction, "error", null);
    const originalRecords = new Map(records);
    let completionScheduled = false;
    let failed = false;
    const scheduleCompletion = (): void => {
      if (completionScheduled) return;
      completionScheduled = true;
      setTimeout(() => {
        if (!failed) {
          if (mode === "readwrite") this.readwriteCommitMutations.shift()?.(records);
          transaction.oncomplete?.(new Event("complete"));
        }
      }, 0);
    };
    const store = {
      put: (stored: StoredMissionArtifactRecord) => {
        queueMicrotask(() => {
          const failure = this.transactionFailures.shift();
          if (failure) {
            failed = true;
            defineValue(transaction, "error", failure);
            transaction.onerror?.(new Event("error"));
            return;
          }
          records.set(stored.id, { ...stored });
          scheduleCompletion();
        });
        return {} as IDBRequest;
      },
      delete: (id: IDBValidKey) => {
        queueMicrotask(() => {
          records.delete(id);
          scheduleCompletion();
        });
        return {} as IDBRequest;
      },
      get: (id: IDBValidKey) => readRequest(() => {
        const stored = records.get(id);
        return stored && typeof stored === "object" ? { ...stored } : stored;
      }, scheduleCompletion),
      count: () => readRequest(() => records.size, scheduleCompletion),
      getAll: (_query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
        this.bulkReadCallCount += 1;
        return readRequest(() => [...records.values()]
          .slice(0, count)
          .map((stored) => stored && typeof stored === "object" ? { ...stored } : stored), scheduleCompletion);
      },
      getAllKeys: (_query?: IDBValidKey | IDBKeyRange | null, count?: number) => {
        this.bulkReadCallCount += 1;
        return readRequest(() => [...records.keys()].slice(0, count), scheduleCompletion);
      },
      openCursor: () => {
        const request = {} as IDBRequest<IDBCursorWithValue | null>;
        const keys = [...records.keys()];
        let cursorIndex = 0;
        const deliver = (): void => {
          const failure = this.cursorFailures.shift();
          if (failure) {
            defineValue(request, "error", failure);
            request.onerror?.(new Event("error"));
            return;
          }
          const key = keys[cursorIndex];
          cursorIndex += 1;
          if (key === undefined) {
            defineValue(request, "result", null);
            request.onsuccess?.(new Event("success"));
            scheduleCompletion();
            return;
          }
          let valueReleased = false;
          const stored = records.get(key);
          const value = stored && typeof stored === "object" ? { ...stored } : stored;
          this.liveCursorValues += 1;
          this.cursorValueVisitCount += 1;
          this.maximumLiveCursorValues = Math.max(this.maximumLiveCursorValues, this.liveCursorValues);
          const releaseValue = (): void => {
            if (valueReleased) return;
            valueReleased = true;
            this.liveCursorValues -= 1;
          };
          const cursor = {
            primaryKey: key,
            value,
            continue: () => {
              releaseValue();
              queueMicrotask(deliver);
            },
          } as unknown as IDBCursorWithValue;
          defineValue(request, "result", cursor);
          request.onsuccess?.(new Event("success"));
        };
        queueMicrotask(deliver);
        return request;
      },
    } as unknown as IDBObjectStore;
    transaction.objectStore = () => store;
    transaction.abort = () => {
      failed = true;
      records.clear();
      for (const [key, value] of originalRecords) records.set(key, value);
      defineValue(transaction, "error", new DOMException("Transaction aborted.", "AbortError"));
      queueMicrotask(() => transaction.onabort?.(new Event("abort")));
    };
    return transaction;
  }
}

function readRequest<T>(read: () => T, afterRead?: () => void): IDBRequest<T> {
  const request = {} as IDBRequest<T>;
  queueMicrotask(() => {
    defineValue(request, "result", read());
    request.onsuccess?.(new Event("success"));
    afterRead?.();
  });
  return request;
}

function defineValue(target: object, key: PropertyKey, value: unknown): void {
  Object.defineProperty(target, key, { configurable: true, value });
}
