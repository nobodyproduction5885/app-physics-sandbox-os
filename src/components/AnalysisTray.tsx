import React, { useEffect, useMemo, useRef, useState } from "react";
import { challengeControlRestriction } from "../challenges/runtime/challengeSession";
import {
  analyzeTwoBodyOrbit,
  type OrbitalAnalysis,
  type OrbitalQuantity,
  type OrbitalQuantityStatus,
} from "../mathematics/orbital/orbital";
import type { UnitLabel } from "../mathematics/units/units";
import type { Body, UniverseParams, Vec2 } from "../physics/types";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import type {
  SimulationDefinition,
  SimulationMetrics,
  SimulationSnapshot,
} from "../simulation/core";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { PrecisionStudyPanel } from "./PrecisionStudyPanel";

interface EnergySample {
  time: number;
  energy: number;
}

export interface OrbitalPairReading {
  readonly primary: Body;
  readonly target: Body;
  readonly analysis: OrbitalAnalysis;
  readonly anchoredPrimary: boolean;
}

export interface CircularVelocityRecommendation {
  readonly velocity: Vec2;
  readonly relativeSpeed: number;
  readonly explanation: string;
}

const MAX_ENERGY_SAMPLES = 160;
const EMPTY_BODIES: readonly Body[] = [];
const ORBITAL_EPSILON = 1e-12;
const CONSERVATION_EPSILON = 1e-12;
const EXPLORATORY_ENERGY_DRIFT_TOLERANCE = 0.02;

interface AnalysisSnapshotObservation {
  readonly time: number;
  readonly step: number;
  readonly baselineKey: string;
  readonly modelKey: string;
  readonly bodyStateKey: string;
}

interface ConservationPresentation {
  readonly heading: string;
  readonly badge: string;
  readonly badgeClassName?: "metric-good" | "metric-warning";
  readonly summary: string;
  readonly metricStatus: string;
}

/**
 * Resolves the only pair for which the two-body contract can speak for the
 * live scene. A selection makes that moving body the target when possible;
 * an anchored selected primary is kept as the primary instead.
 */
export function getOrbitalPairReading(
  bodies: readonly Body[],
  params: UniverseParams,
  selectedBodyId: string | null,
): OrbitalPairReading | null {
  if (bodies.length !== 2) return null;

  const [first, second] = bodies;
  const selected = bodies.find((body) => body.id === selectedBodyId) ?? null;
  let primary: Body;
  let target: Body;

  if (selected) {
    const partner = selected.id === first.id ? second : first;
    if (selected.fixed && !partner.fixed) {
      primary = selected;
      target = partner;
    } else {
      primary = partner;
      target = selected;
    }
  } else if (first.fixed && !second.fixed) {
    primary = first;
    target = second;
  } else if (second.fixed && !first.fixed) {
    primary = second;
    target = first;
  } else if (first.mass > second.mass || (first.mass === second.mass && first.id.localeCompare(second.id) <= 0)) {
    primary = first;
    target = second;
  } else {
    primary = second;
    target = first;
  }

  const definition = createLiveSimulationDefinition(bodies, params, "analysis-tray-live-reading");
  return {
    primary,
    target,
    analysis: analyzeTwoBodyOrbit(primary, target, definition.forceModel),
    anchoredPrimary: primary.fixed === true && target.fixed !== true,
  };
}

/**
 * Converts the shared circular relative-speed analysis into one safe editor
 * velocity. It is deliberately unavailable unless the selected target is the
 * live moving body of an eligible two-body model.
 */
