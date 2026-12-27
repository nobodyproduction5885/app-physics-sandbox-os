/**
 * A recoverable editing buffer for the notebook panel. It is intentionally
 * separate from the versioned ExperimentDocument: saving an experiment copies
 * this draft into the authoritative IndexedDB/portable document contract.
 */
export interface NotebookDraft {
  title: string;
  hypothesis: string;
  controlledVariable: string;
  independentVariable: string;
  prediction: string;
  observation: string;
  conclusion: string;
}

export const notebookStorageKey = "orbital-laboratory:notebook:v1";

export const initialNotebookDraft: NotebookDraft = {
  title: "Untitled orbital experiment",
  hypothesis: "",
  controlledVariable: "",
  independentVariable: "",
  prediction: "",
  observation: "",
  conclusion: ""
};

let memoryDraft: NotebookDraft | null = null;
const listeners = new Set<(draft: NotebookDraft) => void>();

export function getNotebookDraft(): NotebookDraft {
  if (memoryDraft) return { ...memoryDraft };
  try {
    if (typeof window === "undefined") return { ...initialNotebookDraft };
    const raw = window.localStorage.getItem(notebookStorageKey);
    if (!raw) return remember(initialNotebookDraft);
    const parsed = JSON.parse(raw) as Partial<NotebookDraft>;
    return remember({ ...initialNotebookDraft, ...parsed });
  } catch {
    return remember(initialNotebookDraft);
  }
}

export function setNotebookDraft(draft: NotebookDraft): NotebookDraft {
  const remembered = remember(draft);
  for (const listener of listeners) listener({ ...remembered });
  return remembered;
}

export function persistNotebookDraft(draft: NotebookDraft): void {
  const snapshot = remember(draft);
  if (typeof window === "undefined") return;
  window.localStorage.setItem(notebookStorageKey, JSON.stringify(snapshot));
}

/**
 * Lets the experiment recovery layer react to notebook edits without coupling
 * the portable document model to React component state.
 */
export function subscribeToNotebookDraft(
  listener: (draft: NotebookDraft) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function remember(draft: NotebookDraft): NotebookDraft {
  memoryDraft = { ...draft };
  return { ...memoryDraft };
}
