import React, { useMemo, useState } from "react";
import { challengeCatalog } from "../challenges/catalog/challengeCatalog";
import {
  challengeToBuiltInMission,
  createMissionPack,
  duplicateBuiltInMission,
  parseMissionPackText,
  serializeMissionPack,
  updateAuthoredMission
} from "../challenges/authoring/missionAuthoring";
import { validateMissionDocument, type MissionDocument } from "../challenges/model/missionDocument";
import type { MissionCondition } from "../challenges/model/missionCondition";
import { createExperimentDocument } from "../experiments/model/experimentDocument";
import { resourceDiagnostics } from "../diagnostics/resourceDiagnostics";
import { calculateAdvancedOrbitalOverlays } from "../mathematics/orbital/advancedOverlays";
import {
  alignTrajectorySeries,
  segmentTrajectoryRows,
  trajectoryTimeX,
  trajectorySeriesToCsv,
  type TrajectoryMetric,
  type TrajectorySample,
  type TrajectoryEventMarker
} from "../measurements/trajectory/trajectorySeries";
import {
  comparisonSeries,
  useComparisonAnalysisStore
} from "../comparisons/analysis/comparisonAnalysisStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { useUniverseStudioStore } from "../state/universeStudioStore";
import { downloadPortableText, loadDocumentIntoLiveUniverse } from "./experimentBridge";
import type { Body } from "../physics/types";
import type { TimelineDocument } from "../experiments/timeline/timelineDocument";

const METRICS: Array<{ id: TrajectoryMetric; label: string }> = [
  { id: "position-x", label: "X position" }, { id: "position-y", label: "Y position" },
  { id: "velocity-x", label: "X velocity" }, { id: "velocity-y", label: "Y velocity" },
  { id: "speed", label: "Speed" }, { id: "separation", label: "Pair separation" },
  { id: "kinetic-energy", label: "Kinetic energy" }, { id: "potential-energy", label: "Potential energy" },
  { id: "total-energy", label: "Total energy" }, { id: "angular-momentum", label: "Angular momentum" },
  { id: "energy-drift", label: "Energy drift" }, { id: "closest-approach", label: "Closest approach" },
  { id: "position-divergence", label: "Position divergence" }, { id: "velocity-divergence", label: "Velocity divergence" }
];