export function getCircularVelocityRecommendation(
  reading: OrbitalPairReading,
  selectedBodyId: string | null,
): CircularVelocityRecommendation | null {
  if (selectedBodyId !== reading.target.id || reading.target.fixed) return null;

  const circularSpeed = reading.analysis.circularOrbitVelocity;
  const radius = Math.hypot(
    reading.analysis.relativePosition.x,
    reading.analysis.relativePosition.y,
  );
  if (
    circularSpeed.status !== "analytic-estimate" ||
    circularSpeed.value === undefined ||
    !Number.isFinite(circularSpeed.value) ||
    !(radius > ORBITAL_EPSILON)
  ) {
    return null;
  }

  const radial = {
    x: reading.analysis.relativePosition.x / radius,
    y: reading.analysis.relativePosition.y / radius,
  };
  const angularMomentum =
    reading.analysis.relativePosition.x * reading.analysis.relativeVelocity.y -
    reading.analysis.relativePosition.y * reading.analysis.relativeVelocity.x;
  // Preserve the observed prograde/retrograde orientation. With no current
  // angular momentum, use a deterministic counter-clockwise tangent.
  const direction = angularMomentum < 0 ? -1 : 1;
  const tangent = {
    x: -radial.y * direction,
    y: radial.x * direction,
  };
  const primaryVelocity = reading.anchoredPrimary
    ? { x: 0, y: 0 }
    : reading.primary.velocity;

  return {
    velocity: {
      x: primaryVelocity.x + tangent.x * circularSpeed.value,
      y: primaryVelocity.y + tangent.y * circularSpeed.value,
    },
    relativeSpeed: circularSpeed.value,
    explanation: reading.anchoredPrimary
      ? "Sets the selected body's tangential speed in the anchored primary's Newtonian field."
      : "Sets the selected body's velocity relative to its companion; the pair's barycenter may retain its current drift.",
  };
}

function finiteSimulationDrifts(metrics: SimulationMetrics): boolean {
  return [
    metrics.energyDrift,
    metrics.momentumDrift,
    metrics.angularMomentumDrift,
    metrics.conservation.kineticEnergy,
    metrics.conservation.potentialEnergy,
    metrics.conservation.totalEnergy,
    metrics.conservation.linearMomentum.x,
    metrics.conservation.linearMomentum.y,
    metrics.conservation.angularMomentum,
    metrics.baseline.kineticEnergy,
    metrics.baseline.potentialEnergy,
    metrics.baseline.totalEnergy,
    metrics.baseline.linearMomentum.x,
    metrics.baseline.linearMomentum.y,
    metrics.baseline.angularMomentum,
  ].every(Number.isFinite);
}

function getConservationPresentation(
  snapshot: SimulationSnapshot | null,
  definition: SimulationDefinition,
): ConservationPresentation {
  if (!snapshot || !finiteSimulationDrifts(snapshot.metrics)) {
    return {
      heading: "Energy analysis",
      badge: "Unavailable",
      summary: "Numerical drift is unavailable until the deterministic core provides a finite analysis baseline.",
      metricStatus: "unavailable",
    };
  }

  if (!snapshot.metrics.conservationExpected) {
    const reasons = getNonConservativeReasons(definition);
    const explanation = reasons.length > 0
      ? reasons.join("; ")
      : "the active model exchanges or dissipates mechanical energy";
    return {
      heading: "Relative energy change",
      badge: "Non-conservative",
      summary: `Conservation is not expected: ${explanation}. Relative changes describe the active model and are not timestep-error evidence.`,
      metricStatus: "non-conservative model",
    };
  }

  const exceedsTolerance =
    Math.abs(snapshot.metrics.energyDrift) > EXPLORATORY_ENERGY_DRIFT_TOLERANCE;
  return {
    heading: "Numerical integration drift",
    badge: formatRelativeDrift(snapshot.metrics.energyDrift),
    badgeClassName: exceedsTolerance ? "metric-warning" : "metric-good",
    summary: exceedsTolerance
      ? "Numerical energy drift exceeds the suggested exploratory tolerance; reduce the timestep or use Precision mode."
      : "Numerical integration drift remains within the exploratory tolerance for this conservative sampled run.",
    metricStatus: "numerical integration drift",
  };
}

