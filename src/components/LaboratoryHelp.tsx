import React, { useEffect, useRef } from "react";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";

const shortcuts = [
  ["Space", "Run or pause the active orbital experiment"],
  ["V / C / L / M / H", "Select, create, velocity, measure, or pan"],
  ["Shift-drag / middle-drag", "Pan without changing the active tool"],
  ["Scroll", "Zoom around the pointer"],
  ["Ctrl/Cmd + Z", "Undo a paused body edit"],
  ["Ctrl/Cmd + Shift + Z", "Redo a paused body edit"],
  ["Delete", "Delete the selected body while paused"],
  ["R", "Reset to the experiment baseline"],
  ["?", "Open this shortcut reference"],
  ["Esc", "Close dialogs and cancel the active laboratory command"]
];

export const LaboratoryHelp: React.FC = () => {
  const helpOpen = useLaboratoryUiStore((state) => state.helpOpen);
  const setHelpOpen = useLaboratoryUiStore((state) => state.setHelpOpen);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!helpOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setHelpOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [helpOpen, setHelpOpen]);

  if (!helpOpen) return null;

  return (
    <div className="lab-dialog-backdrop" role="presentation" onMouseDown={() => setHelpOpen(false)}>
      <section
        className="lab-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="help-heading"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="dialog-heading">
          <div>
            <span className="section-kicker">Reference</span>
            <h2 id="help-heading">How the laboratory works</h2>
          </div>
          <button ref={closeButtonRef} className="dialog-close" onClick={() => setHelpOpen(false)} aria-label="Close help">
            ×
          </button>
        </div>
        <p>
          This is a deterministic, dimensionless 2D toy-physics lab. It is useful for making and checking predictions, but it is not an engineering-grade orbital ephemeris.
        </p>
        <div className="help-layout">
          <section>
            <h3>Core loop</h3>
            <ol className="help-loop">
              <li>Create a body or load a preset.</li>
              <li>Write a prediction in the notebook.</li>
              <li>Run, pause, and inspect the event/measurement tray.</li>
              <li>Modify a single variable, then compare a variant.</li>
            </ol>
          </section>
          <section>
            <h3>Shortcuts</h3>
            <dl className="shortcut-list">
              {shortcuts.map(([key, action]) => (
                <div key={key}>
                  <dt><kbd>{key}</kbd></dt>
                  <dd>{action}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
        <p className="honesty-note">
          Orbital elements are displayed only for positive inverse-square gravity. Change the exponent, use drag, or enable a collision policy and the app will identify the resulting limits rather than silently implying a Keplerian orbit.
        </p>
      </section>
    </div>
  );
};
