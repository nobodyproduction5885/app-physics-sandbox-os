import React, { useState } from "react";
import {
  MAX_PRECISION_STUDY_BODIES,
  PRECISION_STUDY_COARSE_TIMESTEP_OPTIONS,
  PRECISION_STUDY_DURATION_OPTIONS,
  PRECISION_STUDY_FINE_FACTOR,
  runPrecisionStudy,
  type PrecisionStudyResult,
} from "../simulation/precisionStudy";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import { useUniverseStore } from "../state/universeStore";

interface CapturedPrecisionStudy {
  readonly baseline: {
    readonly stepCount: number;
    readonly simulationTime: number;
    readonly bodyCount: number;
    readonly bodyLabel: string;
  };
  readonly result: PrecisionStudyResult;
}

export const PrecisionStudyPanel: React.FC = () => {
  const simulationType = useUniverseStore((state) => state.simulationType);
  const bodyCount = useUniverseStore((state) => state.bodies?.length ?? 0);
  const simulationTime = useUniverseStore((state) => state.simulationTime);
  const stepCount = useUniverseStore((state) => state.stepCount);
  const activeTimestep = useUniverseStore((state) => state.params.dt);
  const [duration, setDuration] = useState<number>(2);
  const [coarseTimestep, setCoarseTimestep] = useState<number>(() => nearestStudyTimestep(activeTimestep));
  const [captured, setCaptured] = useState<CapturedPrecisionStudy | null>(null);
  const [error, setError] = useState<string | null>(null);

  const unavailableReason = getUnavailableReason(simulationType, bodyCount);

  const run = () => {
    const state = useUniverseStore.getState();
    const bodies = state.bodies ?? [];
    const reason = getUnavailableReason(state.simulationType, bodies.length);
    if (reason) {
      setError(reason);
      return;
    }

    try {
      const baseline = createLiveSimulationDefinition(
        bodies,
        state.params,
        `precision-study-live-${state.stepCount}`,
      );
      const result = runPrecisionStudy(baseline, { duration, coarseTimestep });
      setCaptured({
        baseline: {
          stepCount: state.stepCount,
          simulationTime: state.simulationTime,
          bodyCount: bodies.length,
          bodyLabel: describeBodies(bodies.map((body) => body.id)),
        },
        result,
      });
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Precision study could not run.");
    }
  };

  const selectDuration = (value: number) => {
    setDuration(value);
    setCaptured(null);
    setError(null);
  };

  const selectCoarseTimestep = (value: number) => {
    setCoarseTimestep(value);
    setCaptured(null);
    setError(null);
  };

  return (
    <article className="analysis-card precision-study-card" aria-labelledby="precision-study-heading">
      <div className="analysis-card-heading">
        <div>
          <span className="section-kicker">Scenario E</span>
          <h3 id="precision-study-heading">Precision study</h3>
        </div>
        <span>bounded four-run check</span>
      </div>
      <p className="precision-study-intro">
        Captures the current live state, then compares Velocity Verlet and RK4 at coarse and fine timesteps. It never changes the editor scene.
      </p>
      <div className="precision-study-controls">
        <label>
          Duration
          <select
            aria-label="Precision study duration"
            value={duration}
            onChange={(event) => selectDuration(Number(event.target.value))}
            disabled={Boolean(unavailableReason)}
          >
            {PRECISION_STUDY_DURATION_OPTIONS.map((option) => (
              <option key={option} value={option}>{option} TU</option>
            ))}
          </select>
        </label>
        <label>
          Coarse Δt
          <select
            aria-label="Precision study coarse timestep"
            value={coarseTimestep}
            onChange={(event) => selectCoarseTimestep(Number(event.target.value))}
            disabled={Boolean(unavailableReason)}
          >
            {PRECISION_STUDY_COARSE_TIMESTEP_OPTIONS.map((option) => (
              <option key={option} value={option}>{option.toFixed(3)} TU</option>
            ))}
          </select>
        </label>
        <span className="precision-study-fine-step">Fine Δt: {(coarseTimestep / PRECISION_STUDY_FINE_FACTOR).toFixed(4)} TU</span>
        <button type="button" className="btn btn-primary" onClick={run} disabled={Boolean(unavailableReason)}>
          Run precision study
        </button>
      </div>
      {unavailableReason ? (
        <p className="precision-study-note" role="status">{unavailableReason}</p>
      ) : (
        <p className="precision-study-note">
          Ready to capture live step {stepCount} at t = {simulationTime.toFixed(3)} TU with {bodyCount} bodies. Each branch is capped at a shared {duration} TU endpoint.
        </p>
      )}
      {error && <p className="precision-study-error" role="alert">{error}</p>}
      {captured && <PrecisionStudyResults captured={captured} />}
    </article>
  );
};

