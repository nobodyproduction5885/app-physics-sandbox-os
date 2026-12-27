import { describe, expect, it } from "vitest";
import type { ScenarioFoundryPersistence, ScenarioFoundryStoredEnvelope } from "./scenarioFoundryStorage";
import { MemoryScenarioFoundryPersistence } from "./scenarioFoundryStorage";
import {
  createMountedScenarioLabScriptSource,
  createScenarioFoundryController,
  type ScenarioFoundryClock,
} from "./scenarioFoundryController";
import {
  exportScenarioFoundryPortableInventory,
  updateScenarioFoundryPortableAvailability,
} from "./scenarioFoundryPortableAuthority";

class SequenceClock implements ScenarioFoundryClock {
  public calls = 0;

  public constructor(private readonly values: readonly string[]) {}

  public now(): string {
    const value = this.values[this.calls];
    if (!value) throw new Error("Test clock exhausted.");
    this.calls += 1;
    return value;
  }
}

class FailingPersistence implements ScenarioFoundryPersistence {
  public readonly storageKind = "memory" as const;
  public readonly durable = true;
  private fail = false;

  public constructor(private readonly target = new MemoryScenarioFoundryPersistence()) {}

  public failNextCommit(): void {
    this.fail = true;
  }

  public load(profileId: string): Promise<ScenarioFoundryStoredEnvelope | null> {
    return this.target.load(profileId);
  }

  public async commit(envelope: ScenarioFoundryStoredEnvelope): Promise<void> {
    if (this.fail) {
      this.fail = false;
      throw new Error("controlled durable failure");
    }
    await this.target.commit(envelope);
  }
}

