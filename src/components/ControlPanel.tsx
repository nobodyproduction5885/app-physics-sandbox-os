import React, { useEffect, useState } from "react";
import {
  createExperimentFile,
  serializeExperimentFile
} from "../experiments/experimentFile";
import type { Body } from "../physics/types";
import type { ChallengeTool } from "../challenges/model/challengeDefinition";
import { challengeControlRestriction } from "../challenges/runtime/challengeSession";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { LongRunRetentionPanel } from "./LongRunRetentionPanel";

export const ControlPanel: React.FC = () => {
  const simulationType = useUniverseStore((s) => s.simulationType);
  const params = useUniverseStore((s) => s.params);
  const setParams = useUniverseStore((s) => s.setParams);
  const playing = useUniverseStore((s) => s.playing);
  const togglePlaying = useUniverseStore((s) => s.togglePlaying);
  const playbackSpeed = useUniverseStore((s) => s.playbackSpeed);
  const setPlaybackSpeed = useUniverseStore((s) => s.setPlaybackSpeed);
  const stepOnce = useUniverseStore((s) => s.stepOnce);
  const reset = useUniverseStore((s) => s.reset);
  const diagnostics = useUniverseStore((s) => s.diagnostics);
  const stepCount = useUniverseStore((s) => s.stepCount);
  const simulationTime = useUniverseStore((s) => s.simulationTime);
  const fps = useUniverseStore((s) => s.fps);
  const selectedBodyId = useUniverseStore((s) => s.selectedBodyId);
  const bodies = useUniverseStore((s) => s.bodies);
  const updateBody = useUniverseStore((s) => s.updateBody);
  const applyImpulse = useUniverseStore((s) => s.applyImpulse);
  const duplicateBody = useUniverseStore((s) => s.duplicateBody);
  const removeBody = useUniverseStore((s) => s.removeBody);
  const measurement = useUniverseStore((s) => s.measurement);
  const viewport = useUniverseStore((s) => s.viewport);
  const setViewport = useUniverseStore((s) => s.setViewport);
  const importExperimentText = useUniverseStore((s) => s.importExperimentText);
  const activeChallenge = useLaboratoryUiStore((s) => s.activeChallenge);
  const clearChallengeSession = useLaboratoryUiStore((s) => s.clearChallengeSession);

  const isSupportedMode = simulationType === "nbody";
  const selectedBody = bodies?.find((body) => body.id === selectedBodyId);
  const supportsPotentialEnergy =
    isSupportedMode && Math.abs(params.gravityExponent - 2) < 1e-9;
  const measuredDistance = measurement
    ? Math.hypot(
        measurement.end.x - measurement.start.x,
        measurement.end.y - measurement.start.y
      )
      : null;
  const controlRestriction = (controlId: string, requiredTool?: ChallengeTool) =>
    challengeControlRestriction(activeChallenge, controlId, requiredTool);
  const isControlDisabled = (controlId: string, requiredTool?: ChallengeTool) =>
    controlRestriction(controlId, requiredTool) !== null;
  const bodyEditRestriction = controlRestriction("body", "edit-body");
  const continuousThrustRestriction =
    controlRestriction("continuousThrust", "edit-body") ??
    controlRestriction("continuousThrust", "continuous-thrust");
  const impulseRestriction = controlRestriction("impulse", "apply-impulse");
  const createBodyRestriction = controlRestriction("createBody", "create-body");
  const deleteBodyRestriction = controlRestriction("deleteBody", "delete-body");

  const handleExport = () => {
    if (!isSupportedMode || !bodies || bodies.length === 0) {
      alert("Only supported Orbital Laboratory N-body experiments can be exported.");
      return;
    }

    const file = createExperimentFile({
      params,
      bodies,
      viewport,
      stepCount,
      simulationTime,
      playbackSpeed
    });
    const blob = new Blob([serializeExperimentFile(file)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `orbital-laboratory-${file.createdAt
      .slice(0, 19)
      .replace(/:/g, "-")}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  };

  const handleImport = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".json,application/json";
    input.onchange = (event) => {
      const file = (event.target as HTMLInputElement).files?.[0];
      if (!file) return;

      const reader = new FileReader();
      reader.onload = (loadEvent) => {
        const text = loadEvent.target?.result;
        if (typeof text !== "string") {
          alert("The selected experiment file could not be read as text.");
          return;
        }

        const result = importExperimentText(text);
        if (!result.ok) alert(result.error);
        else clearChallengeSession();
      };
      reader.onerror = () => {
        alert("The selected experiment file could not be read.");
      };
      reader.readAsText(file);
    };
    input.click();
  };

  const handleSnapshot = () => {
    const canvas = document.querySelector<HTMLCanvasElement>(".viewport-canvas");
    if (!canvas) {
      alert("The orbital canvas is not available for a snapshot yet.");
      return;
    }
    canvas.toBlob((blob) => {
      if (!blob) {
        alert("The browser could not encode this canvas snapshot.");
        return;
      }
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `orbital-laboratory-snapshot-${simulationTime.toFixed(3)}-TU.png`;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    }, "image/png");
  };

  const patchSelectedBody = (patch: Partial<Omit<Body, "id">>) => {
    if (selectedBody && !bodyEditRestriction) updateBody(selectedBody.id, patch);
  };

  return (
    <div>
      {!isSupportedMode && (
        <div className="mode-warning" role="alert">
          <strong>Experimental prototype loaded</strong>
          <span>
            This simulation family is preserved for research but is not a supported
            Orbital Laboratory mode. Its controls and diagnostics are intentionally hidden.
          </span>
          <button className="btn btn-primary" onClick={reset}>
            Return to Orbital Laboratory
          </button>
        </div>
      )}

      {isSupportedMode && (
        <>
          {activeChallenge && (
            <section className="mode-warning challenge-constraint-notice" role="status">
              <strong>{activeChallenge.title} mission rules are active</strong>
              <span>
                Locked controls and unavailable tools are disabled in this laboratory. Camera and measurement tools remain available because they do not change the experiment.
              </span>
              <span>
                Locked: {activeChallenge.lockedControls.length > 0
                  ? activeChallenge.lockedControls.join(", ")
                  : "None declared"}
              </span>
              <button className="btn" type="button" onClick={clearChallengeSession}>
                Leave challenge
              </button>
            </section>
          )}
          <div className="panel-section">
            <h2>Physics laws</h2>
            <p className="panel-hint">
              Laboratory units are dimensionless but named consistently: LU (length),
              MU (mass), and TU (time). They are not calibrated to SI units.
            </p>
            <RangeField
              label="G"
              min={-1}
              max={1}
              step={0.01}
              value={params.G}
              onChange={(value) => setParams({ G: value })}
              disabled={isControlDisabled("G", "change-gravity")}
              disabledReason={controlRestriction("G", "change-gravity")}
            />
            <RangeField
              label="Gravity exponent"
              min={1}
              max={4}
              step={0.05}
              value={params.gravityExponent}
              onChange={(value) => setParams({ gravityExponent: value })}
              disabled={isControlDisabled("gravityExponent", "change-gravity")}
              disabledReason={controlRestriction("gravityExponent", "change-gravity")}
            />
            <RangeField
              label="Time step (dt)"
              min={0.001}
              max={0.05}
              step={0.001}
              value={params.dt}
              onChange={(value) => setParams({ dt: value })}
              disabled={isControlDisabled("timestep", "change-timestep")}
              disabledReason={controlRestriction("timestep", "change-timestep")}
            />
            <RangeField
              label="Softening"
              min={0}
              max={1}
              step={0.01}
              value={params.softening}
              onChange={(value) => setParams({ softening: value })}
              disabled={isControlDisabled("softening", "change-gravity")}
              disabledReason={controlRestriction("softening", "change-gravity")}
            />
            {params.airDensity !== undefined && (
              <RangeField
                label="Air density"
                min={0}
                max={0.01}
                step={0.0001}
                value={params.airDensity}
                onChange={(value) => setParams({ airDensity: value })}
                disabled={isControlDisabled("airDensity", "change-gravity")}
                disabledReason={controlRestriction("airDensity", "change-gravity")}
              />
            )}
            <label className="field">
              <span>Collision policy</span>
              <select
                aria-label="Collision policy"
                value={params.collisionPolicy ?? "elastic"}
                disabled={isControlDisabled("collisionPolicy")}
                title={controlRestriction("collisionPolicy") ?? undefined}
                onChange={(event) =>
                  setParams({
                    collisionPolicy: event.target.value as NonNullable<
                      typeof params.collisionPolicy
                    >
                  })
                }
              >
                <option value="elastic">Elastic bounce</option>
                <option value="inelastic">Inelastic bounce</option>
                <option value="merge">Merge (stable ID survivor)</option>
                <option value="absorb">Absorb (designated body only)</option>
                <option value="pass-through">Pass through</option>
              </select>
            </label>
            {params.collisionPolicy !== "inelastic" &&
              params.collisionPolicy !== "merge" &&
              params.collisionPolicy !== "absorb" &&
              params.collisionPolicy !== "pass-through" && (
                <RangeField
                  label="Restitution"
                  min={0}
                  max={1}
                  step={0.05}
                  value={params.restitution ?? 0.8}
                  onChange={(value) => setParams({ restitution: value })}
                  disabled={isControlDisabled("restitution")}
                  disabledReason={controlRestriction("restitution")}
                />
              )}
            <p className="panel-hint">
              Merge and absorb conserve momentum and combine mass/radius. Absorb only
              acts when exactly one colliding body is marked as an absorber.
            </p>
          </div>

          <div className="panel-section">
            <h2>Execution accuracy</h2>
            <label className="field">
              <span>Integrator</span>
              <select
                aria-label="Integrator"
                value={params.integrator ?? "velocity-verlet"}
                disabled={isControlDisabled("integrator", "change-integrator")}
                title={controlRestriction("integrator", "change-integrator") ?? undefined}
                onChange={(event) =>
                  setParams({
                    integrator: event.target.value as "velocity-verlet" | "rk4"
                  })
                }
              >
                <option value="velocity-verlet">Velocity Verlet — symplectic</option>
                <option value="rk4">Runge–Kutta 4 — reference</option>
              </select>
            </label>
            <label className="field">
              <span>Accuracy mode</span>
              <select
                aria-label="Accuracy mode"
                value={params.accuracyMode ?? "interactive"}
                disabled={isControlDisabled("accuracyMode", "change-timestep")}
                title={controlRestriction("accuracyMode", "change-timestep") ?? undefined}
                onChange={(event) => {
                  const accuracyMode = event.target.value as NonNullable<
                    typeof params.accuracyMode
                  >;
                  setParams({
                    accuracyMode,
                    substeps: accuracyMode === "precision" ? 2 : 1
                  });
                }}
              >
                <option value="interactive">Interactive — responsive</option>
                <option value="precision">Precision — two substeps</option>
                <option value="large-system">Large System — bounded cadence</option>
                <option value="analysis">Analysis — stable sampling</option>
              </select>
            </label>
            <RangeField
              label="Substeps"
              min={1}
              max={16}
              step={1}
              value={params.substeps ?? 1}
              onChange={(value) => setParams({ substeps: Math.round(value) })}
              disabled={isControlDisabled("substeps", "change-timestep")}
              disabledReason={controlRestriction("substeps", "change-timestep")}
            />
            <p className="panel-hint">
              Precision mode uses smaller deterministic substeps. RK4 is higher order,
              but it is not symplectic and may drift on a long conservative run.
            </p>
          </div>

          <div className="panel-section">
            <h2>Simulation</h2>
            <div className="button-row">
              <button className="btn btn-primary" onClick={togglePlaying}>
                {playing ? "Pause" : "Play"}
              </button>
              <button className="btn" onClick={stepOnce}>
                Step
              </button>
              <button className="btn" onClick={reset}>
                Reset
              </button>
            </div>
            <RangeField
              label="Playback speed"
              min={0.1}
              max={8}
              step={0.1}
              value={playbackSpeed}
              onChange={setPlaybackSpeed}
            />
          </div>

          <div className="panel-section">
            <h2>Diagnostics</h2>
            <Diagnostic label="Step" value={String(stepCount)} />
            <Diagnostic label="Simulation Time" value={`${simulationTime.toFixed(3)} TU`} />
            <Diagnostic label="FPS" value={String(fps)} />
            <Diagnostic
              label="Kinetic Energy"
              value={diagnostics.totalKineticEnergy.toFixed(2)}
            />
            <Diagnostic
              label="Potential Energy"
              value={
                supportsPotentialEnergy
                  ? diagnostics.totalPotentialEnergy.toFixed(2)
                  : "Unavailable for this toy law"
              }
            />
            <Diagnostic
              label="Total Energy"
              value={
                supportsPotentialEnergy
                  ? (
                      diagnostics.totalKineticEnergy +
                      diagnostics.totalPotentialEnergy
                    ).toFixed(2)
                  : "Unavailable for this toy law"
              }
            />
            <Diagnostic
              label="Angular Momentum"
              value={diagnostics.totalAngularMomentum.toFixed(2)}
            />
            {measuredDistance !== null && (
              <Diagnostic
                label="Measured distance"
                value={`${measuredDistance.toFixed(2)} LU`}
              />
            )}
          </div>

          <LongRunRetentionPanel />

          {selectedBody && (
            <div className="panel-section">
              <h2>Body Inspector</h2>
              <p className="panel-copy">
                {bodyEditRestriction
                  ? bodyEditRestriction
                  : playing
                  ? "Pause the experiment to edit this body."
                  : "Edits commit on Enter or when the field loses focus and can be undone from the viewport toolbar."}
              </p>
              <Diagnostic label="ID" value={selectedBody.id} />
              <BodyNumberField
                label="Position X"
                value={selectedBody.position.x}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    position: { ...selectedBody.position, x: value }
                  })
                }
              />
              <BodyNumberField
                label="Position Y"
                value={selectedBody.position.y}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    position: { ...selectedBody.position, y: value }
                  })
                }
              />
              <BodyNumberField
                label="Velocity X"
                value={selectedBody.velocity.x}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    velocity: { ...selectedBody.velocity, x: value }
                  })
                }
              />
              <BodyNumberField
                label="Velocity Y"
                value={selectedBody.velocity.y}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    velocity: { ...selectedBody.velocity, y: value }
                  })
                }
              />
              <BodyNumberField
                label="Mass"
                value={selectedBody.mass}
                min={Number.EPSILON}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) => patchSelectedBody({ mass: value })}
              />
              <BodyNumberField
                label="Radius"
                value={selectedBody.radius}
                min={Number.EPSILON}
                disabled={playing || bodyEditRestriction !== null}
                disabledReason={bodyEditRestriction}
                onChange={(value) => patchSelectedBody({ radius: value })}
              />
              <label className="overlay-toggle body-option-toggle">
                <input
                  type="checkbox"
                  checked={selectedBody.fixed ?? false}
                  disabled={playing || bodyEditRestriction !== null}
                  title={bodyEditRestriction ?? undefined}
                  onChange={(event) => patchSelectedBody({ fixed: event.target.checked })}
                />
                <span>Anchor body (exerts force but does not advance)</span>
              </label>
              <label className="overlay-toggle body-option-toggle">
                <input
                  type="checkbox"
                  checked={selectedBody.absorber ?? false}
                  disabled={playing || bodyEditRestriction !== null}
                  title={bodyEditRestriction ?? undefined}
                  onChange={(event) => patchSelectedBody({ absorber: event.target.checked })}
                />
                <span>Designate as absorber</span>
              </label>
              <BodyNumberField
                label="Continuous thrust X"
                value={selectedBody.thrust?.x ?? 0}
                disabled={playing || continuousThrustRestriction !== null}
                disabledReason={continuousThrustRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    thrust: { ...(selectedBody.thrust ?? { x: 0, y: 0 }), x: value }
                  })
                }
              />
              <BodyNumberField
                label="Continuous thrust Y"
                value={selectedBody.thrust?.y ?? 0}
                disabled={playing || continuousThrustRestriction !== null}
                disabledReason={continuousThrustRestriction}
                onChange={(value) =>
                  patchSelectedBody({
                    thrust: { ...(selectedBody.thrust ?? { x: 0, y: 0 }), y: value }
                  })
                }
              />
              <ImpulseEditor
                disabled={playing || selectedBody.fixed === true || impulseRestriction !== null}
                disabledReason={impulseRestriction}
                onApply={(impulse) => {
                  if (!impulseRestriction) applyImpulse(selectedBody.id, impulse);
                }}
              />
              <label className="field body-color-field">
                <span>Color</span>
                <input
                  type="color"
                  aria-label="Body color"
                  value={selectedBody.color}
                  disabled={playing || bodyEditRestriction !== null}
                  title={bodyEditRestriction ?? undefined}
                  onChange={(event) => patchSelectedBody({ color: event.target.value })}
                />
              </label>
              <div className="button-row">
                <button
                  className="btn"
                  disabled={playing || createBodyRestriction !== null}
                  title={createBodyRestriction ?? undefined}
                  onClick={() => {
                    if (!createBodyRestriction) duplicateBody(selectedBody.id);
                  }}
                >
                  Duplicate
                </button>
                <button
                  className="btn btn-danger"
                  disabled={playing || deleteBodyRestriction !== null}
                  title={deleteBodyRestriction ?? undefined}
                  onClick={() => {
                    if (!deleteBodyRestriction) removeBody(selectedBody.id);
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <div className="panel-section">
        <h2>Viewport</h2>
        <div className="button-row">
          <button
            className="btn"
            onClick={() => setViewport({ zoom: 4, panX: 0, panY: 0 })}
          >
            Reset View
          </button>
        </div>
        <Diagnostic label="Zoom" value={`${viewport.zoom.toFixed(2)}x`} />
        <Diagnostic
          label="Pan"
          value={`(${viewport.panX.toFixed(0)}, ${viewport.panY.toFixed(0)})`}
        />
      </div>

      <div className="panel-section">
        <h2>Experiment files</h2>
        <div className="button-row">
          <button className="btn" onClick={handleExport}>
            Export JSON
          </button>
          <button
            className="btn"
            disabled={activeChallenge !== null}
            title={activeChallenge ? "Leave the active challenge before importing a different experiment." : undefined}
            onClick={handleImport}
          >
            Import JSON
          </button>
          <button className="btn" onClick={handleSnapshot}>
            Snapshot PNG
          </button>
        </div>
      </div>
    </div>
  );
};

interface RangeFieldProps {
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
  disabledReason?: string | null;
}

const RangeField: React.FC<RangeFieldProps> = ({
  label,
  min,
  max,
  step,
  value,
  onChange,
  disabled = false,
  disabledReason = null
}) => (
  <div className="field">
    <label>
      <span>{label}</span>
      <span>{value.toFixed(3)}</span>
    </label>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      title={disabledReason ?? label}
      aria-label={label}
      disabled={disabled}
      aria-description={disabledReason ?? undefined}
      onChange={(event) => onChange(parseFloat(event.target.value))}
    />
  </div>
);

interface BodyNumberFieldProps {
  label: string;
  value: number;
  min?: number;
  disabled: boolean;
  disabledReason?: string | null;
  onChange: (value: number) => void;
}

const BodyNumberField: React.FC<BodyNumberFieldProps> = ({
  label,
  value,
  min,
  disabled,
  disabledReason = null,
  onChange
}) => {
  const [draft, setDraft] = useState(String(value));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) setDraft(String(value));
  }, [editing, value]);

  const isValidDraft = () => {
    if (draft.trim() === "") return false;
    const next = Number(draft);
    return Number.isFinite(next) && (min === undefined || next >= min);
  };

  const commit = () => {
    if (isValidDraft()) {
      const next = Number(draft);
      if (next !== value) onChange(next);
      setDraft(String(next));
    } else {
      setDraft(String(value));
    }
    setEditing(false);
  };

  return (
    <label className="field body-number-field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="decimal"
        aria-label={label}
        aria-invalid={editing && !isValidDraft()}
        value={draft}
        min={min}
        step="any"
        disabled={disabled}
        title={disabledReason ?? undefined}
        aria-description={disabledReason ?? undefined}
        onFocus={() => setEditing(true)}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            event.preventDefault();
            setDraft(String(value));
            setEditing(false);
          }
        }}
      />
    </label>
  );
};

interface DiagnosticProps {
  label: string;
  value: string;
}

const Diagnostic: React.FC<DiagnosticProps> = ({ label, value }) => (
  <div className="diagnostic-item">
    <span>{label}:</span>
    <span>{value}</span>
  </div>
);

const ImpulseEditor: React.FC<{
  disabled: boolean;
  disabledReason?: string | null;
  onApply: (impulse: { x: number; y: number }) => void;
}> = ({ disabled, disabledReason = null, onApply }) => {
  const [x, setX] = useState("0");
  const [y, setY] = useState("0");
  const impulse = { x: Number(x), y: Number(y) };
  const valid = Number.isFinite(impulse.x) && Number.isFinite(impulse.y);

  return (
    <div className="impulse-editor">
      <span className="field-label">Instantaneous impulse (Δp)</span>
      <div className="impulse-fields">
        <label>
          <span className="sr-only">Impulse X</span>
          <input
            type="number"
            inputMode="decimal"
            aria-label="Impulse X"
            value={x}
            disabled={disabled}
            title={disabledReason ?? undefined}
            onChange={(event) => setX(event.target.value)}
          />
        </label>
        <label>
          <span className="sr-only">Impulse Y</span>
          <input
            type="number"
            inputMode="decimal"
            aria-label="Impulse Y"
            value={y}
            disabled={disabled}
            title={disabledReason ?? undefined}
            onChange={(event) => setY(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="btn"
          disabled={disabled || !valid}
          title={disabledReason ?? undefined}
          onClick={() => onApply(impulse)}
        >
          Apply impulse
        </button>
      </div>
      <p className="panel-hint">
        This changes momentum once; continuous thrust is a separate persistent force.
      </p>
    </div>
  );
};