function getNonConservativeReasons(definition: SimulationDefinition): string[] {
  const reasons: string[] = [];
  if (definition.forceModel.drag && definition.forceModel.drag.coefficient > 0) {
    reasons.push("drag active");
  }
  if (definition.bodies.some((body) =>
    body.thrust && Math.hypot(body.thrust.x, body.thrust.y) > 0
  )) {
    reasons.push("continuous thrust active");
  }
  if (definition.bodies.some((body) => body.fixed)) {
    reasons.push("anchored body constraint");
  }

  switch (definition.collisionPolicy.type) {
    case "merge":
      reasons.push("merge collision model");
      break;
    case "inelastic":
      reasons.push("inelastic collision model");
      break;
    case "absorb":
      reasons.push("absorb collision model");
      break;
    case "elastic": {
      const restitution = definition.collisionPolicy.restitution;
      const nonUnitRestitution = restitution === undefined
        ? definition.bodies.some(
            (body) => Math.abs((body.restitution ?? 1) - 1) > CONSERVATION_EPSILON,
          )
        : Math.abs(restitution - 1) > CONSERVATION_EPSILON;
      if (nonUnitRestitution) reasons.push("non-unit restitution");
      break;
    }
    case "pass-through":
      break;
  }
  return reasons;
}

function analysisModelKey(definition: SimulationDefinition): string {
  return JSON.stringify({
    forceModel: definition.forceModel,
    collisionPolicy: definition.collisionPolicy,
    integrator: definition.integrator.id,
    runtime: {
      timestep: definition.runtime.timestep,
      substeps: definition.runtime.substeps,
      accuracyMode: definition.runtime.accuracyMode,
    },
  });
}

function observeAnalysisSnapshot(
  snapshot: SimulationSnapshot,
  modelKey: string,
): AnalysisSnapshotObservation {
  const baseline = snapshot.metrics.baseline;
  return {
    time: snapshot.time,
    step: snapshot.step,
    baselineKey: JSON.stringify({
      kineticEnergy: baseline.kineticEnergy,
      potentialEnergy: baseline.potentialEnergy,
      totalEnergy: baseline.totalEnergy,
      linearMomentum: baseline.linearMomentum,
      angularMomentum: baseline.angularMomentum,
      centerOfMass: baseline.centerOfMass,
      potentialReference: baseline.potentialReference,
    }),
    modelKey,
    bodyStateKey: JSON.stringify(snapshot.bodies.map((body) => ({
      id: body.id,
      mass: body.mass,
      radius: body.radius,
      position: body.position,
      velocity: body.velocity,
      fixed: body.fixed ?? false,
      absorber: body.absorber ?? false,
      restitution: body.restitution ?? null,
      dragCoefficient: body.dragCoefficient ?? null,
      thrust: body.thrust ?? null,
    }))),
  };
}

function isAnalysisBaselineReset(
  prior: AnalysisSnapshotObservation,
  next: AnalysisSnapshotObservation,
): boolean {
  if (next.time < prior.time || next.step < prior.step) return true;
  if (next.baselineKey !== prior.baselineKey || next.modelKey !== prior.modelKey) return true;
  return (
    next.time === prior.time &&
    next.step === prior.step &&
    next.bodyStateKey !== prior.bodyStateKey
  );
}

function formatRelativeDrift(value: number): string {
  return `${(value * 100).toExponential(2)}%`;
}

function formatMomentumDrift(metrics: SimulationMetrics): string {
  const baselineMomentum = Math.hypot(
    metrics.baseline.linearMomentum.x,
    metrics.baseline.linearMomentum.y,
  );
  return baselineMomentum < CONSERVATION_EPSILON
    ? `${metrics.momentumDrift.toExponential(2)} absolute residual`
    : formatRelativeDrift(metrics.momentumDrift);
}