export const ScientificAnalysisPanel: React.FC = () => {
  const bodies = useUniverseStore((state) => state.bodies ?? []);
  const params = useUniverseStore((state) => state.params);
  const simulationTime = useUniverseStore((state) => state.simulationTime);
  const snapshot = useUniverseStore((state) => state.simulationSnapshot);
  const simulationEvents = useUniverseStore((state) => state.simulationEvents);
  const selectedBodyIds = useUniverseStore((state) => state.editorSession.selectedBodyIds);
  const comparisonAnalysis = useComparisonAnalysisStore((state) => state.document);
  const previewTimelineEntry = useUniverseStudioStore((state) => state.previewEntry);
  const returnToLatestTimeline = useUniverseStudioStore((state) => state.returnToLatest);
  const [metric, setMetric] = useState<TrajectoryMetric>("speed");
  const [bodyId, setBodyId] = useState("");
  const [pairId, setPairId] = useState("");
  const [manualSnapshot, setManualSnapshot] = useState<string | null>(null);
  const [eventNavigationStatus, setEventNavigationStatus] = useState<string | null>(null);
  const [selectedEventMarkerId, setSelectedEventMarkerId] = useState<string | null>(null);
  const [cursor, setCursor] = useState(0);
  const [visibleCount, setVisibleCount] = useState(100);

  const orderedBodies = useMemo(
    () => [...bodies].sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id)),
    [bodies]
  );
  const selected = bodies.find((body) => body.id === bodyId) ??
    bodies.find((body) => body.id === selectedBodyIds[0]) ?? orderedBodies[1] ?? orderedBodies[0];
  const pair = bodies.find((body) => body.id === pairId) ??
    orderedBodies.find((body) => body.id !== selected?.id);
  const overlays = useMemo(() => {
    if (!orderedBodies[0] || !orderedBodies[1]) return null;
    try {
      return calculateAdvancedOrbitalOverlays(
        bodies,
        orderedBodies[0].id,
        orderedBodies[1].id,
        params
      );
    } catch {
      return null;
    }
  }, [bodies, orderedBodies, params]);

  const alignment = useMemo(() => {
    if (!comparisonAnalysis) return { rows: [], error: "Run an independent Control / Variant comparison to create trajectory evidence." };
    const control = comparisonSeries(comparisonAnalysis, metric, "control");
    const variant = comparisonSeries(comparisonAnalysis, metric, "variant");
    if (!control || !variant) return { rows: [], error: `Metric '${metric}' is not retained for this comparison execution.` };
    try {
      return {
        rows: alignTrajectorySeries(control, variant, {
          allowInterpolation: true,
          maximumInterpolationGap: 1,
          discontinuityTimes: comparisonAnalysis.eventMarkers.map((marker) => marker.simulationTime)
        }),
        error: null
      };
    } catch (error) {
      return { rows: [], error: error instanceof Error ? error.message : String(error) };
    }
  }, [comparisonAnalysis, metric]);
  const aligned = alignment.rows;
  const visible = aligned.slice(-visibleCount);
  const activePoint = visible[Math.min(cursor, Math.max(0, visible.length - 1))];

  const captureManualSnapshot = () => {
    const measurement = measureMetric(metric, selected, pair, params.G, snapshot, simulationEvents);
    setManualSnapshot(`Manual snapshot only — t=${simulationTime.toFixed(6)}, ${metric} ${formatEstimate(measurement.value)} ${measurement.unit}, ${measurement.reliability}. It is not a Control or Variant arm.`);
  };

  const exportCsv = () => {
    const csv = trajectorySeriesToCsv(aligned, {
      comparisonId: comparisonAnalysis?.comparisonId ?? "comparison:unavailable",
      controlExperimentId: comparisonAnalysis?.controlExperimentId ?? "experiment:unavailable",
      variantExperimentId: comparisonAnalysis?.variantExperimentId ?? "experiment:unavailable",
      executionId: comparisonAnalysis?.latestExecutionId ?? "execution:unavailable",
      metric,
      eventMarkers: comparisonAnalysis?.eventMarkers ?? []
    });
    downloadPortableText(csv, "trajectory-comparison.csv", "text/csv");
  };

  const navigateToTime = (time: number) => {
    if (visible.length === 0) return;
    let closest = 0;
    for (let index = 1; index < visible.length; index += 1) {
      if (Math.abs(visible[index].simulationTime - time) < Math.abs(visible[closest].simulationTime - time)) closest = index;
    }
    setCursor(closest);
  };

  const navigateToEvent = (marker: TrajectoryEventMarker) => {
    setSelectedEventMarkerId(marker.id);
    navigateToTime(marker.simulationTime);
    const sourceEventId = marker.id.replace(/^(control|variant):/, "");
    const matchingEntry = findMatchingStudioEventEntry(useUniverseStudioStore.getState().document, marker);
    const comparisonPreview = `Previewing retained ${marker.source} comparison event ${marker.id} at exact t=${marker.simulationTime.toFixed(6)} from ${marker.executionId}.`;
    if (matchingEntry) {
      previewTimelineEntry(matchingEntry.id);
      setEventNavigationStatus(`${comparisonPreview} Matching Studio timeline event ${sourceEventId} was replayed in detached preview; the latest retained state is unchanged.`);
    } else {
      returnToLatestTimeline();
      setEventNavigationStatus(`${comparisonPreview} It has no matching live Studio entry; the comparison-event timeline remains detached and the latest retained state is unchanged.`);
    }
  };

  return (
    <section className="studio-card" aria-labelledby="scientific-analysis-heading">
      <h3 id="scientific-analysis-heading">Advanced orbital evidence and trajectory time</h3>
      {overlays ? (
        <div className="workspace-storage-status">
          <strong>{overlays.primaryId} / {overlays.secondaryId}</strong> · separation {overlays.separation.toPrecision(6)} LU · mass ratio {overlays.massRatio.toExponential(3)}
          <p>Hill: {formatEstimate(overlays.hillSphere.value)} ({overlays.hillSphere.reliability}) — {overlays.hillSphere.explanation}</p>
          <p>Sphere of influence: {formatEstimate(overlays.sphereOfInfluence.value)} ({overlays.sphereOfInfluence.reliability}) — {overlays.sphereOfInfluence.explanation}</p>
          <p>L1–L5: {overlays.lagrange.reliability}; root tolerance {overlays.lagrange.tolerance}. {overlays.lagrange.explanation}</p>
          <p>Rotating-frame evidence: radial {overlays.lagrange.frame.radialVelocity.toPrecision(5)} LU/TU; tangential {overlays.lagrange.frame.tangentialVelocity.toPrecision(5)} LU/TU; expected circular {formatEstimate(overlays.lagrange.frame.expectedCircularSpeed)} LU/TU; radial ratio {formatEstimate(overlays.lagrange.frame.radialSpeedRatio)}; speed error {formatEstimate(overlays.lagrange.frame.circularSpeedError)}; third-body ratio {overlays.lagrange.frame.thirdBodySignificance.toExponential(3)}.</p>
          <p>Collision threshold {overlays.collisionThreshold.toPrecision(6)} LU; selected-pair separation {overlays.selectedPairSeparation.toPrecision(6)} LU.</p>
        </div>
      ) : <p className="mode-warning">Advanced two-primary overlays are unavailable until two distinct finite bodies exist.</p>}
      <ul aria-label="Scientific path taxonomy">
        <li>Historical trail — retained live samples.</li><li>Replayed history — deterministic timeline reconstruction.</li>
        <li>Numerical prediction — finite-step integration, not analytic truth.</li><li>Analytic osculating orbit — instantaneous Newtonian approximation.</li>
        <li>Control trajectory — recorded Control arm.</li><li>Variant trajectory — recorded Variant arm.</li>
      </ul>
      <div className="sweep-form">
        <label><span>Metric</span><select value={metric} onChange={(event) => setMetric(event.target.value as TrajectoryMetric)}>{METRICS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
        <label><span>Manual body</span><select value={selected?.id ?? ""} onChange={(event) => setBodyId(event.target.value)}>{bodies.map((body) => <option key={body.id} value={body.id}>{body.id}</option>)}</select></label>
        <label><span>Manual pair</span><select value={pair?.id ?? ""} onChange={(event) => setPairId(event.target.value)}>{bodies.filter((body) => body.id !== selected?.id).map((body) => <option key={body.id} value={body.id}>{body.id}</option>)}</select></label>
        <button onClick={captureManualSnapshot}>Capture manual snapshot at t={simulationTime.toFixed(3)}</button>
        <button onClick={exportCsv} disabled={aligned.length === 0}>Export aligned CSV</button>
        <button onClick={() => { setVisibleCount(100); setCursor(0); }}>Reset range</button>
      </div>
      {comparisonAnalysis ? <p className="workspace-storage-status" role="status">Comparison {comparisonAnalysis.comparisonId}; Control experiment {comparisonAnalysis.controlExperimentId}; Variant experiment {comparisonAnalysis.variantExperimentId}; ordered bodies {comparisonAnalysis.selectedBodyIds.join(" → ")}; execution {comparisonAnalysis.latestExecutionId}.</p> : null}
      {manualSnapshot ? <p className="workspace-storage-status" role="status">{manualSnapshot}</p> : null}
      {alignment.error ? <p role="alert" className="mode-warning">{alignment.error}</p> : null}
      <label><span>Visible retained points: {visibleCount}</span><input type="range" min="10" max="2000" value={visibleCount} onChange={(event) => setVisibleCount(Number(event.target.value))} /></label>
      <TrajectoryChart rows={visible} eventMarkers={comparisonAnalysis?.eventMarkers ?? []} />
      <label><span>Synchronized cursor</span><input aria-label="Synchronized chart cursor" type="range" min="0" max={Math.max(0, visible.length - 1)} value={Math.min(cursor, Math.max(0, visible.length - 1))} onChange={(event) => setCursor(Number(event.target.value))} /></label>
      {activePoint ? (
        <p role="status">t={activePoint.simulationTime}: Control {formatEstimate(activePoint.control.value)}, Variant {formatEstimate(activePoint.variant.value)}; {activePoint.alignment}; {activePoint.control.unit}. Sources {activePoint.control.executionId} / {activePoint.variant.executionId}.</p>
      ) : <p className="workspace-empty-state">Run Control and Variant independently in the Comparison workspace. Exact timestamps align directly; interpolation is disclosed and gaps over 1 TU remain unavailable.</p>}
      {eventNavigationStatus ? <p role="status" className="workspace-storage-status">{eventNavigationStatus}</p> : null}
      <ul aria-label="Retained event navigation">
        {(comparisonAnalysis?.eventMarkers ?? []).slice(-10).map((event) => (
          <li key={event.id}><button aria-pressed={selectedEventMarkerId === event.id} onClick={() => navigateToEvent(event)}>{event.label} at t={event.simulationTime.toFixed(6)}</button></li>
        ))}
      </ul>
    </section>
  );
};

