/** Overlay ids are stable so they can be persisted in a UI-preferences document. */
export const OVERLAY_IDS = [
  "trails",
  "velocity-vectors",
  "acceleration-vectors",
  "net-force-vectors",
  "selected-pairwise-force",
  "center-of-mass",
  "barycenter",
  "grid",
  "axes",
  "scale-indicator",
  "measurement-ruler",
  "predicted-path",
  "analytic-orbit",
  "collision-markers",
  "closest-approach-markers",
  "periapsis-apoapsis-markers",
  "escape-capture-markers",
  "hill-sphere",
  "sphere-of-influence",
  "lagrange-points",
  "body-labels",
  "diagnostics"
] as const;

export type OverlayId = (typeof OVERLAY_IDS)[number];
export type VisualPresetId = "play" | "study" | "analyze" | "custom";
export type OverlayState = Readonly<Record<OverlayId, boolean>>;

export interface OverlayPreset {
  id: Exclude<VisualPresetId, "custom">;
  name: string;
  description: string;
  enabled: OverlayState;
}

export interface OverlayManagerState {
  preset: VisualPresetId;
  enabled: OverlayState;
}

const disabledOverlays = (): Record<OverlayId, boolean> =>
  Object.fromEntries(OVERLAY_IDS.map((id) => [id, false])) as Record<OverlayId, boolean>;

function enabledOverlays(...ids: OverlayId[]): OverlayState {
  const state = disabledOverlays();
  for (const id of ids) state[id] = true;
  return state;
}

export const OVERLAY_PRESETS: Readonly<Record<Exclude<VisualPresetId, "custom">, OverlayPreset>> = {
  play: {
    id: "play",
    name: "Play",
    description: "A clean, cinematic view that keeps orbit motion legible.",
    enabled: enabledOverlays(
      "trails",
      "scale-indicator",
      "collision-markers",
      "escape-capture-markers"
    )
  },
  study: {
    id: "study",
    name: "Study",
    description: "Vectors and short-term predictions for explaining the current motion.",
    enabled: enabledOverlays(
      "trails",
      "velocity-vectors",
      "acceleration-vectors",
      "selected-pairwise-force",
      "center-of-mass",
      "grid",
      "axes",
      "scale-indicator",
      "measurement-ruler",
      "predicted-path",
      "analytic-orbit",
      "collision-markers",
      "closest-approach-markers",
      "periapsis-apoapsis-markers",
      "hill-sphere",
      "sphere-of-influence",
      "lagrange-points",
      "body-labels"
    )
  },
  analyze: {
    id: "analyze",
    name: "Analyze",
    description: "Full diagnostics and event evidence for quantitative investigation.",
    enabled: enabledOverlays(
      "trails",
      "velocity-vectors",
      "acceleration-vectors",
      "net-force-vectors",
      "selected-pairwise-force",
      "center-of-mass",
      "barycenter",
      "grid",
      "axes",
      "scale-indicator",
      "measurement-ruler",
      "predicted-path",
      "analytic-orbit",
      "collision-markers",
      "closest-approach-markers",
      "periapsis-apoapsis-markers",
      "escape-capture-markers",
      "hill-sphere",
      "sphere-of-influence",
      "lagrange-points",
      "body-labels",
      "diagnostics"
    )
  }
};

export function createOverlayManagerState(
  preset: Exclude<VisualPresetId, "custom"> = "play"
): OverlayManagerState {
  return {
    preset,
    enabled: { ...OVERLAY_PRESETS[preset].enabled }
  };
}

export function applyOverlayPreset(
  preset: Exclude<VisualPresetId, "custom">
): OverlayManagerState {
  return createOverlayManagerState(preset);
}

export function setOverlayEnabled(
  state: OverlayManagerState,
  id: OverlayId,
  enabled: boolean
): OverlayManagerState {
  const nextEnabled = { ...state.enabled, [id]: enabled };
  return {
    preset: matchingPreset(nextEnabled) ?? "custom",
    enabled: nextEnabled
  };
}

export function toggleOverlay(
  state: OverlayManagerState,
  id: OverlayId
): OverlayManagerState {
  return setOverlayEnabled(state, id, !state.enabled[id]);
}

/** Ignores unavailable render features without silently changing persisted preferences. */
export function resolveRenderableOverlays(
  enabled: OverlayState,
  available: ReadonlySet<OverlayId>
): OverlayState {
  const resolved = disabledOverlays();
  for (const id of OVERLAY_IDS) resolved[id] = enabled[id] && available.has(id);
  return resolved;
}

export function overlayIdsForPreset(
  preset: Exclude<VisualPresetId, "custom">
): readonly OverlayId[] {
  return OVERLAY_IDS.filter((id) => OVERLAY_PRESETS[preset].enabled[id]);
}

function matchingPreset(enabled: OverlayState): Exclude<VisualPresetId, "custom"> | null {
  for (const preset of Object.values(OVERLAY_PRESETS)) {
    if (OVERLAY_IDS.every((id) => enabled[id] === preset.enabled[id])) return preset.id;
  }
  return null;
}
