import { describe, expect, it } from "vitest";
import { LabPackAdapterRegistry, type AdapterValidationResult, type LabPackDocumentAdapter } from "./adapters";
import {
  MAX_LAB_PACK_BYTES,
  cloneJson,
  parseBoundedJson,
  preflightLabPackText,
  type JsonValue,
} from "./canonicalize";
import { exportLabPack } from "./export";
import {
  MemoryLabPackImportTarget,
  allowedLabPackConflictResolutions,
  commitStagedLabPackImport,
  hashStagedLabPackImportPlan,
  stageLabPackImport,
  validateStagedLabPackImport,
  type LabPackImportOperation,
  type LabPackTargetDocument,
} from "./import";
import { hashLabPackDocument, parseLabPackText } from "./integrity";
import { LAB_PACK_INTEGRITY_DISCLAIMER } from "./manifest";
import { decodeLabPackShareFragment, encodeLabPackShareFragment } from "./shareLink";
import {
  labScriptLabPackAdapter,
  storyLabPackAdapter,
  studyLabPackAdapter,
} from "./coreAdapters";
import { createLabScriptEditorDocument } from "../labscript";
import { STORY_DOCUMENT_SCHEMA_VERSION, type StoryDocument } from "../rendering/camera/cameraStory";
import { STUDY_DEFINITION_SCHEMA_VERSION, type StudyDefinition } from "../comparisons/sweeps/model/studyDefinition";

interface DemoDocumentV1 {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly payload: {
    readonly label: string;
    readonly values: readonly string[];
  };
}

interface DemoDocumentV2 {
  readonly schemaVersion: 2;
  readonly id: string;
  readonly payload: {
    readonly label: string;
    readonly values: readonly string[];
    readonly migrated: boolean;
  };
}

const mutableAdapterV1 = adapterV1("lab-book", "mutable");
const immutableAdapterV1 = adapterV1("immutable-catalog", "immutable");

