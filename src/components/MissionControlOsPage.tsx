import React, { useEffect, useMemo, useRef, useState } from "react";
import { MissionControlPage } from "./MissionControlPage";
import { downloadPortableText } from "./experimentBridge";
import {
  missionControlActiveRepositoryDocument,
  missionControlLibraryDocumentAvailability,
  missionControlSectionLabels,
  useMissionControlOsStore,
  type MissionControlOsSection
} from "../state/missionControlOsStore";
import {
  OFFLINE_CAPABILITY_SCHEMA_VERSION,
  PwaInstallabilityController,
  derivePwaOperatorState,
  getPwaBrowserRuntimeState,
  MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME,
  MISSION_CONTROL_ACTIVATION_STATE_KEY,
  missionControlObservableCachedAssetPaths,
  parseMissionControlActivationStateText,
  parseMissionControlPrecacheManifestText,
  precacheManifestPath,
  probeMissionControlIndexedDbStorage,
  probeMissionControlProfileStorage,
  requestPwaUpdateActivation,
  resolveMissionControlActiveControllerCacheName,
  subscribePwaBrowserRuntime,
  type PwaInstallabilityState,
} from "../pwa";
import type { LibrarySearchResult } from "../library";
import {
  authoredLabBookLabPackAdapter,
  evidenceReportLabPackAdapter,
  immutableCatalogLabPackAdapter,
  isSafeLabPackCloneId,
  labScriptLabPackAdapter,
  type LabPackConflictResolution,
} from "../labpacks";
import { canonicalJson } from "../labpacks/canonicalize";
import "./missionControl/MissionControlOsPage.css";

const ScenarioFoundryPage = React.lazy(async () => ({
  default: (await import("./ScenarioFoundryPage")).ScenarioFoundryPage,
}));
const ProductDiagnosticsSection = React.lazy(async () => ({
  default: (await import("./ProductDiagnosticsSection")).ProductDiagnosticsSection,
}));

const SECTION_ORDER: readonly MissionControlOsSection[] = [
  "mission",
  "foundry",
  "library",
  "script",
  "extensions",
  "packs",
  "books",
  "reports",
  "offline",
  "diagnostics"
];

export const MissionControlOsPage: React.FC = () => {
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const activeProfileId = useMissionControlOsStore((state) => state.activeProfileId);
  const selectedSection = useMissionControlOsStore((state) => state.selectedSection);
  const selectSection = useMissionControlOsStore((state) => state.selectSection);
  const workspaceLayout = useMissionControlOsStore((state) => state.workspaceLayout);
  const activateWorkspaceTab = useMissionControlOsStore((state) => state.activateWorkspaceTab);
  const closeWorkspaceTab = useMissionControlOsStore((state) => state.closeWorkspaceTab);
  const restoreClosedWorkspaceTab = useMissionControlOsStore((state) => state.restoreClosedWorkspaceTab);
  const openCommandPalette = useMissionControlOsStore((state) => state.openCommandPalette);
  const openQuickOpen = useMissionControlOsStore((state) => state.openQuickOpen);
  const closeCommandPalette = useMissionControlOsStore((state) => state.closeCommandPalette);
  const closeQuickOpen = useMissionControlOsStore((state) => state.closeQuickOpen);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        closeCommandPalette();
        closeQuickOpen();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey || isMissionControlFormTarget(event.target)) return;
      const key = event.key.toLocaleLowerCase("en-US");
      if (key === "k") {
        event.preventDefault();
        openCommandPalette();
      } else if (key === "p") {
        event.preventDefault();
        openQuickOpen();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeCommandPalette, closeQuickOpen, openCommandPalette, openQuickOpen]);

  return (
    <section className="mission-os" aria-labelledby="mission-os-heading">
      <header className="mission-os__masthead">
        <div>
          <span className="mission-os__eyebrow">Physics Sandbox OS 4.1</span>
          <h1 id="mission-os-heading">Mission Control operating workspace</h1>
          <p>
            An offline-first, keyboard-addressable shell for qualified planning, deterministic execution,
            bounded automation, portable evidence, and learner workflows.
          </p>
        </div>
        <div className="mission-os__actions" aria-label="Mission Control shell actions">
          <button type="button" onClick={openQuickOpen}>Quick open <kbd>Ctrl P</kbd></button>
          <button type="button" onClick={openCommandPalette}>Commands <kbd>Ctrl K</kbd></button>
        </div>
      </header>

      <nav className="mission-os__tabs" aria-label="Mission Control workspaces" role="tablist">
        {SECTION_ORDER.map((section) => (
          <button
            key={section}
            id={`mission-os-tab-${section}`}
            type="button"
            role="tab"
            aria-selected={selectedSection === section}
            aria-controls="mission-os-active-panel"
            tabIndex={selectedSection === section ? 0 : -1}
            onClick={() => selectSection(section)}
            onKeyDown={(event) => handleSectionTabKey(event, section, selectSection)}
          >
            {missionControlSectionLabels[section]}
          </button>
        ))}
      </nav>

      <div className="mission-os__workspace-tabs" aria-label="Open isolated workspaces">
        <strong>Open:</strong>
        {workspaceLayout.tabs.map((tab) => (
          <span className="mission-os__workspace-tab" key={tab.id}>
            <button
              type="button"
              aria-current={workspaceLayout.activeTabId === tab.id ? "page" : undefined}
              onClick={() => activateWorkspaceTab(tab.id)}
            >
              {tab.title}{tab.dirtyState === "dirty" ? " • unsaved" : ""}
            </button>
            <button
              type="button"
              aria-label={`Close ${tab.title}`}
              onClick={() => {
                if (tab.dirtyState === "dirty" || tab.saveState === "saving" || tab.recoveryState === "candidate") {
                  setPendingCloseTabId(tab.id);
                } else {
                  closeWorkspaceTab(tab.id);
                }
              }}
            >
              ×
            </button>
          </span>
        ))}
        {workspaceLayout.closedTabs[0] ? (
          <button type="button" onClick={() => restoreClosedWorkspaceTab(workspaceLayout.closedTabs[0].tab.id)}>
            Restore {workspaceLayout.closedTabs[0].tab.title}
          </button>
        ) : null}
      </div>

      {pendingCloseTabId ? (
        <div className="mission-os__inline-confirmation" role="alertdialog" aria-labelledby="mission-os-close-heading">
          <strong id="mission-os-close-heading">Close workspace with pending state?</strong>
          <p>The tab will move to bounded recovery history; no save or recovery callback is allowed to replace another session.</p>
          <button type="button" onClick={() => {
            closeWorkspaceTab(pendingCloseTabId, true);
            setPendingCloseTabId(null);
          }}>Close and retain recovery</button>
          <button type="button" onClick={() => setPendingCloseTabId(null)}>Keep workspace open</button>
        </div>
      ) : null}

      <div
        id="mission-os-active-panel"
        className="mission-os__panel"
        role="tabpanel"
        aria-labelledby={`mission-os-tab-${selectedSection}`}
      >
        {selectedSection === "mission" ? <MissionControlPage key={activeProfileId} /> : null}
        {selectedSection === "foundry" ? (
          <React.Suspense fallback={<p className="mission-os__status" role="status">Loading Scenario Foundry…</p>}>
            <ScenarioFoundryPage key={activeProfileId} profileId={activeProfileId} />
          </React.Suspense>
        ) : null}
        {selectedSection === "library" ? <LibrarySection /> : null}
        {selectedSection === "script" ? <LabScriptSection /> : null}
        {selectedSection === "extensions" ? <ExtensionsSection /> : null}
        {selectedSection === "packs" ? <LabPacksSection /> : null}
        {selectedSection === "books" ? <LabBooksSection /> : null}
        {selectedSection === "reports" ? <ReportsSection /> : null}
        {selectedSection === "offline" ? <OfflineSection /> : null}
        {selectedSection === "diagnostics" ? (
          <React.Suspense fallback={<p className="mission-os__status" role="status">Loading recovery and diagnostics…</p>}>
            <ProductDiagnosticsSection />
          </React.Suspense>
        ) : null}
      </div>

      <CommandPaletteDialog />
      <QuickOpenDialog />
    </section>
  );
};

