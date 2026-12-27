import {
  applyOverlayPreset,
  createOverlayManagerState,
  resolveRenderableOverlays,
  setOverlayEnabled
} from "./overlayManager";

describe("overlay manager", () => {
  it("ships an intentionally minimal play preset", () => {
    const state = createOverlayManagerState("play");
    expect(state.enabled.trails).toBe(true);
    expect(state.enabled["scale-indicator"]).toBe(true);
    expect(state.enabled["velocity-vectors"]).toBe(false);
    expect(state.enabled.diagnostics).toBe(false);
  });

  it("returns to custom after an individual overlay override", () => {
    const study = createOverlayManagerState("study");
    const custom = setOverlayEnabled(study, "grid", false);

    expect(custom.preset).toBe("custom");
    expect(custom.enabled.grid).toBe(false);
    expect(applyOverlayPreset("analyze").enabled.diagnostics).toBe(true);
  });

  it("does not expose unavailable data as enabled at render time", () => {
    const state = createOverlayManagerState("analyze");
    const resolved = resolveRenderableOverlays(
      state.enabled,
      new Set(["trails", "grid", "body-labels"])
    );

    expect(resolved.trails).toBe(true);
    expect(resolved.grid).toBe(true);
    expect(resolved["body-labels"]).toBe(true);
    expect(resolved["lagrange-points"]).toBe(false);
    expect(resolved.diagnostics).toBe(false);
  });
});
