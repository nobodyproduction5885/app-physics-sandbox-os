import React, { useEffect, useMemo, useState } from "react";
import { branchExperimentFromReplay } from "../experiments/lineage/experimentLineage";
import type { TimelineCategory } from "../experiments/timeline/timelineDocument";
import type { EditorSelectionMode } from "../interactions/editor/editorSession";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { useUniverseStudioStore } from "../state/universeStudioStore";
import { loadDocumentIntoLiveUniverse } from "./experimentBridge";
import { frameLabCamera } from "../rendering/canvas/camera";
import type { CameraBookmark } from "../rendering/camera/cameraStory";
import {
  MissionAuthoringPanel,
  ResourceDiagnosticsPanel,
  ScientificAnalysisPanel
} from "./UniverseStudioEvidencePanels";

const VISIBLE_TIMELINE_LIMIT = 200;
const VISIBLE_BODY_LIMIT = 200;

export const UniverseStudioPage: React.FC = () => {
  const document = useUniverseStudioStore((state) => state.document);
  const sourceDocument = useUniverseStudioStore((state) => state.sourceDocument);
  const lineage = useUniverseStudioStore((state) => state.lineage);
  const preview = useUniverseStudioStore((state) => state.preview);
  const latestSnapshot = useUniverseStudioStore((state) => state.latestSnapshot);
  const lastError = useUniverseStudioStore((state) => state.lastError);
  const previewEntry = useUniverseStudioStore((state) => state.previewEntry);
  const previewCheckpoint = useUniverseStudioStore((state) => state.previewCheckpoint);
  const returnToLatest = useUniverseStudioStore((state) => state.returnToLatest);
  const createCheckpoint = useUniverseStudioStore((state) => state.createCheckpoint);
  const renameCheckpoint = useUniverseStudioStore((state) => state.renameCheckpoint);
  const deleteCheckpoint = useUniverseStudioStore((state) => state.deleteCheckpoint);
  const registerLineage = useUniverseStudioStore((state) => state.registerLineage);
  const beginSession = useUniverseStudioStore((state) => state.beginSession);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<TimelineCategory | "all">("all");
  const [checkpointName, setCheckpointName] = useState("Checkpoint");
  const [branchTitle, setBranchTitle] = useState("Timeline branch");

  const visibleEntries = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return (document?.entries ?? [])
      .filter((entry) => category === "all" || entry.category === category)
      .filter((entry) => !query || `${entry.summary} ${entry.bodyIds.join(" ")}`.toLocaleLowerCase().includes(query))
      .slice(-VISIBLE_TIMELINE_LIMIT)
      .reverse();
  }, [category, document?.entries, search]);

  const branch = () => {
    if (!preview || !sourceDocument || !lineage) return;
    const timestamp = Date.now();
    const result = branchExperimentFromReplay(
      sourceDocument,
      lineage,
      preview.replay,
      {
        id: `experiment-branch:${timestamp}`,
        title: branchTitle.trim() || "Timeline branch",
        timelineEntryId: preview.entryId,
        logicalStep: document?.entries.find((entry) => entry.id === preview.entryId)?.logicalStep ?? 0
      }
    );
    loadDocumentIntoLiveUniverse(result.child);
    const live = useUniverseStore.getState();
    if (!live.bodies || !live.simulationSnapshot) return;
    const definition = createLiveSimulationDefinition(live.bodies, live.params, "live-orbital-laboratory");
    beginSession({
      timelineId: `timeline:${result.child.id}`,
      sourceDocument: result.child,
      definition,
      snapshot: live.simulationSnapshot,
      logicalStep: live.stepCount
    }, result.lineage);
    registerLineage(result.lineage);
    setActiveWorkspace("laboratory");
  };

  return (
    <section className="lab-workspace-page universe-studio-page" aria-labelledby="studio-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Record → Rewind → Branch → Edit</span>
          <h2 id="studio-heading">Universe Studio</h2>
          <p>Inspect a bounded deterministic timeline, verify checkpoints, branch without changing the source, and apply atomic multi-body edits.</p>
        </div>
        <button onClick={() => setActiveWorkspace("laboratory")}>Return to laboratory</button>
      </header>

      {lastError ? <p className="mode-warning" role="alert">{lastError}</p> : null}

      <StudioPersistencePanel />

      <div className="universe-studio-grid">
        <section className="studio-card" aria-labelledby="timeline-heading">
          <div className="workspace-page-header compact">
            <div>
              <h3 id="timeline-heading">Timeline</h3>
              <p>{document?.entries.length ?? 0} retained entries; at most {VISIBLE_TIMELINE_LIMIT} render at once.</p>
            </div>
            {preview ? <button onClick={returnToLatest}>Return to latest</button> : null}
          </div>
          <div className="sweep-form">
            <label><span>Search</span><input value={search} onChange={(event) => setSearch(event.target.value)} /></label>
            <label><span>Category</span><select value={category} onChange={(event) => setCategory(event.target.value as TimelineCategory | "all")}>
              <option value="all">All</option>
              <option value="body">Body</option>
              <option value="model">Model</option>
              <option value="selection">Selection</option>
              <option value="maneuver">Maneuver</option>
              <option value="physics-event">Physics event</option>
              <option value="challenge">Challenge</option>
            </select></label>
          </div>
          <ol className="timeline-list" aria-label="Recorded timeline entries">
            {visibleEntries.map((entry) => (
              <li key={entry.id}>
                <button
                  className={preview?.entryId === entry.id ? "timeline-entry is-active" : "timeline-entry"}
                  onClick={() => previewEntry(entry.id)}
                >
                  <strong>{entry.summary}</strong>
                  <span>t={entry.simulationTime.toFixed(6)} · core {entry.coreStep} · {entry.category}</span>
                </button>
              </li>
            ))}
          </ol>
          {visibleEntries.length === 0 ? <p className="workspace-empty-state">No matching retained entries.</p> : null}
        </section>

        <section className="studio-card" aria-labelledby="history-heading">
          <h3 id="history-heading">Checkpoints and lineage</h3>
          <div className="sweep-form">
            <label><span>Checkpoint name</span><input value={checkpointName} maxLength={160} onChange={(event) => setCheckpointName(event.target.value)} /></label>
            <button onClick={() => createCheckpoint(checkpointName)} disabled={!latestSnapshot}>Create checkpoint</button>
          </div>
          <ul className="checkpoint-list" aria-label="Timeline checkpoints">
            {(document?.checkpoints ?? []).map((checkpoint) => (
              <CheckpointRow
                key={checkpoint.id}
                checkpoint={checkpoint}
                active={preview?.checkpointId === checkpoint.id}
                onPreview={() => previewCheckpoint(checkpoint.id)}
                onRename={(name) => renameCheckpoint(checkpoint.id, name)}
                onDelete={() => deleteCheckpoint(checkpoint.id)}
              />
            ))}
          </ul>
          {preview ? (
            <div className="workspace-storage-status" role="status">
              Preview t={preview.replay.snapshot.time.toFixed(6)}, core {preview.replay.snapshot.step}; hash {preview.replay.replayHash}.
              {preview.verification ? ` Checkpoint ${preview.verification.matched ? "verified" : "mismatch"}.` : " Entry replayed exactly."}
            </div>
          ) : <p className="workspace-storage-status">Viewing latest retained state.</p>}
          <div className="sweep-form">
            <label><span>Branch title</span><input value={branchTitle} maxLength={160} onChange={(event) => setBranchTitle(event.target.value)} /></label>
            <button className="workspace-primary-button" disabled={!preview} onClick={branch}>Branch from preview</button>
          </div>
          <LineageTree lineage={lineage} />
        </section>

        <AdvancedEditorPanel />
        <CameraStoryPanel />
        <ScientificAnalysisPanel />
        <MissionAuthoringPanel />
        <ResourceDiagnosticsPanel />
      </div>
    </section>
  );
};