const LibrarySection: React.FC = () => {
  const query = useMissionControlOsStore((state) => state.libraryQuery);
  const results = useMissionControlOsStore((state) => state.libraryResults);
  const setQuery = useMissionControlOsStore((state) => state.setLibraryQuery);
  const openDocument = useMissionControlOsStore((state) => state.openLibraryDocument);
  const togglePin = useMissionControlOsStore((state) => state.toggleLibraryPin);
  const persistShell = useMissionControlOsStore((state) => state.persistShell);
  const restoreShell = useMissionControlOsStore((state) => state.restoreShell);
  const persistenceStatus = useMissionControlOsStore((state) => state.persistenceStatus);
  const libraryStatus = useMissionControlOsStore((state) => state.libraryStatus);
  const generation = useMissionControlOsStore((state) => state.libraryIndex.generation);
  const includeArchived = useMissionControlOsStore((state) => state.libraryIncludeArchived);
  const setIncludeArchived = useMissionControlOsStore((state) => state.setLibraryIncludeArchived);
  const backupText = useMissionControlOsStore((state) => state.libraryBackupText);
  const restoreText = useMissionControlOsStore((state) => state.libraryRestoreText);
  const stagedRestore = useMissionControlOsStore((state) => state.stagedLibraryRestore);
  const exportBackup = useMissionControlOsStore((state) => state.exportWholeLibraryBackup);
  const setRestoreText = useMissionControlOsStore((state) => state.setLibraryRestoreText);
  const stageRestore = useMissionControlOsStore((state) => state.stageWholeLibraryRestore);
  const commitRestore = useMissionControlOsStore((state) => state.commitWholeLibraryRestore);
  const activeRepositoryDocument = useMissionControlOsStore(missionControlActiveRepositoryDocument);
  const activeTab = useMissionControlOsStore((state) =>
    state.workspaceLayout.tabs.find((tab) => tab.id === state.workspaceLayout.activeTabId) ?? null);
  const inspectedDocument = activeTab?.workspaceType === "library" && activeTab.document?.kind === "repository"
    ? activeRepositoryDocument
    : null;
  const inspectedJson = inspectedDocument ? JSON.stringify(inspectedDocument.document, null, 2) : null;
  const inspectedCanonicalJson = inspectedDocument ? canonicalJson(inspectedDocument.document) : null;
  const inspectedSchemaVersion = inspectedDocument && typeof inspectedDocument.document === "object" &&
    inspectedDocument.document !== null && !Array.isArray(inspectedDocument.document) &&
    typeof inspectedDocument.document.schemaVersion === "number"
    ? inspectedDocument.document.schemaVersion
    : "not declared";

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-library-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Discover</span>
        <h2 id="mission-os-library-heading">Derived document library</h2>
        <p>
          Search results are rebuilt from authoritative document descriptors plus separate organization metadata.
          Index generation {generation} is disposable and carries no authoritative content.
        </p>
        <p className="mission-os__status">
          A document type appears only when an authoritative repository record exists. Imported experiment, Studio,
          comparison, study, story, extension, and mission artifacts are indexed after validation. Kinds without a
          specialized editor open in a bounded read-only repository inspector rather than a fabricated workspace.
        </p>
        <label className="mission-os__field">
          <span>Search titles, types, bodies, spacecraft, objectives, scripts, or time facets</span>
          <input
            aria-label="Search Mission Control library"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <p role="status" aria-live="polite">{results.length} bounded library result{results.length === 1 ? "" : "s"}.</p>
        <label className="mission-os__check">
          <input type="checkbox" checked={includeArchived} onChange={(event) => setIncludeArchived(event.target.checked)} />
          <span>Include archived organization entries</span>
        </label>
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Restore</span>
        <h2>Local shell state</h2>
        <p>
          Explicit save retains validated layout, organization, learner progress, LabScript authority and run history,
          and committed Lab Pack inventory. Scientific mission documents remain in their authoritative repositories;
          the derived library index is rebuilt on restore.
        </p>
        <div className="mission-os__button-row">
          <button type="button" onClick={() => persistShell()}>Save shell state</button>
          <button type="button" onClick={() => restoreShell()}>Restore shell state</button>
        </div>
        <p className="mission-os__status" role="status" aria-live="polite">{persistenceStatus}</p>
        <p className="mission-os__status" role="status" aria-live="polite">{libraryStatus}</p>
      </article>

      {inspectedDocument && inspectedJson ? (
        <article className="mission-os__card" style={{ gridColumn: "1 / -1" }}>
          <span className="mission-os__eyebrow">Read-only repository inspector</span>
          <h2>{activeTab?.title}</h2>
          <p>
            This validated record has no specialized mounted editor. Inspection and export do not execute, mutate,
            or reinterpret its authoritative content.
          </p>
          <dl className="mission-os__metrics" aria-label="Repository document metadata">
            <dt>Kind</dt><dd>{inspectedDocument.kind}</dd>
            <dt>Document id</dt><dd>{inspectedDocument.id}</dd>
            <dt>Schema version</dt><dd>{inspectedSchemaVersion}</dd>
            <dt>Content hash</dt><dd>{inspectedDocument.contentHash}</dd>
            <dt>Repository</dt><dd>{activeTab?.document?.repositoryId}</dd>
            <dt>Mutability</dt><dd>{inspectedDocument.mutability}</dd>
            <dt>Built in</dt><dd>{inspectedDocument.builtIn ? "yes" : "no"}</dd>
          </dl>
          <div className="mission-os__button-row">
            <button
              type="button"
              onClick={() => downloadPortableText(
                "repository-document.json",
                inspectedCanonicalJson ?? inspectedJson,
                "application/json",
              )}
            >
              Download exact JSON
            </button>
          </div>
          <pre className="mission-os__code" aria-label="Repository document JSON">
            {inspectedJson.slice(0, 16_384)}{inspectedJson.length > 16_384 ? "\n… preview truncated; download retains the complete record." : ""}
          </pre>
        </article>
      ) : null}

      <article className="mission-os__card" style={{ gridColumn: "1 / -1" }}>
        <span className="mission-os__eyebrow">Portable recovery</span>
        <h2>Whole-library backup and staged restore</h2>
        <p>
          The backup is bound to one profile and contains the complete validated active and recoverable repository
          inventory plus organization metadata. Restore validates first, then commits as one durable profile write.
        </p>
        <div className="mission-os__button-row">
          <button type="button" onClick={() => exportBackup()}>Prepare whole-library backup</button>
          <button
            type="button"
            disabled={!backupText}
            onClick={() => backupText && downloadPortableText("mission-control-library.pslib", backupText, "application/json")}
          >
            Download .pslib
          </button>
        </div>
        <label className="mission-os__field">
          <span>Whole-library backup JSON</span>
          <textarea aria-label="Whole-library backup JSON" value={restoreText} onChange={(event) => setRestoreText(event.target.value)} />
        </label>
        <div className="mission-os__button-row">
          <button type="button" disabled={!restoreText} onClick={() => stageRestore()}>Validate and stage restore</button>
          <button type="button" disabled={!stagedRestore} onClick={() => commitRestore()}>Commit staged restore durably</button>
        </div>
        <p className="mission-os__status">{stagedRestore
          ? `Staged ${stagedRestore.backup.activeDocuments.length} active and ${stagedRestore.backup.recoverableDocuments.length} recoverable documents; source remains unchanged.`
          : "No whole-library restore is staged."}</p>
      </article>

      <article className="mission-os__card" style={{ gridColumn: "1 / -1" }}>
        <h2>Documents</h2>
        <ul className="mission-os__results">
          {results.map((result) => (
            <LibraryDocumentRow
              key={result.entry.documentKey}
              result={result}
              openDocument={openDocument}
              togglePin={togglePin}
            />
          ))}
        </ul>
      </article>
    </section>
  );
};

