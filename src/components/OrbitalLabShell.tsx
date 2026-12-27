import React from "react";
import {
  applyOverlayPreset,
  setOverlayEnabled,
  type OverlayId,
  OVERLAY_IDS,
  OVERLAY_PRESETS,
  type OverlayManagerState,
  type VisualPresetId
} from "../rendering/overlays/overlayManager";
import { LAB_TOOLS, type LabToolId } from "../interactions/tools/toolDefinitions";
import type { LabThemeId } from "../rendering/themes/labThemes";
import "./OrbitalLabShell.css";

export interface OrbitalToolToolbarProps {
  activeTool: LabToolId;
  onToolChange: (tool: LabToolId) => void;
  disabled?: boolean;
  onFrameSelected?: () => void;
  onFrameAll?: () => void;
}

/** A reusable semantic toolbar; app state and shortcut wiring stay in its host. */
export const OrbitalToolToolbar: React.FC<OrbitalToolToolbarProps> = ({
  activeTool,
  onToolChange,
  disabled = false,
  onFrameSelected,
  onFrameAll
}) => (
  <div className="orbital-lab-toolbar" role="toolbar" aria-label="Orbital interaction tools">
    <div className="orbital-lab-toolbar-group" aria-label="Tool selection">
      {Object.values(LAB_TOOLS).map((tool) => (
        <button
          key={tool.id}
          className="orbital-lab-tool-button"
          type="button"
          aria-pressed={activeTool === tool.id}
          disabled={disabled}
          title={`${tool.description} Shortcut: ${tool.shortcut}`}
          onClick={() => onToolChange(tool.id)}
        >
          <span>{tool.label}</span>
          <kbd>{tool.shortcut}</kbd>
        </button>
      ))}
    </div>
    {(onFrameSelected || onFrameAll) && (
      <div className="orbital-lab-toolbar-group" aria-label="Camera framing">
        {onFrameSelected && (
          <button
            className="orbital-lab-icon-button"
            type="button"
            disabled={disabled}
            onClick={onFrameSelected}
            title="Frame the selected bodies. Shortcut: F"
          >
            Frame selection
          </button>
        )}
        {onFrameAll && (
          <button
            className="orbital-lab-icon-button"
            type="button"
            disabled={disabled}
            onClick={onFrameAll}
            title="Frame all visible bodies. Shortcut: Home"
          >
            Frame all
          </button>
        )}
      </div>
    )}
  </div>
);

export interface VisualPresetControlsProps {
  state: OverlayManagerState;
  onChange: (state: OverlayManagerState) => void;
  disabled?: boolean;
  overlayLabels?: Partial<Record<OverlayId, string>>;
}

export const VisualPresetControls: React.FC<VisualPresetControlsProps> = ({
  state,
  onChange,
  disabled = false,
  overlayLabels = {}
}) => (
  <section className="orbital-lab-preset-controls" aria-labelledby="visual-preset-heading">
    <div className="orbital-lab-section-heading">
      <h2 id="visual-preset-heading">Visual mode</h2>
      <span aria-live="polite">{state.preset === "custom" ? "Custom" : OVERLAY_PRESETS[state.preset].name}</span>
    </div>
    <div className="orbital-lab-preset-buttons" role="group" aria-label="Visual presets">
      {(Object.keys(OVERLAY_PRESETS) as Exclude<VisualPresetId, "custom">[]).map((preset) => (
        <button
          key={preset}
          className="orbital-lab-preset-button"
          type="button"
          aria-pressed={state.preset === preset}
          disabled={disabled}
          title={OVERLAY_PRESETS[preset].description}
          onClick={() => onChange(applyOverlayPreset(preset))}
        >
          {OVERLAY_PRESETS[preset].name}
        </button>
      ))}
    </div>
    <div className="orbital-lab-overlay-list">
      {OVERLAY_IDS.map((id) => (
        <label key={id} className="orbital-lab-overlay-toggle">
          <input
            type="checkbox"
            checked={state.enabled[id]}
            disabled={disabled}
            onChange={(event) => onChange(setOverlayEnabled(state, id, event.target.checked))}
          />
          <span>{overlayLabels[id] ?? humanizeOverlay(id)}</span>
        </label>
      ))}
    </div>
  </section>
);

export interface InspectorMetric {
  label: string;
  value: React.ReactNode;
  detail?: string;
  status?: "normal" | "warning" | "unavailable";
}

export interface OrbitalInspectorPanelProps {
  title?: string;
  summary?: React.ReactNode;
  metrics: readonly InspectorMetric[];
  actions?: React.ReactNode;
}

/** A screen-reader friendly inspection primitive for selected bodies and pairs. */
export const OrbitalInspectorPanel: React.FC<OrbitalInspectorPanelProps> = ({
  title = "Inspector",
  summary,
  metrics,
  actions
}) => (
  <aside className="orbital-lab-inspector" aria-labelledby="orbital-inspector-heading">
    <div className="orbital-lab-section-heading">
      <h2 id="orbital-inspector-heading">{title}</h2>
      <span className="orbital-lab-live-dot" aria-hidden="true" />
    </div>
    {summary && <div className="orbital-lab-inspector-summary">{summary}</div>}
    {metrics.length > 0 ? (
      <dl className="orbital-lab-metrics">
        {metrics.map((metric) => (
          <div key={metric.label} className={`orbital-lab-metric orbital-lab-metric-${metric.status ?? "normal"}`}>
            <dt>{metric.label}</dt>
            <dd>{metric.value}</dd>
            {metric.detail && <small>{metric.detail}</small>}
          </div>
        ))}
      </dl>
    ) : (
      <p className="orbital-lab-empty-state">Select one body or a pair to inspect its values.</p>
    )}
    {actions && <div className="orbital-lab-inspector-actions">{actions}</div>}
  </aside>
);

export interface OrbitalLabShellProps {
  title?: string;
  subtitle?: string;
  status?: React.ReactNode;
  theme?: LabThemeId;
  toolbar?: React.ReactNode;
  inspector?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * A responsive, non-stateful shell for the laboratory. It deliberately does
 * not import the current Zustand store so it can be introduced incrementally.
 */
export const OrbitalLabShell: React.FC<OrbitalLabShellProps> = ({
  title = "Orbital Laboratory",
  subtitle = "Create, predict, run, observe, explain, and compare.",
  status,
  theme = "midnight",
  toolbar,
  inspector,
  children
}) => (
  <section className="orbital-lab-shell" data-theme={theme} aria-label="Orbital Laboratory">
    <header className="orbital-lab-header">
      <div>
        <p className="orbital-lab-eyebrow">2D experiment studio</p>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {status && <div className="orbital-lab-status" role="status">{status}</div>}
    </header>
    <div className="orbital-lab-layout">
      {toolbar && <aside className="orbital-lab-tools-pane">{toolbar}</aside>}
      <div className="orbital-lab-canvas-pane">{children}</div>
      {inspector && <div className="orbital-lab-inspector-pane">{inspector}</div>}
    </div>
  </section>
);

function humanizeOverlay(id: OverlayId): string {
  return id.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}