export const AnalysisTray: React.FC = () => {
  const storedBodies = useUniverseStore((state) => state.bodies);
  const bodies = storedBodies ?? EMPTY_BODIES;
  const params = useUniverseStore((state) => state.params);
  const simulationSnapshot = useUniverseStore((state) => state.simulationSnapshot);
  const simulationTime = useUniverseStore((state) => state.simulationTime);
  const stepCount = useUniverseStore((state) => state.stepCount);
  const selectedBodyId = useUniverseStore((state) => state.selectedBodyId);
  const playing = useUniverseStore((state) => state.playing);
  const updateBody = useUniverseStore((state) => state.updateBody);
  const simulationEvents = useUniverseStore((state) => state.simulationEvents);
  const analysisOpen = useLaboratoryUiStore((state) => state.analysisOpen);
  const setAnalysisOpen = useLaboratoryUiStore((state) => state.setAnalysisOpen);
  const notices = useLaboratoryUiStore((state) => state.eventNotices);
  const activeChallenge = useLaboratoryUiStore((state) => state.activeChallenge);
  const [samples, setSamples] = useState<EnergySample[]>([]);
  const [baselineResetNotice, setBaselineResetNotice] = useState(false);
  const priorObservationRef = useRef<AnalysisSnapshotObservation | null>(null);

  const liveDefinition = useMemo(
    () => createLiveSimulationDefinition(bodies, params, "analysis-tray-live-metrics"),
    [bodies, params],
  );
  const modelKey = useMemo(() => analysisModelKey(liveDefinition), [liveDefinition]);
  const conservationPresentation = getConservationPresentation(
    simulationSnapshot,
    liveDefinition,
  );
  const pair = useMemo(
    () => getOrbitalPairReading(bodies, params, selectedBodyId),
    [bodies, params, selectedBodyId],
  );
  const selected = bodies.find((body) => body.id === selectedBodyId) ?? null;
  const circularRecommendation = useMemo(
    () => (pair ? getCircularVelocityRecommendation(pair, selectedBodyId) : null),
    [pair, selectedBodyId],
  );
  const circularVelocityRestriction = challengeControlRestriction(
    activeChallenge,
    "circularVelocity",
    "edit-body",
  );
  const circularVelocityDisabledReason = playing
    ? "Pause the experiment before applying a circular-velocity suggestion."
    : circularVelocityRestriction;

  useEffect(() => {
    if (!simulationSnapshot) {
      if (simulationTime === 0 && stepCount === 0) {
        priorObservationRef.current = null;
        setSamples((previous) => (previous.length === 0 ? previous : []));
        setBaselineResetNotice(false);
      }
      return;
    }
    const totalEnergy = simulationSnapshot.metrics.conservation.totalEnergy;
    if (!Number.isFinite(totalEnergy)) return;

    const observation = observeAnalysisSnapshot(simulationSnapshot, modelKey);
    const prior = priorObservationRef.current;
    const baselineReset = prior !== null && isAnalysisBaselineReset(prior, observation);
    priorObservationRef.current = observation;

    setSamples((previous) => {
      const sample = { time: simulationSnapshot.time, energy: totalEnergy };
      if (baselineReset) return [sample];
      const last = previous[previous.length - 1];
      if (last && Math.abs(last.time - sample.time) < 1e-10) {
        if (last.energy === sample.energy) return previous;
        return [...previous.slice(0, -1), sample];
      }
      return [...previous, sample].slice(-MAX_ENERGY_SAMPLES);
    });
    if (baselineReset) {
      setBaselineResetNotice(!(observation.time === 0 && observation.step === 0));
    }
  }, [modelKey, simulationSnapshot, simulationTime, stepCount]);

  const orbitalPairLabel = pair
    ? `${pair.target.id} about ${pair.primary.id}${selected?.id === pair.primary.id ? " · selected primary" : ""}`
    : selected?.id ?? "No target";
  const orbitAvailabilityMessage = getOrbitAvailabilityMessage(bodies.length);

  return (
    <section className={analysisOpen ? "analysis-tray" : "analysis-tray is-collapsed"} aria-labelledby="analysis-heading">
      <button
        className="analysis-tray-toggle"
        onClick={() => setAnalysisOpen(!analysisOpen)}
        aria-expanded={analysisOpen}
      >
        <span>
          <span className="section-kicker">Live measurements</span>
          <strong id="analysis-heading">Analysis</strong>
        </span>
        <span aria-hidden="true">{analysisOpen ? "⌄" : "⌃"}</span>
      </button>
      {analysisOpen && (
        <div className="analysis-grid">
          <article className="analysis-card analysis-chart-card">
            <div className="analysis-card-heading">
              <h3>{conservationPresentation.heading}</h3>
              <span className={conservationPresentation.badgeClassName}>
                {conservationPresentation.badge}
              </span>
            </div>
            <EnergyChart samples={simulationSnapshot ? samples : []} />
            {simulationSnapshot && finiteSimulationDrifts(simulationSnapshot.metrics) && (
              <dl className="metric-grid conservation-drift-grid">
                <Metric
                  label={simulationSnapshot.metrics.conservationExpected ? "Energy drift" : "Relative ΔE"}
                  value={formatRelativeDrift(simulationSnapshot.metrics.energyDrift)}
                  status={conservationPresentation.metricStatus}
                />
                <Metric
                  label={simulationSnapshot.metrics.conservationExpected ? "Momentum drift" : "Momentum change"}
                  value={formatMomentumDrift(simulationSnapshot.metrics)}
                  status={conservationPresentation.metricStatus}
                />
                <Metric
                  label={simulationSnapshot.metrics.conservationExpected ? "Angular momentum drift" : "Angular momentum change"}
                  value={formatRelativeDrift(simulationSnapshot.metrics.angularMomentumDrift)}
                  status={conservationPresentation.metricStatus}
                />
              </dl>
            )}
            <p className="chart-summary" aria-live="polite">
              Bounded to {MAX_ENERGY_SAMPLES} samples. {conservationPresentation.summary}
            </p>
            {baselineResetNotice && (
              <p className="analysis-baseline-notice" role="status">
                Analysis baseline reset after intervention. Intentional physical change is excluded from numerical drift.
              </p>
            )}
          </article>
          <article className="analysis-card orbital-reading-card">
            <div className="analysis-card-heading">
              <h3>Orbital reading</h3>
              <span>{orbitalPairLabel}</span>
            </div>
            {pair ? (
              <>
                <dl className="metric-grid">
                  <OrbitalMetric label="Separation" quantity={pair.analysis.separation} />
                  <Metric
                    label="Relative speed"
                    value={`${Math.hypot(pair.analysis.relativeVelocity.x, pair.analysis.relativeVelocity.y).toFixed(3)} LU/TU`}
                    status="exact current state"
                    description="Current speed of the target relative to the primary in the live runtime."
                  />
                  <OrbitalMetric label="Force" quantity={pair.analysis.gravitationalForce} />
                  <OrbitalMetric label="Circular v" quantity={pair.analysis.circularOrbitVelocity} />
                  <OrbitalMetric label="Escape v" quantity={pair.analysis.escapeVelocity} />
                  <OrbitalMetric label="Eccentricity" quantity={pair.analysis.eccentricity} />
                </dl>
                <p className="section-kicker orbital-section-kicker">Osculating two-body elements</p>
                <dl className="metric-grid">
                  <OrbitalMetric label="Semi-major axis" quantity={pair.analysis.semiMajorAxis} />
                  <OrbitalMetric label="Periapsis" quantity={pair.analysis.periapsis} />
                  <OrbitalMetric label="Apoapsis" quantity={pair.analysis.apoapsis} />
                  <OrbitalMetric label="Period" quantity={pair.analysis.estimatedOrbitalPeriod} />
                  <OrbitalMetric label="True anomaly" quantity={pair.analysis.trueAnomaly} />
                  <Metric
                    label="Barycenter"
                    value={formatVector(pair.analysis.barycenter)}
                    status={pair.anchoredPrimary ? "instantaneous mass center" : "exact current state"}
                    description={pair.anchoredPrimary
                      ? "Mass-weighted pair center at this instant. An anchored primary means it is not a conserved free-pair barycenter."
                      : "Mass-weighted pair center at the current simulation state."}
                  />
                </dl>
                <p className="reading-conclusion" role="status">
                  {getOrbitalConclusion(pair.analysis, pair.anchoredPrimary)}
                </p>
                <CircularVelocityHelper
                  recommendation={circularRecommendation}
                  targetId={pair.target.id}
                  disabledReason={circularVelocityDisabledReason}
                  unavailableReason={getCircularVelocityUnavailableReason(pair, selectedBodyId)}
                  onApply={() => {
                    if (!circularRecommendation || circularVelocityDisabledReason) return;
                    updateBody(pair.target.id, { velocity: circularRecommendation.velocity });
                  }}
                />
              </>
            ) : (
              <p className="empty-analysis" role="status">{orbitAvailabilityMessage}</p>
            )}
          </article>
          <article className="analysis-card explanation-card">
            <div className="analysis-card-heading">
              <h3>Explain</h3>
              <span>{pair?.anchoredPrimary ? "anchored central body" : "Newtonian pair"}</span>
            </div>
            {pair && pair.analysis.circularOrbitVelocity.status === "analytic-estimate" ? (
              <>
                <p className="formula">F = Gm₁m₂ / r²</p>
                <p className="substitution">
                  {params.G.toFixed(3)} × {pair.primary.mass.toFixed(2)} × {pair.target.mass.toFixed(2)} / {pair.analysis.separation.value?.toFixed(2)}² = {pair.analysis.gravitationalForce.value?.toExponential(3)}
                </p>
                <p>
                  {pair.analysis.circularOrbitVelocity.explanation}
                </p>
              </>
            ) : (
              <p>
                {pair?.analysis.circularOrbitVelocity.explanation ?? orbitAvailabilityMessage}
              </p>
            )}
          </article>
          <article className="analysis-card events-card">
            <div className="analysis-card-heading">
              <h3>Events</h3>
              <span>{simulationEvents.length + notices.length} retained</span>
            </div>
            <ol className="event-list">
              {simulationEvents.length === 0 && notices.length === 0 ? (
                <li className="empty-event">Run an experiment to collect explicit event notices.</li>
              ) : (
                [...simulationEvents]
                  .slice(-4)
                  .reverse()
                  .map((event) => (
                  <li key={event.id}>
                    <span className="event-dot event" aria-hidden="true" />
                    <span>
                      <strong>{event.type.replaceAll("-", " ")}</strong>
                      {` at ${event.simulationTime.toFixed(3)} TU — ${event.explanation}`}
                    </span>
                  </li>
                ))
              )}
              {simulationEvents.length === 0 && notices.slice(0, 4).map((notice) => (
                <li key={notice.id}>
                  <span className={`event-dot ${notice.type}`} aria-hidden="true" />
                  <span><strong>{notice.label}</strong>{notice.detail ? ` — ${notice.detail}` : ""}</span>
                </li>
              ))}
            </ol>
          </article>
          <PrecisionStudyPanel />
        </div>
      )}
    </section>
  );
};