const LibraryDocumentRow: React.FC<{
  readonly result: LibrarySearchResult;
  readonly openDocument: (documentKey: string) => boolean;
  readonly togglePin: (documentKey: string) => void;
}> = ({ result: { entry, matchedFields }, openDocument, togglePin }) => {
  const setTags = useMissionControlOsStore((state) => state.setLibraryTags);
  const addToCollection = useMissionControlOsStore((state) => state.addLibraryDocumentToCoreCollection);
  const setArchived = useMissionControlOsStore((state) => state.setLibraryArchived);
  const duplicate = useMissionControlOsStore((state) => state.duplicateLibraryDocument);
  const deleteDocument = useMissionControlOsStore((state) => state.deleteLibraryDocument);
  const restoreDocument = useMissionControlOsStore((state) => state.restoreLibraryDocument);
  const builtIn = useMissionControlOsStore((state) => state.packInventoryDocuments.some((document) =>
    `${document.kind}:${document.id}` === entry.documentKey && document.builtIn));
  const [tagText, setTagText] = useState(entry.tags.join(", "));
  const [duplicateId, setDuplicateId] = useState(`${entry.documentId}-copy`);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const availability = missionControlLibraryDocumentAvailability(entry.documentKind);
  const genericInspector = !["mission", "script", "lab-pack", "lab-book", "report"].includes(entry.documentKind);
  const recoverable = entry.availability === "recoverable";
  const mutableRepositoryDocument = entry.mutability === "mutable" && entry.repositoryId.startsWith("repository:") && !builtIn;

  return (
    <li className="mission-os__result">
      <div>
        <strong>{entry.title}</strong>
        <small>{entry.documentKind} · {entry.repositoryId} · {entry.availability} · {entry.summary}</small>
        <small>{matchedFields.length > 0 ? `Matched ${matchedFields.join(", ")}` : "Browse result"}</small>
        <small>
          {entry.tags.length > 0 ? `Tags: ${entry.tags.join(", ")}. ` : "No tags. "}
          {entry.collectionIds.length > 0 ? `Collections: ${entry.collectionIds.join(", ")}.` : "No collections."}
          {entry.recentRank === null ? "" : ` Recent rank ${entry.recentRank + 1}.`}
        </small>
        {!availability.available ? <small>{availability.reason}</small> : null}
      </div>
      <div>
        <div className="mission-os__button-row">
          <button type="button" disabled={!availability.available || recoverable} onClick={() => openDocument(entry.documentKey)}>
            {recoverable
              ? "Restore before opening"
              : availability.available
                ? genericInspector ? "Inspect repository document" : "Open isolated workspace"
                : "Workspace unavailable"}
          </button>
          <button type="button" aria-pressed={entry.pinned} onClick={() => togglePin(entry.documentKey)}>
            {entry.pinned ? "Unpin" : "Pin"}
          </button>
          <button type="button" onClick={() => setArchived(entry.documentKey, !entry.archived)}>
            {entry.archived ? "Unarchive" : "Archive"}
          </button>
          <button type="button" onClick={() => addToCollection(entry.documentKey)}>Add to Mission core</button>
        </div>
        <label className="mission-os__field">
          <span>Comma-separated tags for {entry.title}</span>
          <input value={tagText} onChange={(event) => setTagText(event.target.value)} />
        </label>
        <button type="button" onClick={() => setTags(entry.documentKey, tagText.split(","))}>Save tags</button>
        {mutableRepositoryDocument && !recoverable ? (
          <div className="mission-os__inline-form">
            <label className="mission-os__field">
              <span>Deep-independent duplicate id</span>
              <input value={duplicateId} onChange={(event) => setDuplicateId(event.target.value)} />
            </label>
            <button type="button" onClick={() => duplicate(entry.documentKey, duplicateId)}>Duplicate</button>
          </div>
        ) : null}
        {recoverable ? (
          <button type="button" onClick={() => restoreDocument(entry.documentKey)}>Restore document</button>
        ) : mutableRepositoryDocument ? (
          <div className="mission-os__button-row">
            <button type="button" aria-pressed={deleteArmed} onClick={() => setDeleteArmed((armed) => !armed)}>
              {deleteArmed ? "Cancel delete" : "Prepare delete"}
            </button>
            <button type="button" disabled={!deleteArmed} onClick={() => {
              if (deleteDocument(entry.documentKey)) setDeleteArmed(false);
            }}>Confirm recoverable delete</button>
          </div>
        ) : <small>Immutable or built-in content cannot be duplicated or deleted.</small>}
      </div>
    </li>
  );
};