const PrecisionStudyResults: React.FC<{ captured: CapturedPrecisionStudy }> = ({ captured }) => {
  const { baseline, result } = captured;
  const energyLabel = result.conservationExpected ? "Energy drift" : "Relative ΔE";
  const assessmentClass = result.assessment.status === "converging" ? "metric-good" : "metric-warning";

  return (
    <div className="precision-study-results">
      <p className="precision-study-baseline">
        Captured baseline: step {baseline.stepCount} · t = {baseline.simulationTime.toFixed(3)} TU · {baseline.bodyCount} bodies ({baseline.bodyLabel})
      </p>
      <div className="precision-study-table-wrap">
        <table className="precision-study-table">
          <caption>
            All branches start from the captured state and target {result.requestedDuration.toFixed(3)} TU. Fine RK4 is a numerical reference, not analytic ground truth.
          </caption>
          <thead>
            <tr>
              <th scope="col">Run</th>
              <th scope="col">Δt</th>
              <th scope="col">{energyLabel}</th>
              <th scope="col">Final RMS Δx</th>
              <th scope="col">Reached</th>
            </tr>
          </thead>
          <tbody>
            {result.branches.map((branch) => {
              const isReference = branch.id === result.referenceBranchId;
              return (
                <tr key={branch.id} className={isReference ? "is-reference" : undefined}>
                  <th scope="row">
                    {branch.integratorLabel} · {branch.resolution}
                    {isReference && <span className="precision-study-reference"> reference</span>}
                  </th>
                  <td>{branch.timestep.toFixed(4)}</td>
                  <td>{formatRelativePercent(branch.energyDrift)}</td>
                  <td>{formatSeparation(branch.finalPositionRmsSeparation)}</td>
                  <td>{branch.unstable ? `stopped ${branch.completedDuration.toFixed(3)} TU` : `${branch.completedDuration.toFixed(3)} TU`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className={`precision-study-assessment ${assessmentClass}`} role="status">
        {result.assessment.message}
      </p>
    </div>
  );
};

function getUnavailableReason(simulationType: string, bodyCount: number): string | null {
  if (simulationType !== "nbody") return "Precision study is available only for orbital N-body scenes.";
  if (bodyCount < 2) return "Precision study requires at least two live bodies.";
  if (bodyCount > MAX_PRECISION_STUDY_BODIES) {
    return `This scene has ${bodyCount} bodies. Precision study is capped at ${MAX_PRECISION_STUDY_BODIES} bodies to keep its local run bounded.`;
  }
  return null;
}

function nearestStudyTimestep(activeTimestep: number): number {
  return PRECISION_STUDY_COARSE_TIMESTEP_OPTIONS.reduce((nearest, candidate) =>
    Math.abs(candidate - activeTimestep) < Math.abs(nearest - activeTimestep) ? candidate : nearest,
  );
}

function describeBodies(bodyIds: readonly string[]): string {
  const visible = [...bodyIds].sort().slice(0, 4);
  const suffix = bodyIds.length > visible.length ? ` +${bodyIds.length - visible.length}` : "";
  return `${visible.join(", ")}${suffix}`;
}

function formatRelativePercent(value: number): string {
  return `${(value * 100).toExponential(2)}%`;
}

function formatSeparation(value: number | null): string {
  return value === null ? "Unavailable" : `${value.toExponential(3)} LU`;
}
