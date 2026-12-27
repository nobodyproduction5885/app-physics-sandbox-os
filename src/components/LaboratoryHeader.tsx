import React from "react";
import { useUniverseStore } from "../state/universeStore";
import {
  useLaboratoryUiStore,
  type LaboratoryWorkspace
} from "../state/laboratoryUiStore";

const workspaceItems: Array<{ id: LaboratoryWorkspace; label: string }> = [
  { id: "launchpad", label: "Start" },
  { id: "laboratory", label: "Laboratory" },
  { id: "studio", label: "Studio" },
  { id: "experiments", label: "Experiments" },
  { id: "comparison", label: "Compare" },
  { id: "sweeps", label: "Sweeps" },
  { id: "mission-control", label: "Mission Control" },
  { id: "challenges", label: "Challenges" }
];

export const LaboratoryHeader: React.FC = () => {
  const playing = useUniverseStore((state) => state.playing);
  const simulationType = useUniverseStore((state) => state.simulationType);
  const playbackSpeed = useUniverseStore((state) => state.playbackSpeed);
  const togglePlaying = useUniverseStore((state) => state.togglePlaying);
  const stepOnce = useUniverseStore((state) => state.stepOnce);
  const setPlaybackSpeed = useUniverseStore((state) => state.setPlaybackSpeed);
  const reset = useUniverseStore((state) => state.reset);
  const activeWorkspace = useLaboratoryUiStore((state) => state.activeWorkspace);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const presentationMode = useLaboratoryUiStore((state) => state.presentationMode);
  const togglePresentationMode = useLaboratoryUiStore(
    (state) => state.togglePresentationMode
  );
  const setHelpOpen = useLaboratoryUiStore((state) => state.setHelpOpen);
  const supported = simulationType === "nbody";

  return (
    <header className="laboratory-header">
      <div className="laboratory-brand" aria-label="Physics Sandbox OS">
        <OrbitMark />
        <div>
          <h1>Physics Sandbox OS</h1>
          <span>4.1 Launchpad · 2D experimental mechanics</span>
        </div>
      </div>

      <nav className="laboratory-nav" aria-label="Laboratory workspaces">
        {workspaceItems.map((item) => (
          <button
            key={item.id}
            className={
              activeWorkspace === item.id ? "lab-nav-button is-active" : "lab-nav-button"
            }
            aria-current={activeWorkspace === item.id ? "page" : undefined}
            onClick={() => setActiveWorkspace(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      <div className="laboratory-playback" role="group" aria-label="Simulation playback">
        <button
          className="header-control header-control-primary"
          disabled={!supported}
          onClick={togglePlaying}
          title="Play or pause (Space)"
        >
          <PlaybackIcon playing={playing} />
          {playing ? "Pause" : "Run"}
        </button>
        <button
          className="header-control"
          disabled={!supported}
          onClick={stepOnce}
          title="Advance exactly one fixed timestep"
        >
          <StepIcon />
          Step
        </button>
        <label className="speed-control">
          <span className="sr-only">Time warp</span>
          <select
            aria-label="Time warp"
            disabled={!supported}
            value={playbackSpeed}
            onChange={(event) => setPlaybackSpeed(Number(event.target.value))}
          >
            {[0.25, 0.5, 1, 2, 4, 8].map((speed) => (
              <option key={speed} value={speed}>
                {speed}×
              </option>
            ))}
          </select>
        </label>
        <button className="header-icon-button" onClick={reset} title="Reset experiment (R)">
          <ResetIcon />
          <span className="sr-only">Reset experiment</span>
        </button>
        <button
          className={presentationMode ? "header-icon-button is-active" : "header-icon-button"}
          onClick={togglePresentationMode}
          title="Toggle presentation mode"
          aria-pressed={presentationMode}
        >
          <PresentationIcon />
          <span className="sr-only">Presentation mode</span>
        </button>
        <button
          className="header-icon-button"
          onClick={() => setHelpOpen(true)}
          title="Open keyboard shortcuts and help"
        >
          <HelpIcon />
          <span className="sr-only">Help and keyboard shortcuts</span>
        </button>
      </div>
    </header>
  );
};

const OrbitMark: React.FC = () => (
  <svg className="orbit-mark" viewBox="0 0 32 32" aria-hidden="true">
    <circle cx="16" cy="16" r="3.25" fill="currentColor" />
    <ellipse cx="16" cy="16" rx="13" ry="6.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
    <circle cx="28" cy="16" r="1.8" fill="currentColor" />
  </svg>
);

const PlaybackIcon: React.FC<{ playing: boolean }> = ({ playing }) =>
  playing ? (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 3h2.5v10H4zM9.5 3H12v10H9.5z" fill="currentColor" /></svg>
  ) : (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 3 8 5-8 5V3Z" fill="currentColor" /></svg>
  );

const StepIcon: React.FC = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 7 5-7 5V3Zm8 0h2v10h-2V3Z" fill="currentColor" /></svg>
);

const ResetIcon: React.FC = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M16.2 6.3A7 7 0 1 0 17 11h-1.8a5.2 5.2 0 1 1-.6-2.4L12 11.2h5V6.3h-.8Z" fill="currentColor" /></svg>
);

const PresentationIcon: React.FC = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 3h14v10H3V3Zm2 2v6h10V5H5Zm3.8 9h2.4l1 3H7.8l1-3Z" fill="currentColor" /></svg>
);

const HelpIcon: React.FC = () => (
  <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 2a8 8 0 1 0 0 16 8 8 0 0 0 0-16Zm.1 12.4a1 1 0 1 1 0-2 1 1 0 0 1 0 2Zm1.4-5.1c-.7.5-.8.8-.8 1.6H9c0-1.5.5-2.2 1.4-2.9.7-.5 1.1-.8 1.1-1.5 0-.8-.6-1.3-1.5-1.3-1 0-1.6.6-1.6 1.7H6.7c0-2 1.3-3.3 3.4-3.3 2 0 3.3 1.2 3.3 3 0 1.4-.8 2.1-1.9 2.8Z" fill="currentColor" /></svg>
);