const LabScriptSection: React.FC = () => {
  const editor = useMissionControlOsStore((state) => state.scriptEditor);
  const diagnostics = useMissionControlOsStore((state) => state.scriptDiagnostics);
  const dryRun = useMissionControlOsStore((state) => state.scriptDryRun);
  const authority = useMissionControlOsStore((state) => state.scriptAuthority);
  const authorityRevision = useMissionControlOsStore((state) => state.scriptAuthorityRevision);
  const evidence = useMissionControlOsStore((state) => state.lastScriptEvidence);
  const numericalExecution = useMissionControlOsStore((state) => state.scriptNumericalExecution);
  const numericalStatus = useMissionControlOsStore((state) => state.scriptNumericalExecutionStatus);
  const numericalBusy = useMissionControlOsStore((state) => state.scriptNumericalExecutionBusy);
  const numericalActiveRequests = useMissionControlOsStore((state) => state.scriptNumericalExecutionActiveRequests);
  const updateSource = useMissionControlOsStore((state) => state.updateScriptSource);
  const analyzeScript = useMissionControlOsStore((state) => state.analyzeScript);
  const executeScript = useMissionControlOsStore((state) => state.executeScript);
  const executeScriptMission = useMissionControlOsStore((state) => state.executeScriptMission);
  const cancelScriptMissionExecution = useMissionControlOsStore((state) => state.cancelScriptMissionExecution);
  const reopenScriptMissionExecution = useMissionControlOsStore((state) => state.reopenScriptMissionExecution);
  const activeRepositoryDocument = useMissionControlOsStore(missionControlActiveRepositoryDocument);
  const validatedRepositoryEditor = activeRepositoryDocument?.kind === "labscript"
    ? labScriptLabPackAdapter.validate(activeRepositoryDocument.document)
    : null;
  const repositoryEditor = validatedRepositoryEditor?.ok ? validatedRepositoryEditor.value : null;
  const mountedEditor = repositoryEditor ?? editor;
  const primaryAuthorityMounted = mountedEditor.id === editor.id;
  const mountedDiagnostics = primaryAuthorityMounted ? diagnostics : mountedEditor.diagnostics;

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-script-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Automate</span>
        <h2 id="mission-os-script-heading">Bounded LabScript editor</h2>
        <p>
          Source is parsed and statically analyzed before trusted declarative compilation. Supported statements update
          one qualified Earth-transfer preparation authority with compare-and-swap semantics; failed assertions,
          invalid artifact bindings, and stale revisions expose no partial state.
        </p>
        <p className="mission-os__status">
          {primaryAuthorityMounted
            ? <>Mounted authority retains qualified units, bodies, spacecraft, maneuver preparations, measurements,
              comparisons, deterministic study definitions, exports, checkpoints, and reports. Maneuver preparation and
              retained run/step commands remain explicitly distinct from core advancement or a numerical mission execution.
              Experiment, comparison, study, and Lab Pack exports may be prepared; Studio, mission, and report exports remain
              typed unavailable with their reason.</>
            : <>Exact repository LabScript <code>{mountedEditor.id}</code> is open read-only in this isolated workspace
              ({activeRepositoryDocument?.contentHash}). It is not relabeled as, or executed against, the singleton Earth-transfer authority.</>}
        </p>
        {primaryAuthorityMounted ? (
          <dl className="mission-os__metrics" aria-label="LabScript statement execution dispositions">
            <dt>units</dt><dd>transactionally committed authority context</dd>
            <dt>body</dt><dd>transactionally committed body document; preparation-only for numerical execution</dd>
            <dt>spacecraft</dt><dd>transactionally committed spacecraft document; preparation-only for numerical execution</dd>
            <dt>maneuver</dt><dd>add/remove commit maneuver documents; execute is intentionally prepared-not-executed</dd>
            <dt>run / step</dt><dd>intentionally preparation-only retained commands; no implicit core advancement</dd>
            <dt>checkpoint</dt><dd>transactionally committed checkpoint evidence</dd>
            <dt>measurement</dt><dd>transactionally committed measurement definition; preparation-only for numerical execution</dd>
            <dt>comparison</dt><dd>transactionally committed independent-arm comparison document; preparation-only for numerical execution</dd>
            <dt>sweep</dt><dd>transactionally committed deterministic study definition; preparation-only for numerical execution</dd>
            <dt>assertion</dt><dd>transaction gate; failure rolls back the complete candidate</dd>
            <dt>report</dt><dd>transactionally committed report evidence</dd>
            <dt>export</dt><dd>experiment, comparison, study, and Lab Pack prepare documents; Studio, mission, and report are typed unavailable</dd>
            <dt>numerical mission</dt><dd>separate explicit action executes only the strictly validated MissionExecutionInput through the authoritative executor</dd>
          </dl>
        ) : null}
        <label className="mission-os__field">
          <span>LabScript source</span>
          <textarea
            aria-label="LabScript source"
            spellCheck={false}
            value={mountedEditor.current.source}
            readOnly={!primaryAuthorityMounted}
            onChange={(event) => {
              if (primaryAuthorityMounted) updateSource(event.target.value);
            }}
          />
        </label>
        <div className="mission-os__button-row">
          <button type="button" disabled={!primaryAuthorityMounted} onClick={analyzeScript}>Parse, analyze, and dry run</button>
          <button type="button" disabled={!primaryAuthorityMounted} onClick={() => void executeScript()}>Commit qualified mission transaction</button>
        </div>
        <div className="mission-os__button-row" aria-label="Separate numerical mission execution">
          <button
            type="button"
            disabled={!primaryAuthorityMounted || numericalBusy || authorityRevision === 0}
            onClick={() => void executeScriptMission()}
          >Execute validated mission input numerically</button>
          <button type="button" disabled={!numericalBusy} onClick={cancelScriptMissionExecution}>Cancel numerical execution</button>
          <button type="button" disabled={!primaryAuthorityMounted || numericalBusy} onClick={() => void reopenScriptMissionExecution()}>
            Reopen persisted numerical result
          </button>
        </div>
        <p className="mission-os__status" role="status" aria-live="polite">{numericalStatus}</p>
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Evidence</span>
        <h2>{primaryAuthorityMounted ? "Static and transaction result" : "Validated repository document"}</h2>
        {mountedDiagnostics.length > 0 ? (
          <ul role="alert" className="mission-os__compact-list">
            {mountedDiagnostics.map((diagnostic, index) => (
              <li key={`${diagnostic.code}-${index}`}>
                {diagnostic.code} line {diagnostic.span.start.line}: {diagnostic.message}
              </li>
            ))}
          </ul>
        ) : <p className="mission-os__status" role="status">No parser or static-analysis errors are retained.</p>}
        {primaryAuthorityMounted ? <><dl className="mission-os__metrics">
          <dt>Compiled operations</dt><dd>{dryRun?.operationCount ?? "Not dry-run"}</dd>
          <dt>Compiled hash</dt><dd>{dryRun?.compiledHash ?? "Unavailable"}</dd>
          <dt>Bounded statements</dt><dd>{dryRun?.resources.statements ?? "Unavailable"}</dd>
          <dt>Authority revision</dt><dd>{authorityRevision}</dd>
          <dt>Mission plan</dt><dd>{authority.missionPlanId}</dd>
          <dt>Retained mission commands</dt><dd>{authority.commandCount}</dd>
          <dt>Prepared body drafts</dt><dd>{authority.bodyCount}</dd>
          <dt>Spacecraft bindings</dt><dd>{authority.spacecraft.length}</dd>
          <dt>Maneuver nodes</dt><dd>{authority.maneuvers.length}</dd>
          <dt>Prepared-not-executed maneuvers</dt><dd>{authority.maneuverPreparations.length}</dd>
          <dt>Measurements</dt><dd>{authority.measurements.length}</dd>
          <dt>Comparisons</dt><dd>{authority.comparisons.length}</dd>
          <dt>Studies</dt><dd>{authority.studies.length}</dd>
          <dt>Exports</dt><dd>{authority.exports.length}</dd>
          <dt>Checkpoint evidence</dt><dd>{authority.checkpointCount}</dd>
          <dt>Report evidence</dt><dd>{authority.reportCount}</dd>
          <dt>Baseline checkpoint hash</dt><dd>{authority.baselineCheckpoint.hash}</dd>
          <dt>Authority hash</dt><dd>{authority.authorityHash}</dd>
          <dt>Manual scientific hash</dt><dd>{authority.manualScientificHash}</dd>
          <dt>Scripted scientific hash</dt><dd>{authority.scriptedScientificHash}</dd>
          <dt>Manual / scripted preparation</dt><dd>{authority.manualScientificHash === authority.scriptedScientificHash ? "match · preparation only, not execution parity" : "different · preparation only, not execution parity"}</dd>
          <dt>Last execution</dt><dd>{evidence?.status ?? "Not run"}</dd>
          <dt>Numerical active requests</dt><dd>{numericalActiveRequests}</dd>
          <dt>Numerical execution status</dt><dd>{numericalExecution?.executionStatus ?? "Not run"}</dd>
          <dt>Numerical result hash</dt><dd>{numericalExecution?.resultHash ?? "Unavailable"}</dd>
          <dt>Scientific replay hash</dt><dd>{numericalExecution?.replayHash ?? "Unavailable"}</dd>
          <dt>Artifact persistence</dt><dd>{numericalExecution ? `${numericalExecution.persistence} · ${numericalExecution.repositoryDurable ? "durable" : "volatile"} ${numericalExecution.repositoryStorageKind}` : "Unavailable"}</dd>
          <dt>Manual execution parity</dt><dd>{numericalExecution?.parity.status ?? "unavailable"}</dd>
          <dt>Manual result hash</dt><dd>{numericalExecution?.parity.manualResultHash ?? "Unavailable"}</dd>
          <dt>Manual replay hash</dt><dd>{numericalExecution?.parity.manualReplayHash ?? "Unavailable"}</dd>
        </dl>
        {numericalExecution ? <div className="mission-os__status" aria-label="Numerical execution evidence">
          <p>{numericalExecution.parity.reason}</p>
          <p>{numericalExecution.excludedPreparations.disclosure}</p>
          <p>Repository artifact: <code>{numericalExecution.artifactId}</code> · evidence <code>{numericalExecution.evidenceHash}</code></p>
        </div> : null}
        {authority.maneuverPreparations.length > 0 ? (
          <ul className="mission-os__compact-list" aria-label="Prepared maneuver evidence">
            {authority.maneuverPreparations.map((preparation) => (
              <li key={preparation.id}>
                {preparation.maneuverId} · {preparation.status} · {preparation.reason} · {preparation.scientificHash}
              </li>
            ))}
          </ul>
        ) : null}
        {authority.exports.length > 0 ? (
          <ul className="mission-os__compact-list" aria-label="Prepared export evidence">
            {authority.exports.map((preparation) => (
              <li key={preparation.id}>
                {preparation.kind} · {preparation.status} · {preparation.reason} · {preparation.evidenceHash}
              </li>
            ))}
          </ul>
        ) : null}
        {evidence ? <p className="mission-os__status" aria-live="polite">Evidence hash: {evidence.evidenceHash}</p> : null}
        <h3>Bounded run history</h3>
        <ol className="mission-os__history">
          {mountedEditor.runHistory.toReversed().map((run) => (
            <li key={run.id}>{run.evidence.status} · {run.evidence.operationsApplied} operations · {run.evidence.evidenceHash}</li>
          ))}
        </ol>
        </> : <dl className="mission-os__metrics">
          <dt>Document ID</dt><dd>{mountedEditor.id}</dd>
          <dt>Revision</dt><dd>{mountedEditor.revision}</dd>
          <dt>Repository hash</dt><dd>{activeRepositoryDocument?.contentHash ?? "Unavailable"}</dd>
          <dt>Retained runs</dt><dd>{mountedEditor.runHistory.length}</dd>
        </dl>}
      </article>
    </section>
  );
};

