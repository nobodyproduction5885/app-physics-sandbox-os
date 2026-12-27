import React from "react";
import {
  overlayLabels,
  useLaboratoryUiStore,
  visualPresetLabels,
  type OverlayId,
  type VisualPreset
} from "../state/laboratoryUiStore";

const primaryOverlays: OverlayId[] = [
  "trails",
  "velocity",
  "acceleration",
  "netForce",
  "centerOfMass",
  "grid",
  "axes",
  "scale",
  "measurement",
  "prediction",
  "orbit",
  "events"
];

export const OverlayManagerPanel: React.FC = () => {
  const visualPreset = useLaboratoryUiStore((state) => state.visualPreset);
  const overlays = useLaboratoryUiStore((state) => state.overlays);
  const applyVisualPreset = useLaboratoryUiStore((state) => state.applyVisualPreset);
  const toggleOverlay = useLaboratoryUiStore((state) => state.toggleOverlay);

  return (
    <section className="lab-section overlay-manager" aria-labelledby="overlay-heading">
      <div className="section-heading-row">
        <div>
          <span className="section-kicker">Viewport</span>
          <h2 id="overlay-heading">Overlays</h2>
        </div>
        <span className="section-status">independent</span>
      </div>
      <div className="preset-segmented" role="group" aria-label="Visual preset">
        {(Object.keys(visualPresetLabels) as VisualPreset[]).map((preset) => (
          <button
            key={preset}
            className={visualPreset === preset ? "is-active" : ""}
            aria-pressed={visualPreset === preset}
            onClick={() => applyVisualPreset(preset)}
          >
            {visualPresetLabels[preset]}
          </button>
        ))}
      </div>
      <div className="overlay-list">
        {primaryOverlays.map((overlay) => (
          <label key={overlay} className="overlay-toggle">
            <input
              type="checkbox"
              checked={overlays[overlay]}
              onChange={() => toggleOverlay(overlay)}
            />
            <span>{overlayLabels[overlay]}</span>
          </label>
        ))}
      </div>
      <p className="panel-hint">
        Study is a truthful visual aid: it does not change force laws, timestep, or collision behavior.
      </p>
    </section>
  );
};