const StudioPersistencePanel: React.FC = () => {
  const storageKind = useUniverseStudioStore((state) => state.storageKind);
  const durable = useUniverseStudioStore((state) => state.durable);
  const status = useUniverseStudioStore((state) => state.persistenceStatus);
  const duration = useUniverseStudioStore((state) => state.lastSaveDurationMs);
  const estimate = useUniverseStudioStore((state) => state.storageEstimate);
  const stored = useUniverseStudioStore((state) => state.storedSessions);
  const recoveryCandidate = useUniverseStudioStore((state) => state.recoveryCandidate);
  const saveSession = useUniverseStudioStore((state) => state.saveSession);
  const recoverSession = useUniverseStudioStore((state) => state.recoverSession);
  const dismissRecovery = useUniverseStudioStore((state) => state.dismissRecovery);
  const listStoredSessions = useUniverseStudioStore((state) => state.listStoredSessions);
  const archiveCurrentSession = useUniverseStudioStore((state) => state.archiveCurrentSession);
  const deleteCurrentSession = useUniverseStudioStore((state) => state.deleteCurrentSession);

  return (
    <section className="studio-card workspace-storage-status" aria-labelledby="studio-storage-heading">
      <div className="workspace-page-header compact">
        <div>
          <h3 id="studio-storage-heading">Studio recovery</h3>
          <p role="status">
            {durable ? "Durable IndexedDB" : "Volatile memory only"} · {storageKind} · {status}
            {duration === null ? "" : ` · last save ${duration.toFixed(1)} ms`}
            {estimate.usage === null ? "" : ` · ${estimate.usage.toLocaleString()} bytes used`}
          </p>
        </div>
        <div className="button-row">
          <button onClick={() => void saveSession()} disabled={status === "saving"}>Save Studio now</button>
          {recoveryCandidate ? <>
            <button onClick={() => void recoverSession()}>Recover saved state</button>
            <button onClick={dismissRecovery}>Dismiss recovery</button>
          </> : null}
          <button onClick={() => void listStoredSessions()}>Discover sessions</button>
          <button onClick={() => void archiveCurrentSession(true)}>Archive</button>
          <button onClick={() => void deleteCurrentSession()}>Delete saved copy</button>
        </div>
      </div>
      {!durable ? <p className="mode-warning">This Studio session will not survive reload. Export remains available from the experiment workspace.</p> : null}
      {recoveryCandidate ? (
        <p className="mode-warning" role="status">
          Recoverable Studio state found from {new Date(recoveryCandidate.updatedAt).toLocaleString()}. It has not replaced this session; choose Recover saved state or Dismiss recovery.
        </p>
      ) : null}
      {stored.length > 0 ? (
        <ul aria-label="Persisted Studio sessions">
          {stored.map((session) => (
            <li key={session.id}>{session.title} · {session.timeline.entries.length} timeline entries · {session.lineage.nodes.length} lineage nodes{session.archived ? " · archived" : ""}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
};

interface CheckpointRowProps {
  checkpoint: NonNullable<ReturnType<typeof useUniverseStudioStore.getState>["document"]>["checkpoints"][number];
  active: boolean;
  onPreview: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}

const CheckpointRow: React.FC<CheckpointRowProps> = ({
  checkpoint,
  active,
  onPreview,
  onRename,
  onDelete
}) => {
  const [name, setName] = useState(checkpoint.name);
  return (
    <li className={active ? "checkpoint-row is-active" : "checkpoint-row"}>
      <button onClick={onPreview}>Inspect {checkpoint.name}</button>
      <span>t={checkpoint.simulationTime.toFixed(6)} · {checkpoint.replayHash}</span>
      <label><span className="sr-only">Rename {checkpoint.name}</span><input value={name} maxLength={160} onChange={(event) => setName(event.target.value)} /></label>
      <button onClick={() => onRename(name)}>Rename</button>
      <button onClick={onDelete}>Delete</button>
    </li>
  );
};

const LineageTree: React.FC<{
  lineage: ReturnType<typeof useUniverseStudioStore.getState>["lineage"];
}> = ({ lineage }) => {
  if (!lineage) return <p className="workspace-empty-state">No lineage session.</p>;
  const parentById = new Map(
    lineage.nodes.map((node) => [node.experimentId, node.parentExperimentId])
  );
  const depth = (experimentId: string): number => {
    let count = 0;
    let current = parentById.get(experimentId) ?? null;
    while (current !== null && count < lineage.nodes.length) {
      count += 1;
      current = parentById.get(current) ?? null;
    }
    return count;
  };
  return (
    <ul className="lineage-tree" aria-label="Experiment lineage">
      {lineage.nodes.map((node) => (
        <li key={node.experimentId} style={{ paddingInlineStart: `${depth(node.experimentId) * 1.25}rem` }}>
          <strong>{node.title}</strong>
          <span>{node.parentExperimentId ? `child of ${node.parentExperimentId}` : "root experiment"}</span>
        </li>
      ))}
    </ul>
  );
};

const AdvancedEditorPanel: React.FC = () => {
  const bodies = useUniverseStore((state) => state.bodies ?? []);
  const playing = useUniverseStore((state) => state.playing);
  const session = useUniverseStore((state) => state.editorSession);
  const editorError = useUniverseStore((state) => state.editorError);
  const setEditorSelection = useUniverseStore((state) => state.setEditorSelection);
  const selectBodiesInRectangle = useUniverseStore((state) => state.selectBodiesInRectangle);
  const applyGroupOperation = useUniverseStore((state) => state.applyGroupOperation);
  const applyAdvancedGroupOperation = useUniverseStore((state) => state.applyAdvancedGroupOperation);
  const copySelectedBodies = useUniverseStore((state) => state.copySelectedBodies);
  const pasteSelectedBodies = useUniverseStore((state) => state.pasteSelectedBodies);
  const duplicateSelectedBodies = useUniverseStore((state) => state.duplicateSelectedBodies);
  const deleteSelectedBodies = useUniverseStore((state) => state.deleteSelectedBodies);
  const setSelectedBodiesLocked = useUniverseStore((state) => state.setSelectedBodiesLocked);
  const namedSelections = useUniverseStudioStore((state) => state.namedSelections);
  const saveNamedSelection = useUniverseStudioStore((state) => state.saveNamedSelection);
  const deleteNamedSelection = useUniverseStudioStore((state) => state.deleteNamedSelection);
  const [selectionMode, setSelectionMode] = useState<EditorSelectionMode>("replace");
  const [selectionName, setSelectionName] = useState("Selected bodies");
  const [rectangle, setRectangle] = useState({ minX: -10, minY: -10, maxX: 10, maxY: 10 });
  const [delta, setDelta] = useState({ x: 1, y: 0 });
  const [scaleFactor, setScaleFactor] = useState(1.1);
  const [formationRadius, setFormationRadius] = useState(10);
  const [formationSpacing, setFormationSpacing] = useState(5);
  const disabled = playing;
  const locked = new Set(session.lockedBodyIds);

  return (
    <section className="studio-card studio-editor" aria-labelledby="advanced-editor-heading">
      <h3 id="advanced-editor-heading">Advanced group editor</h3>
      <p>{session.selectedBodyIds.length} selected; {session.lockedBodyIds.length} editor-locked. Pause before physics edits.</p>
      {editorError ? <p role="alert" className="mode-warning">{editorError}</p> : null}
      <fieldset disabled={disabled}>
        <legend>Selection</legend>
        <label><span>Mode</span><select value={selectionMode} onChange={(event) => setSelectionMode(event.target.value as EditorSelectionMode)}>
          <option value="replace">Replace</option><option value="add">Add</option><option value="subtract">Subtract</option><option value="toggle">Toggle</option>
        </select></label>
        <div className="body-selection-list">
          {bodies.slice(0, VISIBLE_BODY_LIMIT).map((body) => (
            <label key={body.id}>
              <input
                type="checkbox"
                checked={session.selectedBodyIds.includes(body.id)}
                onChange={() => setEditorSelection([body.id], "toggle")}
              />
              <span>{body.id}{locked.has(body.id) ? " (locked)" : ""}</span>
            </label>
          ))}
        </div>
        {bodies.length > VISIBLE_BODY_LIMIT ? <p>Showing the first {VISIBLE_BODY_LIMIT} of {bodies.length} bodies.</p> : null}
        <div className="rectangle-controls">
          {(["minX", "minY", "maxX", "maxY"] as const).map((key) => (
            <label key={key}><span>{key}</span><input type="number" value={rectangle[key]} onChange={(event) => setRectangle((current) => ({ ...current, [key]: Number(event.target.value) }))} /></label>
          ))}
          <button onClick={() => selectBodiesInRectangle({ start: { x: rectangle.minX, y: rectangle.minY }, end: { x: rectangle.maxX, y: rectangle.maxY } }, selectionMode)}>Select rectangle</button>
        </div>
      </fieldset>
      <fieldset>
        <legend>Named selections (editor metadata)</legend>
        <label><span>Name</span><input value={selectionName} maxLength={160} onChange={(event) => setSelectionName(event.target.value)} /></label>
        <button
          disabled={session.selectedBodyIds.length === 0 || !selectionName.trim()}
          onClick={() => saveNamedSelection({
            schemaVersion: 1,
            id: `named-selection:${Date.now()}`,
            name: selectionName.trim(),
            bodyIds: [...session.selectedBodyIds],
            createdAt: new Date().toISOString()
          })}
        >Save named selection</button>
        <ul aria-label="Named body selections">
          {namedSelections.map((selection) => (
            <li key={selection.id}>
              <button onClick={() => setEditorSelection(selection.bodyIds, "replace")}>{selection.name} ({selection.bodyIds.length})</button>
              <button onClick={() => deleteNamedSelection(selection.id)}>Delete {selection.name}</button>
            </li>
          ))}
        </ul>
      </fieldset>
      <fieldset disabled={disabled || session.selectedBodyIds.length === 0}>
        <legend>Atomic operation</legend>
        <label><span>X</span><input type="number" step="any" value={delta.x} onChange={(event) => setDelta((current) => ({ ...current, x: Number(event.target.value) }))} /></label>
        <label><span>Y</span><input type="number" step="any" value={delta.y} onChange={(event) => setDelta((current) => ({ ...current, y: Number(event.target.value) }))} /></label>
        <label><span>Scale factor</span><input type="number" min="0.000001" step="any" value={scaleFactor} onChange={(event) => setScaleFactor(Number(event.target.value))} /></label>
        <label><span>Formation radius</span><input type="number" min="0.000001" step="any" value={formationRadius} onChange={(event) => setFormationRadius(Number(event.target.value))} /></label>
        <label><span>Line spacing</span><input type="number" min="0" step="any" value={formationSpacing} onChange={(event) => setFormationSpacing(Number(event.target.value))} /></label>
        <div className="button-row">
          <button onClick={() => applyGroupOperation({ type: "translate", delta })}>Move group</button>
          <button onClick={() => applyGroupOperation({ type: "velocity-offset", delta })}>Offset velocity</button>
          <button onClick={() => applyGroupOperation({ type: "impulse", impulse: delta })}>Apply impulse</button>
          <button onClick={() => applyGroupOperation({ type: "set-fixed", fixed: true })}>Fix bodies</button>
          <button onClick={() => applyGroupOperation({ type: "set-fixed", fixed: false })}>Release bodies</button>
          <button onClick={() => applyGroupOperation({ type: "set-absorber", absorber: true })}>Make absorbers</button>
          <button onClick={() => applyGroupOperation({ type: "set-absorber", absorber: false })}>Clear absorbers</button>
          <button onClick={() => applyGroupOperation({ type: "scale-mass", factor: scaleFactor })}>Scale mass</button>
          <button onClick={() => applyGroupOperation({ type: "scale-radius", factor: scaleFactor })}>Scale radius</button>
        </div>
        <div className="button-row">
          <button onClick={() => applyAdvancedGroupOperation({ type: "align-horizontal" })}>Align horizontal</button>
          <button onClick={() => applyAdvancedGroupOperation({ type: "align-vertical" })}>Align vertical</button>
          <button onClick={() => applyAdvancedGroupOperation({ type: "distribute-horizontal" })}>Distribute horizontal</button>
          <button onClick={() => applyAdvancedGroupOperation({ type: "distribute-vertical" })}>Distribute vertical</button>
          <button onClick={() => applyAdvancedGroupOperation({ type: "arrange-line", spacing: formationSpacing, angleRadians: 0 })}>Arrange line</button>
          <button onClick={() => applyAdvancedGroupOperation({ type: "arrange-ring", center: { x: 0, y: 0 }, radius: formationRadius, phaseRadians: 0 })}>Arrange ring</button>
          <button
            disabled={bodies.length < 2}
            onClick={() => applyAdvancedGroupOperation({
              type: "orbit-ring",
              primaryBodyId: bodies[0]?.id ?? "",
              radius: formationRadius,
              phaseRadians: 0,
              clockwise: false
            })}
          >Newtonian orbit ring</button>
          <button disabled={session.selectedBodyIds.length !== 2} onClick={() => applyAdvancedGroupOperation({ type: "binary-balance" })}>Balance binary</button>
        </div>
        <p className="workspace-storage-status">Orbit helpers assume positive inverse-square gravity, zero softening, zero drag, and no active thrust. They become unavailable when those assumptions fail.</p>
        <div className="button-row">
          <button onClick={() => setSelectedBodiesLocked(true)}>Lock editing</button>
          <button onClick={() => setSelectedBodiesLocked(false)}>Unlock editing</button>
          <button onClick={() => copySelectedBodies()}>Copy</button>
          <button onClick={pasteSelectedBodies} disabled={!session.clipboard}>Paste</button>
          <button onClick={duplicateSelectedBodies}>Duplicate</button>
          <button onClick={deleteSelectedBodies}>Delete</button>
        </div>
      </fieldset>
    </section>
  );
};

const CameraStoryPanel: React.FC = () => {
  const bodies = useUniverseStore((state) => state.bodies ?? []);
  const viewport = useUniverseStore((state) => state.viewport);
  const selectedBodyIds = useUniverseStore((state) => state.editorSession.selectedBodyIds);
  const followMode = useUniverseStore((state) => state.cameraFollowMode);
  const followTargetId = useUniverseStore((state) => state.cameraFollowTargetId);
  const setViewport = useUniverseStore((state) => state.setViewport);
  const setCameraFollow = useUniverseStore((state) => state.setCameraFollow);
  const setEditorSelection = useUniverseStore((state) => state.setEditorSelection);
  const visualPreset = useLaboratoryUiStore((state) => state.visualPreset);
  const applyVisualPreset = useLaboratoryUiStore((state) => state.applyVisualPreset);
  const presentationMode = useLaboratoryUiStore((state) => state.presentationMode);
  const togglePresentationMode = useLaboratoryUiStore((state) => state.togglePresentationMode);
  const bookmarks = useUniverseStudioStore((state) => state.cameraBookmarks);
  const stories = useUniverseStudioStore((state) => state.stories);
  const upsertCameraBookmark = useUniverseStudioStore((state) => state.upsertCameraBookmark);
  const deleteCameraBookmark = useUniverseStudioStore((state) => state.deleteCameraBookmark);
  const upsertStory = useUniverseStudioStore((state) => state.upsertStory);
  const deleteStory = useUniverseStudioStore((state) => state.deleteStory);
  const [bookmarkName, setBookmarkName] = useState("Camera view");
  const [storyTitle, setStoryTitle] = useState("Scientific story");
  const [storyIndex, setStoryIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const activeStory = stories[0] ?? null;

  const applyBookmark = (bookmark: CameraBookmark) => {
    setViewport({
      zoom: bookmark.zoom,
      panX: -bookmark.center.x * bookmark.zoom,
      panY: -bookmark.center.y * bookmark.zoom
    });
    setCameraFollow(bookmark.followMode, bookmark.targetId);
    setEditorSelection(bookmark.selectedBodyIds, "replace");
    if (bookmark.overlayPreset !== "custom") applyVisualPreset(bookmark.overlayPreset);
  };

  useEffect(() => {
    if (!playing || !activeStory || activeStory.steps.length === 0) return;
    const step = activeStory.steps[Math.min(storyIndex, activeStory.steps.length - 1)];
    const bookmark = bookmarks.find((candidate) => candidate.id === step.cameraBookmarkId);
    if (bookmark) applyBookmark(bookmark);
    const duration = reducedMotion || activeStory.reducedMotion ? 0 : step.durationMs;
    const timer = globalThis.setTimeout(() => {
      setStoryIndex((current) => {
        if (current + 1 >= activeStory.steps.length) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, Math.max(1, duration));
    return () => globalThis.clearTimeout(timer);
  }, [activeStory, bookmarks, playing, reducedMotion, storyIndex]);

  const frame = (points: readonly { x: number; y: number }[]) => {
    const camera = frameLabCamera(
      points,
      {
        width: Math.max(320, typeof window === "undefined" ? 960 : window.innerWidth * 0.65),
        height: Math.max(240, typeof window === "undefined" ? 640 : window.innerHeight * 0.65)
      },
      { center: { x: -viewport.panX / viewport.zoom, y: -viewport.panY / viewport.zoom }, zoom: viewport.zoom }
    );
    setCameraFollow("none");
    setViewport({ zoom: camera.zoom, panX: -camera.center.x * camera.zoom, panY: -camera.center.y * camera.zoom });
  };

  const saveBookmark = () => {
    const createdAt = new Date().toISOString();
    upsertCameraBookmark({
      schemaVersion: 1,
      id: `camera-bookmark:${Date.now()}`,
      name: bookmarkName.trim() || "Camera view",
      center: { x: -viewport.panX / viewport.zoom, y: -viewport.panY / viewport.zoom },
      zoom: viewport.zoom,
      followMode,
      targetId: followTargetId,
      overlayPreset: visualPreset,
      selectedBodyIds: [...selectedBodyIds],
      createdAt
    });
  };

  const createStory = () => {
    const timestamp = new Date().toISOString();
    upsertStory({
      schemaVersion: 1,
      id: `story:${Date.now()}`,
      title: storyTitle.trim() || "Scientific story",
      reducedMotion,
      steps: bookmarks.map((bookmark, index) => ({
        id: `story-step:${index}:${bookmark.id}`,
        title: bookmark.name,
        checkpointId: null,
        eventId: null,
        cameraBookmarkId: bookmark.id,
        note: `Camera-only story step for ${bookmark.name}.`,
        selectedBodyIds: [...bookmark.selectedBodyIds],
        overlayPreset: bookmark.overlayPreset,
        comparisonId: null,
        durationMs: reducedMotion ? 0 : 1_500,
        transition: reducedMotion ? "cut" : "ease"
      })),
      createdAt: timestamp,
      updatedAt: timestamp
    });
    setStoryIndex(0);
  };

  return (
    <section className="studio-card" aria-labelledby="camera-story-heading">
      <h3 id="camera-story-heading">Camera and scientific story</h3>
      <p>Camera state is presentation metadata and never changes world-space physics.</p>
      <div className="button-row">
        <button onClick={() => frame(bodies.map((body) => body.position))}>Frame all</button>
        <button onClick={() => frame(bodies.filter((body) => selectedBodyIds.includes(body.id)).map((body) => body.position))} disabled={selectedBodyIds.length === 0}>Frame selected</button>
        <button onClick={() => setCameraFollow("body", selectedBodyIds[0] ?? null)} disabled={selectedBodyIds.length !== 1}>Follow body</button>
        <button onClick={() => setCameraFollow("center-of-mass")}>Follow center of mass</button>
        <button onClick={() => setCameraFollow("barycenter")} disabled={selectedBodyIds.length === 0}>Follow selected barycenter</button>
        <button onClick={() => setCameraFollow("comparison-target", selectedBodyIds[0] ?? null)} disabled={selectedBodyIds.length !== 1}>Follow comparison target</button>
        <button onClick={() => setCameraFollow("none")}>Stop follow</button>
      </div>
      <label><span>Bookmark name</span><input value={bookmarkName} maxLength={160} onChange={(event) => setBookmarkName(event.target.value)} /></label>
      <button onClick={saveBookmark}>Save camera bookmark</button>
      <ul aria-label="Camera bookmarks">
        {bookmarks.map((bookmark) => (
          <li key={bookmark.id}>
            <button onClick={() => applyBookmark(bookmark)}>{bookmark.name} · {bookmark.followMode}</button>
            <button onClick={() => deleteCameraBookmark(bookmark.id)}>Delete {bookmark.name}</button>
          </li>
        ))}
      </ul>
      <label><span>Story title</span><input value={storyTitle} maxLength={160} onChange={(event) => setStoryTitle(event.target.value)} /></label>
      <label><input type="checkbox" checked={reducedMotion} onChange={(event) => setReducedMotion(event.target.checked)} /> Reduced motion</label>
      <div className="button-row">
        <button onClick={createStory} disabled={bookmarks.length === 0}>Create story from bookmarks</button>
        <button onClick={() => setPlaying((value) => !value)} disabled={!activeStory}>{playing ? "Pause story" : "Play story"}</button>
        <button onClick={() => setStoryIndex((value) => Math.max(0, value - 1))} disabled={!activeStory}>Previous</button>
        <button onClick={() => setStoryIndex((value) => Math.min((activeStory?.steps.length ?? 1) - 1, value + 1))} disabled={!activeStory}>Next</button>
        <button onClick={() => { setPlaying(false); setStoryIndex(0); }}>Exit story</button>
        <button onClick={togglePresentationMode}>{presentationMode ? "Exit presentation" : "Enter presentation"}</button>
        <button onClick={captureHighResolutionViewport}>Capture 2× PNG</button>
      </div>
      {activeStory ? <p role="status">{activeStory.title}: step {Math.min(storyIndex + 1, activeStory.steps.length)} of {activeStory.steps.length}.</p> : null}
      {activeStory ? <button onClick={() => deleteStory(activeStory.id)}>Delete story</button> : null}
    </section>
  );
};

function captureHighResolutionViewport(): void {
  const source = document.querySelector<HTMLCanvasElement>("canvas.viewport-canvas");
  if (!source) return;
  const target = document.createElement("canvas");
  target.width = Math.max(1, source.width * 2);
  target.height = Math.max(1, source.height * 2);
  const context = target.getContext("2d");
  if (!context) return;
  context.drawImage(source, 0, 0, target.width, target.height);
  target.toBlob((blob) => {
    if (!blob) return;
    const anchor = document.createElement("a");
    anchor.href = URL.createObjectURL(blob);
    anchor.download = "orbital-laboratory-presentation-2x.png";
    anchor.click();
    URL.revokeObjectURL(anchor.href);
  }, "image/png");
}
