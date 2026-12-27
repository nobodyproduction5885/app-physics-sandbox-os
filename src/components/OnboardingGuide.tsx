import React, { useEffect } from "react";
import { useUniverseStore } from "../state/universeStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";

const guideSteps = [
  "Pause the simulation.",
  "Choose Create and drag out a moon.",
  "Inspect the moon’s velocity vector.",
  "Run the simulation.",
  "Observe the path and an event or measurement.",
  "Open an equation explanation.",
  "Save the experiment in the notebook.",
  "Clone a variant for comparison.",
  "Try the Stable Orbit challenge."
];

export const OnboardingGuide: React.FC = () => {
  const playing = useUniverseStore((state) => state.playing);
  const activeTool = useUniverseStore((state) => state.activeTool);
  const togglePlaying = useUniverseStore((state) => state.togglePlaying);
  const setActiveTool = useUniverseStore((state) => state.setActiveTool);
  const activeWorkspace = useLaboratoryUiStore((state) => state.activeWorkspace);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const onboardingStep = useLaboratoryUiStore((state) => state.onboardingStep);
  const onboardingDismissed = useLaboratoryUiStore((state) => state.onboardingDismissed);
  const completeOnboardingStep = useLaboratoryUiStore((state) => state.completeOnboardingStep);
  const dismissOnboarding = useLaboratoryUiStore((state) => state.dismissOnboarding);
  const restartOnboarding = useLaboratoryUiStore((state) => state.restartOnboarding);

  useEffect(() => {
    if (!onboardingDismissed && onboardingStep === 0 && !playing) completeOnboardingStep(0);
    if (!onboardingDismissed && onboardingStep === 1 && activeTool === "create") completeOnboardingStep(1);
    if (!onboardingDismissed && onboardingStep === 3 && playing) completeOnboardingStep(3);
  }, [activeTool, completeOnboardingStep, onboardingDismissed, onboardingStep, playing]);

  if (onboardingDismissed) {
    return (
      <button className="guide-restart" onClick={restartOnboarding}>
        Restart first orbit guide
      </button>
    );
  }

  const current = Math.min(onboardingStep, guideSteps.length - 1);
  const nextAction = () => completeOnboardingStep(current);
  const actionLabel = current === 0 ? (playing ? "Pause now" : "Paused") : current === 1 ? "Select Create" : "Mark complete";
  const action = () => {
    if (current === 0 && playing) togglePlaying();
    else if (current === 1) setActiveTool("create");
    else if (current === 5) setActiveWorkspace("laboratory");
    else if (current === 6) setActiveWorkspace("experiments");
    else if (current === 7) setActiveWorkspace("comparison");
    else if (current === 8) setActiveWorkspace("challenges");
    nextAction();
  };

  return (
    <section className="onboarding-guide" aria-labelledby="guide-heading">
      <div className="guide-heading-row">
        <div>
          <span className="section-kicker">First run</span>
          <h2 id="guide-heading">Build your first orbit</h2>
        </div>
        <button className="guide-dismiss" onClick={dismissOnboarding}>Skip</button>
      </div>
      <ol className="guide-steps">
        {guideSteps.map((step, index) => (
          <li key={step} className={index < onboardingStep ? "is-complete" : index === current ? "is-current" : ""}>
            <span aria-hidden="true">{index < onboardingStep ? "✓" : index + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <div className="guide-action-row">
        <span>{current + 1} of {guideSteps.length}</span>
        <button onClick={action}>{actionLabel}</button>
      </div>
      {activeWorkspace !== "laboratory" && current < 6 && (
        <button className="quiet-action" onClick={() => setActiveWorkspace("laboratory")}>Return to laboratory <span aria-hidden="true">→</span></button>
      )}
    </section>
  );
};
