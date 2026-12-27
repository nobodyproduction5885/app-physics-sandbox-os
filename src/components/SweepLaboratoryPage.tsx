import React, { useMemo, useRef, useState } from "react";
import { stepUniverse } from "../physics/engine";
import {
  runParameterSweep,
  selectSweepTargetBodyId,
  sweepResultsToCsv,
  type ParameterSweepExecution,
  type SweepParameter,
  type SweepRunContext
} from "../comparisons/sweeps/parameterSweep";
import {
  executeStudy,
  promoteStudyResultToExperiment,
  type StudyPoolExecution
} from "../comparisons/sweeps/execution/studyExecutor";
import { BrowserStudyWorkerPool, type StudyWorkerPoolSnapshot } from "../comparisons/sweeps/execution/studyWorkerPool";
import {
  enumerateStudySamples,
  studyDefinitionHash,
  type StudyDefinition
} from "../comparisons/sweeps/model/studyDefinition";
import {
  orderStudyResults,
  type StudyExecutionResult,
  type StudySampleResult
} from "../comparisons/sweeps/model/studyResult";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStudioStore } from "../state/universeStudioStore";
import {
  createDocumentFromLiveUniverse,
  downloadPortableText,
  loadDocumentIntoLiveUniverse
} from "./experimentBridge";

const MAX_SWEEP_STEPS_PER_SAMPLE = 800;

const parameterLabels: Record<SweepParameter, string> = {
  "initial-speed": "Initial speed",
  "launch-angle": "Launch angle",
  "body-mass": "Body mass",
  "central-mass": "Central mass",
  "gravity-strength": "Gravity strength",
  "gravity-exponent": "Gravity exponent",
  timestep: "Timestep",
  restitution: "Restitution",
  "impulse-magnitude": "Impulse magnitude"
};

const requiresTarget = (parameter: SweepParameter) =>
  ["initial-speed", "launch-angle", "body-mass", "central-mass", "impulse-magnitude"].includes(parameter);

interface SweepLaboratoryPageProps {
  allowAcceptanceStudyWorkerFailure?: boolean;
}