describe("canonical Lab Packs", () => {
  it("round-trips a canonical container with explicit non-authentication wording", () => {
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Reference"));
    const parsed = parseLabPackText(exported.text);
    expect(parsed).toMatchObject({ ok: true });
    expect(exported.filename.endsWith(".pslab")).toBe(true);
    expect(exported.container.manifest.integrity.disclaimer).toBe(LAB_PACK_INTEGRITY_DISCLAIMER);
    expect(exportLabPack({
      id: "pack:a",
      title: "Pack A",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T00:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [{ kind: mutableAdapterV1.kind, adapter: mutableAdapterV1, document: documentV1("book:a", "Reference") }],
    }).text).toBe(exported.text);
  });

  it("derives manifest entry IDs after canonical sort so input order cannot change the pack hash", () => {
    const common = {
      id: "pack:ordered",
      title: "Ordered pack",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T00:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
    } as const;
    const first = { kind: mutableAdapterV1.kind, adapter: mutableAdapterV1, document: documentV1("book:a", "A") };
    const second = { kind: mutableAdapterV1.kind, adapter: mutableAdapterV1, document: documentV1("book:b", "B") };
    const forward = exportLabPack({ ...common, documents: [first, second] });
    const reverse = exportLabPack({ ...common, documents: [second, first] });
    expect(reverse.text).toBe(forward.text);
    expect(reverse.container.manifest.packHash).toBe(forward.container.manifest.packHash);
    expect(reverse.container.manifest.entries.map((entry) => entry.id)).toEqual(
      forward.container.manifest.entries.map((entry) => entry.id),
    );
  });

  it("rejects size, depth, and unsafe keys before or immediately after parsing", () => {
    expect(preflightLabPackText("x".repeat(MAX_LAB_PACK_BYTES + 1))).toMatchObject({ ok: false, error: expect.stringMatching(/pre-parse limit/u) });
    expect(preflightLabPackText(`${"[".repeat(65)}${"]".repeat(65)}`)).toMatchObject({ ok: false, error: expect.stringMatching(/depth/u) });
    expect(parseBoundedJson('{"safe":{"__proto__":{"polluted":true}}}')).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unsafe object key '__proto__'/u),
    });
  });

  it("rejects changed content when either entry or aggregate hashes are stale", () => {
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Reference"));
    const forged = JSON.parse(exported.text) as {
      documents: Record<string, { payload: { label: string } }>;
      manifest: { entries: Array<{ path: string }>; packHash: string };
    };
    forged.documents[forged.manifest.entries[0].path].payload.label = "Tampered";
    expect(parseLabPackText(JSON.stringify(forged))).toMatchObject({ ok: false, error: expect.stringMatching(/hash|byte length/u) });

    const aggregate = JSON.parse(exported.text) as { manifest: { packHash: string } };
    aggregate.manifest.packHash = "fnv1a32:00000000";
    expect(parseLabPackText(JSON.stringify(aggregate))).toMatchObject({ ok: false, error: expect.stringMatching(/aggregate integrity/u) });
  });

  it("reports and stages a deterministic schema migration without mutating the source pack", async () => {
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Legacy"));
    const target = new MemoryLabPackImportTarget();
    const staged = await stageLabPackImport(exported.text, new LabPackAdapterRegistry([mutableAdapterV2]), target, {
      applicationVersion: "3.0.0",
    });
    expect(staged.compatibility).toMatchObject({ canStage: true, migrationCount: 1 });
    expect(staged.compatibility.entries[0]).toMatchObject({
      sourceSchemaVersion: 1,
      targetSchemaVersion: 2,
      status: "migration-required",
      notes: ["Added explicit migration marker."],
    });
    expect(staged.operations[0].document).toMatchObject({ schemaVersion: 2, payload: { migrated: true } });
    expect(parseLabPackText(exported.text)).toMatchObject({ ok: true });
  });

  it("does not let a prerelease runtime satisfy a stable minimum application version", async () => {
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Stable minimum"));
    const staged = await stageLabPackImport(
      exported.text,
      new LabPackAdapterRegistry([mutableAdapterV1]),
      new MemoryLabPackImportTarget(),
      { applicationVersion: "3.0.0-beta.1" },
    );
    expect(staged).toMatchObject({
      readyToCommit: false,
      compatibility: {
        applicationCompatible: false,
        canStage: false,
        applicationMessage: expect.stringMatching(/requires application 3\.0\.0.*runtime is 3\.0\.0-beta\.1/u),
      },
    });
  });

  it("refuses newer document schemas with an explicit compatibility result", async () => {
    const newer = pack(mutableAdapterV2, documentV2("book:a", "Newer"));
    const staged = await stageLabPackImport(newer.text, new LabPackAdapterRegistry([mutableAdapterV1]), new MemoryLabPackImportTarget(), {
      applicationVersion: "3.0.0",
    });
    expect(staged.readyToCommit).toBe(false);
    expect(staged.compatibility.entries[0]).toMatchObject({ status: "unsupported-version", sourceSchemaVersion: 2, targetSchemaVersion: 1 });
  });

  it("deduplicates identical immutable content by exact integrity hash", async () => {
    const document = documentV1("catalog:a", "Built in");
    const exported = pack(immutableAdapterV1, document);
    const existing = targetDocument(immutableAdapterV1, document, true);
    const staged = await stageLabPackImport(
      exported.text,
      new LabPackAdapterRegistry([immutableAdapterV1]),
      new MemoryLabPackImportTarget([existing]),
      { applicationVersion: "3.0.0" },
    );
    expect(staged).toMatchObject({ readyToCommit: true, operations: [], deduplicated: [{ existingId: "catalog:a" }] });
  });

  it("stages mutable cloning as a deep-independent document", async () => {
    const imported = documentV1("book:a", "Imported", ["source"]);
    const existing = targetDocument(mutableAdapterV1, documentV1("book:a", "Existing", ["existing"]), false);
    const target = new MemoryLabPackImportTarget([existing]);
    const registry = new LabPackAdapterRegistry([mutableAdapterV1]);
    const exported = pack(mutableAdapterV1, imported);
    const staged = await stageLabPackImport(
      exported.text,
      registry,
      target,
      {
        applicationVersion: "3.0.0",
        resolutions: { "lab-book:book:a": "clone" },
        cloneIds: { "lab-book:book:a": "book:b" },
      },
    );
    expect(staged).toMatchObject({ readyToCommit: true, conflicts: [{ importedId: "book:a" }] });
    expect(staged.operations[0]).toMatchObject({ action: "insert", id: "book:b", sourceId: "book:a" });
    (imported.payload.values as string[])[0] = "mutated after staging";
    expect(staged.operations[0].document).toMatchObject({ payload: { values: ["source"] } });
    await commitStagedLabPackImport(staged, target, commitEvidence(exported.text, registry));
    (staged.operations[0].document as { payload: { values: string[] } }).payload.values[0] = "mutated operation";
    const retained = (await target.readInventory()).documents;
    expect(retained.find((candidate) => candidate.id === "book:b")?.document).toMatchObject({ payload: { values: ["source"] } });
    expect(retained.find((candidate) => candidate.id === "book:a")?.document).toMatchObject({ payload: { values: ["existing"] } });
  });

  it("offers clone, skip, and cancel for a mutable LabScript colliding with a built-in target", async () => {
    const id = "script:built-in";
    const builtIn = createLabScriptEditorDocument(id, "labscript 1;\ncheckpoint { id: \"original\" };\n");
    const imported = createLabScriptEditorDocument(id, "labscript 1;\ncheckpoint { id: \"imported\" };\n");
    const exported = pack(labScriptLabPackAdapter, imported);
    const target = new MemoryLabPackImportTarget([
      targetDocument(labScriptLabPackAdapter, builtIn, true),
    ]);

    const staged = await stageLabPackImport(
      exported.text,
      new LabPackAdapterRegistry([labScriptLabPackAdapter]),
      target,
      { applicationVersion: "3.0.0" },
    );

    expect(staged.conflicts).toEqual([expect.objectContaining({
      importedId: id,
      builtIn: true,
      allowedResolutions: ["clone", "skip", "cancel"],
    })]);
    expect(staged.conflicts[0].allowedResolutions).not.toContain("replace");
  });

  it("computes the conflict matrix from imported mutability, built-in status, and safe clone support", () => {
    expect(allowedLabPackConflictResolutions("immutable", true, true)).toEqual(["skip", "cancel"]);
    expect(allowedLabPackConflictResolutions("immutable", false, true)).toEqual(["skip", "cancel"]);
    expect(allowedLabPackConflictResolutions("mutable", true, true)).toEqual(["clone", "skip", "cancel"]);
    expect(allowedLabPackConflictResolutions("mutable", true, false)).toEqual(["skip", "cancel"]);
    expect(allowedLabPackConflictResolutions("mutable", false, true)).toEqual(["clone", "replace", "skip", "cancel"]);
    expect(allowedLabPackConflictResolutions("mutable", false, false)).toEqual(["replace", "skip", "cancel"]);
  });

  it("clones a built-in mutable LabScript under an independent non-built-in identity", async () => {
    const sourceId = "script:built-in";
    const cloneId = "script:imported-copy";
    const builtIn = createLabScriptEditorDocument(sourceId, "labscript 1;\ncheckpoint { id: \"original\" };\n");
    const imported = createLabScriptEditorDocument(sourceId, "labscript 1;\ncheckpoint { id: \"imported\" };\n");
    const builtInTarget = targetDocument(labScriptLabPackAdapter, builtIn, true);
    const target = new MemoryLabPackImportTarget([builtInTarget]);
    const registry = new LabPackAdapterRegistry([labScriptLabPackAdapter]);
    const exported = pack(labScriptLabPackAdapter, imported);

    const staged = await stageLabPackImport(exported.text, registry, target, {
      applicationVersion: "3.0.0",
      resolutions: { [`labscript:${sourceId}`]: "clone" },
      cloneIds: { [`labscript:${sourceId}`]: cloneId },
    });

    expect(staged).toMatchObject({
      readyToCommit: true,
      operations: [{
        action: "insert",
        kind: "labscript",
        id: cloneId,
        sourceId,
        mutability: "mutable",
        expectedContentHash: null,
      }],
    });
    expect(staged.operations[0].contentHash).toBe(hashLabPackDocument(staged.operations[0].document));
    (imported as { current: { source: string } }).current.source = "labscript 1;\ncheckpoint { id: \"mutated-source\" };\n";
    expect(staged.operations[0].document).toMatchObject({
      id: cloneId,
      current: { source: "labscript 1;\ncheckpoint { id: \"imported\" };\n" },
    });

    await commitStagedLabPackImport(staged, target, commitEvidence(exported.text, registry));
    (staged.operations[0].document as { current: { source: string } }).current.source = "mutated staged operation";
    const inventory = await target.readInventory();
    const retainedBuiltIn = inventory.documents.find((candidate) => candidate.id === sourceId);
    const retainedClone = inventory.documents.find((candidate) => candidate.id === cloneId);
    expect(retainedBuiltIn).toEqual(builtInTarget);
    expect(retainedClone).toMatchObject({
      id: cloneId,
      builtIn: false,
      mutability: "mutable",
      document: {
        id: cloneId,
        current: { source: "labscript 1;\ncheckpoint { id: \"imported\" };\n" },
      },
    });
    expect(retainedClone?.contentHash).toBe(hashLabPackDocument(retainedClone!.document));
  });

  it.each(["", "bad id", "__proto__", "constructor", "prototype", "script:built-in", "script:existing"])(
    "leaves a built-in LabScript clone unresolved for invalid or colliding clone id '%s'",
    async (cloneId) => {
      const sourceId = "script:built-in";
      const builtIn = createLabScriptEditorDocument(sourceId, "labscript 1;\ncheckpoint { id: \"original\" };\n");
      const existing = createLabScriptEditorDocument("script:existing", "labscript 1;\n");
      const imported = createLabScriptEditorDocument(sourceId, "labscript 1;\ncheckpoint { id: \"imported\" };\n");
      const target = new MemoryLabPackImportTarget([
        targetDocument(labScriptLabPackAdapter, builtIn, true),
        targetDocument(labScriptLabPackAdapter, existing, false),
      ]);
      const staged = await stageLabPackImport(
        pack(labScriptLabPackAdapter, imported).text,
        new LabPackAdapterRegistry([labScriptLabPackAdapter]),
        target,
        {
          applicationVersion: "3.0.0",
          resolutions: { [`labscript:${sourceId}`]: "clone" },
          cloneIds: { [`labscript:${sourceId}`]: cloneId },
        },
      );
      expect(staged.readyToCommit).toBe(false);
      expect(staged.operations).toEqual([]);
    },
  );

  it("leaves a staged plan unready when two clones target the same identity", async () => {
    const firstId = "script:first";
    const secondId = "script:second";
    const cloneId = "script:shared-clone";
    const first = createLabScriptEditorDocument(firstId, "labscript 1;\ncheckpoint { id: \"first-imported\" };\n");
    const second = createLabScriptEditorDocument(secondId, "labscript 1;\ncheckpoint { id: \"second-imported\" };\n");
    const exported = exportLabPack({
      id: "pack:clone-collision",
      title: "Clone collision",
      packVersion: "1.0.0",
      createdAt: "2026-08-17T00:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [
        { kind: "labscript", adapter: labScriptLabPackAdapter, document: first },
        { kind: "labscript", adapter: labScriptLabPackAdapter, document: second },
      ],
    });
    const target = new MemoryLabPackImportTarget([
      targetDocument(labScriptLabPackAdapter, createLabScriptEditorDocument(firstId, "labscript 1;\n"), true),
      targetDocument(labScriptLabPackAdapter, createLabScriptEditorDocument(secondId, "labscript 1;\n"), true),
    ]);
    const staged = await stageLabPackImport(
      exported.text,
      new LabPackAdapterRegistry([labScriptLabPackAdapter]),
      target,
      {
        applicationVersion: "3.0.0",
        resolutions: {
          [`labscript:${firstId}`]: "clone",
          [`labscript:${secondId}`]: "clone",
        },
        cloneIds: {
          [`labscript:${firstId}`]: cloneId,
          [`labscript:${secondId}`]: cloneId,
        },
      },
    );
    expect(staged.readyToCommit).toBe(false);
    expect(staged.operations).toHaveLength(1);
  });

  it("does not offer cloning when a mutable adapter has no safe cloneWithId", async () => {
    const withoutClone: LabPackDocumentAdapter<DemoDocumentV1> = {
      ...mutableAdapterV1,
      cloneWithId: undefined,
    };
    const imported = documentV1("book:a", "Imported");
    const target = new MemoryLabPackImportTarget([
      targetDocument(withoutClone, documentV1("book:a", "Built in"), true),
    ]);
    const staged = await stageLabPackImport(
      pack(withoutClone, imported).text,
      new LabPackAdapterRegistry([withoutClone]),
      target,
      { applicationVersion: "3.0.0" },
    );
    expect(staged.conflicts[0].allowedResolutions).toEqual(["skip", "cancel"]);
  });

  it("rejects a rehashed staged clone that differs from adapter-derived source evidence", async () => {
    const sourceId = "script:built-in";
    const cloneId = "script:clone";
    const builtIn = createLabScriptEditorDocument(sourceId, "labscript 1;\n");
    const imported = createLabScriptEditorDocument(sourceId, "labscript 1;\ncheckpoint { id: \"imported\" };\n");
    const target = new MemoryLabPackImportTarget([
      targetDocument(labScriptLabPackAdapter, builtIn, true),
    ]);
    const registry = new LabPackAdapterRegistry([labScriptLabPackAdapter]);
    const exported = pack(labScriptLabPackAdapter, imported);
    const staged = await stageLabPackImport(exported.text, registry, target, {
      applicationVersion: "3.0.0",
      resolutions: { [`labscript:${sourceId}`]: "clone" },
      cloneIds: { [`labscript:${sourceId}`]: cloneId },
    });
    const forged = cloneJson(staged) as unknown as {
      operations: Array<{ contentHash: string; document: JsonValue & { current: { source: string } } }>;
      planHash: string;
    };
    forged.operations[0].document.current.source = "labscript 1;\ncheckpoint { id: \"forged\" };\n";
    forged.operations[0].contentHash = hashLabPackDocument(forged.operations[0].document);
    forged.planHash = hashStagedLabPackImportPlan(forged as unknown as typeof staged);
    expect(validateStagedLabPackImport(forged)).toMatchObject({ ok: true });
    await expect(commitStagedLabPackImport(
      forged as unknown as typeof staged,
      target,
      commitEvidence(exported.text, registry),
    )).rejects.toThrow(/revalidated source document/u);
    expect((await target.readInventory()).documents).toEqual([
      targetDocument(labScriptLabPackAdapter, builtIn, true),
    ]);
  });

  it("cancels conflicts without partially replacing authoritative state", async () => {
    const existing = targetDocument(mutableAdapterV1, documentV1("book:a", "Existing"), false);
    const target = new MemoryLabPackImportTarget([existing]);
    const registry = new LabPackAdapterRegistry([mutableAdapterV1]);
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Imported"));
    const staged = await stageLabPackImport(
      exported.text,
      registry,
      target,
      { applicationVersion: "3.0.0", resolutions: { "lab-book:book:a": "cancel" } },
    );
    expect(staged).toMatchObject({ cancelled: true, readyToCommit: false, operations: [] });
    await expect(commitStagedLabPackImport(staged, target, commitEvidence(exported.text, registry))).rejects.toThrow(/not fully staged/u);
    expect((await target.readInventory()).documents).toEqual([existing]);
  });

  it("keeps Memory target commits atomic when a late operation conflicts", async () => {
    const target = new MemoryLabPackImportTarget();
    const first = operation("book:a", documentV1("book:a", "First"));
    const duplicate = operation("book:a", documentV1("book:a", "Duplicate"));
    await expect(target.commitAtomic({
      expectedGeneration: 0,
      planHash: "fnv1a32:00000000",
      operations: [first, duplicate],
    })).rejects.toThrow(/conflicts/u);
    expect((await target.readInventory()).documents).toEqual([]);
  });

  it("rejects a tampered staged plan before any target mutation", async () => {
    const target = new MemoryLabPackImportTarget();
    const registry = new LabPackAdapterRegistry([mutableAdapterV1]);
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Original"));
    const staged = await stageLabPackImport(
      exported.text,
      registry,
      target,
      { applicationVersion: "3.0.0" },
    );
    const tampered = cloneJson(staged) as unknown as {
      operations: Array<{ document: { payload: { label: string } } }>;
    };
    tampered.operations[0].document.payload.label = "Tampered after approval";
    expect(validateStagedLabPackImport(tampered)).toMatchObject({ ok: false, error: expect.stringMatching(/hash/u) });
    await expect(commitStagedLabPackImport(
      tampered as unknown as typeof staged,
      target,
      commitEvidence(exported.text, registry),
    )).rejects.toThrow(/invalid/u);
    expect((await target.readInventory()).documents).toEqual([]);
  });

  it("rejects a rehashed self-authorized operation that is not derived from the staged source pack", async () => {
    const target = new MemoryLabPackImportTarget();
    const registry = new LabPackAdapterRegistry([mutableAdapterV1]);
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Authoritative"));
    const staged = await stageLabPackImport(exported.text, registry, target, { applicationVersion: "3.0.0" });
    const forged = cloneJson(staged) as unknown as {
      operations: Array<{ contentHash: string; document: JsonValue & { payload: { label: string } } }>;
      planHash: string;
    };
    forged.operations[0].document.payload.label = "Self-authorized replacement";
    forged.operations[0].contentHash = hashLabPackDocument(forged.operations[0].document);
    forged.planHash = hashStagedLabPackImportPlan(forged as unknown as typeof staged);
    expect(validateStagedLabPackImport(forged)).toMatchObject({ ok: true });
    await expect(commitStagedLabPackImport(
      forged as unknown as typeof staged,
      target,
      commitEvidence(exported.text, registry),
    )).rejects.toThrow(/revalidated source document/u);
    expect((await target.readInventory()).documents).toEqual([]);
  });

  it("binds a staged plan to target generation and rejects a concurrent commit", async () => {
    const target = new MemoryLabPackImportTarget();
    const registry = new LabPackAdapterRegistry([mutableAdapterV1]);
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Imported"));
    const staged = await stageLabPackImport(
      exported.text,
      registry,
      target,
      { applicationVersion: "3.0.0" },
    );
    const racer = operation("book:racer", documentV1("book:racer", "Concurrent"));
    await target.commitAtomic({ expectedGeneration: 0, planHash: "fnv1a32:00000000", operations: [racer] });
    await expect(commitStagedLabPackImport(staged, target, commitEvidence(exported.text, registry))).rejects.toThrow(/generation changed/u);
    const inventory = await target.readInventory();
    expect(inventory.generation).toBe(1);
    expect(inventory.documents.map((document) => document.id)).toEqual(["book:racer"]);
  });

  it("requires the exact previously observed content hash for replacement", async () => {
    const existing = targetDocument(mutableAdapterV1, documentV1("book:a", "Existing"), false);
    const target = new MemoryLabPackImportTarget([existing]);
    const replacement = operation("book:a", documentV1("book:a", "Replacement"));
    const forgedReplace: LabPackImportOperation = {
      ...replacement,
      action: "replace",
      expectedContentHash: "fnv1a32:00000000",
    };
    await expect(target.commitAtomic({
      expectedGeneration: 0,
      planHash: "fnv1a32:00000000",
      operations: [forgedReplace],
    })).rejects.toThrow(/stale-write/u);
    expect((await target.readInventory()).documents).toEqual([existing]);
  });

  it("round-trips bounded URL fragments and refuses oversized sharing before generation", () => {
    const exported = pack(mutableAdapterV1, documentV1("book:a", "Share"));
    const fragment = encodeLabPackShareFragment(exported.container);
    expect(fragment.startsWith("#pslab-v1=")).toBe(true);
    expect(decodeLabPackShareFragment(fragment)).toEqual({ ok: true, value: exported.container });

    const oversized = pack(mutableAdapterV1, documentV1("book:large", "Large", ["x".repeat(25_000)]));
    expect(() => encodeLabPackShareFragment(oversized.container)).toThrow(/limit/u);
  });

  it("round-trips and atomically imports a heterogeneous script, study, and story pack", async () => {
    const script = createLabScriptEditorDocument("script:earth-transfer", "labscript 1;\n");
    const study: StudyDefinition = {
      schemaVersion: STUDY_DEFINITION_SCHEMA_VERSION,
      id: "study:earth-transfer",
      experimentId: "experiment:earth-transfer",
      title: "Earth transfer sweep",
      dimensions: [{
        id: "speed",
        parameter: "initial-speed",
        targetBodyId: "spacecraft",
        directionDegrees: 90,
        minimum: 1,
        maximum: 2,
        sampleCount: 3,
      }],
      runDuration: 100,
      successMeasurement: "final-speed",
      stopCondition: { type: "none" },
      workerPoolSize: 2,
      timeoutMs: 10_000,
      maxRetries: 1,
      createdAt: "2026-08-16T00:00:00.000Z",
    };
    const story: StoryDocument = {
      schemaVersion: STORY_DOCUMENT_SCHEMA_VERSION,
      id: "story:earth-transfer",
      title: "Earth transfer story",
      reducedMotion: true,
      steps: [],
      createdAt: "2026-08-16T00:00:00.000Z",
      updatedAt: "2026-08-16T00:00:00.000Z",
    };
    const exported = exportLabPack({
      id: "pack:heterogeneous",
      title: "Heterogeneous lab",
      packVersion: "1.0.0",
      createdAt: "2026-08-16T00:00:00.000Z",
      minimumApplicationVersion: "3.0.0",
      documents: [
        { kind: "story", adapter: storyLabPackAdapter, document: story },
        { kind: "labscript", adapter: labScriptLabPackAdapter, document: script },
        { kind: "study", adapter: studyLabPackAdapter, document: study },
      ],
    });
    expect(exported.container.manifest.entries.map((entry) => entry.kind)).toEqual([
      "labscript", "story", "study"
    ]);
    const registry = new LabPackAdapterRegistry([
      labScriptLabPackAdapter,
      storyLabPackAdapter,
      studyLabPackAdapter,
    ]);
    const target = new MemoryLabPackImportTarget();
    const staged = await stageLabPackImport(exported.text, registry, target, { applicationVersion: "3.0.0" });
    expect(staged).toMatchObject({ readyToCommit: true, operations: { length: 3 } });
    await commitStagedLabPackImport(staged, target, commitEvidence(exported.text, registry));
    const inventory = await target.readInventory();
    expect(inventory.documents.map((entry) => entry.kind).sort()).toEqual(["labscript", "story", "study"]);
  });
});

