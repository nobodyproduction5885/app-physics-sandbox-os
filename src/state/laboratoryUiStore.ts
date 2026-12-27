import { create } from "zustand";
import {
  createActiveChallengeSession,
  type ActiveChallengeSession
} from "../challenges/runtime/challengeSession";
import type { ChallengeDefinition } from "../challenges/model/challengeDefinition";

export type LaboratoryWorkspace =
  | "launchpad"
  | "laboratory"
  | "studio"
  | "experiments"
  | "comparison"
  | "sweeps"
  | "mission-control"
  | "challenges";

export type VisualPreset = "play" | "study" | "analyze";

export type OverlayId =
  | "trails"
  | "velocity"
  | "acceleration"
  | "netForce"
  | "centerOfMass"
  | "grid"
  | "axes"
  | "scale"
  | "measurement"
  | "prediction"
  | "orbit"
  | "events";

export type OverlaySettings = Record<OverlayId, boolean>;

export interface LaboratoryEventNotice {
  id: string;
  type: "info" | "success" | "warning" | "event";
  label: string;
  detail?: string;
  time: number;
}

export interface LaunchpadNavigationIntent {
  readonly sequence: number;
  readonly actionId: "launchpad.new-scenario" | "launchpad.clone-qualified-template";
  readonly profileId: string;
  readonly targetId: string | null;
  readonly expectedHash: string | null;
}

const presetOverlays: Record<VisualPreset, OverlaySettings> = {
  play: {
    trails: true,
    velocity: false,
    acceleration: false,
    netForce: false,
    centerOfMass: false,
    grid: false,
    axes: false,
    scale: true,
    measurement: true,
    prediction: false,
    orbit: false,
    events: true
  },
  study: {
    trails: true,
    velocity: true,
    acceleration: false,
    netForce: false,
    centerOfMass: true,
    grid: true,
    axes: true,
    scale: true,
    measurement: true,
    prediction: true,
    orbit: true,
    events: true
  },
  analyze: {
    trails: true,
    velocity: true,
    acceleration: true,
    netForce: true,
    centerOfMass: true,
    grid: true,
    axes: true,
    scale: true,
    measurement: true,
    prediction: true,
    orbit: true,
    events: true
  }
};

interface LaboratoryUiState {
  activeWorkspace: LaboratoryWorkspace;
  launchpadIntent: LaunchpadNavigationIntent | null;
  /** Constraint snapshot retained while a challenge is active in the shared lab. */
  activeChallenge: ActiveChallengeSession | null;
  visualPreset: VisualPreset;
  overlays: OverlaySettings;
  analysisOpen: boolean;
  presentationMode: boolean;
  helpOpen: boolean;
  commandPaletteOpen: boolean;
  onboardingStep: number;
  onboardingDismissed: boolean;
  eventNotices: LaboratoryEventNotice[];
  setActiveWorkspace: (workspace: LaboratoryWorkspace) => void;
  requestLaunchpadNavigation: (intent: Omit<LaunchpadNavigationIntent, "sequence">) => LaunchpadNavigationIntent;
  consumeLaunchpadNavigation: (sequence: number) => void;
  startChallengeSession: (challenge: ChallengeDefinition) => void;
  clearChallengeSession: () => void;
  applyVisualPreset: (preset: VisualPreset) => void;
  toggleOverlay: (overlay: OverlayId) => void;
  setAnalysisOpen: (open: boolean) => void;
  togglePresentationMode: () => void;
  setHelpOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  completeOnboardingStep: (step: number) => void;
  restartOnboarding: () => void;
  dismissOnboarding: () => void;
  addEventNotice: (notice: Omit<LaboratoryEventNotice, "id" | "time">) => void;
  clearEventNotices: () => void;
}

let eventSequence = 0;
let launchpadIntentSequence = 0;

export const visualPresetLabels: Record<VisualPreset, string> = {
  play: "Play",
  study: "Study",
  analyze: "Analyze"
};

export const overlayLabels: Record<OverlayId, string> = {
  trails: "Trails",
  velocity: "Velocity vectors",
  acceleration: "Acceleration vectors",
  netForce: "Net-force vectors",
  centerOfMass: "Center of mass",
  grid: "Grid",
  axes: "Axes",
  scale: "Scale indicator",
  measurement: "Measurement ruler",
  prediction: "Predicted path",
  orbit: "Orbit approximation",
  events: "Event markers"
};

export const useLaboratoryUiStore = create<LaboratoryUiState>((set) => ({
  activeWorkspace: "launchpad",
  launchpadIntent: null,
  activeChallenge: null,
  visualPreset: "study",
  overlays: { ...presetOverlays.study },
  analysisOpen: true,
  presentationMode: false,
  helpOpen: false,
  commandPaletteOpen: false,
  onboardingStep: 0,
  onboardingDismissed: false,
  eventNotices: [],
  setActiveWorkspace: (activeWorkspace) => set({ activeWorkspace }),
  requestLaunchpadNavigation: (intent) => {
    launchpadIntentSequence = (launchpadIntentSequence + 1) % Number.MAX_SAFE_INTEGER;
    const launchpadIntent = { ...intent, sequence: launchpadIntentSequence };
    set({ launchpadIntent });
    return launchpadIntent;
  },
  consumeLaunchpadNavigation: (sequence) => set((state) => ({
    launchpadIntent: state.launchpadIntent?.sequence === sequence ? null : state.launchpadIntent,
  })),
  startChallengeSession: (challenge) =>
    set({ activeChallenge: createActiveChallengeSession(challenge) }),
  clearChallengeSession: () => set({ activeChallenge: null }),
  applyVisualPreset: (visualPreset) =>
    set({ visualPreset, overlays: { ...presetOverlays[visualPreset] } }),
  toggleOverlay: (overlay) =>
    set((state) => ({
      overlays: { ...state.overlays, [overlay]: !state.overlays[overlay] }
    })),
  setAnalysisOpen: (analysisOpen) => set({ analysisOpen }),
  togglePresentationMode: () =>
    set((state) => ({ presentationMode: !state.presentationMode })),
  setHelpOpen: (helpOpen) => set({ helpOpen }),
  setCommandPaletteOpen: (commandPaletteOpen) => set({ commandPaletteOpen }),
  completeOnboardingStep: (step) =>
    set((state) => ({ onboardingStep: Math.max(state.onboardingStep, step + 1) })),
  restartOnboarding: () => set({ onboardingStep: 0, onboardingDismissed: false }),
  dismissOnboarding: () => set({ onboardingDismissed: true }),
  addEventNotice: (notice) =>
    set((state) => {
      eventSequence += 1;
      return {
        eventNotices: [
          {
            ...notice,
            id: `notice-${eventSequence}`,
            time: Date.now()
          },
          ...state.eventNotices
        ].slice(0, 40)
      };
    }),
  clearEventNotices: () => set({ eventNotices: [] })
}));
