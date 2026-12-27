import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  cloneExperimentDocument,
  type ExperimentDocument
} from "../experiments/model/experimentDocument";
import { safeExperimentFileName } from "../experiments/serialization/experimentSerialization";
import {
  comparisonBodyPath,
  createComparisonDocument,
  findExperimentDifferences,
  getUncontrolledDifferences,
  migrateComparisonDocument,
  replaceComparisonVariant,
  setDeclaredComparisonChanges,
  validateComparisonDocument,
  type ComparisonDocument
} from "../comparisons/model/comparisonDocument";
import { calculateComparisonDivergence } from "../comparisons/divergence/comparisonDivergence";
import {
  buildComparisonEvidence,
  comparisonResultsToCsv,
  type ComparisonEvidence,
  type ComparisonEvidenceStatus,
  type ComparisonMetricEvidence
} from "../comparisons/evidence/comparisonEvidence";
import {
  resetSynchronizedComparisonExperiment,
  runSynchronizedComparisonExperiment,
  type SynchronizedComparisonRunResult
} from "../comparisons/execution/runComparisonExperiment";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useComparisonAnalysisStore } from "../comparisons/analysis/comparisonAnalysisStore";
import { useUniverseStudioStore } from "../state/universeStudioStore";
import { createDocumentFromLiveUniverse, downloadPortableText } from "./experimentBridge";

const MAX_COMPARISON_BATCH_STEPS = 1_200;
const MIN_PLAYBACK_SPEED = 0.25;
const MAX_PLAYBACK_SPEED = 8;
const PLAYBACK_TICK_MILLISECONDS = 300;

type TransportOrigin = "step" | "batch" | "playback";

interface ComparisonWorkspacePageProps {
  /** Deterministic injection seam for validating preconstructed comparison states. */
  comparisonFactory?: (source: ExperimentDocument) => ComparisonDocument;
  /** Development-only native-browser acceptance control. */
  allowAcceptanceMassInjection?: boolean;
}

function createDefaultComparison(source: ExperimentDocument): ComparisonDocument {
  return createComparisonDocument(source, { title: "Control / Variant" });
}