function pack<T>(adapter: LabPackDocumentAdapter<T>, document: T) {
  return exportLabPack({
    id: "pack:a",
    title: "Pack A",
    packVersion: "1.0.0",
    createdAt: "2026-08-16T00:00:00.000Z",
    minimumApplicationVersion: "3.0.0",
    documents: [{ kind: adapter.kind, adapter, document }],
  });
}

function commitEvidence(sourceText: string, registry: LabPackAdapterRegistry) {
  return { sourceText, registry, applicationVersion: "3.0.0" } as const;
}

function documentV1(id: string, label: string, values: readonly string[] = ["a", "b"]): DemoDocumentV1 {
  return { schemaVersion: 1, id, payload: { label, values: [...values] } };
}

function documentV2(id: string, label: string): DemoDocumentV2 {
  return { schemaVersion: 2, id, payload: { label, values: ["a", "b"], migrated: true } };
}

function adapterV1(
  kind: "lab-book" | "immutable-catalog",
  mutability: "mutable" | "immutable",
): LabPackDocumentAdapter<DemoDocumentV1> {
  return {
    kind,
    currentSchemaVersion: 1,
    mutability,
    validate: validateV1,
    documentId: (value) => value.id,
    clone: cloneJson,
    cloneWithId: mutability === "mutable" ? (value, id) => ({ ...cloneJson(value), id }) : undefined,
  };
}

