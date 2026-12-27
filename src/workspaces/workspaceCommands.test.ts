import { describe, expect, it } from "vitest";
import { CommandRegistry, commandInvocationMatchesWorkspace, createCommandInvocation, moveCommandPaletteHighlight } from "../commands/commandRegistry";
import { validateCommandDefinition, validateCommandInvocation, type CommandDefinition } from "../commands/commandDefinition";
import { moveQuickOpenHighlight, searchQuickOpen } from "../commands/quickOpen";
import type { LibraryIndexDocument } from "../library/libraryIndex";
import {
  createWorkspaceLayout,
  parseWorkspaceLayoutText,
  serializeWorkspaceLayout,
  validateWorkspaceLayout,
  type WorkspaceLayoutDocument
} from "./workspaceDocument";
import {
  applyWorkspaceSaveResult,
  captureWorkspaceOperationGuard,
  closeWorkspaceTab,
  markWorkspaceMutated,
  markWorkspaceSaveStarted,
  openWorkspaceTab,
  planCloseWorkspaceTab,
  reorderWorkspaceTab,
  replaceWorkspaceDocument,
  restoreClosedWorkspaceTab,
  switchWorkspaceTab,
  type WorkspaceOperationResult
} from "./workspaceOperations";
import { createRecoveryCandidateForTab, planWorkspaceRecovery, validateWorkspaceRecoveryCandidate } from "./workspaceRecovery";

const t0 = "2026-08-16T12:00:00.000Z";
const t1 = "2026-08-16T12:01:00.000Z";
const t2 = "2026-08-16T12:02:00.000Z";

