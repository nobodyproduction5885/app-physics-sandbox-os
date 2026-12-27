import React, { useMemo, useState } from "react";
import { challengeCatalog } from "../challenges/catalog/challengeCatalog";
import {
  createExperimentFromChallenge,
  type ChallengeDefinition
} from "../challenges/model/challengeDefinition";
import { evaluateChallenge, type ChallengeResult } from "../challenges/scoring/challengeScoring";
import { useUniverseStore } from "../state/universeStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { loadDocumentIntoLiveUniverse } from "./experimentBridge";
import { clearActiveExperiment } from "../experiments/persistence/activeExperimentSession";

export const ChallengeGalaxyPage: React.FC = () => {
  const [selectedId, setSelectedId] = useState(challengeCatalog[0]?.id ?? "");
  const [attempts, setAttempts] = useState(0);
  const [result, setResult] = useState<ChallengeResult | null>(null);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const startChallengeSession = useLaboratoryUiStore((state) => state.startChallengeSession);
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);
  const selected = useMemo(
    () => challengeCatalog.find((challenge) => challenge.id === selectedId) ?? challengeCatalog[0],
    [selectedId]
  );

  if (!selected) return null;

  const start = () => {
    startChallengeSession(selected);
    // Challenge start states are their own guided sessions, not edits to the
    // participant's currently autosaved experiment.
    clearActiveExperiment();
    loadDocumentIntoLiveUniverse(createExperimentFromChallenge(selected));
    setAttempts(0);
    setResult(null);
    setActiveWorkspace("laboratory");
    addEventNotice({ type: "info", label: `Challenge loaded: ${selected.title}`, detail: "Mission locks and allowed tools now apply to the shared laboratory until you leave the challenge." });
  };

  const evaluate = () => {
    const state = useUniverseStore.getState();
    const metrics = deriveChallengeMetrics(selected);
    const next = evaluateChallenge(selected, { metrics, elapsedTime: state.simulationTime, attempts });
    setAttempts((current) => current + 1);
    setResult(next);
    addEventNotice({
      type: next.status === "success" ? "success" : next.status === "failure" ? "warning" : "info",
      label: `${selected.title}: ${next.status}`,
      detail: `${next.grade} · ${next.score.toFixed(0)} points`
    });
  };

  return (
    <section className="lab-workspace-page challenge-page" aria-labelledby="challenge-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Guided discovery</span>
          <h2 id="challenge-heading">Challenge Galaxy</h2>
          <p>Ten deterministic missions use the same orbital model as the laboratory. Each tells you what is being measured, which tools are allowed, and where the model’s limits begin.</p>
        </div>
        <button className="workspace-primary-button" onClick={start}>Start {selected.title}</button>
      </header>
      <div className="challenge-layout">
        <nav className="challenge-list" aria-label="Challenge catalog">
          {challengeCatalog.map((challenge, index) => (
            <button
              key={challenge.id}
              className={challenge.id === selected.id ? "is-active" : ""}
              onClick={() => { setSelectedId(challenge.id); setResult(null); setAttempts(0); }}
            >
              <span>{String(index + 1).padStart(2, "0")}</span>
              <strong>{challenge.title}</strong>
            </button>
          ))}
        </nav>
        <article className="challenge-detail">
          <span className="section-kicker">Learning objective</span>
          <h3>{selected.title}</h3>
          <p>{selected.description}</p>
          <p className="challenge-objective">{selected.learningObjective}</p>
          <div className="challenge-facts">
            <div><span>Duration</span><strong>{selected.evaluationDuration} TU</strong></div>
            <div><span>Integrator</span><strong>{selected.startingExperiment.integrator}</strong></div>
            <div><span>Seed</span><strong>{selected.deterministicValidation.seed}</strong></div>
            <div><span>Locked</span><strong>{selected.lockedControls.length || "None"}</strong></div>
          </div>
          <div className="challenge-columns">
            <section><h4>Success conditions</h4><ul>{selected.successConditions.map((condition) => <li key={condition.description}>{condition.description}</li>)}</ul></section>
            <section><h4>Allowed tools</h4><ul>{selected.allowedTools.map((tool) => <li key={tool}>{tool.replaceAll("-", " ")}</li>)}</ul></section>
          </div>
          <section className="challenge-prompt"><h4>Guided experiment</h4><p>{selected.guidedPrompts[0]}</p></section>
          <p className="challenge-evidence-note">Evaluation uses the retained live event stream, impulses, current detector state, and numerical metrics from this run.</p>
          <div className="challenge-actions">
            <button className="workspace-primary-button" onClick={start}>Load start state</button>
            <button onClick={evaluate}>Evaluate current run</button>
          </div>
          {result && <ChallengeResultPanel result={result} challenge={selected} attempts={attempts} />}
        </article>
      </div>
    </section>
  );
};