const ExtensionsSection: React.FC = () => {
  const registry = useMissionControlOsStore((state) => state.extensionRegistry);
  const evaluation = useMissionControlOsStore((state) => state.extensionEvaluation);
  const evaluate = useMissionControlOsStore((state) => state.evaluateBuiltInExtension);
  const [distance, setDistance] = useState(10);
  const [duration, setDuration] = useState(2);

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-extension-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Extend safely</span>
        <h2 id="mission-os-extension-heading">Declarative extension registry</h2>
        <p>
          Extensions are bounded data and expression trees—not executable code. Built-ins occupy an immutable namespace;
          imports must pass dimensional analysis, dependency pinning, cycle rejection, and exact hashing.
        </p>
        <p className="mission-os__status">
          This mounted evaluator is limited to the built-in registry. Imported extension documents remain discoverable
          in the Library, but their isolated document workspace is explicitly unavailable and no singleton fixture is substituted.
        </p>
        <dl className="mission-os__metrics">
          <dt>Enabled</dt><dd>{registry.entries.length}</dd>
          <dt>Disabled</dt><dd>{registry.disabled.length}</dd>
          <dt>Registry hash</dt><dd>{registry.registryHash}</dd>
        </dl>
      </article>

      {registry.entries.map((extension) => (
        <article className="mission-os__card" key={extension.id}>
          <h2>{extension.source.title}</h2>
          <p>{extension.id} · {extension.kind} · definition {extension.definitionHash}</p>
          <h3>Assumptions</h3>
          <ul className="mission-os__compact-list">{extension.assumptions.map((item) => <li key={item}>{item}</li>)}</ul>
          <h3>Limitations</h3>
          <ul className="mission-os__compact-list">{extension.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
          <label className="mission-os__field">
            <span>Distance (m)</span>
            <input aria-label="Extension distance" type="number" value={distance} onChange={(event) => setDistance(Number(event.target.value))} />
          </label>
          <label className="mission-os__field">
            <span>Duration (s)</span>
            <input aria-label="Extension duration" type="number" value={duration} onChange={(event) => setDuration(Number(event.target.value))} />
          </label>
          <button type="button" onClick={() => evaluate(distance, duration)}>Evaluate declared expression</button>
          {evaluation ? (
            <p className={`mission-os__status ${evaluation.status === "available" ? "" : "mission-os__warning"}`} role="status">
              {evaluation.status}: {evaluation.value ?? "no value"}. {evaluation.explanation}
            </p>
          ) : null}
        </article>
      ))}
    </section>
  );
};