export const ComparisonWorkspacePage: React.FC<ComparisonWorkspacePageProps> = ({
  comparisonFactory = createDefaultComparison,
  allowAcceptanceMassInjection = false
}) => {
  const [comparison, setComparison] = useState<ComparisonDocument | null>(null);
  const [delta, setDelta] = useState(0.5);
  const [batchSteps, setBatchSteps] = useState(8);
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState("Clone the active experiment into independent control and variant universes.");
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);
  const initializeComparisonAnalysisStore = useComparisonAnalysisStore((state) => state.initialize);
  const recordComparisonExecutionStore = useComparisonAnalysisStore((state) => state.recordExecution);
  const upsertComparisonAnalysis = useUniverseStudioStore((state) => state.upsertComparisonAnalysis);
  const comparisonRef = useRef<ComparisonDocument | null>(null);
  const transportSessionRef = useRef(0);

  const replaceComparison = useCallback((next: ComparisonDocument | null) => {
    comparisonRef.current = next;
    setComparison(next);
  }, []);

  const persistComparisonAnalysis = useCallback(() => {
    const analysis = useComparisonAnalysisStore.getState().document;
    if (analysis) upsertComparisonAnalysis(analysis);
  }, [upsertComparisonAnalysis]);

  const initializeComparisonAnalysis = useCallback((next: ComparisonDocument, targetBodyId?: string) => {
    initializeComparisonAnalysisStore(next, targetBodyId);
    persistComparisonAnalysis();
  }, [initializeComparisonAnalysisStore, persistComparisonAnalysis]);

  const recordComparisonExecution = useCallback((next: ComparisonDocument, executionId: string) => {
    recordComparisonExecutionStore(next, executionId);
    persistComparisonAnalysis();
  }, [persistComparisonAnalysis, recordComparisonExecutionStore]);

  useEffect(() => {
    comparisonRef.current = comparison;
  }, [comparison]);

  const stopTransport = useCallback(() => {
    transportSessionRef.current += 1;
    setPlaying(false);
  }, []);

  const advanceTransport = useCallback((requestedSteps: number, origin: TransportOrigin) => {
    const current = comparisonRef.current;
    if (!current) return null;
    const result = runSynchronizedComparisonExperiment(
      current,
      normalizeBatchSteps(requestedSteps)
    );
    replaceComparison(result.comparison);
    recordComparisonExecution(
      result.comparison,
      `comparison-execution:${result.comparison.id}:${result.comparison.control.experiment.currentUniverse.stepCount}`
    );
    setStatus(describeTransportResult(result, origin));
    if (origin !== "playback") {
      addEventNotice({
        type: "event",
        label: origin === "step" ? "Comparison stepped" : "Comparison batch complete",
        detail: `${result.completedSteps} lockstep steps; ${result.control.emittedEvents.length}/${result.variant.emittedEvents.length} events retained`
      });
    }
    return result;
  }, [addEventNotice, recordComparisonExecution, replaceComparison]);

  useEffect(() => {
    if (!playing || !comparison?.id) return undefined;
    const session = transportSessionRef.current + 1;
    transportSessionRef.current = session;
    const speed = normalizePlaybackSpeed(comparison.synchronization.playbackSpeed);
    const delay = Math.max(40, Math.round(PLAYBACK_TICK_MILLISECONDS / speed));
    const interval = window.setInterval(() => {
      if (transportSessionRef.current !== session) return;
      const result = advanceTransport(batchSteps, "playback");
      if (!result || result.completedSteps < result.requestedSteps) {
        if (transportSessionRef.current === session) {
          transportSessionRef.current += 1;
          setPlaying(false);
        }
      }
    }, delay);
    return () => {
      window.clearInterval(interval);
      if (transportSessionRef.current === session) transportSessionRef.current += 1;
    };
  }, [advanceTransport, batchSteps, comparison?.id, comparison?.synchronization.playbackSpeed, playing]);

  const targetId = useMemo(() => {
    if (!comparison) return null;
    const bodies = comparison.variant.experiment.initialUniverse.bodies;
    return [...bodies].sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id))[1]?.id ?? null;
  }, [comparison]);
  const showAcceptanceMassInjection = import.meta.env.DEV && allowAcceptanceMassInjection;

  const divergence = useMemo(() => {
    if (!comparison) return null;
    const evidence = buildComparisonEvidence(
      comparison.control.experiment,
      comparison.variant.experiment
    );
    return calculateComparisonDivergence(
      {
        bodies: comparison.control.experiment.currentUniverse.bodies,
        events: comparison.control.experiment.events,
        metrics: {
          closestApproach: evidence.closestApproach.control.value,
          energyDrift: evidence.energyDrift.comparable
            ? evidence.energyDrift.control.value
            : null
        }
      },
      {
        bodies: comparison.variant.experiment.currentUniverse.bodies,
        events: comparison.variant.experiment.events,
        metrics: {
          closestApproach: evidence.closestApproach.variant.value,
          energyDrift: evidence.energyDrift.comparable
            ? evidence.energyDrift.variant.value
            : null
        }
      },
      targetId ?? undefined
    );
  }, [comparison, targetId]);

  const evidence = useMemo(() => comparison
    ? buildComparisonEvidence(comparison.control.experiment, comparison.variant.experiment)
    : null, [comparison]);
  const uncontrolledDifferences = useMemo(
    () => comparison ? getUncontrolledDifferences(comparison) : [],
    [comparison]
  );

  const cloneActive = () => {
    const source = createDocumentFromLiveUniverse("Active universe");
    try {
      const next = prepareComparisonForWorkspace(comparisonFactory(source));
      stopTransport();
      initializeComparisonAnalysis(next);
      replaceComparison(next);
      setStatus("Control and Variant are independent deep copies of the active initial state.");
    } catch {
      setStatus("Comparison data was rejected atomically; the existing comparison remains unchanged.");
    }
  };

  const changeLaunchSpeed = () => {
    const current = comparisonRef.current;
    if (!current || !targetId) return;
    if (!Number.isFinite(delta)) {
      setStatus("Enter a finite launch-speed difference before applying it to the Variant.");
      return;
    }
    stopTransport();
    const reset = resetSynchronizedComparisonExperiment(current);
    const variant = cloneExperimentDocument(reset.variant.experiment);
    const body = variant.initialUniverse.bodies.find((candidate) => candidate.id === targetId);
    if (!body) return;
    const speed = Math.hypot(body.velocity.x, body.velocity.y);
    const scale = speed > 1e-8 ? (speed + delta) / speed : 1;
    body.velocity = {
      x: body.velocity.x * scale,
      y: body.velocity.y * scale + (speed <= 1e-8 ? delta : 0)
    };
    variant.currentUniverse = {
      ...variant.initialUniverse,
      params: { ...variant.initialUniverse.params },
      bodies: variant.initialUniverse.bodies.map((candidate) => ({
        ...candidate,
        position: { ...candidate.position },
        velocity: { ...candidate.velocity }
      }))
    };

    const replaced = replaceComparisonVariant(reset, variant);
    const launchPaths = new Set([
      comparisonBodyPath(targetId, "velocity.x"),
      comparisonBodyPath(targetId, "velocity.y")
    ]);
    const declarations = findExperimentDifferences(
      replaced.control.experiment,
      replaced.variant.experiment
    )
      .filter((difference) => launchPaths.has(difference.path))
      .map((difference) => ({
        ...difference,
        label: `${targetId} launch ${difference.path.endsWith(".x") ? "velocity X" : "velocity Y"}`
      }));
    const next = setDeclaredComparisonChanges(replaced, declarations);
    replaceComparison(next);
    initializeComparisonAnalysis(next, targetId);
    const uncontrolledCount = getUncontrolledDifferences(next).length;
    setStatus(
      uncontrolledCount === 0
        ? `Both arms reset and prior run evidence cleared. Variant launch speed changed by ${delta.toFixed(2)} u/s for ${targetId}; all detected initial differences are declared.`
        : `Both arms reset and prior run evidence cleared. Variant launch speed changed for ${targetId}, but ${uncontrolledCount} uncontrolled difference${uncontrolledCount === 1 ? " remains" : "s remain"}.`
    );
  };

  const injectAcceptanceMassDifference = () => {
    const current = comparisonRef.current;
    if (!current || !targetId || !showAcceptanceMassInjection) return;
    stopTransport();
    const reset = resetSynchronizedComparisonExperiment(current);
    const variant = cloneExperimentDocument(reset.variant.experiment);
    const initialBody = variant.initialUniverse.bodies.find(
      (candidate) => candidate.id === targetId
    );
    if (!initialBody) return;
    const injectedMass = initialBody.mass + 0.25;
    initialBody.mass = injectedMass;
    const currentBody = variant.currentUniverse.bodies.find(
      (candidate) => candidate.id === targetId
    );
    if (currentBody) currentBody.mass = injectedMass;
    const next = replaceComparisonVariant(reset, variant);
    replaceComparison(next);
    initializeComparisonAnalysis(next, targetId);
    setStatus(
      `Both arms reset and prior run evidence cleared. Acceptance injection added an undeclared mass difference for ${targetId}.`
    );
  };

  const runBatch = () => {
    stopTransport();
    advanceTransport(batchSteps, "batch");
  };

  const stepBoth = () => {
    stopTransport();
    advanceTransport(1, "step");
  };

  const togglePlayback = () => {
    if (playing) {
      stopTransport();
      setStatus("Lockstep playback paused; current divergence and retained evidence remain visible.");
      return;
    }
    if (!comparisonRef.current) return;
    setPlaying(true);
    setStatus(`Lockstep playback running ${normalizeBatchSteps(batchSteps)} fixed steps per batch.`);
  };

  const resetBoth = () => {
    const current = comparisonRef.current;
    if (!current) return;
    stopTransport();
    const reset = resetSynchronizedComparisonExperiment(current);
    replaceComparison(reset);
    initializeComparisonAnalysis(reset, targetId ?? undefined);
    setStatus("Control and Variant reset to their own declared initial states; run-only events and measurements were cleared.");
    addEventNotice({
      type: "event",
      label: "Comparison reset",
      detail: "Both arms returned to their declared initial states."
    });
  };

  const setTransportSpeed = (requestedSpeed: number) => {
    const current = comparisonRef.current;
    if (!current) return;
    replaceComparison({
      ...current,
      synchronization: {
        ...current.synchronization,
        synchronizedPlayback: true,
        playbackSpeed: normalizePlaybackSpeed(requestedSpeed)
      }
    });
  };

  const exportResults = () => {
    if (!comparison || !divergence || !evidence) return;
    downloadPortableText(
      safeExperimentFileName(`${comparison.title} comparison results`, "csv"),
      comparisonResultsToCsv(comparison, divergence, evidence),
      "text/csv"
    );
    addEventNotice({
      type: uncontrolledDifferences.length > 0 ? "event" : "success",
      label: "Comparison CSV exported",
      detail: uncontrolledDifferences.length > 0
        ? `Export includes ${uncontrolledDifferences.length} uncontrolled difference warning${uncontrolledDifferences.length === 1 ? "" : "s"}.`
        : "Formula-safe declared, measurement, event-time, and summary evidence."
    });
  };

  return (
    <section className="lab-workspace-page comparison-page" aria-labelledby="comparison-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Parallel universes</span>
          <h2 id="comparison-heading">Control / Variant</h2>
          <p>Change one declared variable, run both universes synchronously, and inspect divergence without implying statistical significance beyond this deterministic model.</p>
        </div>
        <div className="workspace-header-actions">
          {comparison && <button onClick={exportResults}>Export comparison CSV</button>}
          <button className="workspace-primary-button" onClick={cloneActive}>Clone active experiment</button>
        </div>
      </header>

      {!comparison ? (
        <div className="workspace-empty-state is-large">
          <strong>Create a controlled comparison.</strong>
          <span>The clone command copies all bodies, parameters, notebook state, and settings before a change is made.</span>
        </div>
      ) : (
        <>
          <section className="comparison-controls" aria-label="Comparison controls">
            <label>
              <span>Variant Δ launch speed</span>
              <input type="number" value={delta} step="0.1" onChange={(event) => setDelta(Number(event.target.value))} />
            </label>
            <button onClick={changeLaunchSpeed} disabled={!targetId || playing}>Apply to Variant</button>
            {showAcceptanceMassInjection && (
              <button
                onClick={injectAcceptanceMassDifference}
                disabled={!targetId || playing}
              >
                Acceptance: add uncontrolled mass difference
              </button>
            )}
            <label>
              <span>Batch fixed steps</span>
              <input type="number" min="1" max={MAX_COMPARISON_BATCH_STEPS} value={batchSteps} onChange={(event) => setBatchSteps(normalizeBatchSteps(Number(event.target.value)))} />
            </label>
            <label>
              <span>Playback speed</span>
              <input type="number" min={MIN_PLAYBACK_SPEED} max={MAX_PLAYBACK_SPEED} step="0.25" value={comparison.synchronization.playbackSpeed} onChange={(event) => setTransportSpeed(Number(event.target.value))} />
            </label>
            <div className="comparison-transport-actions" aria-label="Lockstep transport">
              <button className="workspace-primary-button" aria-pressed={playing} onClick={togglePlayback}>{playing ? "Pause both" : "Play both"}</button>
              <button onClick={stepBoth}>Step both</button>
              <button onClick={runBatch}>Run both batch</button>
              <button onClick={resetBoth}>Reset both</button>
            </div>
            <span className="comparison-transport-note">Control + Variant receive the same completed fixed steps.</span>
            <label className="check-setting is-locked"><input type="checkbox" checked readOnly disabled /> Lockstep transport</label>
            <label className="check-setting"><input type="checkbox" checked={comparison.synchronization.synchronizedCamera} onChange={(event) => replaceComparison({ ...comparison, synchronization: { ...comparison.synchronization, synchronizedCamera: event.target.checked } })} /> Synchronized camera</label>
          </section>
          <p className="workspace-storage-status" role="status">{status}</p>
          {uncontrolledDifferences.length > 0 && (
            <section className="workspace-warning" role="alert" aria-labelledby="uncontrolled-differences-heading">
              <strong id="uncontrolled-differences-heading">
                {uncontrolledDifferences.length} uncontrolled comparison difference{uncontrolledDifferences.length === 1 ? "" : "s"}
              </strong>
              <span>These differences were detected but were not declared as intentional. Review them before interpreting the result.</span>
              <ul>
                {uncontrolledDifferences.slice(0, 8).map((change) => (
                  <li key={change.path}>
                    <code>{change.label}</code>
                    <span>{String(change.controlValue)} → {String(change.variantValue)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="comparison-arms">
            <ComparisonArmCard role="Control" document={comparison.control.experiment} />
            <ComparisonArmCard role="Variant" document={comparison.variant.experiment} />
          </section>
          <section className="comparison-results" aria-label="Comparison divergence">
            <article>
              <span>Selected-body divergence</span>
              <strong>{divergence?.selectedBody ? `${divergence.selectedBody.positional.toFixed(4)} u` : "Select a comparable target"}</strong>
              <small>Position difference after synchronized integration.</small>
            </article>
            <article>
              <span>Velocity divergence</span>
              <strong>{divergence?.selectedBody ? `${divergence.selectedBody.velocity.toFixed(4)} u/s` : "—"}</strong>
              <small>Same stable body ID in both universes.</small>
            </article>
            <article>
              <span>RMS positional divergence</span>
              <strong>{divergence?.rootMeanSquarePosition?.toFixed(4) ?? "—"}</strong>
              <small>Across shared body IDs.</small>
            </article>
            <article>
              <span>Classification</span>
              <strong>{divergence ? `${divergence.controlClassification} / ${divergence.variantClassification}` : "—"}</strong>
              <small>Model outcome, not statistical confidence.</small>
            </article>
            <article>
              <span>Closest-approach Δ</span>
              <strong>{formatMetricDifference(divergence?.closestApproachDifference, " u")}</strong>
              <small>{metricDifferenceNote(evidence?.closestApproach.control, evidence?.closestApproach.variant)}</small>
            </article>
            <article>
              <span>Energy-drift Δ</span>
              <strong>{formatMetricDifference(divergence?.energyDriftDifference, "")}</strong>
              <small>{energyDriftDifferenceNote(evidence?.energyDrift)}</small>
            </article>
          </section>
          {comparison.changedVariables.length > 0 && (
            <section className="comparison-change-log">
              <h3>Declared differences</h3>
              <ul>
                {comparison.changedVariables.slice(0, 6).map((change) => (
                  <li key={change.path}><code>{change.label}</code><span>{String(change.controlValue)} → {String(change.variantValue)}</span></li>
                ))}
              </ul>
            </section>
          )}
          <section className="comparison-evidence" aria-labelledby="comparison-evidence-heading">
            <h3 id="comparison-evidence-heading">Retained measurement evidence</h3>
            {evidence && evidence.measurements.length > 0 ? (
              <div className="sweep-table-wrap">
                <table className="sweep-table">
                  <thead><tr><th>Measurement</th><th>Control</th><th>Variant</th><th>Δ Variant − Control</th><th>Evidence</th></tr></thead>
                  <tbody>
                    {evidence.measurements.slice(0, 10).map((measurement) => (
                      <tr key={measurement.definitionId}>
                        <td>{measurement.definitionId}</td>
                        <td>{formatEvidenceValue(measurement.control)}</td>
                        <td>{formatEvidenceValue(measurement.variant)}</td>
                        <td>{measurement.difference === null ? "—" : formatNumber(measurement.difference)}</td>
                        <td>{measurement.comparable ? "Like-for-like retained measurement" : comparisonStatusNote(measurement.comparisonStatus)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="workspace-storage-status">Run both to retain like-for-like arm measurements; imported or unavailable readings are not inferred.</p>
            )}
          </section>
          <section className="comparison-event-evidence" aria-labelledby="comparison-events-heading">
            <h3 id="comparison-events-heading">Event-time differences</h3>
            {divergence && divergence.eventTimeDifferences.length > 0 ? (
              <div className="sweep-table-wrap">
                <table className="sweep-table">
                  <thead><tr><th>Event</th><th>Control time</th><th>Variant time</th><th>Δ Variant − Control</th></tr></thead>
                  <tbody>
                    {divergence.eventTimeDifferences.slice(0, 12).map((event) => (
                      <tr key={event.eventKey}>
                        <td>{event.eventKey}</td>
                        <td>{formatTime(event.controlTime)}</td>
                        <td>{formatTime(event.variantTime)}</td>
                        <td>{event.difference === null ? "Not emitted in both arms" : `${formatNumber(event.difference)} TU`}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="workspace-storage-status">No pairable retained events yet. The table only compares events actually emitted by an arm.</p>
            )}
          </section>
        </>
      )}
    </section>
  );
};

const ComparisonArmCard: React.FC<{ role: string; document: ExperimentDocument }> = ({ role, document }) => {
  const bodies = document.currentUniverse.bodies;
  const viewBox = miniViewBox(bodies);
  return (
    <article className="comparison-arm-card">
      <header><span>{role}</span><strong>{document.currentUniverse.stepCount} steps</strong></header>
      <svg viewBox={viewBox} role="img" aria-label={`${role} universe preview`}>
        {bodies.map((body) => <circle key={body.id} cx={body.position.x} cy={body.position.y} r={Math.max(body.radius, 1.5)} fill={body.color} />)}
      </svg>
      <p>{bodies.length} bodies · t = {document.currentUniverse.simulationTime.toFixed(3)} · G = {document.currentUniverse.params.G.toFixed(3)}</p>
      <small>{document.events.length} retained events · {document.measurements.length} retained measurements</small>
    </article>
  );
};

function normalizeBatchSteps(value: number): number {
  return Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_COMPARISON_BATCH_STEPS, Math.floor(value)))
    : 1;
}

function normalizePlaybackSpeed(value: number): number {
  return Number.isFinite(value)
    ? Math.max(MIN_PLAYBACK_SPEED, Math.min(MAX_PLAYBACK_SPEED, value))
    : 1;
}

function describeTransportResult(
  result: SynchronizedComparisonRunResult,
  origin: TransportOrigin
): string {
  const action = origin === "step"
    ? "Stepped"
    : origin === "batch"
      ? "Ran"
      : "Played";
  if (result.completedSteps === result.requestedSteps) {
    return `${action} ${result.completedSteps} lockstep deterministic fixed steps. Control retained ${result.control.emittedEvents.length} emitted events; Variant retained ${result.variant.emittedEvents.length}.`;
  }
  return `${action} stopped at a shared safe boundary after ${result.completedSteps}/${result.requestedSteps} lockstep steps. Neither arm advanced beyond the other.`;
}

function miniViewBox(bodies: ExperimentDocument["currentUniverse"]["bodies"]): string {
  if (bodies.length === 0) return "-100 -100 200 200";
  const xs = bodies.map((body) => body.position.x);
  const ys = bodies.map((body) => body.position.y);
  const minX = Math.min(...xs) - 20;
  const maxX = Math.max(...xs) + 20;
  const minY = Math.min(...ys) - 20;
  const maxY = Math.max(...ys) + 20;
  const width = Math.max(40, maxX - minX);
  const height = Math.max(40, maxY - minY);
  return `${minX} ${minY} ${width} ${height}`;
}

function formatMetricDifference(value: number | null | undefined, suffix: string): string {
  return value === null || value === undefined ? "Unavailable" : `${formatNumber(value)}${suffix}`;
}

function formatEvidenceValue(evidence: ComparisonMetricEvidence): string {
  if (evidence.value === null) return "Unavailable";
  return `${formatNumber(evidence.value)}${evidence.unit ? ` ${evidence.unit}` : ""}`;
}

function formatTime(value: number | null): string {
  return value === null ? "Not emitted" : `${formatNumber(value)} TU`;
}

function formatNumber(value: number): string {
  return Math.abs(value) >= 0.001 && Math.abs(value) < 10_000
    ? value.toFixed(4)
    : value.toExponential(3);
}

function metricDifferenceNote(
  control: ComparisonMetricEvidence | undefined,
  variant: ComparisonMetricEvidence | undefined,
  outsideReliableConditions = "Unavailable in one arm or units do not match."
): string {
  if (!control || !variant || control.value === null || variant.value === null) {
    return "Unavailable in one arm; no value was inferred.";
  }
  if (control.unit !== variant.unit) return "Units differ; a delta is withheld.";
  if (control.status !== "available" || variant.status !== "available") return outsideReliableConditions;
  return "Like-for-like retained measurement.";
}

function prepareComparisonForWorkspace(document: ComparisonDocument): ComparisonDocument {
  const validation = validateComparisonDocument(migrateComparisonDocument(document));
  if (!validation.ok) throw new Error(validation.error);
  return setDeclaredComparisonChanges(
    validation.value,
    validation.value.changedVariables,
    validation.value.updatedAt
  );
}

function energyDriftDifferenceNote(
  evidence: ComparisonEvidence["energyDrift"] | undefined
): string {
  if (!evidence) return "Unavailable in one arm; no value was inferred.";
  return evidence.comparable
    ? "Like-for-like retained numerical-drift measurement."
    : comparisonStatusNote(evidence.comparisonStatus);
}

function comparisonStatusNote(status: ComparisonEvidenceStatus): string {
  switch (status) {
    case "like-for-like": return "Like-for-like retained measurement.";
    case "unavailable-in-one-arm": return "Unavailable in one arm; no value was inferred.";
    case "units-differ": return "Units differ; a delta is withheld.";
    case "outside-reliable-conditions": return "Raw numerical drift is not a conservation claim outside reliable conditions.";
    case "sample-times-differ": return "Sample times differ; a drift delta is withheld.";
    case "measurement-semantics-differ": return "Energy-drift semantics differ between arms; a delta is withheld.";
  }
}