const ChallengeResultPanel: React.FC<{ result: ChallengeResult; challenge: ChallengeDefinition; attempts: number }> = ({ result, challenge, attempts }) => (
  <section className={`challenge-result is-${result.status}`} aria-live="polite">
    <div><span>Attempt {attempts}</span><strong>{result.status === "success" ? "Mission complete" : result.status === "failure" ? "Mission failed" : "Continue experimenting"}</strong></div>
    <span className="challenge-grade">{result.grade} · {result.score.toFixed(0)}</span>
    <p>{result.explanation}</p>
    <ul className="challenge-condition-readout" aria-label="Challenge evidence">
      {[...result.successConditions, ...result.failureConditions].map((condition) => (
        <li key={`${condition.condition.metric}-${condition.condition.description}`} className={condition.met ? "is-met" : "is-open"}>
          <span>{condition.met ? "Met" : "Open"}</span>
          {condition.condition.description}
          <strong>{condition.actualValue === null ? "—" : condition.actualValue.toPrecision(4)}</strong>
        </li>
      ))}
    </ul>
    {result.hint && <p className="challenge-hint"><strong>Hint:</strong> {result.hint}</p>}
    {result.status === "success" && <p className="challenge-explanation">{challenge.postRunExplanation}</p>}
  </section>
);

export function deriveChallengeMetrics(challenge: ChallengeDefinition) {
  const state = useUniverseStore.getState();
  const bodies = state.bodies ?? [];
  const initialBodies = challenge.startingExperiment.universe.bodies;
  const [first, second] = resolveMetricPair(challenge.id, bodies);
  const [initialFirst, initialSecond] = resolveMetricPair(challenge.id, initialBodies);
  const separation = first && second ? Math.hypot(first.position.x - second.position.x, first.position.y - second.position.y) : 0;
  const initialSeparation = initialFirst && initialSecond
    ? Math.hypot(initialFirst.position.x - initialSecond.position.x, initialFirst.position.y - initialSecond.position.y)
    : separation;
  const measuredRelativeSpeed = first && second
    ? Math.hypot(first.velocity.x - second.velocity.x, first.velocity.y - second.velocity.y)
    : 0;
  const collisionEvents = state.simulationEvents.filter((event) => event.type === "collision");
  const protectedIds = new Set(initialBodies.filter((body) => body.fixed).map((body) => body.id));
  const protectedCollisions = collisionEvents.filter((event) =>
    event.involvedBodyIds.some((id) => protectedIds.has(id))
  );
  const impulseEvents = state.simulationEvents.filter((event) => event.type === "impulse");
  const fuelUsed = impulseEvents.reduce(
    (total, event) => total + Math.max(0, event.measurements.magnitude ?? 0),
    0
  );
  const collisionRelativeSpeed = collisionEvents
    .map((event) => event.measurements.relativeSpeed)
    .filter((value): value is number => typeof value === "number" && Number.isFinite(value))
    .at(-1);
  const detector = state.simulationSnapshot?.eventDetectorState;
  const escaped = (detector?.escapedBodyIds.length ?? 0) > 0 ? 1 : 0;
  const captured = (detector?.capturedBodyIds.length ?? 0) > 0 ? 1 : 0;
  const energyDrift = Math.abs(state.simulationSnapshot?.metrics.energyDrift ?? 0);
  const binaryBarycenterError = challenge.id === "binary-balance"
    ? barycenterDistance(bodies)
    : Math.abs(separation - initialSeparation);
  return {
    "stability-duration": state.simulationTime,
    "completion-time": state.simulationTime,
    "final-orbit-error": binaryBarycenterError,
    "collision-count": collisionEvents.length,
    "protected-body-collisions": protectedCollisions.length,
    "fuel-used": fuelUsed,
    "intervention-count": impulseEvents.length,
    "numerical-accuracy": 1 / (1 + energyDrift),
    "energy-drift": energyDrift,
    "escape-achieved": escaped,
    "capture-achieved": captured,
    "rendezvous-distance": separation,
    "relative-speed": collisionRelativeSpeed ?? measuredRelativeSpeed,
    "periapsis-error": Math.abs(separation - initialSeparation),
    "apoapsis-error": Math.abs(separation - initialSeparation)
  };
}

function resolveMetricPair<T extends { id: string; mass: number }>(
  challengeId: string,
  bodies: readonly T[]
): [T | undefined, T | undefined] {
  const namedPairs: Partial<Record<string, readonly [string, string]>> = {
    "controlled-collision": ["left", "right"],
    "orbital-rendezvous": ["target", "chaser"],
    "capture-a-moon": ["planet", "moon"]
  };
  const pair = namedPairs[challengeId];
  if (pair) {
    const first = bodies.find((body) => body.id === pair[0]);
    const second = bodies.find((body) => body.id === pair[1]);
    if (first && second) return [first, second];
  }
  const byMass = [...bodies].sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id));
  return [byMass[0], byMass[1]];
}

function barycenterDistance(bodies: readonly { mass: number; position: { x: number; y: number } }[]): number {
  const totalMass = bodies.reduce((total, body) => total + body.mass, 0);
  if (totalMass <= 0) return 0;
  const x = bodies.reduce((total, body) => total + body.position.x * body.mass, 0) / totalMass;
  const y = bodies.reduce((total, body) => total + body.position.y * body.mass, 0) / totalMass;
  return Math.hypot(x, y);
}