const OrbitalMetric: React.FC<{ label: string; quantity: OrbitalQuantity }> = ({ label, quantity }) => (
  <Metric
    label={label}
    value={formatOrbitalQuantityValue(quantity)}
    status={formatQuantityStatus(quantity.status)}
    description={quantity.explanation}
  />
);

const Metric: React.FC<{
  label: string;
  value: React.ReactNode;
  status?: string;
  description?: string;
}> = ({ label, value, status, description }) => (
  <div>
    <dt>{label}</dt>
    <dd title={description}>
      {value}
      {status && <span className="metric-status">{status}</span>}
    </dd>
  </div>
);

const CircularVelocityHelper: React.FC<{
  recommendation: CircularVelocityRecommendation | null;
  targetId: string;
  disabledReason: string | null;
  unavailableReason: string | null;
  onApply: () => void;
}> = ({ recommendation, targetId, disabledReason, unavailableReason, onApply }) => {
  if (!recommendation) {
    return (
      <p className="circular-velocity-helper" role="status">
        Circular-velocity helper unavailable: {unavailableReason ?? "select a moving body in an eligible two-body model."}
      </p>
    );
  }
  return (
    <div className="circular-velocity-helper">
      <button
        type="button"
        className="btn"
        disabled={Boolean(disabledReason)}
        title={disabledReason ?? recommendation.explanation}
        onClick={onApply}
      >
        Set {targetId} to circular speed
      </button>
      <p>
        {recommendation.relativeSpeed.toFixed(3)} LU/TU · {recommendation.explanation}
      </p>
      {disabledReason && <p role="status">{disabledReason}</p>}
    </div>
  );
};