export function findMatchingStudioEventEntry(
  document: TimelineDocument | null,
  marker: TrajectoryEventMarker
) {
  const sourceEventId = marker.id.replace(/^(control|variant):/, "");
  return document?.entries.find(
    (entry) => entry.kind === "event" && entry.event.id === sourceEventId &&
      entry.simulationTime === marker.simulationTime &&
      coreEventTypeFor(marker.eventType) === entry.event.type &&
      sameOrderedIds([...entry.event.involvedBodyIds].sort(), [...marker.bodyIds].sort())
  );
}

function coreEventTypeFor(type: TrajectoryEventMarker["eventType"]): string {
  if (type === "body-created") return "body-creation";
  if (type === "body-deleted") return "body-deletion";
  return type;
}

function sameOrderedIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

export const TrajectoryChart: React.FC<{ rows: ReturnType<typeof alignTrajectorySeries>; eventMarkers?: readonly TrajectoryEventMarker[] }> = ({ rows, eventMarkers = [] }) => {
  const segmentation = { maximumGap: 1, discontinuityTimes: eventMarkers.map((marker) => marker.simulationTime) };
  const controlSegments = segmentTrajectoryRows(rows, "control", segmentation);
  const variantSegments = segmentTrajectoryRows(rows, "variant", segmentation);
  const values = [...controlSegments, ...variantSegments].flatMap((segment) => segment.map((point) => point.value));
  if (values.length === 0) return <p className="workspace-empty-state">No comparable chart points.</p>;
  const minimum = Math.min(...values);
  const maximum = Math.max(...values);
  const extent = Math.max(maximum - minimum, 1e-12);
  const minimumTime = Math.min(...rows.map((row) => row.simulationTime));
  const maximumTime = Math.max(...rows.map((row) => row.simulationTime));
  const points = (segment: ReturnType<typeof segmentTrajectoryRows>[number]) => segment
    .map((point) => `${trajectoryTimeX(point.simulationTime, minimumTime, maximumTime)},${100 - ((point.value - minimum) / extent) * 100}`)
    .join(" ");
  return (
    <figure aria-labelledby="trajectory-chart-caption">
      <svg viewBox="0 0 100 100" role="img" aria-label="Time-aligned Control and Variant trajectory chart">
        {controlSegments.map((segment, index) => <TrajectorySegment key={`control:${index}`} testId="control-trajectory-segment" segment={segment} points={points(segment)} color="#66d9ff" minimum={minimum} extent={extent} minimumTime={minimumTime} maximumTime={maximumTime} />)}
        {variantSegments.map((segment, index) => <TrajectorySegment key={`variant:${index}`} testId="variant-trajectory-segment" segment={segment} points={points(segment)} color="#ff8fab" minimum={minimum} extent={extent} minimumTime={minimumTime} maximumTime={maximumTime} />)}
        {eventMarkers.filter((marker) => marker.simulationTime >= minimumTime && marker.simulationTime <= maximumTime).map((marker) => <line key={marker.id} data-testid="trajectory-event-marker" x1={trajectoryTimeX(marker.simulationTime, minimumTime, maximumTime)} x2={trajectoryTimeX(marker.simulationTime, minimumTime, maximumTime)} y1="0" y2="100" stroke="#ffd166" strokeWidth="0.5"><title>{marker.label} at {marker.simulationTime}</title></line>)}
        <text x="2" y="8" fill="#66d9ff" fontSize="5">Control</text><text x="72" y="8" fill="#ff8fab" fontSize="5">Variant</text>
      </svg>
      <figcaption id="trajectory-chart-caption">Shared true simulation-time axis; missing or unreliable values create separate visible segments and are never connected as equivalent evidence.</figcaption>
    </figure>
  );
};