function unwrap(result: WorkspaceOperationResult): WorkspaceLayoutDocument {
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function oneTabLayout(): WorkspaceLayoutDocument {
  return unwrap(openWorkspaceTab(createWorkspaceLayout("layout-main", t0), {
    id: "tab-experiment",
    workspaceType: "experiment",
    title: "Europa transfer",
    document: { kind: "experiment", id: "experiment-europa", repositoryId: "experiments" },
    view: { panel: "events", zoom: 1.5 }
  }, t0));
}

function command(overrides: Partial<CommandDefinition> = {}): CommandDefinition {
  return {
    schemaVersion: 1,
    id: "workspace.save",
    label: "Save workspace",
    category: "Workspace",
    keywords: ["persist", "document"],
    workspaceTypes: ["experiment"],
    documentKinds: ["experiment"],
    requiredCapabilities: ["save"],
    mutationClass: "authoritative-document",
    confirmationPolicy: "when-dirty",
    allowInFormFields: false,
    keyboard: { key: "s", ctrl: true, alt: false, shift: false, meta: false },
    ...overrides
  };
}

describe("workspace documents and operations", () => {
  it("opens, switches, reorders, and coalesces the same authoritative document", () => {
    let layout = oneTabLayout();
    layout = unwrap(openWorkspaceTab(layout, {
      id: "tab-studio",
      workspaceType: "studio",
      title: "Mission studio",
      document: { kind: "studio", id: "studio-1", repositoryId: "studio" }
    }, t1));
    expect(layout.activeTabId).toBe("tab-studio");
    layout = unwrap(reorderWorkspaceTab(layout, "tab-studio", 0, t2));
    expect(layout.tabs.map((tab) => tab.id)).toEqual(["tab-studio", "tab-experiment"]);
    layout = unwrap(switchWorkspaceTab(layout, "tab-experiment", t2));
    const coalesced = unwrap(openWorkspaceTab(layout, {
      id: "would-be-duplicate",
      workspaceType: "experiment",
      title: "Duplicate title",
      document: { kind: "experiment", id: "experiment-europa", repositoryId: "experiments" }
    }, t2));
    expect(coalesced.tabs).toHaveLength(2);
    expect(coalesced.activeTabId).toBe("tab-experiment");
  });

  it("requires confirmation before closing dirty work and restores bounded shell state with a new generation", () => {
    const dirty = unwrap(markWorkspaceMutated(oneTabLayout(), "tab-experiment", t1));
    expect(planCloseWorkspaceTab(dirty, "tab-experiment")).toEqual({
      tabId: "tab-experiment",
      requiresConfirmation: true,
      reasons: ["dirty"]
    });
    expect(closeWorkspaceTab(dirty, "tab-experiment", false, t2).ok).toBe(false);
    const closed = unwrap(closeWorkspaceTab(dirty, "tab-experiment", true, t2));
    expect(closed.tabs).toHaveLength(0);
    const restored = unwrap(restoreClosedWorkspaceTab(closed, "tab-experiment", t2));
    expect(restored.tabs[0]).toMatchObject({ dirtyState: "dirty", saveState: "pending", sessionGeneration: 1 });
  });

  it("keeps later edits pending when an older save completes and rejects replacement-session results", () => {
    const dirty = unwrap(markWorkspaceMutated(oneTabLayout(), "tab-experiment", t1));
    const guard = captureWorkspaceOperationGuard(dirty, "tab-experiment");
    const saving = unwrap(markWorkspaceSaveStarted(dirty, guard, t1));
    const editedAgain = unwrap(markWorkspaceMutated(saving, "tab-experiment", t2));
    const oldCompletion = unwrap(applyWorkspaceSaveResult(editedAgain, guard, { ok: true }, t2));
    expect(oldCompletion.tabs[0]).toMatchObject({ dirtyState: "dirty", saveState: "pending", mutationRevision: 2 });
    const replaced = unwrap(replaceWorkspaceDocument(oldCompletion, "tab-experiment", {
      kind: "experiment", id: "experiment-ganymede", repositoryId: "experiments"
    }, "Ganymede transfer", t2));
    expect(applyWorkspaceSaveResult(replaced, guard, { ok: true }, t2)).toMatchObject({ ok: false });
  });

  it("strictly round-trips bounded layouts and rejects unknown state", () => {
    const layout = oneTabLayout();
    expect(parseWorkspaceLayoutText(serializeWorkspaceLayout(layout))).toEqual({ ok: true, value: layout });
    expect(validateWorkspaceLayout({ ...layout, injected: true })).toMatchObject({ ok: false });
    expect(parseWorkspaceLayoutText("{not-json")).toMatchObject({ ok: false });
  });

  it("keeps recovery explicit and revision-guards it against intervening edits", () => {
    const layout = oneTabLayout();
    const candidate = createRecoveryCandidateForTab(layout, layout.tabs[0], {
      id: "recovery-1", discoveredAt: t1, sourceHash: "sha256:abc", summary: "Recovered durable experiment"
    });
    expect(validateWorkspaceRecoveryCandidate(candidate)).toMatchObject({ ok: true });
    expect(planWorkspaceRecovery(layout, candidate, "recover")).toMatchObject({
      ok: true,
      value: { action: "recover", nextSessionGeneration: 1 }
    });
    const edited = unwrap(markWorkspaceMutated(layout, "tab-experiment", t2));
    expect(planWorkspaceRecovery(edited, candidate, "recover")).toMatchObject({ ok: false });
    expect(edited.tabs[0].document?.id).toBe("experiment-europa");
    expect(validateWorkspaceRecoveryCandidate({ ...candidate, document: { ...candidate.document, kind: "unknown" } })).toMatchObject({ ok: false });
  });
});

describe("command palette and quick-open contracts", () => {
  it("strictly validates definitions and forces confirmation for destructive commands", () => {
    expect(validateCommandDefinition(command())).toMatchObject({ ok: true });
    expect(validateCommandDefinition({ ...command(), unexpected: true })).toMatchObject({ ok: false });
    expect(validateCommandDefinition(command({ mutationClass: "destructive", confirmationPolicy: "none" }))).toMatchObject({ ok: false });
  });

  it("discloses disabled reasons, suppresses form shortcuts, and requires dirty confirmation", () => {
    const registry = new CommandRegistry([{ definition: command() }]);
    const layout = unwrap(markWorkspaceMutated(oneTabLayout(), "tab-experiment", t1));
    const activeTab = layout.tabs[0];
    const baseContext = { layoutId: layout.id, activeTab, formFieldFocused: false, trigger: "palette" as const, capabilities: ["save"] };
    expect(registry.availability("workspace.save", { ...baseContext, capabilities: [] })).toEqual({
      enabled: false, reason: "Command requires capability 'save'."
    });
    expect(registry.availability("workspace.save", { ...baseContext, formFieldFocused: true, trigger: "keyboard" })).toMatchObject({ enabled: false });
    expect(createCommandInvocation(registry, "workspace.save", baseContext, { id: "invoke-1", confirmed: false, requestedAt: t2 })).toMatchObject({ ok: false });
    expect(createCommandInvocation(registry, "workspace.save", baseContext, { id: "invoke-1", confirmed: true, requestedAt: t2 })).toMatchObject({ ok: true });
  });

  it("binds invocations to exact document generations and revisions", () => {
    const registry = new CommandRegistry([{ definition: command() }]);
    const layout = oneTabLayout();
    const created = createCommandInvocation(registry, "workspace.save", {
      layoutId: layout.id,
      activeTab: layout.tabs[0],
      formFieldFocused: false,
      trigger: "palette",
      capabilities: ["save"]
    }, { id: "invoke-2", confirmed: false, requestedAt: t1 });
    if (!created.ok) throw new Error(created.error);
    expect(validateCommandInvocation(created.value)).toMatchObject({ ok: true });
    expect(commandInvocationMatchesWorkspace(created.value, layout)).toBe(true);
    expect(commandInvocationMatchesWorkspace(created.value, unwrap(markWorkspaceMutated(layout, "tab-experiment", t2)))).toBe(false);
  });

  it("executes through the registered handler seam only for the captured context", async () => {
    const handled: string[] = [];
    const registry = new CommandRegistry([{
      definition: command({ confirmationPolicy: "none" }),
      handler: async (invocation) => {
        handled.push(invocation.id);
        return { ok: true, value: "saved" };
      }
    }]);
    const layout = oneTabLayout();
    const context = {
      layoutId: layout.id,
      activeTab: layout.tabs[0],
      formFieldFocused: false,
      trigger: "palette" as const,
      capabilities: ["save"]
    };
    const created = createCommandInvocation(registry, "workspace.save", context, {
      id: "invoke-handler", confirmed: false, requestedAt: t1
    });
    if (!created.ok) throw new Error(created.error);
    await expect(registry.execute(created.value, context, layout)).resolves.toEqual({ ok: true, value: "saved" });
    expect(handled).toEqual(["invoke-handler"]);
    await expect(registry.execute(created.value, { ...context, layoutId: "other-layout" }, layout)).resolves.toMatchObject({ ok: false });
    expect(handled).toEqual(["invoke-handler"]);
  });

  it("supports document-free workspace targets and circular keyboard navigation", () => {
    const registry = new CommandRegistry([{ definition: command({
      id: "workspace.focus",
      workspaceTypes: ["laboratory"],
      documentKinds: [],
      requiredCapabilities: [],
      mutationClass: "shell-state",
      confirmationPolicy: "none"
    }) }]);
    const layout = unwrap(openWorkspaceTab(createWorkspaceLayout("layout-global", t0), {
      id: "tab-laboratory", workspaceType: "laboratory", title: "Laboratory", document: null
    }, t0));
    const created = createCommandInvocation(registry, "workspace.focus", {
      layoutId: layout.id, activeTab: layout.tabs[0], formFieldFocused: false, trigger: "palette", capabilities: []
    }, { id: "invoke-focus", confirmed: false, requestedAt: t1 });
    if (!created.ok) throw new Error(created.error);
    expect(commandInvocationMatchesWorkspace(created.value, layout)).toBe(true);
    expect(moveCommandPaletteHighlight({ open: true, query: "", highlightedIndex: 0 }, -1, 3).highlightedIndex).toBe(2);
    expect(moveQuickOpenHighlight({ open: true, query: "", highlightedIndex: 2 }, 1, 3).highlightedIndex).toBe(0);
  });

  it("returns deterministic open-workspace and indexed-document quick-open results", () => {
    const layout = oneTabLayout();
    const index: LibraryIndexDocument = {
      schemaVersion: 1,
      id: "library-index",
      generation: 1,
      sourceOrganizationRevision: 0,
      builtAt: t1,
      collections: [],
      entries: [{
        documentKey: "experiments:experiment-europa-archive",
        repositoryId: "experiments",
        documentKind: "experiment",
        documentId: "experiment-europa-archive",
        title: "Europa archive",
        summary: "Archived transfer",
        createdAt: t0,
        updatedAt: t1,
        revision: 1,
        contentHash: "hash-europa",
        byteLength: 100,
        mutability: "mutable",
        availability: "active",
        facets: { bodies: ["Europa"], spacecraft: [], objectives: [], scripts: [], times: [] },
        tags: ["transfer"],
        collectionIds: [],
        pinned: false,
        archived: false,
        recentRank: null
      }]
    };
    const results = searchQuickOpen(layout, index, "Europa");
    expect(results.map((result) => result.kind)).toEqual(["open-workspace", "library-document"]);
    expect(results.map((result) => result.id)).toEqual(["workspace:tab-experiment", "library:experiments:experiment-europa-archive"]);
  });
});
