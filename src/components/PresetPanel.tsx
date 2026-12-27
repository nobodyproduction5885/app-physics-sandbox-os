import React from "react";
import { supportedPresetCatalog } from "../physics/presets";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";

export const PresetPanel: React.FC = () => {
  const loadPreset = useUniverseStore((s) => s.loadPreset);
  const currentPresetId = useUniverseStore((s) => s.currentPresetId);
  const activeChallenge = useLaboratoryUiStore((s) => s.activeChallenge);

  return (
    <div className="panel-section">
      <h2>Orbital experiments</h2>
      <p className="panel-copy">
        Start with a supported toy universe, change one variable, and observe what breaks.
      </p>
      {activeChallenge && (
        <p id="challenge-preset-lock" className="panel-hint" role="status">
          Presets are unavailable while {activeChallenge.title} is active. Leave the challenge from the mission-rules notice before loading another experiment.
        </p>
      )}
      <div className="preset-list">
        {supportedPresetCatalog.map((preset) => (
          <button
            key={preset.id}
            className={
              "preset-item" + (currentPresetId === preset.id ? " active" : "")
            }
            aria-pressed={currentPresetId === preset.id}
            aria-describedby={activeChallenge ? "challenge-preset-lock" : undefined}
            disabled={activeChallenge !== null}
            title={activeChallenge ? `${activeChallenge.title} locks the active experiment baseline.` : undefined}
            onClick={() => loadPreset(preset.id)}
          >
            <span className="preset-title">{preset.title}</span>
            <span className="preset-summary">{preset.summary}</span>
            <span className="preset-detail">
              <strong>Observe:</strong> {preset.observe}
            </span>
            <span className="preset-detail">
              <strong>Try:</strong> {preset.tryNext}
            </span>
          </button>
        ))}
      </div>
      <div className="experimental-note" role="note">
        Quantum and fluid prototypes remain in the codebase for future research, but they are
        not supported laboratory modes yet.
      </div>
    </div>
  );
};
