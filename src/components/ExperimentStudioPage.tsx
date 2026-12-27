import React, { useEffect, useState } from "react";
import {
  parseExperimentDocumentText,
  safeExperimentFileName,
  serializeExperimentDocument
} from "../experiments/serialization/experimentSerialization";
import type { ExperimentDocument } from "../experiments/model/experimentDocument";
import { getChallengeDefinition } from "../challenges/catalog/challengeCatalog";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import {
  createDocumentFromLiveUniverse,
  downloadPortableText,
  loadDocumentIntoLiveUniverse
} from "./experimentBridge";
import {
  activateExperiment,
  clearActiveExperiment
} from "../experiments/persistence/activeExperimentSession";
import { useExperimentAutosave } from "./ExperimentAutosaveProvider";

export const ExperimentStudioPage: React.FC = () => {
  const [documents, setDocuments] = useState<ExperimentDocument[]>([]);
  const [title, setTitle] = useState("My orbital experiment");
  const [status, setStatus] = useState("Loading local experiment library…");
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);
  const setActiveWorkspace = useLaboratoryUiStore((state) => state.setActiveWorkspace);
  const startChallengeSession = useLaboratoryUiStore((state) => state.startChallengeSession);
  const clearChallengeSession = useLaboratoryUiStore((state) => state.clearChallengeSession);
  const {
    repository,
    activeDocument,
    recoveryDocument,
    checkingForRecovery,
    status: autosaveStatus,
    recoverActiveExperiment,
    dismissRecovery,
    retryAutosave
  } = useExperimentAutosave();

  const openDocument = (document: ExperimentDocument) => {
    clearActiveExperiment();
    loadDocumentIntoLiveUniverse(document);
    activateExperiment(document, { persistReference: repository.durable });
    const challenge = document.challengeId ? getChallengeDefinition(document.challengeId) : null;
    if (challenge) startChallengeSession(challenge);
    else clearChallengeSession();
    setActiveWorkspace("laboratory");
  };

  const refresh = async () => {
    try {
      const next = await repository.list({ includeArchived: true });
      setDocuments(next);
      setStatus(
        repository.durable
          ? `${next.length} experiment${next.length === 1 ? "" : "s"} stored durably in IndexedDB.`
          : `${next.length} experiment${next.length === 1 ? "" : "s"} held in volatile memory. Export before closing or reloading.`
      );
    } catch (error) {
      setStatus(getErrorMessage(error, "Unable to read the experiment library."));
    }
  };

  useEffect(() => {
    void refresh();
  }, [repository]);

  const saveCurrent = async () => {
    try {
      const document = createDocumentFromLiveUniverse(title.trim() || "Untitled orbital experiment");
      await repository.save(document);
      activateExperiment(document, { persistReference: repository.durable });
      await refresh();
      addEventNotice({
        type: repository.durable ? "success" : "event",
        label: repository.durable ? "Experiment saved durably" : "Experiment held in volatile memory",
        detail: repository.durable
          ? `Saved '${document.title}' in IndexedDB with a versioned document schema.`
          : `Stored '${document.title}' for this session only. Export JSON before closing or reloading.`
      });
    } catch (error) {
      const message = getErrorMessage(error, "The experiment could not be saved.");
      setStatus(message);
      addEventNotice({
        type: "warning",
        label: "Experiment save failed",
        detail: message
      });
    }
  };

  const exportDocument = (document: ExperimentDocument) => {
    try {
      downloadPortableText(
        safeExperimentFileName(document.title),
        serializeExperimentDocument(document)
      );
      setStatus(`Exported ${document.title}.`);
    } catch (error) {
      setStatus(getErrorMessage(error, "The experiment could not be exported."));
    }
  };

  const importDocument = async (file: File | undefined) => {
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error("Import rejected: experiment files are limited to 2 MB.");
      const parsed = parseExperimentDocumentText(await file.text());
      if (!parsed.ok) throw new Error(parsed.error);
      await repository.save(parsed.value);
      openDocument(parsed.value);
      await refresh();
      setStatus(
        parsed.migratedFrom === null
          ? repository.durable
            ? "Imported and stored a versioned experiment durably."
            : "Imported a versioned experiment into volatile memory; export before reload."
          : repository.durable
            ? `Migrated and stored v${parsed.migratedFrom} experiment durably.`
            : `Migrated v${parsed.migratedFrom} experiment into volatile memory; export before reload.`
      );
      addEventNotice({
        type: repository.durable ? "success" : "event",
        label: "Experiment imported",
        detail: repository.durable
          ? parsed.value.title
          : `${parsed.value.title} · volatile session only`
      });
    } catch (error) {
      const message = getErrorMessage(error, "The selected file could not be imported.");
      setStatus(message);
      addEventNotice({ type: "warning", label: "Experiment import failed", detail: message });
    }
  };

  const duplicate = async (document: ExperimentDocument) => {
    try {
      await repository.duplicate(document.id);
      await refresh();
    } catch (error) {
      setStatus(getErrorMessage(error, "The experiment could not be duplicated."));
    }
  };

  const archive = async (document: ExperimentDocument) => {
    try {
      await repository.setArchived(document.id, !document.archived);
      await refresh();
    } catch (error) {
      setStatus(getErrorMessage(error, "The experiment archive state could not be changed."));
    }
  };

  const remove = async (document: ExperimentDocument) => {
    try {
      await repository.delete(document.id);
      await refresh();
    } catch (error) {
      setStatus(getErrorMessage(error, "The experiment could not be deleted."));
    }
  };

  return (
    <section className="lab-workspace-page experiment-studio-page" aria-labelledby="experiment-studio-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Versioned local documents</span>
          <h2 id="experiment-studio-heading">Experiment Studio</h2>
          <p>
            Save a reproducible initial baseline (when one was loaded), current conditions, notebook claims, retained events, a named current-state checkpoint, measurements, and the intentionally saved camera state. Imports are validated atomically before they touch the active universe.
          </p>
        </div>
        <div className="workspace-primary-actions">
          <label className="file-action">
            Import JSON
            <input
              type="file"
              accept="application/json,.json"
              onChange={(event) => {
                void importDocument(event.target.files?.[0]);
                event.currentTarget.value = "";
              }}
            />
          </label>
          <button className="workspace-primary-button" onClick={() => void saveCurrent()}>
            {repository.durable ? "Save active experiment" : "Keep active experiment this session"}
          </button>
        </div>
      </header>

      {!repository.durable && (
        <section className="workspace-warning" role="alert">
          <strong>Volatile experiment storage</strong>
          <span>
            IndexedDB is unavailable in this browser context. Experiments remain available only until the page is closed or reloaded. Export JSON for durable storage.
          </span>
        </section>
      )}

      <section className="workspace-create-row" aria-label="Save an experiment">
        <label>
          <span>Experiment title</span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <span className="workspace-storage-status" role="status">{status}</span>
      </section>

      {checkingForRecovery && (
        <p className="workspace-storage-status" role="status">
          Checking durable storage for a recoverable experiment…
        </p>
      )}

      {recoveryDocument && !activeDocument && (
        <section className="workspace-warning" aria-live="polite">
          <strong>Recover “{recoveryDocument.title}”?</strong>
          <span>
            A durable local snapshot from {new Date(recoveryDocument.updatedAt).toLocaleString()} is available.
            Recovery restores that saved state and notebook text; it does not recreate a command timeline.
          </span>
          <div className="row-actions">
            <button onClick={recoverActiveExperiment}>Recover autosaved experiment</button>
            <button onClick={dismissRecovery}>Dismiss recovery prompt</button>
          </div>
        </section>
      )}

      {activeDocument && (
        <section className="workspace-warning" aria-live="polite">
          <strong>
            {repository.durable ? "Active durable recovery" : "Active volatile session"}: {activeDocument.title}
          </strong>
          <span>{describeAutosaveStatus(autosaveStatus, activeDocument.updatedAt, repository.durable)}</span>
          {autosaveStatus.lastError && (
            <button onClick={() => void retryAutosave()}>Retry autosave</button>
          )}
        </section>
      )}

      <section className="experiment-library" aria-label="Saved experiments">
        {documents.length === 0 ? (
          <div className="workspace-empty-state">
            <strong>No experiments in this {repository.durable ? "durable library" : "volatile session"} yet.</strong>
            <span>Open the Laboratory, pause the simulation, and write a prediction before saving a portable experiment document.</span>
            <button
              type="button"
              className="workspace-primary-button"
              onClick={() => setActiveWorkspace("laboratory")}
            >
              Open Laboratory
            </button>
          </div>
        ) : (
          documents.map((document) => (
            <article key={document.id} className={document.archived ? "experiment-row is-archived" : "experiment-row"}>
              <div>
                <h3>{document.title}</h3>
                <p>{document.hypothesis || "No hypothesis recorded yet."}</p>
                <span>{document.currentUniverse.bodies.length} bodies · {document.simulation.integrator} · updated {new Date(document.updatedAt).toLocaleString()}</span>
              </div>
              <div className="row-actions">
                <button onClick={() => openDocument(document)}>Open</button>
                <button onClick={() => exportDocument(document)}>Export</button>
                <button onClick={() => void duplicate(document)}>Duplicate</button>
                <button onClick={() => void archive(document)}>{document.archived ? "Restore" : "Archive"}</button>
                <button className="danger-action" onClick={() => void remove(document)}>Delete</button>
              </div>
            </article>
          ))
        )}
      </section>
      {repository.getRecoveryIssues().length > 0 && (
        <p className="workspace-warning" role="alert">
          Some stored records were skipped because they were corrupted or incompatible. Existing valid experiments remain available and were not overwritten.
        </p>
      )}
    </section>
  );
};

function describeAutosaveStatus(
  status: { pending: boolean; saving: boolean; lastError: string | null },
  lastSavedAt: string,
  durable: boolean
): string {
  if (status.lastError) return `Autosave needs attention: ${status.lastError}`;
  if (status.saving || status.pending) {
    return durable
      ? "Saving the latest recoverable snapshot to durable local storage…"
      : "Updating the latest volatile session snapshot…";
  }
  return durable
    ? `Durable autosave is current (last snapshot ${new Date(lastSavedAt).toLocaleString()}).`
    : "Volatile session snapshot is current; export JSON before closing or reloading.";
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message;
  }
  return fallback;
}
