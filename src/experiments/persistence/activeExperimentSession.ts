import {
  cloneExperimentDocument,
  type ExperimentDocument
} from "../model/experimentDocument";

/**
 * A tiny recovery pointer, intentionally separate from the experiment record.
 * The durable document remains in the versioned experiment repository; this
 * merely lets a subsequent app load offer the user that last active document
 * for explicit recovery instead of silently replacing the live universe.
 */
export const activeExperimentStorageKey = "orbital-laboratory:active-experiment:v1";

export interface ActiveExperimentReference {
  id: string;
}

export interface ActivateExperimentOptions {
  /** Volatile repositories must never write a reload-recovery pointer. */
  persistReference?: boolean;
}

type ActiveExperimentChange =
  | { type: "activated"; document: ExperimentDocument }
  | { type: "cleared" };

type ActiveExperimentListener = (change: ActiveExperimentChange) => void;

let memoryReference: ActiveExperimentReference | null = null;
const listeners = new Set<ActiveExperimentListener>();

export function getActiveExperimentReference(): ActiveExperimentReference | null {
  if (memoryReference) return { ...memoryReference };
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(activeExperimentStorageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveExperimentReference>;
    if (!isReference(parsed)) return null;
    memoryReference = { id: parsed.id };
    return { ...memoryReference };
  } catch {
    return null;
  }
}

/**
 * Marks a document as the one whose later live edits may be autosaved.
 * Volatile sessions remain active in memory but intentionally do not claim
 * reload recovery.
 */
export function activateExperiment(
  document: ExperimentDocument,
  options: ActivateExperimentOptions = {}
): void {
  const copied = cloneExperimentDocument(document);
  memoryReference = { id: copied.id };
  if (options.persistReference !== false) {
    persistReference(memoryReference);
  } else {
    removePersistedReference();
  }
  notify({ type: "activated", document: copied });
}

/** Stops tracking the current live universe without deleting any saved record. */
export function clearActiveExperiment(): void {
  memoryReference = null;
  removePersistedReference();
  notify({ type: "cleared" });
}

export function subscribeToActiveExperiment(
  listener: ActiveExperimentListener
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function persistReference(reference: ActiveExperimentReference): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(activeExperimentStorageKey, JSON.stringify(reference));
  } catch {
    // The durable repository still owns the experiment; this pointer is only a convenience.
  }
}

function removePersistedReference(): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(activeExperimentStorageKey);
    }
  } catch {
    // A non-persistent browser session can still use the in-memory reference.
  }
}

function notify(change: ActiveExperimentChange): void {
  for (const listener of listeners) listener(change);
}

function isReference(value: Partial<ActiveExperimentReference>): value is ActiveExperimentReference {
  return typeof value.id === "string" && value.id.trim().length > 0;
}
