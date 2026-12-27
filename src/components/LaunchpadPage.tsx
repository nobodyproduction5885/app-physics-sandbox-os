import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  LaunchActionRegistry,
  createDefaultLaunchActions,
  createGuidedStartCatalog,
  deriveLaunchpadModel,
  loadLaunchpadOnboarding,
  saveLaunchpadOnboarding,
  updateOnboardingDocument,
  resetOnboardingDocument,
  type LaunchActionDescriptor,
  type LaunchpadAuthorityGuard,
  type LaunchpadDocumentProjection,
} from "../launchpad";
import { createProductContextDescriptor, productContextBreadcrumbs } from "../navigation";
import {
  MISSION_CONTROL_ASSET_VERSION,
  PwaInstallabilityController,
  derivePwaOperatorState,
  getPwaBrowserRuntimeState,
  subscribePwaBrowserRuntime,
  type PwaInstallabilityState,
  type PwaBrowserRuntimeState,
} from "../pwa";
import { createProductVersionAuthority } from "../versioning";
import { APPLICATION_COMPATIBILITY_VERSION, assessApplicationCompatibility } from "../versioning";
import { hashLabBookDocument, validateLearnerProgress, type LabBookDocument } from "../labbooks";
import { assessRecoveryCapability, recoveryCapabilityReason } from "../recovery";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useMissionControlOsStore, type MissionControlOsSection } from "../state/missionControlOsStore";
import "./launchpad/LaunchpadPage.css";

const GUIDED_STARTS = createGuidedStartCatalog();
const EMPTY_INSTALLABILITY: PwaInstallabilityState = { status: "not-installable", promptRetained: false, sequence: 0 };