function getOrbitAvailabilityMessage(bodyCount: number): string {
  if (bodyCount === 0) return "Create two bodies to inspect a relative orbit.";
  if (bodyCount === 1) return "Orbital elements require a second body.";
  return "Orbital elements are unavailable for this N-body scene; reduce to exactly two live bodies for the shared two-body analysis.";
}

function getCircularVelocityUnavailableReason(
  pair: OrbitalPairReading,
  selectedBodyId: string | null,
): string | null {
  if (selectedBodyId === null) return "select the moving body whose velocity you want to change.";
  if (selectedBodyId !== pair.target.id) return "select the moving target body rather than the primary.";
  if (pair.target.fixed) return "the selected target is anchored and cannot receive a live velocity edit.";
  return pair.analysis.circularOrbitVelocity.explanation;
}

function getOrbitalConclusion(analysis: OrbitalAnalysis, anchoredPrimary: boolean): string {
  const statuses = [
    analysis.semiMajorAxis,
    analysis.periapsis,
    analysis.apoapsis,
    analysis.estimatedOrbitalPeriod,
    analysis.trueAnomaly,
  ].map((quantity) => quantity.status);
  if (statuses.every((status) => status === "analytic-estimate")) {
    return anchoredPrimary
      ? "Osculating elements are analytic estimates for the anchored central-body model."
      : "Osculating elements are analytic estimates for the current conservative two-body state.";
  }
  if (statuses.some((status) => status === "outside-reliable-conditions")) {
    return "Orbital elements are shown as outside reliable conditions rather than inferred from the modified live model.";
  }
  return "Some orbital elements are unavailable at this state; inspect each metric status for the applicability boundary.";
}