const mutableAdapterV2: LabPackDocumentAdapter<DemoDocumentV2> = {
  kind: "lab-book",
  currentSchemaVersion: 2,
  mutability: "mutable",
  validate: validateV2,
  documentId: (value) => value.id,
  clone: cloneJson,
  cloneWithId: (value, id) => ({ ...cloneJson(value), id }),
  migrate: (value, fromSchemaVersion) => {
    const parsed = validateV1(value);
    if (!parsed.ok || fromSchemaVersion !== 1) return { ok: false, error: "Only schema 1 can be migrated." };
    return {
      ok: true,
      value: {
        value: {
          schemaVersion: 2,
          id: parsed.value.id,
          payload: { ...parsed.value.payload, migrated: true },
        },
        fromSchemaVersion: 1,
        toSchemaVersion: 2,
        notes: ["Added explicit migration marker."],
      },
    };
  },
};

function validateV1(value: unknown): AdapterValidationResult<DemoDocumentV1> {
  if (!record(value) || !exactKeys(value, ["schemaVersion", "id", "payload"]) || value.schemaVersion !== 1 ||
      typeof value.id !== "string" || !record(value.payload) || !exactKeys(value.payload, ["label", "values"]) ||
      typeof value.payload.label !== "string" || !Array.isArray(value.payload.values) ||
      !value.payload.values.every((entry) => typeof entry === "string")) {
    return { ok: false, error: "Demo schema 1 is invalid." };
  }
  return { ok: true, value: cloneJson(value as unknown as DemoDocumentV1) };
}