const TrajectorySegment: React.FC<{
  testId: string;
  segment: ReturnType<typeof segmentTrajectoryRows>[number];
  points: string;
  color: string;
  minimum: number;
  extent: number;
  minimumTime: number;
  maximumTime: number;
}> = ({ testId, segment, points, color, minimum, extent, minimumTime, maximumTime }) => segment.length === 1
  ? <circle data-testid={testId} cx={trajectoryTimeX(segment[0].simulationTime, minimumTime, maximumTime)} cy={100 - ((segment[0].value - minimum) / extent) * 100} r="1.5" fill={color} />
  : <polyline data-testid={testId} points={points} fill="none" stroke={color} strokeWidth="1.5" vectorEffect="non-scaling-stroke" />;

export const MissionAuthoringPanel: React.FC = () => {
  const missions = useUniverseStudioStore((state) => state.missions);
  const upsertMission = useUniverseStudioStore((state) => state.upsertMission);
  const deleteMission = useUniverseStudioStore((state) => state.deleteMission);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const builtIns = useMemo(() => challengeCatalog.map((challenge) => challengeToBuiltInMission(challenge)), []);
  const [builtInId, setBuiltInId] = useState(builtIns[0]?.id ?? "");
  const [draft, setDraft] = useState<MissionDocument | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [objective, setObjective] = useState("");
  const [duration, setDuration] = useState(30);
  const [conditionType, setConditionType] = useState<MissionCondition["type"]>("elapsed-time");
  const [conditionValue, setConditionValue] = useState(10);
  const [importText, setImportText] = useState("");
  const [status, setStatus] = useState<string | null>(null);

  const duplicate = () => {
    const source = builtIns.find((mission) => mission.id === builtInId);
    if (!source) return;
    const created = duplicateBuiltInMission(source, { id: `mission:authored:${Date.now()}` });
    setDraft(created); setTitle(created.title); setDescription(created.description);
    setObjective(created.learningObjective); setDuration(created.evaluationDuration); setStatus("Built-in duplicated; the catalog source remains immutable.");
  };

  const addCondition = () => {
    if (!draft) return;
    const bodies = draft.startingUniverse.bodies;
    const first = bodies[0]?.id ?? "body";
    const second = bodies.find((body) => body.id !== first)?.id ?? "other";
    const base = { schemaVersion: 1 as const, id: `condition:${Date.now()}`, comparator: ">=" as const, value: conditionValue, description: `Authored ${conditionType} condition.` };
    let condition: MissionCondition;
    switch (conditionType) {
      case "legacy-metric": condition = { ...base, type: "legacy-metric", metric: "energy-drift" }; break;
      case "elapsed-time": condition = { ...base, type: "elapsed-time" }; break;
      case "body-count": condition = { ...base, type: "body-count" }; break;
      case "event-count": condition = { ...base, type: "event-count", eventType: "any" }; break;
      case "body-distance": condition = { ...base, type: "body-distance", firstBodyId: first, secondBodyId: second }; break;
      case "body-speed": condition = { ...base, type: "body-speed", bodyId: first }; break;
      case "body-position": condition = { ...base, type: "body-position", bodyId: first, axis: "x" }; break;
      case "body-velocity": condition = { ...base, type: "body-velocity", bodyId: first, axis: "x" }; break;
    }
    try {
      setDraft(updateAuthoredMission(draft, { successConditions: [...draft.successConditions, condition] }));
      setStatus("Typed condition added.");
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  };

  const save = () => {
    if (!draft) return;
    try {
      const saved = updateAuthoredMission(draft, { title, description, learningObjective: objective, evaluationDuration: duration });
      const validation = validateMissionDocument(saved);
      if (!validation.ok) throw new Error(validation.error);
      upsertMission(validation.value); setDraft(validation.value); setStatus("Authored mission validated and saved to Studio metadata.");
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  };

  const exportPack = () => {
    try {
      const pack = createMissionPack(`mission-pack:${Date.now()}`, "Universe Studio authored missions", missions);
      downloadPortableText(serializeMissionPack(pack), "universe-studio-missions.json", "application/json");
      setStatus("Mission pack exported.");
    } catch (error) { setStatus(error instanceof Error ? error.message : String(error)); }
  };

  const importPack = () => {
    const parsed = parseMissionPackText(importText);
    if (!parsed.ok) { setStatus(parsed.error); return; }
    for (const mission of parsed.value.missions) upsertMission(mission);
    setStatus(`Imported ${parsed.value.missions.length} authored missions.`);
  };

  const loadMission = (mission: MissionDocument) => {
    const experiment = createExperimentDocument({
      id: `experiment:${mission.id}:${Date.now()}`,
      title: mission.title,
      description: mission.description,
      initialUniverse: mission.startingUniverse,
      currentUniverse: mission.startingUniverse,
      challengeId: mission.id
    });
    loadDocumentIntoLiveUniverse(experiment);
    setActiveWorkspace("laboratory");
  };

  return (
    <section className="studio-card" aria-labelledby="mission-authoring-heading">
      <h3 id="mission-authoring-heading">Mission and guided-study authoring</h3>
      <label><span>Immutable built-in</span><select value={builtInId} onChange={(event) => setBuiltInId(event.target.value)}>{builtIns.map((mission) => <option key={mission.id} value={mission.id}>{mission.title}</option>)}</select></label>
      <button onClick={duplicate}>Duplicate built-in for editing</button>
      {draft ? <fieldset>
        <legend>Authored mission</legend>
        <label><span>Title</span><input value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} /></label>
        <label><span>Description</span><textarea value={description} maxLength={4000} onChange={(event) => setDescription(event.target.value)} /></label>
        <label><span>Learning objective</span><textarea value={objective} maxLength={2000} onChange={(event) => setObjective(event.target.value)} /></label>
        <label><span>Duration</span><input type="number" min="0.001" value={duration} onChange={(event) => setDuration(Number(event.target.value))} /></label>
        <label><span>Typed success condition</span><select value={conditionType} onChange={(event) => setConditionType(event.target.value as MissionCondition["type"])}>
          <option value="elapsed-time">Elapsed time</option><option value="body-count">Body count</option><option value="event-count">Event/collision count</option>
          <option value="body-distance">Periapsis/apoapsis distance proxy</option><option value="body-speed">Speed/relative speed</option>
          <option value="body-position">Position</option><option value="body-velocity">Velocity</option><option value="legacy-metric">Energy drift/interventions/escape/capture</option>
        </select></label>
        <label><span>Condition value</span><input type="number" step="any" value={conditionValue} onChange={(event) => setConditionValue(Number(event.target.value))} /></label>
        <div className="button-row"><button onClick={addCondition}>Add typed condition</button><button onClick={save}>Validate and save</button></div>
      </fieldset> : null}
      <ul aria-label="Authored missions">
        {missions.map((mission) => <li key={mission.id}>
          <strong>{mission.title}</strong> · {mission.successConditions.length} success conditions{mission.tags.includes("archived") ? " · archived" : ""}
          <button onClick={() => loadMission(mission)}>Load starting experiment</button>
          <button onClick={() => upsertMission(updateAuthoredMission(mission, { tags: [...new Set([...mission.tags, "archived"])] }))}>Archive</button>
          <button onClick={() => deleteMission(mission.id)}>Delete</button>
        </li>)}
      </ul>
      <div className="button-row"><button onClick={exportPack} disabled={missions.length === 0}>Export mission pack</button><button onClick={importPack} disabled={!importText.trim()}>Import validated pack</button></div>
      <label><span>Mission pack JSON</span><textarea value={importText} onChange={(event) => setImportText(event.target.value)} /></label>
      {status ? <p role="status">{status}</p> : null}
    </section>
  );
};

export const ResourceDiagnosticsPanel: React.FC = () => {
  const timelineEntries = useUniverseStudioStore((state) => state.document?.entries.length ?? 0);
  const checkpoints = useUniverseStudioStore((state) => state.document?.checkpoints.length ?? 0);
  const lineageNodes = useUniverseStudioStore((state) => state.lineage?.nodes.length ?? 0);
  const studyResults = useUniverseStudioStore((state) => state.studyExecutions.reduce((sum, execution) => sum + execution.results.length, 0));
  const storageEstimate = useUniverseStudioStore((state) => state.storageEstimate);
  const lastAutosaveDurationMs = useUniverseStudioStore((state) => state.lastSaveDurationMs);
  const snapshot = resourceDiagnostics.snapshot();
  return <section className="studio-card" aria-labelledby="resource-diagnostics-heading">
    <h3 id="resource-diagnostics-heading">Bounded resource diagnostics</h3>
    <dl>
      <dt>Live dedicated Workers</dt><dd>{snapshot.liveWorkers} ({snapshot.replayWorkers} replay, {snapshot.studyWorkers} study)</dd>
      <dt>Active replay requests</dt><dd>{snapshot.activeReplayRequests}</dd><dt>Queued / active study tasks</dt><dd>{snapshot.queuedStudyTasks} / {snapshot.activeStudyTasks}</dd>
      <dt>Timeline / checkpoints / lineage</dt><dd>{timelineEntries} / {checkpoints} / {lineageNodes}</dd><dt>Study results</dt><dd>{studyResults}</dd>
      <dt>IndexedDB estimate</dt><dd>{storageEstimate.usage === null ? "unavailable" : `${storageEstimate.usage.toLocaleString()} bytes`}</dd>
      <dt>Last autosave / replay / study</dt><dd>{formatMs(lastAutosaveDurationMs)} / {formatMs(snapshot.lastReplayDurationMs)} / {formatMs(snapshot.lastStudyDurationMs)}</dd>
    </dl>
  </section>;
};

function measureMetric(
  metric: TrajectoryMetric,
  body: Body | undefined,
  pair: Body | undefined,
  gravity: number,
  snapshot: ReturnType<typeof useUniverseStore.getState>["simulationSnapshot"],
  events: ReturnType<typeof useUniverseStore.getState>["simulationEvents"]
): { value: number | null; unit: string; reliability: TrajectorySample["reliability"] } {
  if (!body) return { value: null, unit: "", reliability: "unavailable" };
  switch (metric) {
    case "position-x": return { value: body.position.x, unit: "LU", reliability: "numerical" };
    case "position-y": return { value: body.position.y, unit: "LU", reliability: "numerical" };
    case "velocity-x": return { value: body.velocity.x, unit: "LU/TU", reliability: "numerical" };
    case "velocity-y": return { value: body.velocity.y, unit: "LU/TU", reliability: "numerical" };
    case "speed": return { value: Math.hypot(body.velocity.x, body.velocity.y), unit: "LU/TU", reliability: "numerical" };
    case "separation": return pair ? { value: Math.hypot(body.position.x - pair.position.x, body.position.y - pair.position.y), unit: "LU", reliability: "numerical" } : { value: null, unit: "LU", reliability: "unavailable" };
    case "kinetic-energy": return { value: 0.5 * body.mass * (body.velocity.x ** 2 + body.velocity.y ** 2), unit: "EU", reliability: "numerical" };
    case "potential-energy": return pair && gravity > 0 ? { value: -gravity * body.mass * pair.mass / Math.max(1e-15, Math.hypot(body.position.x - pair.position.x, body.position.y - pair.position.y)), unit: "EU", reliability: "numerical" } : { value: null, unit: "EU", reliability: "unavailable" };
    case "total-energy": return { value: snapshot?.metrics.conservation.totalEnergy ?? null, unit: "EU", reliability: snapshot ? "numerical" : "unavailable" };
    case "angular-momentum": return { value: snapshot?.metrics.conservation.angularMomentum ?? null, unit: "EU·TU", reliability: snapshot ? "numerical" : "unavailable" };
    case "energy-drift": return { value: snapshot?.metrics.energyDrift ?? null, unit: "relative", reliability: snapshot ? "numerical" : "unavailable" };
    case "closest-approach": {
      const event = [...events].reverse().find((candidate) => candidate.type === "closest-approach" && candidate.involvedBodyIds.includes(body.id));
      return { value: event?.measurements.separation ?? null, unit: "LU", reliability: event ? "exact" : "unavailable" };
    }
    case "position-divergence":
    case "velocity-divergence": return { value: null, unit: metric === "position-divergence" ? "LU" : "LU/TU", reliability: "unavailable" };
  }
}

function formatEstimate(value: number | null): string { return value === null ? "unavailable" : value.toPrecision(6); }
function formatMs(value: number | null): string { return value === null ? "unavailable" : `${value.toFixed(1)} ms`; }