function formatOrbitalQuantityValue(quantity: OrbitalQuantity): string {
  if (quantity.value === undefined || !Number.isFinite(quantity.value)) {
    return quantity.status === "outside-reliable-conditions" ? "Outside model" : "Unavailable";
  }
  const unit = formatUnit(quantity.unit);
  return `${formatMetricNumber(quantity.value)}${unit ? ` ${unit}` : ""}`;
}

function formatQuantityStatus(status: OrbitalQuantityStatus): string {
  switch (status) {
    case "exact-current-state":
      return "exact current state";
    case "analytic-estimate":
      return "analytic estimate";
    case "numerical-estimate":
      return "numerical estimate";
    case "outside-reliable-conditions":
      return "outside reliable conditions";
    case "unavailable":
      return "unavailable";
  }
}

function formatMetricNumber(value: number): string {
  const absolute = Math.abs(value);
  if (absolute !== 0 && (absolute >= 100_000 || absolute < 0.001)) return value.toExponential(3);
  return value.toFixed(3);
}

function formatUnit(unit: UnitLabel): string {
  return unit === "1" ? "rad" : unit;
}

function formatVector(vector: Vec2): string {
  if (!Number.isFinite(vector.x) || !Number.isFinite(vector.y)) return "Unavailable";
  return `(${formatMetricNumber(vector.x)}, ${formatMetricNumber(vector.y)}) LU`;
}

const EnergyChart: React.FC<{ samples: EnergySample[] }> = ({ samples }) => {
  if (samples.length < 2) {
    return <div className="energy-chart-empty">Collecting deterministic samples…</div>;
  }
  const width = 360;
  const height = 96;
  const energies = samples.map((sample) => sample.energy);
  const min = Math.min(...energies);
  const max = Math.max(...energies);
  const range = Math.max(1e-9, max - min);
  const points = samples
    .map((sample, index) => {
      const x = (index / Math.max(1, samples.length - 1)) * width;
      const y = height - ((sample.energy - min) / range) * (height - 12) - 6;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
  return (
    <svg className="energy-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Energy series ranging from ${min.toExponential(2)} to ${max.toExponential(2)}`}>
      <path d={`M0 ${height - 6}H${width}`} className="chart-axis" />
      <polyline points={points} className="chart-line" />
    </svg>
  );
};