function validateV2(value: unknown): AdapterValidationResult<DemoDocumentV2> {
  if (!record(value) || !exactKeys(value, ["schemaVersion", "id", "payload"]) || value.schemaVersion !== 2 ||
      typeof value.id !== "string" || !record(value.payload) || !exactKeys(value.payload, ["label", "values", "migrated"]) ||
      typeof value.payload.label !== "string" || value.payload.migrated !== true || !Array.isArray(value.payload.values) ||
      !value.payload.values.every((entry) => typeof entry === "string")) {
    return { ok: false, error: "Demo schema 2 is invalid." };
  }
  return { ok: true, value: cloneJson(value as unknown as DemoDocumentV2) };
}

function targetDocument<T>(
  adapter: LabPackDocumentAdapter<T>,
  document: T,
  builtIn: boolean,
): LabPackTargetDocument {
  const validated = adapter.validate(document);
  if (!validated.ok) throw new Error(validated.error);
  const json = cloneJson(validated.value as unknown as JsonValue);
  return {
    kind: adapter.kind,
    id: adapter.documentId(validated.value),
    contentHash: hashLabPackDocument(json),
    mutability: adapter.mutability,
    builtIn,
    document: json,
  };
}

function operation(id: string, document: DemoDocumentV1): LabPackImportOperation {
  const json = cloneJson(document as unknown as JsonValue);
  return {
    action: "insert",
    kind: "lab-book",
    id,
    sourceId: document.id,
    contentHash: hashLabPackDocument(json),
    expectedContentHash: null,
    mutability: "mutable",
    document: json,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}