export const LaunchpadPage: React.FC = () => {
  const activeProfileId = useMissionControlOsStore((state) => state.activeProfileId);
  const libraryIndex = useMissionControlOsStore((state) => state.libraryIndex);
  const packInventory = useMissionControlOsStore((state) => state.packInventoryDocuments);
  const workspaceLayout = useMissionControlOsStore((state) => state.workspaceLayout);
  const pwaUpdateState = useMissionControlOsStore((state) => state.pwaUpdateState);
  const offlineObservation = useMissionControlOsStore((state) => state.offlineObservation);
  const offlineStatus = useMissionControlOsStore((state) => state.offlineStatus);
  const selectSection = useMissionControlOsStore((state) => state.selectSection);
  const openLibraryDocument = useMissionControlOsStore((state) => state.openLibraryDocument);
  const guidedBook = useMissionControlOsStore((state) => state.guidedBook);
  const learnerProgress = useMissionControlOsStore((state) => state.learnerProgress);
  const guidedEvidenceRepository = useMissionControlOsStore((state) => state.guidedEvidenceRepository);
  const restoreGuidedProgress = useMissionControlOsStore((state) => state.restoreGuidedProgress);
  const setLibraryQuery = useMissionControlOsStore((state) => state.setLibraryQuery);
  const openQuickOpen = useMissionControlOsStore((state) => state.openQuickOpen);
  const requestLaunchpadNavigation = useLaboratoryUiStore((state) => state.requestLaunchpadNavigation);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const [announcement, setAnnouncement] = useState("Launchpad ready. Choose a supported local action.");
  const [commandsOpen, setCommandsOpen] = useState(false);
  const [commandQuery, setCommandQuery] = useState("");
  const commandInputRef = useRef<HTMLInputElement>(null);
  const commandDialogRef = useRef<HTMLElement>(null);
  const [installability, setInstallability] = useState<PwaInstallabilityState>(EMPTY_INSTALLABILITY);
  const [browserRuntime, setBrowserRuntime] = useState<PwaBrowserRuntimeState>(() => getPwaBrowserRuntimeState());
  const installController = useMemo(() => new PwaInstallabilityController(), []);
  const [onboarding, setOnboarding] = useState(() => loadLaunchpadOnboarding(browserStorage(), activeProfileId, new Date().toISOString()).document);

  useEffect(() => {
    const loaded = loadLaunchpadOnboarding(browserStorage(), activeProfileId, new Date().toISOString());
    setOnboarding(loaded.document);
    setAnnouncement(loaded.status);
    restoreGuidedProgress(browserStorage() ?? undefined, activeProfileId);
  }, [activeProfileId, restoreGuidedProgress]);

  useEffect(() => {
    const unsubscribe = installController.subscribe(setInstallability);
    const disconnect = typeof window === "undefined" ? () => undefined : installController.connect(window);
    return () => { unsubscribe(); disconnect(); };
  }, [installController]);

  useEffect(() => subscribePwaBrowserRuntime(setBrowserRuntime), []);

  const builtInKeys = useMemo(() => new Set([
    ...packInventory.filter((document) => document.builtIn).map((document) => `${document.kind}:${document.id}`),
    ...libraryIndex.entries.filter((entry) => entry.repositoryId === "mission-authority").map((entry) => entry.documentKey),
  ]), [libraryIndex.entries, packInventory]);
  const documents = useMemo<readonly LaunchpadDocumentProjection[]>(() => libraryIndex.entries.map((entry) => {
    const builtIn = builtInKeys.has(entry.documentKey);
    return {
      documentKey: entry.documentKey,
      title: entry.title,
      kind: entry.documentKind,
      revision: entry.revision,
      generation: entry.revision,
      contentHash: entry.contentHash,
      availability: entry.availability === "deleted" ? "unavailable" : entry.availability,
      mutability: entry.mutability,
      builtIn,
      userOwned: !builtIn && entry.mutability === "mutable",
      sourceLabel: entry.repositoryId,
    };
  }), [builtInKeys, libraryIndex.entries]);
  const recentShortcuts = useMemo(() => libraryIndex.entries
    .filter((entry) => entry.recentRank !== null)
    .sort((left, right) => (left.recentRank ?? Number.MAX_SAFE_INTEGER) - (right.recentRank ?? Number.MAX_SAFE_INTEGER))
    .map((entry) => ({ documentKey: entry.documentKey, expectedContentHash: entry.contentHash })), [libraryIndex.entries]);
  const pinnedShortcuts = useMemo(() => libraryIndex.entries
    .filter((entry) => entry.pinned)
    .map((entry) => ({ documentKey: entry.documentKey, expectedContentHash: entry.contentHash })), [libraryIndex.entries]);
  const firstRecent = recentShortcuts[0] ? documents.find((entry) => entry.documentKey === recentShortcuts[0].documentKey) ?? null : null;
  const firstPinned = pinnedShortcuts[0] ? documents.find((entry) => entry.documentKey === pinnedShortcuts[0].documentKey) ?? null : null;
  const firstRecoverable = documents.find((entry) => entry.userOwned && entry.availability === "recoverable") ?? null;
  const templateStart = GUIDED_STARTS.find((entry) => entry.sourceId === "template:raising-transfer") ?? null;
  const bookStart = GUIDED_STARTS.find((entry) => entry.sourceId === "book-guided-hohmann") ?? null;
  const guard = useMemo<LaunchpadAuthorityGuard>(() => ({
    profileId: activeProfileId,
    storageId: `product-storage:${activeProfileId}`,
    repositoryId: `product-repositories:${activeProfileId}`,
    workspaceId: workspaceLayout.id,
    sessionGeneration: workspaceLayout.revision,
  }), [activeProfileId, workspaceLayout.id, workspaceLayout.revision]);
  const guardRef = useRef(guard);
  const automaticReopenAttemptRef = useRef<string | null>(null);
  guardRef.current = guard;
  const recoveryCapability = useMemo(() => assessRecoveryCapability({
    expectedProfileId: activeProfileId,
    currentProfileId: activeProfileId,
    expectedSessionGeneration: workspaceLayout.revision,
    currentSessionGeneration: workspaceLayout.revision,
    localProfileStorageAvailable: offlineObservation.localProfileStorageAvailable,
    scenarioFoundryStorageAvailable: offlineObservation.indexedDbStorageAvailable,
    missionArtifactRepositoryAvailable: guidedEvidenceRepository.profileId === activeProfileId,
    applicationCompatible: assessApplicationCompatibility(APPLICATION_COMPATIBILITY_VERSION, APPLICATION_COMPATIBILITY_VERSION).compatible,
  }), [activeProfileId, guidedEvidenceRepository.profileId, offlineObservation.indexedDbStorageAvailable, offlineObservation.localProfileStorageAvailable, workspaceLayout.revision]);
  const exactBook = useMemo(() => {
    if (!bookStart || bookStart.sourceId !== guidedBook.id || bookStart.sourceHash !== hashLabBookDocument(guidedBook)) return null;
    if (!validateLearnerProgress(learnerProgress, guidedBook).ok) return null;
    const repositoryDocument = packInventory.find((candidate) => candidate.kind === "immutable-catalog" && candidate.id === guidedBook.id &&
      candidate.builtIn && hashLabBookDocument(candidate.document as unknown as LabBookDocument) === bookStart.sourceHash);
    if (!repositoryDocument) return null;
    const entry = libraryIndex.entries.find((candidate) => candidate.documentId === guidedBook.id &&
      candidate.contentHash === repositoryDocument.contentHash && candidate.availability === "active");
    return entry ? { id: guidedBook.id, hash: bookStart.sourceHash } : null;
  }, [bookStart, guidedBook, learnerProgress, libraryIndex.entries, packInventory]);
  const actions = useMemo(() => createDefaultLaunchActions({
    template: templateStart ? { id: templateStart.sourceId, hash: templateStart.sourceHash } : null,
    book: exactBook,
    recent: firstRecent ? { id: firstRecent.documentKey, hash: firstRecent.contentHash } : null,
    pinned: firstPinned ? { id: firstPinned.documentKey, hash: firstPinned.contentHash } : null,
    recoverable: firstRecoverable ? { id: firstRecoverable.documentKey, hash: firstRecoverable.contentHash } : null,
    importAvailable: true,
    restore: {
      profileId: activeProfileId,
      capabilityHash: recoveryCapability.capabilityHash,
      canCommit: recoveryCapability.canCommit,
      unavailableReason: recoveryCapabilityReason(recoveryCapability),
    },
  }), [activeProfileId, exactBook, firstPinned, firstRecent, firstRecoverable, recoveryCapability, templateStart]);
  const activeLedgerGraph = graphFromCacheName(offlineObservation.activeCacheName);
  const operator = useMemo(() => derivePwaOperatorState({
    installability,
    runtime: browserRuntime,
    update: pwaUpdateState,
    observation: offlineObservation,
    offlineStatus,
    activeLedgerGraph,
    online: typeof navigator === "undefined" ? true : navigator.onLine,
  }), [activeLedgerGraph, browserRuntime, installability, offlineObservation, offlineStatus, pwaUpdateState]);
  const model = useMemo(() => deriveLaunchpadModel({
    guard,
    documents,
    recentShortcuts,
    pinnedShortcuts,
    onboarding,
    actions,
    operator: {
      installState: operator.phase,
      activeGraph: operator.activeControllerGraph,
      waitingGraph: operator.waitingGraph,
      offlineState: offlineStatus.state,
      storageMode: operator.storageMode,
      recoveryRequired: operator.recoveryRequired,
    },
  }), [actions, documents, guard, onboarding, offlineStatus.state, operator, pinnedShortcuts, recentShortcuts]);
  const versionAuthority = useMemo(() => createProductVersionAuthority(MISSION_CONTROL_ASSET_VERSION), []);
  const context = useMemo(() => createProductContextDescriptor({
    profileId: activeProfileId,
    storageId: guard.storageId,
    repositoryId: guard.repositoryId,
    workspaceId: guard.workspaceId,
    sessionGeneration: guard.sessionGeneration,
    workspaceKind: "launchpad",
    documentKind: null,
    documentId: null,
    documentRevision: null,
    documentGeneration: null,
    contentHash: null,
    scientificHash: null,
    artifactHash: null,
    mode: "read-only",
    availability: "active",
    mutability: "none",
    builtIn: false,
    authorityRole: "active-profile",
    title: "Launchpad",
    summary: "Derived entry and recovery context; authoritative documents remain in their repositories.",
    sourceLabel: "Physics Sandbox OS product shell",
    lineage: [],
  }), [activeProfileId, guard]);

  useEffect(() => {
    if (model.preferredEntry !== "last-exact-document") {
      automaticReopenAttemptRef.current = null;
      return;
    }
    const exactRecent = model.recents[0];
    if (!exactRecent) return;
    const attemptKey = `${activeProfileId}:${exactRecent.documentKey}:${exactRecent.contentHash}`;
    if (automaticReopenAttemptRef.current === attemptKey) return;
    automaticReopenAttemptRef.current = attemptKey;
    if (openLibraryDocument(exactRecent.documentKey)) {
      setAnnouncement(`Reopened exact ${exactRecent.title} under the saved profile policy.`);
      setActiveWorkspace("mission-control");
    } else {
      setAnnouncement("The saved reopen target no longer resolves exactly; Launchpad remained active.");
    }
  }, [activeProfileId, model.preferredEntry, model.recents, openLibraryDocument, setActiveWorkspace]);

  const navigate = (section: MissionControlOsSection) => {
    selectSection(section);
    setActiveWorkspace("mission-control");
  };

  const execute = async (action: LaunchActionDescriptor) => {
    const registry = new LaunchActionRegistry(actions, {
      "launchpad.new-scenario": () => {
        requestLaunchpadNavigation({ actionId: "launchpad.new-scenario", profileId: activeProfileId, targetId: null, expectedHash: null });
        navigate("foundry");
        return { status: "completed", announcement: "Scenario Foundry opened and received a normal create command." };
      },
      "launchpad.clone-qualified-template": (descriptor) => {
        requestLaunchpadNavigation({ actionId: "launchpad.clone-qualified-template", profileId: activeProfileId, targetId: descriptor.targetId, expectedHash: descriptor.expectedHash });
        navigate("foundry");
        return { status: "completed", announcement: "Scenario Foundry opened with the exact qualified template binding." };
      },
      "launchpad.begin-guided-book": (descriptor, expectedGuard) => {
        useMissionControlOsStore.getState().restoreGuidedProgress(browserStorage() ?? undefined, expectedGuard.profileId);
        const current = useMissionControlOsStore.getState();
        const bookHash = hashLabBookDocument(current.guidedBook);
        const progress = validateLearnerProgress(current.learnerProgress, current.guidedBook);
        const repositoryDocument = current.packInventoryDocuments.find((candidate) => candidate.kind === "immutable-catalog" &&
          candidate.id === descriptor.targetId && candidate.builtIn &&
          hashLabBookDocument(candidate.document as unknown as LabBookDocument) === descriptor.expectedHash);
        const entry = current.libraryIndex.entries.find((candidate) => candidate.documentId === descriptor.targetId &&
          candidate.contentHash === repositoryDocument?.contentHash && candidate.availability === "active");
        if (current.activeProfileId !== expectedGuard.profileId || current.guidedEvidenceRepository.profileId !== expectedGuard.profileId ||
            current.guidedBook.id !== descriptor.targetId || bookHash !== descriptor.expectedHash || !progress.ok || !repositoryDocument || !entry ||
            !current.openLibraryDocument(entry.documentKey)) {
          throw new Error("The exact compatible guided book and profile-owned learner progress are unavailable; refresh Launchpad and try again.");
        }
        setActiveWorkspace("mission-control");
        const published = useMissionControlOsStore.getState();
        return {
          status: "completed",
          announcement: `Opened exact guided book ${current.guidedBook.title} (${current.guidedBook.id}) with learner progress ${current.learnerProgress.id}.`,
          publishedGuard: { ...expectedGuard, sessionGeneration: published.workspaceLayout.revision },
        };
      },
      "launchpad.import-lab-pack": () => { navigate("packs"); return { status: "completed", announcement: "Opened validated Lab Pack staging; no import has committed." }; },
      "launchpad.restore-backup": (descriptor, expectedGuard) => {
        const current = useMissionControlOsStore.getState();
        const capability = assessRecoveryCapability({
          expectedProfileId: expectedGuard.profileId,
          currentProfileId: current.activeProfileId,
          expectedSessionGeneration: expectedGuard.sessionGeneration,
          currentSessionGeneration: current.workspaceLayout.revision,
          localProfileStorageAvailable: current.offlineObservation.localProfileStorageAvailable,
          scenarioFoundryStorageAvailable: current.offlineObservation.indexedDbStorageAvailable,
          missionArtifactRepositoryAvailable: current.guidedEvidenceRepository.profileId === current.activeProfileId,
          applicationCompatible: assessApplicationCompatibility(APPLICATION_COMPATIBILITY_VERSION, APPLICATION_COMPATIBILITY_VERSION).compatible,
        });
        if (!capability.canCommit || capability.capabilityHash !== descriptor.expectedHash) {
          throw new Error(recoveryCapabilityReason(capability) ?? "Restore capability changed; refresh Launchpad before continuing.");
        }
        navigate("diagnostics");
        return { status: "completed", announcement: "Opened backup inspection and staging with all durable commit prerequisites available; no restore has committed." };
      },
      "launchpad.open-recent": (descriptor, expectedGuard) => openExactDocument(descriptor, expectedGuard),
      "launchpad.open-pinned": (descriptor, expectedGuard) => openExactDocument(descriptor, expectedGuard),
      "launchpad.recover-document": (descriptor) => {
        setLibraryQuery(descriptor.targetId ?? "");
        navigate("library");
        return { status: "completed", announcement: "Opened recoverable inventory; the document remains recoverable until explicit restore." };
      },
      "launchpad.inspect-install-update": () => { navigate("offline"); return { status: "completed", announcement: "Opened observed installation, graph, storage, and offline state." }; },
    }, () => guardRef.current);
    try {
      const result = await registry.execute(action, guard);
      if (useMissionControlOsStore.getState().activeProfileId !== activeProfileId || onboarding.profileId !== activeProfileId) {
        throw new Error("Launchpad discarded onboarding publication after the active profile changed.");
      }
      const next = updateOnboardingDocument(onboarding, { lastSelectedActionId: action.id }, new Date().toISOString());
      setOnboarding(next);
      const durable = saveLaunchpadOnboarding(browserStorage(), next);
      setAnnouncement(`${result.announcement} ${durable ? "Onboarding choice saved for this profile." : "Onboarding choice is volatile and was not saved."}`);
    } catch (error) {
      setAnnouncement(error instanceof Error ? error.message : "Launch action failed without changing authoritative work.");
    }
  };

  const openExactDocument = (descriptor: LaunchActionDescriptor, expectedGuard: LaunchpadAuthorityGuard) => {
    const current = documents.find((entry) => entry.documentKey === descriptor.targetId && entry.contentHash === descriptor.expectedHash && entry.availability === "active");
    if (!current || !openLibraryDocument(current.documentKey)) throw new Error("Launchpad refused a stale or unavailable document shortcut.");
    setActiveWorkspace("mission-control");
    const published = useMissionControlOsStore.getState();
    return {
      status: "completed" as const,
      announcement: `Opened exact ${current.title} from ${current.sourceLabel}.`,
      publishedGuard: { ...expectedGuard, sessionGeneration: published.workspaceLayout.revision },
    };
  };

  const updatePreferences = (patch: Parameters<typeof updateOnboardingDocument>[1]) => {
    if (useMissionControlOsStore.getState().activeProfileId !== activeProfileId || onboarding.profileId !== activeProfileId) {
      setAnnouncement("Launchpad refused to write onboarding state for a stale profile.");
      return;
    }
    const next = updateOnboardingDocument(onboarding, patch, new Date().toISOString());
    setOnboarding(next);
    const durable = saveLaunchpadOnboarding(browserStorage(), next);
    setAnnouncement(durable ? "Launchpad preference saved for this profile." : "Launchpad preference changed for this volatile session only.");
  };

  useEffect(() => {
    if (commandsOpen) commandInputRef.current?.focus();
  }, [commandsOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCommandsOpen(false);
        return;
      }
      if (isLaunchpadFormTarget(event.target)) return;
      const key = event.key.toLocaleLowerCase("en-US");
      if ((event.ctrlKey || event.metaKey) && !event.altKey && key === "k") {
        event.preventDefault();
        setCommandQuery("");
        setCommandsOpen(true);
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && key === "p") {
        event.preventDefault();
        openQuickOpen();
        setActiveWorkspace("mission-control");
      } else if (!event.ctrlKey && !event.metaKey && !event.altKey && key === "n") {
        const createAction = actions.find((action) => action.id === "launchpad.new-scenario");
        if (createAction) {
          event.preventDefault();
          void execute(createAction);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [actions, execute, openQuickOpen, setActiveWorkspace]);

  const filteredCommands = model.actions.filter((action) => `${action.title} ${action.description} ${action.commandId}`
    .toLocaleLowerCase("en-US").includes(commandQuery.trim().toLocaleLowerCase("en-US")));

  const recommendedAction = (
    model.mode === "recovery" ? model.actions.find((action) => action.id === "launchpad.recover-document" && action.available)
      : model.mode === "returning" ? (model.actions.find((action) => action.id === "launchpad.open-recent" && action.available)
        ?? model.actions.find((action) => action.id === "launchpad.open-pinned" && action.available))
        : null
  ) ?? model.actions.find((action) => action.id === "launchpad.new-scenario");
  if (!recommendedAction) throw new Error("Launchpad has no supported starting action.");
  const suggestedIds = ["launchpad.new-scenario", "launchpad.begin-guided-book", "launchpad.clone-qualified-template"];
  const suggestedActions = model.actions.filter((action) => action.id !== recommendedAction.id && suggestedIds.includes(action.id)).slice(0, 2);
  const shownActionIds = new Set([recommendedAction.id, ...suggestedActions.map((action) => action.id)]);
  const moreActions = model.actions.filter((action) => !shownActionIds.has(action.id));
  const actionCard = (action: LaunchActionDescriptor, recommended = false) => (
    <article className={recommended ? "launchpad__action launchpad__action--primary" : "launchpad__action"}
      key={action.id} aria-label={recommended ? "Recommended action" : undefined}>
      <span>{recommended ? "Suggested next step" : action.category}</span>
      <h3>{action.title}</h3>
      <p>{action.description}</p>
      <button type="button" disabled={!action.available} onClick={() => void execute(action)}>
        {action.available ? action.title : action.unavailableReason}
      </button>
      {onboarding.preferences.showAuthorityDetails && action.targetId ? <small title={action.targetId}>Exact target: {action.targetId}</small> : null}
    </article>
  );
  return (
    <section className="launchpad" aria-labelledby="launchpad-heading">
      <header className="launchpad__hero">
        <div>
          <span className="launchpad__eyebrow">Physics Sandbox OS 4.1</span>
          <h1 id="launchpad-heading">What would you like to do?</h1>
          <p>{modeMessage(model.mode)}</p>
        </div>
        <div className="launchpad__authority-chip" aria-label="Active product authority">
          <strong>Current profile: {activeProfileId}</strong>
          <span>Document storage check: {offlineObservation.indexedDbStorageAvailable ? "available" : "unavailable or unverified"}</span>
          <span>{operator.recoveryRequired ? "Application update needs attention" : "Application update: no recovery warning observed"}</span>
          <button type="button" onClick={() => { setCommandQuery(""); setCommandsOpen(true); }}>Commands <kbd>Ctrl K</kbd></button>
        </div>
      </header>

      <nav className="launchpad__breadcrumbs" aria-label="Current location">
        {productContextBreadcrumbs(context).map((label, index) => <React.Fragment key={`${index}:${label}`}><span>{label}</span>{index < 2 ? <b aria-hidden="true">/</b> : null}</React.Fragment>)}
      </nav>

      <p className="launchpad__announcement" role="status" aria-live="polite">{announcement}</p>

      <section className="launchpad__actions" aria-labelledby="launchpad-actions-heading">
        <div className="launchpad__section-heading">
          <div><span className="launchpad__eyebrow">Start here</span><h2 id="launchpad-actions-heading">Choose your next step</h2></div>
          <button type="button" onClick={() => { openQuickOpen(); setActiveWorkspace("mission-control"); }}>Quick Open</button>
        </div>
        {actionCard(recommendedAction, true)}
        <div className="launchpad__action-grid" aria-label="Other suggested ways to start">
          {suggestedActions.map((action) => actionCard(action))}
        </div>
        <details className="launchpad__more">
          <summary>More options</summary>
          <p>Import, restore, open pinned work, or manage this installation. All options use your existing documents and profiles.</p>
          <div className="launchpad__action-grid">{moreActions.map((action) => actionCard(action))}</div>
        </details>
      </section>
      <div className="launchpad__two-column">
        <details className="launchpad__panel launchpad__advanced" aria-labelledby="launchpad-guide-heading">
          <summary id="launchpad-guide-heading">Tips and preferences (optional)</summary>
          <p>Choose an action above without completing a guide. Preferences apply only to this profile.</p>
          <ol className="launchpad__guide">
            <li><strong>Orient</strong><span>Check profile, storage, graph, and recovery state.</span></li>
            <li><strong>Choose real authority</strong><span>Create, clone, guide, import, restore, or reopen through normal commands.</span></li>
            <li><strong>Inspect exact details</strong><span>Friendly titles lead; IDs, versions, and hashes remain available.</span></li>
          </ol>
          <div className="launchpad__button-row">
            <button type="button" onClick={() => updatePreferences({ completeGuideId: "guide:launchpad-orientation" })}>Mark orientation complete</button>
            <button type="button" onClick={() => updatePreferences({ dismissGuideId: "guide:launchpad-orientation" })}>Dismiss guide</button>
            <button type="button" onClick={() => {
              const next = resetOnboardingDocument(onboarding, new Date().toISOString());
              setOnboarding(next);
              const durable = saveLaunchpadOnboarding(browserStorage(), next);
              setAnnouncement(`Onboarding preferences reset; expert access and user documents were unchanged. ${durable ? "Reset saved for this profile." : "Reset is volatile and was not saved."}`);
            }}>Reset guide</button>
          </div>
          <label className="launchpad__check"><input type="checkbox" checked={onboarding.preferences.reopenPolicy === "last-exact-document"} onChange={(event) => updatePreferences({ reopenPolicy: event.target.checked ? "last-exact-document" : "launchpad" })} /><span>Reopen the last exact document when it still resolves</span></label>
        </details>

        <section className="launchpad__panel" aria-labelledby="launchpad-operator-heading">
          <span className="launchpad__eyebrow">Application health</span>
          <h2 id="launchpad-operator-heading">Storage and updates</h2>
          <p className={operator.recoveryRequired ? "launchpad__status-note launchpad__status-note--warning" : "launchpad__status-note"}>
            {operator.recoveryRequired
              ? "The application cache or update record needs review. This does not by itself mean your saved experiments are damaged."
              : "No application update recovery warning is currently observed."}
          </p>
          <p className="launchpad__status-note">Document storage (IndexedDB check): {offlineObservation.indexedDbStorageAvailable ? "available" : "unavailable or unverified"}.</p>
          <p className="launchpad__status-note">Local profile settings: {offlineObservation.localProfileStorageAvailable ? "available" : "unavailable or unverified"}.</p>
          <div className="launchpad__button-row">
            {installability.status === "install-available" ? <button type="button" onClick={() => void installController.prompt().then(setInstallability)}>Install app</button> : null}
            <button type="button" onClick={() => navigate("offline")}>Open Offline &amp; Updates</button>
          </div>
          <details className="launchpad__advanced">
            <summary>Technical app details</summary>
            <dl className="launchpad__metrics">
              <dt>Install</dt><dd>{installability.status}</dd>
              <dt>Build graph</dt><dd>{operator.buildGraph}</dd>
              <dt>Active controller</dt><dd>{operator.activeControllerGraph ?? "not observed"}</dd>
              <dt>Active ledger</dt><dd>{operator.activeLedgerGraph ?? "not observed"}</dd>
              <dt>Waiting graph</dt><dd>{operator.waitingGraph ?? "none"}</dd>
              <dt>Offline</dt><dd>{offlineStatus.state}</dd>
              <dt>Storage mode</dt><dd>{operator.storageMode}</dd>
              <dt>Update state</dt><dd>{operator.phase.replaceAll("-", " ")}</dd>
              {operator.reasons.map((reason) => <React.Fragment key={reason}><dt>Observation</dt><dd>{reason}</dd></React.Fragment>)}
            </dl>
          </details>
        </section>
      </div>

      <section className="launchpad__panel" aria-labelledby="launchpad-authority-heading">
        <div className="launchpad__section-heading">
          <div><span className="launchpad__eyebrow">Exact details</span><h2 id="launchpad-authority-heading">Authority and version contract</h2></div>
          <button type="button" aria-expanded={onboarding.preferences.showAuthorityDetails} onClick={() => updatePreferences({ showAuthorityDetails: !onboarding.preferences.showAuthorityDetails })}>Toggle exact details</button>
        </div>
        <p>Human-readable labels never replace repository identity. This Launchpad contains projections and commands, not copies of user documents.</p>
        {onboarding.preferences.showAuthorityDetails ? <dl className="launchpad__metrics launchpad__metrics--authority">
          <dt>Product era</dt><dd>{versionAuthority.productEra}</dd>
          <dt>Private package</dt><dd>{versionAuthority.packageVersion}</dd>
          <dt>Application compatibility</dt><dd>{versionAuthority.applicationCompatibilityVersion}</dd>
          <dt>Release version</dt><dd>{versionAuthority.releaseVersion ?? "none — not authorized"}</dd>
          <dt>Profile</dt><dd>{context.profileId}</dd>
          <dt>Storage</dt><dd>{context.storageId}</dd>
          <dt>Repository set</dt><dd>{context.repositoryId}</dd>
          <dt>Workspace/session</dt><dd>{context.workspaceId} / {context.sessionGeneration}</dd>
          <dt>Context hash</dt><dd>{context.contextHash}</dd>
          <dt>Launchpad model hash</dt><dd>{model.modelHash}</dd>
        </dl> : null}
      </section>

      <details className="launchpad__panel launchpad__advanced" aria-labelledby="launchpad-guided-heading">
        <summary id="launchpad-guided-heading">Qualified source details</summary>
        <p>Built-in sources are immutable. Their exact versions and hashes are available here when needed.</p>
        <div className="launchpad__source-grid">{GUIDED_STARTS.slice(0, 6).map((start) => <article key={start.id}>
          <strong>{start.title}</strong><span>{start.sourceKind} · version {start.sourceVersion}</span><code title={start.sourceHash}>{start.sourceHash}</code>
        </article>)}</div>
      </details>
      {commandsOpen ? <div className="launchpad__backdrop" onMouseDown={(event) => event.target === event.currentTarget && setCommandsOpen(false)}>
        <section ref={commandDialogRef} className="launchpad__dialog" role="dialog" aria-modal="true" aria-labelledby="launchpad-command-heading" onKeyDown={(event) => trapLaunchpadDialog(event, commandDialogRef.current, () => setCommandsOpen(false))}>
          <div className="launchpad__section-heading"><h2 id="launchpad-command-heading">Launchpad commands</h2><button type="button" onClick={() => setCommandsOpen(false)}>Close commands</button></div>
          <label><span className="sr-only">Search Launchpad commands</span><input ref={commandInputRef} aria-label="Search Launchpad commands" value={commandQuery} onChange={(event) => setCommandQuery(event.target.value)} /></label>
          <div className="launchpad__command-list">{filteredCommands.map((action) => <button type="button" key={action.id} disabled={!action.available} onClick={() => { setCommandsOpen(false); void execute(action); }}><strong>{action.title}</strong><span>{action.description}</span><code>{action.commandId}</code></button>)}</div>
        </section>
      </div> : null}
    </section>
  );
};

function modeMessage(mode: "blank" | "returning" | "recovery"): string {
  if (mode === "blank") return "No active experiment is ready to continue in this profile. Start a new Scenario or follow a guided example.";
  if (mode === "recovery") return "Some saved work may be recoverable. Review it before starting again.";
  return "Continue your saved work, or begin a new experiment.";
}

function browserStorage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

function graphFromCacheName(cacheName: string | null): string | null {
  const prefix = "physics-sandbox-os-assets-";
  return cacheName?.startsWith(prefix) ? cacheName.slice(prefix.length) : null;
}

function isLaunchpadFormTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

function trapLaunchpadDialog(event: React.KeyboardEvent<HTMLElement>, dialog: HTMLElement | null, close: () => void): void {
  if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
  if (event.key !== "Tab" || !dialog) return;
  const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex='-1'])"));
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) return;
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
