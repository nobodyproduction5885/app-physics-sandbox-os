import { describe, expect, it } from "vitest";
import {
  ExperimentAutosaveController,
  MemoryExperimentRepository,
  createExperimentRepository,
  type StoredExperimentRecord
} from "./experimentRepository";
import { createExperimentDocument, type ExperimentUniverseSnapshot } from "../model/experimentDocument";
import { serializeExperimentDocument } from "../serialization/experimentSerialization";

function makeExperiment(id = "repository-test", title = "Repository test") {
  const initialUniverse: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: { G: 0.1, gravityExponent: 2, dt: 0.016, softening: 0.1 },
    bodies: [{
      id: "planet",
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
      mass: 2_000,
      radius: 12,
      color: "#ffd966"
    }],
    simulationTime: 0,
    stepCount: 0
  };
  return createExperimentDocument({ id, title, initialUniverse }, { now: "2026-07-30T00:00:00.000Z" });
}

describe("experiment persistence adapters", () => {
  it("performs validated memory saves, duplicate, rename, archive, and deletion", async () => {
    const repository = new MemoryExperimentRepository({
      now: () => "2026-07-30T00:00:01.000Z",
      idFactory: () => "repository-copy"
    });
    const saved = await repository.save(makeExperiment());
    const duplicate = await repository.duplicate(saved.id);
    const renamed = await repository.rename(saved.id, "Renamed experiment");
    const archived = await repository.setArchived(saved.id, true);

    expect(duplicate?.id).toBe("repository-copy");
    expect(duplicate?.initialUniverse).not.toBe(saved.initialUniverse);
    expect(renamed?.title).toBe("Renamed experiment");
    expect(archived?.archived).toBe(true);
    expect(await repository.list()).toHaveLength(1);
    expect(await repository.list({ includeArchived: true })).toHaveLength(2);
    expect(await repository.delete("missing")).toBe(false);
    expect(await repository.delete("repository-copy")).toBe(true);
  });

  it("skips corrupt records while retaining a recovery report", async () => {
    const valid = makeExperiment("good-record");
    const records: StoredExperimentRecord[] = [
      { id: "good-record", serializedDocument: serializeExperimentDocument(valid), updatedAt: valid.updatedAt },
      { id: "broken-record", serializedDocument: "{not-json", updatedAt: valid.updatedAt }
    ];
    const repository = new MemoryExperimentRepository({ initialRecords: records });

    expect(await repository.list({ includeArchived: true })).toHaveLength(1);
    expect(repository.getRecoveryIssues()).toEqual([
      { id: "broken-record", error: "The selected file is not valid JSON." }
    ]);
  });

  it("retains pending autosave data until a flush succeeds", async () => {
    const repository = new MemoryExperimentRepository();
    const autosave = new ExperimentAutosaveController(repository, 10_000);
    const experiment = makeExperiment("autosave-test");
    autosave.schedule(experiment);

    expect(autosave.getStatus().pending).toBe(true);
    expect(autosave.getPendingDocument()?.id).toBe("autosave-test");
    await autosave.flush();
    expect(autosave.getStatus()).toEqual({ pending: false, saving: false, lastError: null });
    expect((await repository.get("autosave-test"))?.title).toBe("Repository test");
  });

  it("exposes the in-memory fallback when IndexedDB is not requested", async () => {
    const repository = createExperimentRepository({ preferIndexedDb: false });
    expect(repository.storageKind).toBe("memory");
    await repository.save(makeExperiment("fallback-test"));
    expect(await repository.get("fallback-test")).not.toBeNull();
  });
});
