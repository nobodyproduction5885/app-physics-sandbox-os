import React, { useEffect, useMemo, useState } from "react";
import { useUniverseStore } from "../state/universeStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import {
  getNotebookDraft,
  persistNotebookDraft,
  setNotebookDraft,
  type NotebookDraft
} from "../experiments/notebookDraft";
import { useExperimentAutosave } from "./ExperimentAutosaveProvider";

export const NotebookPanel: React.FC = () => {
  const [draft, setDraft] = useState<NotebookDraft>(getNotebookDraft);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);
  const { activeDocument, status: experimentAutosave } = useExperimentAutosave();
  const bodies = useUniverseStore((state) => state.bodies);
  const simulationTime = useUniverseStore((state) => state.simulationTime);
  const params = useUniverseStore((state) => state.params);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      try {
        persistNotebookDraft(draft);
        setSavedAt(Date.now());
      } catch {
        addEventNotice({
          type: "warning",
          label: "Notebook is not being saved locally",
          detail: "Browser storage rejected the autosave; export the experiment before leaving."
        });
      }
    }, 450);
    return () => window.clearTimeout(timeout);
  }, [addEventNotice, draft]);

  const runSummary = useMemo(
    () => `${bodies?.length ?? 0} bodies · t = ${simulationTime.toFixed(3)} · G = ${params.G.toFixed(3)}`,
    [bodies?.length, params.G, simulationTime]
  );

  const update = (field: keyof NotebookDraft, value: string) => {
    const next = setNotebookDraft({ ...draft, [field]: value });
    setDraft(next);
  };

  return (
    <section className="lab-section notebook-panel" aria-labelledby="notebook-heading">
      <div className="section-heading-row">
        <div>
          <span className="section-kicker">Experiment</span>
          <h2 id="notebook-heading">Notebook</h2>
        </div>
        <span className="autosave-status" role="status">
          {describeNotebookAutosaveStatus(savedAt, activeDocument, experimentAutosave)}
        </span>
      </div>
      <label className="notebook-title-field">
        <span className="sr-only">Experiment title</span>
        <input
          aria-label="Experiment title"
          value={draft.title}
          onChange={(event) => update("title", event.target.value)}
          placeholder="Experiment title"
        />
      </label>
      <p className="run-summary">{runSummary}</p>
      <NotebookField
        label="Hypothesis"
        value={draft.hypothesis}
        onChange={(value) => update("hypothesis", value)}
        placeholder="What do you predict will happen?"
      />
      <div className="notebook-field-row">
        <NotebookField
          label="Independent variable"
          value={draft.independentVariable}
          onChange={(value) => update("independentVariable", value)}
          compact
          placeholder="e.g. launch speed"
        />
        <NotebookField
          label="Controlled variable"
          value={draft.controlledVariable}
          onChange={(value) => update("controlledVariable", value)}
          compact
          placeholder="e.g. mass"
        />
      </div>
      <NotebookField
        label="Prediction"
        value={draft.prediction}
        onChange={(value) => update("prediction", value)}
        placeholder="State the expected observable result."
      />
      <NotebookField
        label="Observation"
        value={draft.observation}
        onChange={(value) => update("observation", value)}
        placeholder="Record an event, measurement, or behavior."
      />
      <NotebookField
        label="Conclusion"
        value={draft.conclusion}
        onChange={(value) => update("conclusion", value)}
        placeholder="What changed your confidence in the hypothesis?"
      />
      <button className="quiet-action" onClick={() => setActiveWorkspace("experiments")}>
        Open experiment studio <span aria-hidden="true">→</span>
      </button>
    </section>
  );
};

function describeNotebookAutosaveStatus(
  savedAt: number | null,
  activeDocument: { title: string } | null,
  status: { pending: boolean; saving: boolean; lastError: string | null }
): string {
  if (!activeDocument) return savedAt ? "Notebook autosaved" : "Saving notebook…";
  if (status.lastError) return "Experiment autosave needs retry";
  if (status.pending || status.saving) return "Saving experiment snapshot…";
  return "Notebook + experiment autosaved";
}

interface NotebookFieldProps {
  label: string;
  value: string;
  placeholder: string;
  compact?: boolean;
  onChange: (value: string) => void;
}

const NotebookField: React.FC<NotebookFieldProps> = ({
  label,
  value,
  placeholder,
  compact = false,
  onChange
}) => (
  <label className={compact ? "notebook-field is-compact" : "notebook-field"}>
    <span>{label}</span>
    {compact ? (
      <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} />
    ) : (
      <textarea value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} rows={2} />
    )}
  </label>
);