describe("Scenario Foundry focused controller", () => {
  it("starts blank, captures one timestamp per operation, and reopens exact profile authority", async () => {
    const persistence = new MemoryScenarioFoundryPersistence();
    const firstClock = new SequenceClock([
      "2026-08-24T22:00:00.000Z",
      "2026-08-24T22:01:00.000Z",
      "2026-08-24T22:02:00.000Z",
      "2026-08-24T22:03:00.000Z",
    ]);
    const first = createScenarioFoundryController({ profileId: "profile:alpha", persistence, clock: firstClock });
    await first.initialize();
    expect(first.getSnapshot()).toMatchObject({ initialized: true, activeScenario: null, documents: [] });

    const created = await first.createScenario({
      id: "scenario:mounted-alpha",
      title: "Mounted alpha transfer",
      summary: "A repository-backed raising transfer authored from the mounted New Scenario operation.",
      preset: "raising-transfer",
    });
    expect(created.createdAt).toBe("2026-08-24T22:01:00.000Z");
    expect(firstClock.calls).toBe(2);

    first.applyCommand({
      schemaVersion: 1,
      type: "update-metadata",
      title: "Mounted alpha transfer revised",
      summary: created.summary,
      tags: created.tags,
      assumptions: created.assumptions,
      limitations: created.limitations,
    });
    expect(firstClock.calls).toBe(3);
    const saved = await first.save();
    expect(firstClock.calls).toBe(4);
    expect(saved.updatedAt).toBe("2026-08-24T22:02:00.000Z");
    expect(saved.scientificDefinitionHash).toBe(created.scientificDefinitionHash);

    const reloadClock = new SequenceClock(["2026-08-24T23:00:00.000Z"]);
    const reloaded = createScenarioFoundryController({ profileId: "profile:alpha", persistence, clock: reloadClock });
    await reloaded.initialize();
    expect(reloaded.getSnapshot().activeScenario).toMatchObject({
      id: saved.id,
      title: saved.title,
      revision: saved.revision,
      generation: saved.generation,
      createdAt: "2026-08-24T22:01:00.000Z",
      updatedAt: "2026-08-24T22:02:00.000Z",
      contentHash: saved.contentHash,
    });
    expect(reloaded.getSnapshot().sessionGeneration).toBeGreaterThan(first.getSnapshot().sessionGeneration);

    const isolated = createScenarioFoundryController({
      profileId: "profile:beta",
      persistence,
      clock: new SequenceClock(["2026-08-24T23:01:00.000Z"]),
    });
    await isolated.initialize();
    expect(isolated.getSnapshot()).toMatchObject({ activeScenario: null, documents: [] });
  });

  it("rolls back a failed CAS save and permits an exact retry", async () => {
    const persistence = new FailingPersistence();
    const controller = createScenarioFoundryController({
      profileId: "profile:rollback",
      persistence,
      clock: new SequenceClock([
        "2026-08-24T22:10:00.000Z",
        "2026-08-24T22:11:00.000Z",
        "2026-08-24T22:12:00.000Z",
        "2026-08-24T22:13:00.000Z",
        "2026-08-24T22:14:00.000Z",
      ]),
    });
    await controller.initialize();
    const created = await controller.createScenario({
      id: "scenario:rollback",
      title: "Rollback authority",
      summary: "Controlled durable-failure coverage.",
      preset: "lowering-transfer",
    });
    controller.applyCommand({
      schemaVersion: 1,
      type: "set-helper-regime",
      helperRegime: "manual",
    });
    const staged = controller.getSnapshot().activeScenario!;
    expect(staged.generation).toBe(created.generation + 1);

    persistence.failNextCommit();
    await expect(controller.save()).rejects.toThrow(/controlled durable failure/u);
    expect(controller.getSnapshot().documents[0].contentHash).toBe(created.contentHash);
    expect(controller.getSnapshot().activeScenario?.contentHash).toBe(staged.contentHash);
    expect(controller.getSnapshot().status).toMatch(/unchanged and retryable/u);

    const saved = await controller.save();
    expect(saved.contentHash).toBe(staged.contentHash);
    expect(saved.generation).toBe(created.generation + 1);
  });

  it("rolls back the blank Scenario and all linked requests when the atomic LabScript commit fails", async () => {
    const persistence = new FailingPersistence();
    const controller = createScenarioFoundryController({
      profileId: "profile:labscript-rollback",
      persistence,
      clock: new SequenceClock(operationTimes("2026-08-24T22:15:00.000Z", 5)),
    });
    await controller.initialize();
    const source = await controller.createScenario({
      id: "scenario:labscript-rollback-source",
      title: "LabScript rollback source",
      summary: "Retained source must survive a failed independent composition.",
      preset: "raising-transfer",
    });
    const script = createMountedScenarioLabScriptSource(source, "scenario:labscript-rollback-output") +
      `report ${JSON.stringify({ id: "report:rollback-request", format: "json" })};\n`;
    persistence.failNextCommit();

    await expect(controller.composeLabScript(script)).rejects.toThrow("controlled durable failure");
    expect(controller.getSnapshot().activeScenario).toMatchObject({ id: source.id, contentHash: source.contentHash });
    expect(controller.getSnapshot().documents.map((document) => document.id)).toEqual([source.id]);
    expect(controller.getSnapshot().retainedDocuments).toEqual([]);
    expect(controller.getSnapshot().artifacts).toEqual([]);

    const reloaded = createScenarioFoundryController({
      profileId: "profile:labscript-rollback",
      persistence,
      clock: new SequenceClock(["2026-08-24T22:20:00.000Z"]),
    });
    await reloaded.initialize();
    expect(reloaded.getSnapshot().activeScenario).toMatchObject({ id: source.id, contentHash: source.contentHash });
    expect(reloaded.getSnapshot().documents.map((document) => document.id)).toEqual([source.id]);
    expect(reloaded.getSnapshot().retainedDocuments).toEqual([]);
  });

  it("retains execution, replay, checkpoint, and branch evidence under exact Scenario guards", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:evidence",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new SequenceClock([
        "2026-08-24T22:20:00.000Z",
        "2026-08-24T22:21:00.000Z",
        "2026-08-24T22:22:00.000Z",
        "2026-08-24T22:23:00.000Z",
        "2026-08-24T22:24:00.000Z",
        "2026-08-24T22:25:00.000Z",
        "2026-08-24T22:26:00.000Z",
        "2026-08-24T22:27:00.000Z",
      ]),
    });
    await controller.initialize();
    const scenario = await controller.createScenario({
      id: "scenario:evidence",
      title: "Retained evidence transfer",
      summary: "Exact mounted execution evidence.",
      preset: "raising-transfer",
    });
    const execution = await controller.execute();
    const replay = await controller.retainReplay(execution.id);
    const checkpoint = await controller.retainCheckpoint(execution.id);
    const branch = await controller.branch(execution.id);
    const branchExecution = await controller.executeBranch(branch.id);
    const comparison = await controller.compare(execution.id, branchExecution.id);
    expect(controller.getSnapshot().artifacts.map((artifact) => artifact.kind)).toEqual([
      "execution", "replay", "checkpoint", "branch", "execution", "comparison",
    ]);
    for (const artifact of [execution, replay, checkpoint, branch, branchExecution, comparison]) {
      expect(artifact).toMatchObject({
        scenarioId: scenario.id,
        scenarioRevision: scenario.revision,
        scenarioGeneration: scenario.generation,
        scenarioContentHash: scenario.contentHash,
      });
    }
  }, 30_000);

  it("rejects a same-Scenario comparison when either retained execution envelope belongs to another Scenario", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:comparison-guards",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new SequenceClock(operationTimes("2026-08-24T22:30:00.000Z", 10)),
    });
    await controller.initialize();
    const scenarioA = await controller.createScenario({
      id: "scenario:comparison-a",
      title: "Comparison A",
      summary: "First exact authority.",
      preset: "raising-transfer",
    });
    const executionA = await controller.execute();
    await controller.createScenario({
      id: "scenario:comparison-b",
      title: "Comparison B",
      summary: "Second exact authority.",
      preset: "escape-capture",
    });
    const executionB = await controller.execute();
    await controller.openScenario(scenarioA.id);
    const before = controller.getSnapshot().artifacts;

    await expect(controller.compare(executionA.id, executionB.id)).rejects.toThrow(
      "does not match the exact mounted Scenario, mission, or unit authority",
    );
    expect(controller.getSnapshot().artifacts).toEqual(before);
    expect(controller.getSnapshot().artifacts.some((artifact) => artifact.kind === "comparison")).toBe(false);
  }, 30_000);

  it("mounts accepted uncertainty, optimization, and feasible candidate promotion", async () => {
    const controller = createScenarioFoundryController({
      profileId: "profile:studies",
      persistence: new MemoryScenarioFoundryPersistence(),
      clock: new SequenceClock([
        "2026-08-24T23:10:00.000Z",
        "2026-08-24T23:11:00.000Z",
        "2026-08-24T23:12:00.000Z",
        "2026-08-24T23:13:00.000Z",
        "2026-08-24T23:14:00.000Z",
        "2026-08-24T23:15:00.000Z",
        "2026-08-24T23:16:00.000Z",
      ]),
    });
    await controller.initialize();
    await controller.createScenario({
      id: "scenario:studies",
      title: "Mounted studies",
      summary: "Accepted uncertainty and optimization engines.",
      preset: "raising-transfer",
    });
    await controller.execute();
    const uncertainty = await controller.runUncertainty({ sampleCount: 4, workerCount: 2, seed: "seed:controller" });
    expect(uncertainty.kind).toBe("uncertainty");
    const optimization = await controller.runOptimization({ steps: 3, workerCount: 2 });
    const result = (optimization.payload as { result: { candidates: Array<{ candidateId: string; feasible: boolean | null; status: string }> } }).result;
    const feasible = result.candidates.find((candidate) => candidate.status === "completed" && candidate.feasible === true);
    expect(feasible).toBeDefined();
    const promotion = await controller.promoteCandidate(optimization.id, feasible!.candidateId);
    expect(promotion).toMatchObject({ kind: "promotion", scenarioId: "scenario:studies" });
    const promotedExecution = await controller.executePromotion(promotion.id);
    expect(promotedExecution).toMatchObject({ kind: "execution" });
    expect(promotedExecution.scenarioId).not.toBe("scenario:studies");
    expect(controller.getSnapshot().artifacts.map((artifact) => artifact.kind)).toEqual([
      "execution", "uncertainty", "optimization", "promotion", "execution",
    ]);
  }, 30_000);

  it("durably composes, curates, teaches, and packages one exact retained laboratory", async () => {
    const persistence = new FailingPersistence();
    const controller = createScenarioFoundryController({
      profileId: "profile:complete-lab",
      persistence,
      clock: new SequenceClock(operationTimes("2026-08-25T00:00:00.000Z", 30)),
    });
    await controller.initialize();
    const source = await controller.createScenario({
      id: "scenario:complete-lab-source",
      title: "Complete mounted laboratory",
      summary: "Compose, curate, teach, and reuse from exact retained authority.",
      preset: "raising-transfer",
    });
    const scriptSource = createMountedScenarioLabScriptSource(source, "scenario:mission-control-script-editor") + [
      `study ${JSON.stringify({ id: "study:prepared", family: "uncertainty", seed: 7, definition: { samples: 4 } })};`,
      `reportlayout ${JSON.stringify({ id: "report-layout:prepared", definition: { rows: [] } })};`,
      `report ${JSON.stringify({ id: "report:prepared", format: "json" })};`,
      `book ${JSON.stringify({ action: "draft", id: "book:prepared", definition: { steps: [] } })};`,
      `package ${JSON.stringify({ id: "package:prepared", format: "pslab", definition: { documents: [] } })};`,
      `checkpoint ${JSON.stringify({ id: "checkpoint:prepared", label: "Prepare after exact execution" })};`,
      `compare ${JSON.stringify({ id: "comparison:prepared", controlId: "execution:control", variantId: "execution:variant" })};`,
      "",
    ].join("\n");
    const script = await controller.composeLabScript(scriptSource);
    expect(script).toMatchObject({ kind: "labscript", scenarioId: "scenario:mission-control-script-editor" });
    expect(controller.getSnapshot().activeScenario?.id).toBe("scenario:mission-control-script-editor");
    expect(controller.getSnapshot().retainedDocuments.filter((document) => document.kind === "linked-request")).toHaveLength(7);
    expect([...new Set(controller.getSnapshot().mounts.map((mount) => mount.workspaceKind))]).toEqual(expect.arrayContaining([
      "scenario-authoring", "spacecraft-propulsion", "maneuver-timeline", "study-definition-results",
      "report-layout-report", "lab-book-author", "lab-pack-catalog",
    ]));

    const execution = await controller.execute();
    await controller.retainReplay(execution.id);
    await controller.retainCheckpoint(execution.id);
    const branch = await controller.branch(execution.id);
    const branchExecution = await controller.executeBranch(branch.id);
    await controller.compare(execution.id, branchExecution.id);
    await controller.runUncertainty({ sampleCount: 4, workerCount: 2, seed: "seed:complete-lab" });
    const optimization = await controller.runOptimization({ steps: 3, workerCount: 2 });
    const candidate = (optimization.payload as {
      result: { candidates: Array<{ candidateId: string; status: string; feasible: boolean | null }> };
    }).result.candidates.find((entry) => entry.status === "completed" && entry.feasible === true);
    if (!candidate) throw new Error("Expected one feasible exact candidate.");
    const promotion = await controller.promoteCandidate(optimization.id, candidate.candidateId);
    const promotedExecution = await controller.executePromotion(promotion.id);
    const promotedComparison = await controller.compare(execution.id, promotedExecution.id);
    expect(promotedComparison.payload).toMatchObject({ relationship: "promotion-lineage" });
    const report = await controller.curateReport();
    expect((report.payload as { sources: unknown[] }).sources.length).toBeGreaterThanOrEqual(4);
    const book = await controller.publishGuidedBook();
    const published = (book.payload as { publication: { book: { references: Array<{ kind: string }> } } }).publication;
    expect(published.book.references.some((reference) => reference.kind === "scenario-execution")).toBe(true);
    for (let index = 0; index < 4; index += 1) await controller.advanceLearner();
    const currentBook = controller.getSnapshot().artifacts.find((artifact) => artifact.kind === "book")!;
    const progress = (currentBook.payload as { progress: { revision: number; stepStates: Array<{ stepId: string; status: string }> } }).progress;
    expect(progress).toMatchObject({ revision: 4 });
    expect(progress.stepStates.find((state) => state.stepId === "step:execute")?.status).toBe("completed");
    const pack = await controller.exportRetainedLaboratory();
    const packPayload = pack.payload as {
      pack: { container: { manifest: { entries: Array<{ id: string }> } } };
      missionArtifactIds: string[];
    };
    expect(packPayload.pack.container.manifest.entries.length).toBeGreaterThanOrEqual(20);
    expect(packPayload.missionArtifactIds).toHaveLength(5);
    expect([...new Set(controller.getSnapshot().mounts.map((mount) => mount.workspaceKind))]).toEqual(expect.arrayContaining([
      "scenario-authoring", "spacecraft-propulsion", "maneuver-timeline", "study-definition-results",
      "labscript", "template-extension", "report-layout-report", "lab-pack-catalog",
      "lab-book-author", "published-book", "learner-preview-progress",
    ]));
    const firstImport = await controller.importLatestLaboratory("clone");
    expect(firstImport).toMatchObject({ readyToCommit: true, targetGeneration: 0 });
    const builtInConflict = firstImport.conflicts.find((conflict) =>
      conflict.kind === "labscript" && conflict.importedId === "mission-control-script-editor");
    expect(builtInConflict).toMatchObject({
      builtIn: true,
      allowedResolutions: ["clone", "skip", "cancel"],
    });
    expect(builtInConflict?.allowedResolutions).not.toContain("replace");
    const clonedLabScript = firstImport.operations.find((operation) =>
      operation.kind === "labscript" && operation.sourceId === "mission-control-script-editor");
    expect(clonedLabScript).toMatchObject({ action: "insert", mutability: "mutable" });
    expect(clonedLabScript?.id).not.toBe("mission-control-script-editor");
    const clonedImport = await controller.importLatestLaboratory("clone");
    expect(clonedImport).toMatchObject({ readyToCommit: true, targetGeneration: 1 });
    expect(clonedImport.conflicts.length).toBeGreaterThan(0);
    const beforeFailedImport = await persistence.load("profile:complete-lab:import-target");
    persistence.failNextCommit();
    await expect(controller.importLatestLaboratory("clone")).rejects.toThrow("controlled durable failure");
    expect(await persistence.load("profile:complete-lab:import-target")).toEqual(beforeFailedImport);
    const beforeCancelledImport = await persistence.load("profile:complete-lab:import-target");
    const cancelled = await controller.importLatestLaboratory("cancel");
    expect(cancelled.cancelled).toBe(true);
    expect(await persistence.load("profile:complete-lab:import-target")).toEqual(beforeCancelledImport);
    const targetReloaded = createScenarioFoundryController({
      profileId: "profile:complete-lab:import-target",
      persistence,
      clock: new SequenceClock(operationTimes("2026-08-25T00:30:00.000Z", 5)),
    });
    await targetReloaded.initialize();
    const targetArtifact = targetReloaded.getSnapshot().artifacts.find((artifact) =>
      artifact.id === "package-target:profile:complete-lab:import-target")!;
    expect(targetArtifact.payload).not.toHaveProperty("targetState");
    expect(targetArtifact.payload).not.toHaveProperty("sourcePackText");
    const targetState = targetReloaded.getSnapshot().portableInventory!;
    expect(targetState.generation).toBe(2);
    expect(targetState.documents.length).toBeGreaterThan(packPayload.pack.container.manifest.entries.length);
    expect(targetState.resolvedEntries.map((entry) => entry.sourceEntryId).sort()).toEqual(
      packPayload.pack.container.manifest.entries.map((entry) => entry.id).sort(),
    );
    expect(targetState.resolvedEntries.every((entry) => entry.finalDocumentId === null ||
      targetState.documents.some((document) => document.kind === entry.kind &&
        document.id === entry.finalDocumentId && document.contentHash === entry.finalContentHash))).toBe(true);
    const builtInLabScript = targetState.documents.find((document) =>
      document.kind === "labscript" && document.id === "mission-control-script-editor" && document.builtIn);
    const targetClone = targetState.documents.find((document) =>
      document.kind === "labscript" && document.id === clonedLabScript?.id);
    expect(builtInLabScript?.contentHash).toBe(builtInConflict?.existingHash);
    expect(targetClone).toMatchObject({
      id: clonedLabScript?.id,
      contentHash: clonedLabScript?.contentHash,
      mutability: "mutable",
      builtIn: false,
      source: { resolution: "clone", sourceDocumentId: "mission-control-script-editor" },
    });
    expect(targetClone?.document).toEqual(clonedLabScript?.document);
    expect(targetClone?.document).not.toBe(clonedLabScript?.document);
    expect(targetState.libraryIndex.entries.some((entry) =>
      entry.documentKind === "script" && entry.documentId === clonedLabScript?.id)).toBe(true);
    expect(targetState.catalog.entries.some((entry) =>
      entry.kind === "script" && entry.documentId === clonedLabScript?.id)).toBe(true);
    expect(targetReloaded.getSnapshot()).toMatchObject({
      profileId: "profile:complete-lab:import-target",
      storageId: "scenario-storage:profile:complete-lab:import-target",
      repositoryId: "scenario-repository:profile:complete-lab:import-target",
    });
    expect(targetReloaded.getSnapshot().mounts.length).toBeGreaterThanOrEqual(3);
    expect(targetReloaded.getSnapshot().activeScenario?.id).toBe("scenario:mission-control-script-editor");
    expect(targetReloaded.getSnapshot().retainedDocuments.every((document) =>
      document.repositoryId === "retained-repository:profile:complete-lab:import-target")).toBe(true);
    expect([...new Set(targetReloaded.getSnapshot().mounts.map((mount) => mount.workspaceKind))]).toEqual(expect.arrayContaining([
      "scenario-authoring", "spacecraft-propulsion", "maneuver-timeline", "study-definition-results",
      "labscript", "template-extension", "report-layout-report", "lab-pack-catalog",
      "lab-book-author", "published-book", "learner-preview-progress",
    ]));
    expect(targetReloaded.getSnapshot().retainedDocuments.find((document) =>
      document.kind === "labscript-editor" && document.id === clonedLabScript?.id)).toMatchObject({
        mutability: "mutable",
        builtIn: false,
        availability: "active",
        payload: { id: clonedLabScript?.id },
      });
    expect(targetReloaded.getSnapshot().mounts.find((mount) =>
      mount.workspaceKind === "labscript" && mount.documentId === clonedLabScript?.id)).toBeDefined();
    const materializedKinds = new Set(targetReloaded.getSnapshot().retainedDocuments.map((document) => document.kind));
    expect([...materializedKinds]).toEqual(expect.arrayContaining([
      "scenario-template", "mission-artifact", "labscript-editor", "labscript-run", "report-layout",
      "evidence-report", "immutable-catalog", "learner-progress", "lab-pack", "catalog-entry",
    ]));
    const targetReExport = targetReloaded.reExportImportedLaboratory();
    const sourcePack = (pack.payload as { pack: { text: string; container: { manifest: { packHash: string } } } }).pack;
    expect(targetReExport.targetProfileId).toBe("profile:complete-lab:import-target");
    expect(targetReExport.packHash).not.toBe(sourcePack.container.manifest.packHash);
    expect(targetReExport.text).not.toBe(sourcePack.text);
    expect(targetReloaded.reExportImportedLaboratory()).toEqual(targetReExport);
    const currentResolvedCloneId = targetState.resolvedEntries.find((entry) =>
      entry.kind === "labscript" && entry.resolution === "clone")?.finalDocumentId;
    expect(currentResolvedCloneId).toBeTruthy();
    const unavailableClone = updateScenarioFoundryPortableAvailability({
      current: targetState,
      kind: "labscript",
      id: currentResolvedCloneId!,
      availability: "unavailable",
      sessionGeneration: targetState.sessionGeneration,
      updatedAt: "2026-08-25T00:40:00.000Z",
    });
    expect(() => exportScenarioFoundryPortableInventory(unavailableClone)).toThrow(/missing or stale/u);
    const sourceBeforeTargetMutation = structuredClone(controller.getSnapshot().activeScenario);
    const currentImportedScenarioId = targetState.resolvedEntries.find((entry) => entry.kind === "scenario")?.finalDocumentId;
    expect(currentImportedScenarioId).toBeTruthy();
    await targetReloaded.openScenario(currentImportedScenarioId!);
    const importedTargetBeforeMutation = targetReloaded.getSnapshot().activeScenario!;
    targetReloaded.applyCommand({
      schemaVersion: 1,
      type: "update-metadata",
      title: `${importedTargetBeforeMutation.title} target mutation`,
      summary: importedTargetBeforeMutation.summary,
      tags: importedTargetBeforeMutation.tags,
      assumptions: importedTargetBeforeMutation.assumptions,
      limitations: importedTargetBeforeMutation.limitations,
    });
    await targetReloaded.save();
    expect(targetReloaded.getSnapshot().activeScenario?.id).toBe(importedTargetBeforeMutation.id);
    expect(targetReloaded.getSnapshot().activeScenario).not.toBe(controller.getSnapshot().activeScenario);
    expect(controller.getSnapshot().activeScenario).toEqual(sourceBeforeTargetMutation);
    const changedTargetExport = targetReloaded.reExportImportedLaboratory();
    expect(changedTargetExport.packHash).not.toBe(targetReExport.packHash);
    expect(changedTargetExport.text).not.toBe(targetReExport.text);
    expect((pack.payload as { pack: { text: string } }).pack.text).toBe(sourcePack.text);

    const targetExportReloaded = createScenarioFoundryController({
      profileId: "profile:complete-lab:import-target",
      persistence,
      clock: new SequenceClock(operationTimes("2026-08-25T00:45:00.000Z", 4)),
    });
    await targetExportReloaded.initialize();
    const reloadedTargetSnapshot = targetExportReloaded.getSnapshot();
    const reloadedTargetPackage = reloadedTargetSnapshot.artifacts.find((artifact) =>
      artifact.kind === "package" && artifact.id === "package-target:profile:complete-lab:import-target");
    expect(reloadedTargetSnapshot.portableInventory?.sessionGeneration).toBe(reloadedTargetSnapshot.sessionGeneration);
    expect(reloadedTargetSnapshot.portableInventory?.documents.every((document) =>
      document.targetSessionGeneration === reloadedTargetSnapshot.sessionGeneration)).toBe(true);
    expect((reloadedTargetPackage?.payload as { portableInventoryHash?: string }).portableInventoryHash)
      .toBe(reloadedTargetSnapshot.portableInventory?.inventoryHash);
    expect(targetExportReloaded.reExportImportedLaboratory()).toEqual(changedTargetExport);
    const selectedLearnerId = targetExportReloaded.getSnapshot().portableInventory!.resolvedEntries.find((entry) =>
      entry.kind === "learner-progress")?.finalDocumentId;
    const learnerBefore = targetExportReloaded.getSnapshot().portableInventory!.documents.find((document) =>
      document.kind === "learner-progress" && document.id === selectedLearnerId)!;
    await targetExportReloaded.evaluateImportedLearnerProgress();
    const learnerAfter = targetExportReloaded.getSnapshot().portableInventory!.documents.find((document) =>
      document.kind === "learner-progress" && document.id === selectedLearnerId)!;
    expect(learnerAfter.contentHash).not.toBe(learnerBefore.contentHash);
    const learnerChangedExport = targetExportReloaded.reExportImportedLaboratory();
    expect(learnerChangedExport.packHash).not.toBe(changedTargetExport.packHash);

    const secondImport = await targetExportReloaded.importLaboratoryTextIntoNewProfile(
      learnerChangedExport.text,
      "profile:complete-lab:second-target",
      "clone",
    );
    expect(secondImport).toMatchObject({ readyToCommit: true, cancelled: false });
    await expect(targetExportReloaded.importLaboratoryTextIntoNewProfile(
      learnerChangedExport.text,
      "profile:complete-lab:second-target",
      "clone",
    )).rejects.toThrow("a second clean profile is required");
    const secondTarget = createScenarioFoundryController({
      profileId: "profile:complete-lab:second-target",
      persistence,
      clock: new SequenceClock(["2026-08-25T00:55:00.000Z"]),
    });
    await secondTarget.initialize();
    const secondInventory = secondTarget.getSnapshot().portableInventory!;
    expect(secondInventory.sourceManifest?.packHash).toBe(learnerChangedExport.packHash);
    expect(secondInventory.resolvedEntries.every((entry) => entry.finalDocumentId === null ||
      secondInventory.documents.some((document) =>
        document.kind === entry.kind && document.id === entry.finalDocumentId && document.contentHash === entry.finalContentHash))).toBe(true);
    expect(secondTarget.getSnapshot().mounts.some((mount) => mount.workspaceKind === "labscript")).toBe(true);
    const firstTargetScenario = targetExportReloaded.getSnapshot().portableInventory!.documents.find((document) => document.kind === "scenario")!;
    const secondTargetScenario = secondInventory.documents.find((document) => document.kind === "scenario" && !document.builtIn)!;
    expect(secondTargetScenario.document).not.toBe(firstTargetScenario.document);
    expect(controller.getSnapshot().activeScenario).toEqual(sourceBeforeTargetMutation);

    const reloaded = createScenarioFoundryController({
      profileId: "profile:complete-lab",
      persistence,
      clock: new SequenceClock(["2026-08-25T01:00:00.000Z"]),
    });
    await reloaded.initialize();
    expect(reloaded.getSnapshot().activeScenario?.id).toBe("scenario:mission-control-script-editor");
    expect(reloaded.getSnapshot().artifacts.map((artifact) => artifact.kind)).toEqual([
      "labscript", "execution", "replay", "checkpoint", "branch", "execution", "comparison",
      "uncertainty", "optimization", "promotion", "execution", "comparison", "report", "book", "package",
    ]);
  }, 180_000);
});

function operationTimes(start: string, count: number): string[] {
  const first = Date.parse(start);
  return Array.from({ length: count }, (_, index) => new Date(first + index * 60_000).toISOString());
}