export const SweepLaboratoryPage: React.FC<SweepLaboratoryPageProps> = ({
  allowAcceptanceStudyWorkerFailure = false
}) => {
  const source = useMemo(() => createDocumentFromLiveUniverse("Sweep source"), []);
  const [parameter, setParameter] = useState<SweepParameter>("initial-speed");
  const targetBodyId = useMemo(
    () => selectSweepTargetBodyId(source.initialUniverse.bodies, parameter),
    [parameter, source]
  );
  const [minimum, setMinimum] = useState(2);
  const [maximum, setMaximum] = useState(10);
  const [samples, setSamples] = useState(16);
  const [duration, setDuration] = useState(3);
  const [execution, setExecution] = useState<ParameterSweepExecution | null>(null);
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const cancelledRef = useRef(false);
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);

  const run = async () => {
    if (requiresTarget(parameter) && !targetBodyId) return;
    cancelledRef.current = false;
    setRunning(true);
    setProgress(0);
    try {
      const result = await runParameterSweep(
        source,
        {
          schemaVersion: 1,
          id: `sweep-${Date.now()}`,
          experimentId: source.id,
          parameter,
          targetBodyId,
          directionDegrees: 0,
          minimum,
          maximum,
          sampleCount: Math.max(1, Math.min(128, Math.floor(samples))),
          runDuration: Math.max(0, duration),
          successMeasurement: "stable-duration",
          stopCondition: { type: "none" }
        },
        async (context) => {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          return runSweepSample(context);
        },
        {
          concurrency: 3,
          isCancelled: () => cancelledRef.current,
          onProgress: ({ completed, total }) => setProgress(completed / total)
        }
      );
      setExecution(result);
      addEventNotice({
        type: result.cancelled ? "warning" : "success",
        label: result.cancelled ? "Parameter sweep cancelled" : "Parameter sweep complete",
        detail: `${result.results.length} deterministic samples retained.`
      });
    } catch (error) {
      addEventNotice({ type: "warning", label: "Parameter sweep failed", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="lab-workspace-page sweep-page" aria-labelledby="sweep-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Bounded deterministic search</span>
          <h2 id="sweep-heading">Parameter Sweep Laboratory</h2>
          <p>Explore a declared range with a bounded async pool. Every sample starts from a deep-cloned initial universe; long sweeps can be cancelled without corrupting the active experiment.</p>
        </div>
        {execution && <button onClick={() => downloadPortableText("orbital-sweep.csv", sweepResultsToCsv(execution.results), "text/csv")}>Export CSV</button>}
      </header>
      <section className="sweep-form" aria-label="Parameter sweep settings">
        <label><span>Parameter</span><select value={parameter} onChange={(event) => setParameter(event.target.value as SweepParameter)}>{Object.entries(parameterLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label><span>Minimum</span><input type="number" value={minimum} step="any" onChange={(event) => setMinimum(Number(event.target.value))} /></label>
        <label><span>Maximum</span><input type="number" value={maximum} step="any" onChange={(event) => setMaximum(Number(event.target.value))} /></label>
        <label><span>Samples</span><input type="number" min="1" max="128" value={samples} onChange={(event) => setSamples(Number(event.target.value))} /></label>
        <label><span>Run duration</span><input type="number" min="0" step="0.5" value={duration} onChange={(event) => setDuration(Number(event.target.value))} /></label>
        <button className="workspace-primary-button" disabled={running || !Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum < minimum} onClick={() => void run()}>{running ? `Running ${Math.round(progress * 100)}%` : "Run sweep"}</button>
        {running && <button onClick={() => { cancelledRef.current = true; }}>Cancel</button>}
      </section>

      {!execution ? (
        <div className="workspace-empty-state is-large"><strong>No sweep has run.</strong><span>Start with initial speed or gravity strength to locate stable, escape, collision, or numerical-failure regions.</span></div>
      ) : (
        <>
          <section className="sweep-outcome-strip" aria-label="Sweep outcome visualization">
            {execution.results.map((result) => <span key={result.sampleIndex} className={`outcome-dot outcome-${result.outcome}`} title={`${result.parameterValue.toFixed(4)}: ${result.outcome}`}><span className="sr-only">{result.parameterValue}: {result.outcome}</span></span>)}
          </section>
          <p className="workspace-storage-status">{execution.cancelled ? "Cancelled: " : "Complete: "}{execution.results.length} samples. Best candidate: {execution.bestCandidate ? `${execution.bestCandidate.parameterValue.toFixed(4)} (${execution.bestCandidate.outcome})` : "none"}.</p>
          <div className="sweep-table-wrap">
            <table className="sweep-table">
              <thead><tr><th>Value</th><th>Outcome</th><th>Final time</th><th>Success measure</th><th>Notes</th></tr></thead>
              <tbody>{execution.results.map((result) => <tr key={result.sampleIndex}><td>{result.parameterValue.toFixed(5)}</td><td><span className={`outcome-label outcome-${result.outcome}`}>{result.outcome}</span></td><td>{result.finalTime.toFixed(3)}</td><td>{result.successValue?.toFixed(4) ?? "—"}</td><td>{result.error ?? ""}</td></tr>)}</tbody>
            </table>
          </div>
        </>
      )}
      <AdvancedStudyPanel allowAcceptanceStudyWorkerFailure={allowAcceptanceStudyWorkerFailure} />
    </section>
  );
};

const AdvancedStudyPanel: React.FC<SweepLaboratoryPageProps> = ({ allowAcceptanceStudyWorkerFailure = false }) => {
  const activeSourceDocument = useUniverseStudioStore((state) => state.sourceDocument);
  const source = useMemo(
    () => createDocumentFromLiveUniverse("Study source", activeSourceDocument ?? undefined),
    [activeSourceDocument]
  );
  const [primaryParameter, setPrimaryParameter] = useState<SweepParameter>("initial-speed");
  const [secondaryEnabled, setSecondaryEnabled] = useState(false);
  const [secondaryParameter, setSecondaryParameter] = useState<SweepParameter>("gravity-strength");
  const [sampleCount, setSampleCount] = useState(4);
  const [workerPoolSize, setWorkerPoolSize] = useState(2);
  const [execution, setExecution] = useState<StudyPoolExecution | null>(null);
  const [completedDefinition, setCompletedDefinition] = useState<StudyDefinition | null>(null);
  const [progress, setProgress] = useState({ completed: 0, total: 0 });
  const [running, setRunning] = useState(false);
  const [studyError, setStudyError] = useState<string | null>(null);
  const [failNextWorkerStartup, setFailNextWorkerStartup] = useState(allowAcceptanceStudyWorkerFailure);
  const [poolSnapshot, setPoolSnapshot] = useState<StudyWorkerPoolSnapshot>({ configuredWorkers: 2, liveWorkers: 0, idleWorkers: 0, activeTasks: 0, queuedTasks: 0, peakActiveTasks: 0 });
  const controllerRef = useRef<AbortController | null>(null);
  const poolRef = useRef<BrowserStudyWorkerPool | null>(null);
  const partialResultsRef = useRef(new Map<string, StudySampleResult>());
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const storedExecutions = useUniverseStudioStore((state) => state.studyExecutions);
  const upsertStudyDefinition = useUniverseStudioStore((state) => state.upsertStudyDefinition);
  const upsertStudyExecution = useUniverseStudioStore((state) => state.upsertStudyExecution);
  const deleteStudyExecution = useUniverseStudioStore((state) => state.deleteStudyExecution);
  const saveStudioSession = useUniverseStudioStore((state) => state.saveSession);

  const definition = useMemo<StudyDefinition>(() => {
    const primaryTarget = selectSweepTargetBodyId(source.initialUniverse.bodies, primaryParameter);
    const secondaryTarget = selectSweepTargetBodyId(source.initialUniverse.bodies, secondaryParameter);
    const createdAt = source.createdAt;
    return {
      schemaVersion: 1,
      id: `study:${source.id}`,
      experimentId: source.id,
      title: secondaryEnabled ? "Two-parameter orbital study" : "One-parameter orbital study",
      dimensions: [
        {
          id: "primary",
          parameter: primaryParameter,
          targetBodyId: primaryTarget,
          directionDegrees: 0,
          minimum: primaryParameter === "initial-speed" ? 2 : 0.5,
          maximum: primaryParameter === "initial-speed" ? 10 : 2,
          sampleCount
        },
        ...(secondaryEnabled ? [{
          id: "secondary",
          parameter: secondaryParameter,
          targetBodyId: secondaryTarget,
          directionDegrees: 0,
          minimum: secondaryParameter === "gravity-strength" ? 0.5 : 0.25,
          maximum: secondaryParameter === "gravity-strength" ? 2 : 1,
          sampleCount
        }] : [])
      ],
      runDuration: 3,
      successMeasurement: "minimum-separation",
      stopCondition: { type: "none" },
      workerPoolSize,
      timeoutMs: 30_000,
      maxRetries: 1,
      createdAt
    };
  }, [primaryParameter, sampleCount, secondaryEnabled, secondaryParameter, source, workerPoolSize]);

  const prior = storedExecutions.find((candidate) => candidate.studyId === definition.id);

  const run = async () => {
    const controller = new AbortController();
    const injectStartupFailure = import.meta.env.DEV && failNextWorkerStartup;
    const pool = injectStartupFailure
      ? new BrowserStudyWorkerPool(definition.workerPoolSize, () => null)
      : new BrowserStudyWorkerPool(definition.workerPoolSize);
    if (injectStartupFailure) setFailNextWorkerStartup(false);
    setPoolSnapshot(pool.snapshot());
    setStudyError(null);
    controllerRef.current = controller;
    poolRef.current = pool;
    partialResultsRef.current = new Map(
      (prior?.results ?? []).filter((result) => result.status === "completed")
        .map((result) => [result.sampleId, result])
    );
    upsertStudyDefinition(definition);
    setCompletedDefinition(null);
    setRunning(true);
    setProgress({ completed: 0, total: enumerateStudySamples(definition).length });
    try {
      const result = await executeStudy(source, definition, pool.runner, {
        signal: controller.signal,
        prior,
        onProgress: ({ completed, total, latest }) => {
          setProgress({ completed, total });
          setPoolSnapshot(pool.snapshot());
          partialResultsRef.current.set(latest.sampleId, latest);
          const partial: StudyExecutionResult = {
            schemaVersion: 1,
            id: prior?.id ?? `study-execution:durable:${definition.id}`,
            studyId: definition.id,
            definitionHash: studyDefinitionHash(definition),
            startedAt: prior?.startedAt ?? new Date().toISOString(),
            completedAt: null,
            cancelled: true,
            results: orderStudyResults([...partialResultsRef.current.values()])
          };
          upsertStudyExecution(partial);
        }
      });
      setExecution(result);
      setCompletedDefinition(definition);
      upsertStudyExecution(result.execution);
      await saveStudioSession();
      const failedSamples = result.execution.results.filter((sample) => sample.status === "failed").length;
      if (failedSamples > 0) setStudyError(`${failedSamples} study sample${failedSamples === 1 ? "" : "s"} failed. Worker startup or execution errors remain available for retry.`);
      addEventNotice({
        type: result.execution.cancelled || failedSamples > 0 ? "warning" : "success",
        label: result.execution.cancelled ? "Study cancelled" : failedSamples > 0 ? "Study completed with Worker failures" : "Study complete",
        detail: `${result.execution.results.length} ordered results; ${result.resultHash}.`
      });
    } catch (error) {
      setStudyError(error instanceof Error ? error.message : String(error));
      addEventNotice({ type: "warning", label: "Study failed", detail: error instanceof Error ? error.message : String(error) });
    } finally {
      pool.dispose();
      setPoolSnapshot(pool.snapshot());
      poolRef.current = null;
      controllerRef.current = null;
      setRunning(false);
    }
  };

  const promoteFirstStable = () => {
    if (!execution || !completedDefinition) return;
    const result = execution.execution.results.find((candidate) => candidate.status === "completed" && candidate.outcome === "stable") ??
      execution.execution.results.find((candidate) => candidate.status === "completed");
    if (!result) return;
    const sample = enumerateStudySamples(completedDefinition)[result.sampleIndex];
    const promoted = promoteStudyResultToExperiment(source, completedDefinition, sample, result, {
      id: `experiment-study:${Date.now()}`,
      title: `Promoted ${sample.sampleId}`,
      execution: execution.execution
    });
    loadDocumentIntoLiveUniverse(promoted);
    setActiveWorkspace("laboratory");
  };

  return (
    <section className="studio-card advanced-study" aria-labelledby="advanced-study-heading">
      <div className="workspace-page-header compact">
        <div><h3 id="advanced-study-heading">Deterministic study pool</h3><p>Runs one- or two-dimensional definitions through a bounded cancellable pool; stored output is ordered by sample index, never completion order.</p></div>
        {execution ? <button onClick={promoteFirstStable}>Promote candidate</button> : null}
      </div>
      <div className="sweep-form">
        <label><span>Primary parameter</span><select value={primaryParameter} onChange={(event) => setPrimaryParameter(event.target.value as SweepParameter)}>{Object.entries(parameterLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label><span>Samples per dimension</span><input type="number" min="1" max="16" value={sampleCount} onChange={(event) => setSampleCount(Math.max(1, Math.min(16, Number(event.target.value))))} /></label>
        <label><span>Pool size</span><input type="number" min="1" max="16" value={workerPoolSize} onChange={(event) => setWorkerPoolSize(Math.max(1, Math.min(16, Number(event.target.value))))} /></label>
        <label><span>Second dimension</span><input type="checkbox" checked={secondaryEnabled} onChange={(event) => setSecondaryEnabled(event.target.checked)} /></label>
        {secondaryEnabled ? <label><span>Secondary parameter</span><select value={secondaryParameter} onChange={(event) => setSecondaryParameter(event.target.value as SweepParameter)}>{Object.entries(parameterLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label> : null}
        <button className="workspace-primary-button" disabled={running} onClick={() => void run()}>{running ? `Running ${progress.completed}/${progress.total}` : "Run study"}</button>
        {running ? <button onClick={() => {
          controllerRef.current?.abort("user-cancelled");
          poolRef.current?.cancelAll();
        }}>Cancel study</button> : null}
        {import.meta.env.DEV && allowAcceptanceStudyWorkerFailure ? <button onClick={() => setFailNextWorkerStartup(true)}>Acceptance: fail next Worker startup</button> : null}
      </div>
      {studyError ? <p className="mode-warning" role="alert">{studyError}</p> : null}
      <p className="workspace-storage-status" role="status">Worker pool: {poolSnapshot.configuredWorkers} configured · {poolSnapshot.liveWorkers} live · {poolSnapshot.idleWorkers} idle · {poolSnapshot.activeTasks} active · {poolSnapshot.queuedTasks} queued · peak {poolSnapshot.peakActiveTasks}.</p>
      {execution ? (
        <>
          <p className="workspace-storage-status" role="status">{execution.execution.results.length} results · peak concurrency {execution.peakConcurrency} · {execution.resultHash}</p>
          <div className="sweep-table-wrap"><table className="sweep-table"><thead><tr><th>Sample</th><th>Values</th><th>Status</th><th>Outcome</th></tr></thead><tbody>{execution.execution.results.map((result) => <tr key={result.sampleId}><td>{result.sampleIndex}</td><td>{Object.entries(result.values).map(([key, value]) => `${key}=${value.toPrecision(5)}`).join(", ")}</td><td>{result.status}</td><td>{result.outcome ?? result.error ?? "—"}</td></tr>)}</tbody></table></div>
        </>
      ) : <p className="workspace-empty-state">No advanced study has run.</p>}
      {prior ? (
        <div className="button-row" aria-label="Durable partial study controls">
          <span>{prior.results.filter((result) => result.status === "completed").length} completed samples are recoverable.</span>
          <button onClick={() => {
            downloadPortableText(JSON.stringify(prior, null, 2), `${prior.id.replace(/[^A-Za-z0-9._-]/g, "-")}.json`, "application/json");
          }}>Export partial</button>
          <button onClick={() => deleteStudyExecution(prior.id)}>Discard partial</button>
        </div>
      ) : null}
    </section>
  );
};

function runSweepSample(context: SweepRunContext) {
  let bodies = context.experiment.currentUniverse.bodies.map((body) => ({
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity }
  }));
  const params = { ...context.experiment.currentUniverse.params };
  const steps = Math.min(MAX_SWEEP_STEPS_PER_SAMPLE, Math.ceil(context.definition.runDuration / Math.max(params.dt, 1e-9)));
  let diagnosticEnergy = 0;
  let minimumSeparation = Number.POSITIVE_INFINITY;
  for (let index = 0; index < steps; index += 1) {
    const result = stepUniverse(bodies, params);
    bodies = result.bodies;
    diagnosticEnergy = result.diagnostics.totalKineticEnergy + result.diagnostics.totalPotentialEnergy;
    for (let left = 0; left < bodies.length; left += 1) {
      for (let right = left + 1; right < bodies.length; right += 1) {
        minimumSeparation = Math.min(minimumSeparation, Math.hypot(bodies[left].position.x - bodies[right].position.x, bodies[left].position.y - bodies[right].position.y));
      }
    }
    if (!bodies.every((body) => Number.isFinite(body.position.x) && Number.isFinite(body.position.y))) {
      return { outcome: "numerical-failure" as const, finalTime: index * params.dt, successValue: null, measurements: {}, error: "Non-finite state" };
    }
  }
  const escaped = bodies.some((body) => Math.hypot(body.position.x, body.position.y) > 1_000);
  const collision = bodies.some((body, index) => bodies.slice(index + 1).some((other) => Math.hypot(body.position.x - other.position.x, body.position.y - other.position.y) <= body.radius + other.radius));
  return {
    outcome: (collision ? "collision" : escaped ? "escape" : "stable") as "collision" | "escape" | "stable",
    finalTime: steps * params.dt,
    successValue: Number.isFinite(minimumSeparation) ? minimumSeparation : diagnosticEnergy,
    measurements: { minimumSeparation: Number.isFinite(minimumSeparation) ? minimumSeparation : null, finalEnergy: diagnosticEnergy },
    error: null
  };
}