const LabPacksSection: React.FC = () => {
  const [conflictResolutions, setConflictResolutions] = useState<Record<string, LabPackConflictResolution>>({});
  const [conflictCloneIds, setConflictCloneIds] = useState<Record<string, string>>({});
  const packExport = useMissionControlOsStore((state) => state.packExport);
  const importText = useMissionControlOsStore((state) => state.packImportText);
  const staged = useMissionControlOsStore((state) => state.stagedPack);
  const importedCount = useMissionControlOsStore((state) => state.importedPackDocuments);
  const inventory = useMissionControlOsStore((state) => state.packInventoryDocuments);
  const status = useMissionControlOsStore((state) => state.packStatus);
  const exportPack = useMissionControlOsStore((state) => state.exportGuidedPack);
  const exportRepositoryPack = useMissionControlOsStore((state) => state.exportRepositoryPack);
  const setImportText = useMissionControlOsStore((state) => state.setPackImportText);
  const stageImport = useMissionControlOsStore((state) => state.stagePackImport);
  const commitImport = useMissionControlOsStore((state) => state.commitPackImport);

  useEffect(() => {
    setConflictResolutions({});
    setConflictCloneIds({});
  }, [importText]);

  const validateAndStage = () => {
    setConflictResolutions({});
    setConflictCloneIds({});
    void stageImport();
  };
  const setConflictResolution = (key: string, resolution: LabPackConflictResolution | "") => {
    setConflictResolutions((current) => {
      const next = { ...current };
      if (resolution) next[key] = resolution;
      else delete next[key];
      return next;
    });
  };
  const cloneTargetCounts = new Map<string, number>();
  for (const conflict of staged?.conflicts ?? []) {
    if (conflictResolutions[conflict.key] !== "clone") continue;
    const cloneId = conflictCloneIds[conflict.key]?.trim() ?? "";
    const targetKey = `${conflict.kind}:${cloneId}`;
    cloneTargetCounts.set(targetKey, (cloneTargetCounts.get(targetKey) ?? 0) + 1);
  }
  const cloneDraftError = (conflict: NonNullable<typeof staged>["conflicts"][number]): string | null => {
    if (conflictResolutions[conflict.key] !== "clone") return null;
    const cloneId = conflictCloneIds[conflict.key]?.trim() ?? "";
    if (!isSafeLabPackCloneId(cloneId)) return "Enter a safe clone ID using letters, numbers, dot, underscore, colon, slash, or hyphen.";
    if (cloneId === conflict.importedId) return "The clone ID must differ from the imported document ID.";
    if (inventory.some((document) => document.kind === conflict.kind && document.id === cloneId)) {
      return "The clone ID already exists in this repository.";
    }
    if (staged?.operations.some((operation) => operation.kind === conflict.kind && operation.id === cloneId)) {
      return "The clone ID collides with another staged operation.";
    }
    if ((cloneTargetCounts.get(`${conflict.kind}:${cloneId}`) ?? 0) > 1) {
      return "The clone ID is selected by more than one staged conflict.";
    }
    return null;
  };
  const conflictsHaveValidDrafts = staged !== null && staged.conflicts.length > 0 && staged.conflicts.every((conflict) => {
    const resolution = conflictResolutions[conflict.key];
    return resolution !== undefined && conflict.allowedResolutions.includes(resolution) &&
      cloneDraftError(conflict) === null;
  });
  const applyConflictResolutions = () => {
    if (!conflictsHaveValidDrafts) return;
    void stageImport({ resolutions: conflictResolutions, cloneIds: conflictCloneIds });
  };

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-packs-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Package</span>
        <h2 id="mission-os-packs-heading">Canonical offline Lab Packs</h2>
        <p>
          Export produces a deterministic <code>.pslab</code> container. Import is always inspect → stage → explicit atomic commit;
          integrity hashes detect accidental or malicious changes but do not authenticate a publisher.
        </p>
        <div className="mission-os__button-row">
          <button type="button" onClick={exportPack}>Export guided lab pack</button>
          <button type="button" onClick={exportRepositoryPack}>Export supported repository documents</button>
          <button
            type="button"
            disabled={!packExport}
            onClick={() => packExport && downloadPortableText(packExport.filename, packExport.text, "application/json")}
          >
            Download .pslab
          </button>
        </div>
        {packExport ? (
          <dl className="mission-os__metrics">
            <dt>Filename</dt><dd>{packExport.filename}</dd>
            <dt>Aggregate hash</dt><dd>{packExport.packHash}</dd>
            <dt>Share fragment</dt><dd>{packExport.shareEstimate.allowed ? `${packExport.shareFragment?.length ?? 0} characters` : "Too large"}</dd>
            <dt>Share limit</dt><dd>{packExport.shareEstimate.limitCharacters} characters</dd>
          </dl>
        ) : null}
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Import safely</span>
        <h2>Staged import</h2>
        <label className="mission-os__field">
          <span>Lab Pack JSON</span>
          <textarea aria-label="Lab Pack import text" value={importText} onChange={(event) => setImportText(event.target.value)} />
        </label>
        <div className="mission-os__button-row">
          <button type="button" disabled={!importText} onClick={validateAndStage}>Validate and stage</button>
          <button type="button" disabled={!staged?.readyToCommit} onClick={() => void commitImport()}>Commit staged import</button>
        </div>
        <p className="mission-os__status" role="status" aria-live="polite">{status}</p>
        <dl className="mission-os__metrics">
          <dt>Staged operations</dt><dd>{staged?.operations.length ?? 0}</dd>
          <dt>Conflicts</dt><dd>{staged?.conflicts.length ?? 0}</dd>
          <dt>Exact deduplications</dt><dd>{staged?.deduplicated.length ?? 0}</dd>
          <dt>Explicit skips</dt><dd>{staged?.skipped.length ?? 0}</dd>
          <dt>Compatibility migrations</dt><dd>{staged?.compatibility.migrationCount ?? 0}</dd>
          <dt>Imported documents</dt><dd>{importedCount}</dd>
          <dt>Active repository documents</dt><dd>{inventory.length}</dd>
        </dl>
        {staged && staged.conflicts.length > 0 ? (
          <section aria-labelledby="mission-os-pack-conflicts-heading">
            <h3 id="mission-os-pack-conflicts-heading">Conflict review</h3>
            <p>
              Every conflict remains non-mutating until its allowed resolution is explicitly applied and the resulting plan is committed.
            </p>
            <ul className="mission-os__compact-list">
              {staged.conflicts.map((conflict) => {
                const resolution = conflictResolutions[conflict.key];
                const cloneError = staged.readyToCommit ? null : cloneDraftError(conflict);
                return (
                  <li key={conflict.key}>
                    <strong>{conflict.key}</strong>
                    <span>Existing {conflict.existingHash}; imported {conflict.importedHash}.</span>
                    <span>Allowed: {conflict.allowedResolutions.join(", ")}.</span>
                    <label className="mission-os__field">
                      <span>Resolution</span>
                      <select
                        aria-label={`Resolution for ${conflict.key}`}
                        disabled={staged.readyToCommit}
                        value={resolution ?? ""}
                        onChange={(event) => setConflictResolution(
                          conflict.key,
                          event.target.value as LabPackConflictResolution | "",
                        )}
                      >
                        <option value="">Choose an allowed resolution</option>
                        {conflict.allowedResolutions.map((allowed) => (
                          <option key={allowed} value={allowed}>{allowed}</option>
                        ))}
                      </select>
                    </label>
                    {resolution === "clone" ? (
                      <label className="mission-os__field">
                        <span>Deep-independent clone ID</span>
                        <input
                          aria-label={`Clone ID for ${conflict.key}`}
                          aria-invalid={cloneError ? "true" : undefined}
                          aria-describedby={cloneError ? `clone-error-${conflict.key}` : undefined}
                          disabled={staged.readyToCommit}
                          value={conflictCloneIds[conflict.key] ?? ""}
                          onChange={(event) => setConflictCloneIds((current) => ({
                            ...current,
                            [conflict.key]: event.target.value,
                          }))}
                        />
                        {cloneError ? <small id={`clone-error-${conflict.key}`} role="alert">{cloneError}</small> : null}
                      </label>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {!staged.readyToCommit ? (
              <button type="button" disabled={!conflictsHaveValidDrafts} onClick={applyConflictResolutions}>
                Apply conflict resolutions
              </button>
            ) : (
              <p>Conflict resolutions are bound to the staged plan. Commit or validate again to start over.</p>
            )}
          </section>
        ) : null}
        <h3>Validated portable inventory</h3>
        <ul className="mission-os__compact-list">
          {inventory.map((document) => (
            <li key={`${document.kind}:${document.id}`}>
              {document.kind}:{document.id} · {document.mutability} · {document.contentHash}
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
};

const LabBooksSection: React.FC = () => {
  const guidedBook = useMissionControlOsStore((state) => state.guidedBook);
  const progress = useMissionControlOsStore((state) => state.learnerProgress);
  const advance = useMissionControlOsStore((state) => state.advanceGuidedBook);
  const activeRepositoryDocument = useMissionControlOsStore(missionControlActiveRepositoryDocument);
  const validatedRepositoryBook = activeRepositoryDocument?.kind === "lab-book"
    ? authoredLabBookLabPackAdapter.validate(activeRepositoryDocument.document)
    : activeRepositoryDocument?.kind === "immutable-catalog"
      ? immutableCatalogLabPackAdapter.validate(activeRepositoryDocument.document)
      : null;
  const repositoryBook = validatedRepositoryBook?.ok ? validatedRepositoryBook.value : null;
  const book = repositoryBook ?? guidedBook;
  const guidedProgressMounted = book.id === guidedBook.id;
  const available = progress.stepStates.find((state) => state.status === "available");

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-books-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Teach</span>
        <h2 id="mission-os-books-heading">{book.title}</h2>
        <p>{book.summary}</p>
        <p>
          {guidedProgressMounted
            ? <>Built-in book content is immutable and content-addressed. Learner progress is a separate document bound to
              book hash <code>{progress.bookHash}</code> and learner session <code>{progress.learnerSessionId}</code>.</>
            : <>Exact repository book <code>{book.id}</code> is open read-only ({activeRepositoryDocument?.contentHash}).
              This isolated viewer does not attach the singleton guided-book learner progress to imported content.</>}
        </p>
        <h3>Scientific limitations</h3>
        <ul className="mission-os__compact-list">{book.limitations.map((item) => <li key={item}>{item}</li>)}</ul>
      </article>

      <article className="mission-os__card">
        <h2>Guided steps</h2>
        <ol className="mission-os__history">
          {book.steps.map((step, index) => {
            const state = guidedProgressMounted ? progress.stepStates[index] : null;
            return (
              <li key={step.id}>
                <strong>{step.title}</strong> — {state?.status ?? "read-only"}
                <p>{step.instructions}</p>
                {state?.explanation ? <small>{state.explanation}</small> : null}
              </li>
            );
          })}
        </ol>
        <button type="button" disabled={!guidedProgressMounted || !available} onClick={() => void advance()}>
          {!guidedProgressMounted ? "Learner progress unavailable for imported book" : available ? `Evaluate ${available.stepId}` : "Guided lab complete"}
        </button>
        <p className="mission-os__status" role="status" aria-live="polite">
          {guidedProgressMounted
            ? `Learner progress revision ${progress.revision}; source book revision ${book.revision} remains unchanged.`
            : `Repository book revision ${book.revision}; exact imported content remains unchanged.`}
        </p>
      </article>
    </section>
  );
};

const ReportsSection: React.FC = () => {
  const singletonReport = useMissionControlOsStore((state) => state.report);
  const rendered = useMissionControlOsStore((state) => state.renderedReport);
  const reportStatus = useMissionControlOsStore((state) => state.reportStatus);
  const buildReport = useMissionControlOsStore((state) => state.buildTraceableReport);
  const renderReport = useMissionControlOsStore((state) => state.renderReport);
  const activeRepositoryDocument = useMissionControlOsStore(missionControlActiveRepositoryDocument);
  const validatedRepositoryReport = activeRepositoryDocument?.kind === "evidence-report"
    ? evidenceReportLabPackAdapter.validate(activeRepositoryDocument.document)
    : null;
  const repositoryReport = validatedRepositoryReport?.ok ? validatedRepositoryReport.value : null;
  const report = repositoryReport ?? singletonReport;

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-reports-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Communicate</span>
        <h2 id="mission-os-reports-heading">Traceable evidence reports</h2>
        <p>
          Reports adapt already-validated evidence without inventing a second scientific interpretation. Every item
          retains source identity, hash, reliability, unit, and locator metadata.
        </p>
        <button type="button" disabled={Boolean(repositoryReport)} onClick={() => void buildReport()}>Build from exact retained authority</button>
        <p role="status">{repositoryReport
          ? `Exact repository report '${repositoryReport.id}' is open read-only (${activeRepositoryDocument?.contentHash}); no singleton report was substituted.`
          : reportStatus}</p>
        {report ? (
          <>
            <dl className="mission-os__metrics">
              <dt>Report ID</dt><dd>{report.id}</dd>
              <dt>Sources</dt><dd>{report.references.length}</dd>
              <dt>Evidence items</dt><dd>{report.evidence.length}</dd>
              <dt>Scope</dt><dd>{report.scope}</dd>
            </dl>
            <div className="mission-os__button-row">
              {(["json", "markdown", "html", "csv"] as const).map((format) => (
                <button type="button" key={format} onClick={() => renderReport(format)}>Preview {format.toUpperCase()}</button>
              ))}
            </div>
          </>
        ) : null}
      </article>

      <article className="mission-os__card">
        <h2>Rendered export</h2>
        {rendered ? (
          <>
            <dl className="mission-os__metrics">
              <dt>Filename</dt><dd>{rendered.filename}</dd>
              <dt>MIME type</dt><dd>{rendered.mimeType}</dd>
              <dt>Exact report hash</dt><dd>{rendered.reportHash}</dd>
            </dl>
            <button type="button" onClick={() => downloadPortableText(rendered.filename, rendered.content, rendered.mimeType)}>
              Download rendered report
            </button>
            <pre className="mission-os__code">{rendered.content.slice(0, 8_000)}</pre>
          </>
        ) : <p>No report format has been rendered.</p>}
      </article>
    </section>
  );
};

const OfflineSection: React.FC = () => {
  const manifest = useMissionControlOsStore((state) => state.pwaManifest);
  const policy = useMissionControlOsStore((state) => state.pwaPolicy);
  const observation = useMissionControlOsStore((state) => state.offlineObservation);
  const status = useMissionControlOsStore((state) => state.offlineStatus);
  const runtimeWired = useMissionControlOsStore((state) => state.pwaRuntimeWired);
  const update = useMissionControlOsStore((state) => state.pwaUpdateState);
  const observe = useMissionControlOsStore((state) => state.observeOfflineCapability);
  const previewUpdate = useMissionControlOsStore((state) => state.previewPwaUpdateSafety);
  const [browserRuntime, setBrowserRuntime] = useState(getPwaBrowserRuntimeState);
  const installController = useMemo(() => new PwaInstallabilityController(), []);
  const [installability, setInstallability] = useState<PwaInstallabilityState>({ status: "not-installable", promptRetained: false, sequence: 0 });
  const [reducedMotionPreferred, setReducedMotionPreferred] = useState(() =>
    typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );

  useEffect(() => subscribePwaBrowserRuntime(setBrowserRuntime), []);

  useEffect(() => {
    const unsubscribe = installController.subscribe(setInstallability);
    const disconnect = installController.connect(window);
    return () => { unsubscribe(); disconnect(); };
  }, [installController]);

  const activeLedgerGraph = graphFromMissionControlCacheName(observation.activeCacheName);
  const operator = useMemo(() => derivePwaOperatorState({
    installability,
    runtime: browserRuntime,
    update,
    observation,
    offlineStatus: status,
    activeLedgerGraph,
    online: typeof navigator === "undefined" ? true : navigator.onLine,
  }), [activeLedgerGraph, browserRuntime, installability, observation, status, update]);

  useEffect(() => {
    if (typeof globalThis.matchMedia !== "function") return;
    const preference = globalThis.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotionPreferred(preference.matches);
    updatePreference();
    preference.addEventListener("change", updatePreference);
    return () => preference.removeEventListener("change", updatePreference);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const inspect = async () => {
      const controllerAssetVersion = browserRuntime.controllerAssetVersion;
      const controlled = browserRuntime.controlled && controllerAssetVersion !== null;
      let activeCacheName: string | null = null;
      let cachedAssetPaths: string[] = [];
      let requiredRuntimeAssetPaths: string[] = [];
      let runtimeAssetsComplete = false;
      if (controlled && typeof caches !== "undefined") {
        try {
          const names = await caches.keys();
          if (names.includes(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME)) {
            const activationCache = await caches.open(MISSION_CONTROL_ACTIVATION_STATE_CACHE_NAME);
            const activationResponse = await activationCache.match(MISSION_CONTROL_ACTIVATION_STATE_KEY);
            const activationState = activationResponse
              ? parseMissionControlActivationStateText(await activationResponse.text())
              : null;
            activeCacheName = resolveMissionControlActiveControllerCacheName(controllerAssetVersion, activationState);
          }
          if (activeCacheName !== null && names.includes(activeCacheName)) {
            const cache = await caches.open(activeCacheName);
            const requests = await cache.keys();
            cachedAssetPaths = missionControlObservableCachedAssetPaths(requests, controllerAssetVersion);
            const manifestResponse = await cache.match(precacheManifestPath(controllerAssetVersion));
            const precacheManifest = manifestResponse
              ? parseMissionControlPrecacheManifestText(await manifestResponse.text(), controllerAssetVersion)
              : null;
            requiredRuntimeAssetPaths = precacheManifest ? [...precacheManifest.assets] : [];
            runtimeAssetsComplete = precacheManifest !== null && requiredRuntimeAssetPaths.length > 0 &&
              requiredRuntimeAssetPaths.every((path) => cachedAssetPaths.includes(path));
          }
        } catch {
          activeCacheName = null;
          cachedAssetPaths = [];
          requiredRuntimeAssetPaths = [];
          runtimeAssetsComplete = false;
        }
      }
      const [indexedDbStorageAvailable, localProfileStorageAvailable] = await Promise.all([
        probeMissionControlIndexedDbStorage(),
        Promise.resolve(probeMissionControlProfileStorage()),
      ]);
      if (!cancelled) {
        observe({
          schemaVersion: OFFLINE_CAPABILITY_SCHEMA_VERSION,
          serviceWorkerControlled: controlled,
          activeCacheName,
          cachedAssetPaths,
          requiredRuntimeAssetPaths,
          runtimeAssetsComplete,
          indexedDbStorageAvailable,
          indexedDbStorageProbe: indexedDbStorageAvailable ? "passed" : "failed",
          localProfileStorageAvailable,
          localProfileStorageProbe: localProfileStorageAvailable ? "passed" : "failed",
          volatileSessionAvailable: true,
          observedAt: new Date().toISOString()
        }, controlled);
      }
    };
    void inspect();
    return () => { cancelled = true; };
  }, [
    browserRuntime.controlled,
    browserRuntime.controllerAssetVersion,
    browserRuntime.activationCommitSequence,
    browserRuntime.runtimeRefreshSequence,
    browserRuntime.status,
    browserRuntime.updateWaiting,
    browserRuntime.waitingAssetVersion,
    observe,
    policy.assetVersion,
    policy.cacheName,
  ]);

  return (
    <section className="mission-os__grid" aria-labelledby="mission-os-offline-heading">
      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Work offline</span>
        <h2 id="mission-os-offline-heading">Installability and cache evidence</h2>
        <p>
          The manifest and allowlisted cache policy are validated contracts. Runtime readiness is reported only from an
          observed controlling service Worker and matching complete cache; user documents are never asset-cached.
        </p>
        <dl className="mission-os__metrics">
          <dt>Manifest</dt><dd>{manifest.name}</dd>
          <dt>Display mode</dt><dd>{manifest.display}</dd>
          <dt>Cache policy</dt><dd>{policy.cacheName}</dd>
          <dt>Operator phase</dt><dd>{operator.phase}</dd>
          <dt>Installability</dt><dd>{operator.installability}</dd>
          <dt>Build graph</dt><dd>{operator.buildGraph}</dd>
          <dt>Active controller graph</dt><dd>{operator.activeControllerGraph ?? "not observed"}</dd>
          <dt>Active ledger graph</dt><dd>{operator.activeLedgerGraph ?? "not observed"}</dd>
          <dt>Waiting graph</dt><dd>{operator.waitingGraph ?? "none"}</dd>
          <dt>Validated candidate graph</dt><dd>{operator.candidateGraph ?? "none"}</dd>
          <dt>Cache completeness</dt><dd>{operator.cacheComplete ? "complete" : "not complete"}</dd>
          <dt>Storage mode</dt><dd>{operator.storageMode}</dd>
          <dt>Recovery required</dt><dd>{operator.recoveryRequired ? "yes" : "no"}</dd>
          <dt>Observed runtime control</dt><dd>{runtimeWired ? "controlling service Worker observed" : "not observed"}</dd>
          <dt>Registration</dt><dd>{browserRuntime.status}</dd>
          <dt>Waiting update</dt><dd>{browserRuntime.updateWaiting ? "installed, awaiting explicit activation" : "none"}</dd>
          <dt>Reduced motion preference</dt><dd>{reducedMotionPreferred ? "reduce (native media query matched)" : "no preference"}</dd>
          <dt>Offline state</dt><dd>{status.state}</dd>
          <dt>IndexedDB durable records</dt><dd>{observation.indexedDbStorageAvailable ? "available" : "unavailable"}</dd>
          <dt>Local shell and library profile</dt><dd>{observation.localProfileStorageAvailable ? "available" : "unavailable"}</dd>
        </dl>
        {status.reasons.length > 0 ? (
          <ul className="mission-os__compact-list" role="status">{status.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        ) : null}
        {operator.reasons.length > 0 ? (
          <ul className="mission-os__compact-list" aria-label="PWA operator reasons">{operator.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        ) : null}
        <button type="button" disabled={installability.status !== "install-available"} onClick={() => void installController.prompt().then(setInstallability)}>Install application</button>
      </article>

      <article className="mission-os__card">
        <span className="mission-os__eyebrow">Update safely</span>
        <h2>User-controlled update contract</h2>
        <p>
          Production bootstrap registers the bounded asset-only service Worker. This preview exercises schema compatibility
          and dirty-workspace blocking without activating, reloading, or overwriting work; installed updates never call
          <code> skipWaiting()</code> until an explicit compatible activation path requests it.
        </p>
        <div className="mission-os__button-row">
          <button
            type="button"
            disabled={browserRuntime.updateWaiting && browserRuntime.waitingAssetVersion === null}
            onClick={() => previewUpdate(browserRuntime.waitingAssetVersion ?? undefined)}
          >
            Preview update safety contract
          </button>
          <button
            type="button"
            disabled={!browserRuntime.updateWaiting || browserRuntime.waitingAssetVersion === null ||
              update.phase !== "reload-ready" || update.candidate?.assetVersion !== browserRuntime.waitingAssetVersion}
            onClick={() => requestPwaUpdateActivation(update.candidate?.assetVersion ?? "")}
          >
            Activate compatible waiting update
          </button>
        </div>
        <dl className="mission-os__metrics">
          <dt>Contract phase</dt><dd>{update.phase}</dd>
          <dt>Current assets</dt><dd>{update.currentAssetVersion}</dd>
          <dt>Candidate assets</dt><dd>{update.candidate?.assetVersion ?? "none"}</dd>
          <dt>Dirty blockers</dt><dd>{update.blockedDirtyWorkspaceIds.length}</dd>
        </dl>
      </article>
    </section>
  );
};

const CommandPaletteDialog: React.FC = () => {
  const state = useMissionControlOsStore((store) => store.commandPalette);
  const results = useMissionControlOsStore((store) => store.commandResults);
  const setQuery = useMissionControlOsStore((store) => store.setCommandQuery);
  const move = useMissionControlOsStore((store) => store.moveCommandHighlight);
  const execute = useMissionControlOsStore((store) => store.executeHighlightedCommand);
  const executeAt = useMissionControlOsStore((store) => store.executeCommandAt);
  const close = useMissionControlOsStore((store) => store.closeCommandPalette);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocus(state.open, inputRef);
  if (!state.open) return null;
  return (
    <div className="mission-os__backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section
        ref={dialogRef}
        className="mission-os__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mission-command-heading"
        onKeyDown={(event) => handleDialogKey(event, close, dialogRef.current)}
      >
        <h2 id="mission-command-heading">Mission Control commands</h2>
        <label className="mission-os__field">
          <span>Search commands</span>
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search Mission Control commands"
            aria-autocomplete="list"
            aria-controls="mission-command-results"
            aria-expanded="true"
            aria-activedescendant={results[state.highlightedIndex] ? `mission-command-option-${state.highlightedIndex}` : undefined}
            value={state.query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => handleListboxKey(event, move, execute, close)}
          />
        </label>
        <div id="mission-command-results" role="listbox" aria-label="Command results" className="mission-os__results">
          {results.map((result, index) => (
            <button
              type="button"
              id={`mission-command-option-${index}`}
              role="option"
              aria-selected={index === state.highlightedIndex}
              disabled={!result.availability.enabled}
              className="mission-os__dialog-result"
              key={result.definition.id}
              onMouseEnter={() => moveToIndex(index, state.highlightedIndex, results.length, move)}
              onClick={() => executeAt(index)}
            >
              <strong>{result.definition.label}</strong>
              <span>{result.definition.category}</span>
              <small>{result.availability.reason ?? result.definition.keywords.join(" · ")}</small>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
};

const QuickOpenDialog: React.FC = () => {
  const state = useMissionControlOsStore((store) => store.quickOpen);
  const results = useMissionControlOsStore((store) => store.quickOpenResults);
  const setQuery = useMissionControlOsStore((store) => store.setQuickOpenQuery);
  const move = useMissionControlOsStore((store) => store.moveQuickOpenHighlight);
  const execute = useMissionControlOsStore((store) => store.activateHighlightedQuickOpen);
  const executeAt = useMissionControlOsStore((store) => store.activateQuickOpenAt);
  const close = useMissionControlOsStore((store) => store.closeQuickOpen);
  const libraryEntries = useMissionControlOsStore((store) => store.libraryIndex.entries);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  useDialogFocus(state.open, inputRef);
  if (!state.open) return null;
  return (
    <div className="mission-os__backdrop" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <section
        ref={dialogRef}
        className="mission-os__dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mission-quick-heading"
        onKeyDown={(event) => handleDialogKey(event, close, dialogRef.current)}
      >
        <h2 id="mission-quick-heading">Quick open</h2>
        <label className="mission-os__field">
          <span>Search open workspaces and indexed documents</span>
          <input
            ref={inputRef}
            role="combobox"
            aria-label="Search quick open"
            aria-autocomplete="list"
            aria-controls="mission-quick-results"
            aria-expanded="true"
            aria-activedescendant={results[state.highlightedIndex] ? `mission-quick-option-${state.highlightedIndex}` : undefined}
            value={state.query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => handleListboxKey(event, move, execute, close)}
          />
        </label>
        <div id="mission-quick-results" role="listbox" aria-label="Quick open results" className="mission-os__results">
          {results.map((result, index) => {
            const libraryEntry = result.kind === "library-document"
              ? libraryEntries.find((entry) => entry.documentKey === result.documentKey)
              : null;
            const availability = libraryEntry
              ? missionControlLibraryDocumentAvailability(libraryEntry.documentKind)
              : { available: result.kind === "open-workspace", reason: "The indexed document is no longer authoritative." };
            return <button
              type="button"
              id={`mission-quick-option-${index}`}
              role="option"
              aria-selected={index === state.highlightedIndex}
              disabled={!availability.available}
              className="mission-os__dialog-result"
              key={result.id}
              onMouseEnter={() => moveToIndex(index, state.highlightedIndex, results.length, move)}
              onClick={() => executeAt(index)}
            >
              <strong>{result.label}</strong>
              <span>{result.kind === "open-workspace" ? "Open tab" : "Library"}</span>
              <small>{availability.reason ?? result.detail}</small>
            </button>
          })}
        </div>
      </section>
    </div>
  );
};

function useDialogFocus(open: boolean, inputRef: React.RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    if (!open) return undefined;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => prior?.focus();
  }, [inputRef, open]);
}

function handleSectionTabKey(
  event: React.KeyboardEvent<HTMLButtonElement>,
  section: MissionControlOsSection,
  selectSection: (section: MissionControlOsSection) => void
): void {
  let nextIndex: number | null = null;
  const currentIndex = SECTION_ORDER.indexOf(section);
  if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % SECTION_ORDER.length;
  else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + SECTION_ORDER.length) % SECTION_ORDER.length;
  else if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = SECTION_ORDER.length - 1;
  if (nextIndex === null) return;
  event.preventDefault();
  const next = SECTION_ORDER[nextIndex];
  selectSection(next);
  document.getElementById(`mission-os-tab-${next}`)?.focus();
}

function handleDialogKey(
  event: React.KeyboardEvent<HTMLElement>,
  close: () => void,
  dialog: HTMLElement | null
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
    return;
  }
  if (event.key !== "Tab" || !dialog) return;
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>(
    "button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex='-1'])"
  ));
  if (focusable.length === 0) {
    event.preventDefault();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function handleListboxKey(
  event: React.KeyboardEvent<HTMLInputElement>,
  move: (direction: 1 | -1) => void,
  execute: () => boolean,
  close: () => void
): void {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    move(event.key === "ArrowDown" ? 1 : -1);
  } else if (event.key === "Enter") {
    event.preventDefault();
    execute();
  } else if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    close();
  }
}

function moveToIndex(
  target: number,
  current: number,
  count: number,
  move: (direction: 1 | -1) => void
): void {
  if (count < 1 || target === current) return;
  const forward = (target - current + count) % count;
  const backward = (current - target + count) % count;
  const direction = forward <= backward ? 1 : -1;
  const steps = Math.min(forward, backward);
  for (let index = 0; index < steps; index += 1) move(direction);
}

function graphFromMissionControlCacheName(cacheName: string | null): string | null {
  const prefix = "physics-sandbox-os-assets-";
  return cacheName?.startsWith(prefix) ? cacheName.slice(prefix.length) : null;
}

export function isMissionControlFormTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}
