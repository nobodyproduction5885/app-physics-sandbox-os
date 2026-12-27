import React, { useEffect, useMemo } from "react";
import { PhysicsViewport } from "./components/PhysicsViewport";
import { ControlPanel } from "./components/ControlPanel";
import { PresetPanel } from "./components/PresetPanel";
import { UniverseToolbar } from "./components/UniverseToolbar";
import { LaboratoryHeader } from "./components/LaboratoryHeader";
import { NotebookPanel } from "./components/NotebookPanel";
import { OverlayManagerPanel } from "./components/OverlayManagerPanel";
import { AnalysisTray } from "./components/AnalysisTray";
import { OnboardingGuide } from "./components/OnboardingGuide";
import { LaboratoryHelp } from "./components/LaboratoryHelp";
import { LaboratoryWorkspaceRouter } from "./components/LaboratoryWorkspaceRouter";
import { WorkerAnalysisPanel } from "./components/WorkerAnalysisPanel";
import { ExperimentAutosaveProvider } from "./components/ExperimentAutosaveProvider";
import {
  createDevAcceptanceRepository,
  devComparisonMassInjectionEnabled,
  devStudyWorkerFailureEnabled
} from "./dev/devAcceptance";
import {
  canUndoChallengeEdits,
  isLaboratoryInteractionAllowed
} from "./challenges/runtime/challengeSession";
import { useUniverseStore, type InteractionTool } from "./state/universeStore";
import { useLaboratoryUiStore } from "./state/laboratoryUiStore";
import { installLiveTimelineRecorder } from "./experiments/timeline/liveTimelineRecorder";

const toolShortcuts: Record<string, InteractionTool> = {
  KeyV: "select",
  KeyC: "create",
  KeyL: "velocity",
  KeyM: "measure",
  KeyH: "pan"
};

export const App: React.FC = () => {
  const simulationType = useUniverseStore((s) => s.simulationType);
  const simulationError = useUniverseStore((s) => s.simulationError);
  const togglePlaying = useUniverseStore((s) => s.togglePlaying);
  const reset = useUniverseStore((s) => s.reset);
  const clearSimulationError = useUniverseStore((s) => s.clearSimulationError);
  const setActiveTool = useUniverseStore((s) => s.setActiveTool);
  const undoEdit = useUniverseStore((s) => s.undoEdit);
  const redoEdit = useUniverseStore((s) => s.redoEdit);
  const activeWorkspace = useLaboratoryUiStore((s) => s.activeWorkspace);
  const activeChallenge = useLaboratoryUiStore((s) => s.activeChallenge);
  const presentationMode = useLaboratoryUiStore((s) => s.presentationMode);
  const setHelpOpen = useLaboratoryUiStore((s) => s.setHelpOpen);
  const supportsOrbitalEditing = simulationType === "nbody";
  const acceptanceRepository = useMemo(
    () => import.meta.env.DEV
      ? createDevAcceptanceRepository(window.location.search)
      : undefined,
    []
  );
  const acceptanceMassInjection = import.meta.env.DEV &&
    devComparisonMassInjectionEnabled(window.location.search);
  const acceptanceStudyWorkerFailure = import.meta.env.DEV &&
    devStudyWorkerFailureEnabled(window.location.search);

  useEffect(() => installLiveTimelineRecorder(), []);

  useEffect(() => {
    const handleKeyPress = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement ||
        (target instanceof HTMLElement && (
          target.isContentEditable || target.closest("summary") !== null
        ))
      ) {
        return;
      }

      // Orbital controls are laboratory-scoped. Do not intercept native
      // disclosure activation or Launchpad/Mission Control keyboard behavior.
      if (activeWorkspace !== "laboratory") {
        if (event.key === "?" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          event.preventDefault();
          setHelpOpen(true);
        }
        return;
      }

      if (
        supportsOrbitalEditing &&
        canUndoChallengeEdits(activeChallenge) &&
        (event.ctrlKey || event.metaKey) &&
        event.code === "KeyZ"
      ) {
        event.preventDefault();
        if (event.shiftKey) redoEdit();
        else undoEdit();
        return;
      }

      const tool = toolShortcuts[event.code];
      if (
        supportsOrbitalEditing &&
        tool &&
        isLaboratoryInteractionAllowed(activeChallenge, tool) &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey
      ) {
        event.preventDefault();
        setActiveTool(tool);
        return;
      }

      switch (event.code) {
        case "Space":
          if (supportsOrbitalEditing) {
            event.preventDefault();
            togglePlaying();
          }
          break;
        case "KeyR":
          if (!event.ctrlKey && !event.metaKey) {
            event.preventDefault();
            reset();
          }
          break;
        case "Escape":
          event.preventDefault();
          document.dispatchEvent(new Event("orbital-cancel-interaction"));
          setActiveTool(
            isLaboratoryInteractionAllowed(activeChallenge, "select") ? "select" : "pan"
          );
          break;
      }

      if (event.key === "?") {
        event.preventDefault();
        setHelpOpen(true);
      }
    };

    window.addEventListener("keydown", handleKeyPress);
    return () => window.removeEventListener("keydown", handleKeyPress);
  }, [
    activeWorkspace,
    supportsOrbitalEditing,
    activeChallenge,
    togglePlaying,
    reset,
    setActiveTool,
    undoEdit,
    redoEdit,
    setHelpOpen
  ]);

  return (
    <ExperimentAutosaveProvider repository={acceptanceRepository}>
      <div className={presentationMode ? "app-root laboratory-app is-presentation" : "app-root laboratory-app"}>
      <LaboratoryHeader />

      {simulationError && (
        <div className="mode-warning" role="alert">
          <strong>Simulation paused to protect the experiment</strong>
          <span>{simulationError.message}</span>
          {simulationError.bodyId && (
            <span>
              Offending body: <code>{simulationError.bodyId}</code>
            </span>
          )}
          <div className="button-row">
            <button className="btn btn-primary" onClick={reset}>
              Reset to last baseline
            </button>
            <button className="btn" onClick={clearSimulationError}>
              Dismiss and edit
            </button>
          </div>
        </div>
      )}

      <main className="laboratory-main">
        {activeWorkspace === "laboratory" ? (
          <div className="laboratory-layout">
            <aside className="lab-side-rail" aria-label="Experiment notebook and visual overlays">
              <NotebookPanel />
              <OverlayManagerPanel />
              <OnboardingGuide />
            </aside>
            <section className="lab-stage" aria-label="Orbital simulation viewport">
              <UniverseToolbar />
              <div className="viewport-stage">
                <PhysicsViewport />
              </div>
              <AnalysisTray />
            </section>
            <aside className="lab-inspector-rail" aria-label="Simulation controls and presets">
              <ControlPanel />
              <PresetPanel />
              <WorkerAnalysisPanel />
            </aside>
          </div>
        ) : (
          <LaboratoryWorkspaceRouter
            allowAcceptanceMassInjection={acceptanceMassInjection}
            allowAcceptanceStudyWorkerFailure={acceptanceStudyWorkerFailure}
          />
        )}
      </main>
      <LaboratoryHelp />
      </div>
    </ExperimentAutosaveProvider>
  );
};
