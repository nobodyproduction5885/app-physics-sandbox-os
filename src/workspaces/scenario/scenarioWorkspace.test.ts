import { describe, expect, it } from "vitest";
import { applyScenarioAuthoringCommand } from "../../scenarios/authoring";
import { createCustomOrbitalTransferScenario } from "../../scenarios/fixtures";
import { createScenarioRepository } from "../../scenarios/persistence";
import {
  cancelScenarioWorkspaceEdit,
  createScenarioWorkspaceMount,
  markScenarioWorkspaceDirty,
  mountScenarioWorkspace,
  publishScenarioWorkspace,
  validateScenarioWorkspaceMount,
  type ScenarioWorkspaceDocumentKind,
  type ScenarioWorkspaceKind,
} from "./scenarioWorkspace";

const CONTEXT = {
  repositoryId: "scenario-repository:workspace-test",
  profileId: "profile:test",
  storageId: "storage:test",
  workspaceId: "workspace:test",
  sessionGeneration: 4,
  mountedAt: "2026-08-24T20:00:00.000Z",
} as const;

describe("Scenario specialized workspace authority", () => {
  it("mounts scenario, spacecraft, and maneuver workspaces against exact document authority", () => {
    const scenario = createCustomOrbitalTransferScenario();
    for (const workspaceKind of ["scenario-authoring", "spacecraft-propulsion", "maneuver-timeline"] as const) {
      const mount = mountScenarioWorkspace(scenario, { ...CONTEXT, id: `mount:${workspaceKind}`, workspaceKind });
      expect(validateScenarioWorkspaceMount(mount)).toEqual(mount);
      expect(mount).toMatchObject({
        documentId: scenario.id,
        documentRevision: scenario.revision,
        documentContentHash: scenario.contentHash,
        authorityGeneration: scenario.generation,
        mode: "active-mutable",
      });
    }
  });

  it("publishes only through exact repository/profile/storage/workspace/session guards", async () => {
    const repository = createScenarioRepository({ repositoryId: CONTEXT.repositoryId });
    const source = createCustomOrbitalTransferScenario();
    await repository.save(source, null, null);
    const mount = markScenarioWorkspaceDirty(mountScenarioWorkspace(source, {
      ...CONTEXT,
      id: "mount:authoring",
      workspaceKind: "scenario-authoring",
    }));
    const edited = applyScenarioAuthoringCommand(source, {
      schemaVersion: 1,
      type: "update-metadata",
      title: "Workspace-published scenario",
      summary: source.summary,
      tags: source.tags,
      assumptions: source.assumptions,
      limitations: source.limitations,
    }, source.revision, source.generation, "2026-08-24T20:01:00.000Z");
    await expect(publishScenarioWorkspace(mount, edited, repository, {
      profileId: "profile:stale",
      storageId: CONTEXT.storageId,
      workspaceId: CONTEXT.workspaceId,
      sessionGeneration: CONTEXT.sessionGeneration,
    })).rejects.toThrow(/stale/i);
    expect((await repository.get(source.id))?.contentHash).toBe(source.contentHash);
    const published = await publishScenarioWorkspace(mount, edited, repository, CONTEXT);
    expect(published.mount).toMatchObject({ dirtyState: "clean", saveState: "saved", documentContentHash: edited.contentHash });
    expect((await repository.get(source.id))?.contentHash).toBe(edited.contentHash);
  });

  it("preserves Escape cancellation and refuses forged mounts before mutation", () => {
    const source = createCustomOrbitalTransferScenario();
    const dirty = markScenarioWorkspaceDirty(mountScenarioWorkspace(source, {
      ...CONTEXT,
      id: "mount:cancel",
      workspaceKind: "scenario-authoring",
    }));
    expect(cancelScenarioWorkspaceEdit(dirty)).toMatchObject({
      dirtyState: "clean",
      saveState: "idle",
      statusAnnouncement: expect.stringMatching(/cancelled/i),
    });
    expect(() => validateScenarioWorkspaceMount({ ...dirty, sessionGeneration: 5 })).toThrow(/forged|stale/i);
  });

  it("mounts every specialized 4.0 document family without substituting singleton authority", () => {
    const families: readonly [ScenarioWorkspaceKind, ScenarioWorkspaceDocumentKind, string][] = [
      ["study-definition-results", "study", "study:workspace"],
      ["labscript", "script", "script:workspace"],
      ["template-extension", "scenario-template", "template:workspace"],
      ["template-extension", "extension", "extension:workspace"],
      ["report-layout-report", "report-layout", "report-layout:workspace"],
      ["report-layout-report", "report", "report:workspace"],
      ["lab-pack-catalog", "lab-pack", "pack:workspace"],
      ["lab-pack-catalog", "catalog-entry", "catalog-entry:workspace"],
      ["lab-book-author", "lab-book", "book-draft:workspace"],
      ["published-book", "published-book", "published-book:workspace"],
      ["learner-preview-progress", "learner-progress", "progress:workspace"],
    ];
    const mounts = families.map(([workspaceKind, documentKind, documentId], index) => createScenarioWorkspaceMount({
      ...CONTEXT,
      id: `mount:family-${index}`,
      workspaceKind,
      documentKind,
      documentId,
      documentRevision: index,
      documentContentHash: `fnv1a32:${index.toString(16).padStart(8, "0")}`,
      authorityGeneration: index + 1,
      mode: documentKind === "lab-book" || documentKind === "study" || documentKind === "script" ? "mutable-author-draft" : "published-immutable",
    }));
    expect(mounts).toHaveLength(families.length);
    expect(new Set(mounts.map((mount) => mount.documentId))).toHaveLength(families.length);
    expect(new Set(mounts.map((mount) => mount.mountHash))).toHaveLength(families.length);
    expect(mounts.every((mount) => mount.profileId === CONTEXT.profileId && mount.storageId === CONTEXT.storageId)).toBe(true);
  });
});
