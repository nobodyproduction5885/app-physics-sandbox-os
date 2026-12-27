import React, {
  createContext,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from "react";
import type { ExperimentDocument } from "../experiments/model/experimentDocument";
import {
  activateExperiment,
  clearActiveExperiment,
  getActiveExperimentReference,
  subscribeToActiveExperiment
} from "../experiments/persistence/activeExperimentSession";
import {
  createExperimentRepository,
  ExperimentAutosaveController,
  MemoryExperimentRepository,
  type ExperimentAutosaveStatus,
  type ExperimentRepository
} from "../experiments/persistence/experimentRepository";
import { subscribeToNotebookDraft } from "../experiments/notebookDraft";
import { useUniverseStore } from "../state/universeStore";
import {
  createDocumentFromLiveUniverse,
  loadDocumentIntoLiveUniverse
} from "./experimentBridge";

const idleAutosaveStatus: ExperimentAutosaveStatus = {
  pending: false,
  saving: false,
  lastError: null
};
const defaultContextRepository = new MemoryExperimentRepository();

export interface ExperimentAutosaveContextValue {
  repository: ExperimentRepository;
  activeDocument: ExperimentDocument | null;
  recoveryDocument: ExperimentDocument | null;
  checkingForRecovery: boolean;
  status: ExperimentAutosaveStatus;
  recoverActiveExperiment: () => void;
  dismissRecovery: () => void;
  retryAutosave: () => Promise<void>;
}

const ExperimentAutosaveContext = createContext<ExperimentAutosaveContextValue>({
  repository: defaultContextRepository,
  activeDocument: null,
  recoveryDocument: null,
  checkingForRecovery: false,
  status: idleAutosaveStatus,
  recoverActiveExperiment: () => undefined,
  dismissRecovery: () => undefined,
  retryAutosave: async () => undefined
});

export interface ExperimentAutosaveProviderProps {
  children: React.ReactNode;
  /** Test-only injection point; production uses the IndexedDB-backed repository. */
  repository?: ExperimentRepository;
  delayMs?: number;
}

/**
 * Connects deliberate active experiments to debounced, versioned local saves.
 * It observes the actual live universe and notebook buffer, but it only starts
 * after the user saves or opens an experiment. A previous durable session is
 * offered as an explicit recovery choice rather than silently replacing the
 * universe. Volatile memory sessions never write a reload-recovery pointer.
 */
export const ExperimentAutosaveProvider: React.FC<ExperimentAutosaveProviderProps> = ({
  children,
  repository: suppliedRepository,
  delayMs = 750
}) => {
  const repositoryRef = useRef<ExperimentRepository | null>(null);
  if (!repositoryRef.current) {
    repositoryRef.current = suppliedRepository ?? createExperimentRepository();
  }
  const repository = repositoryRef.current;

  const controllerRef = useRef<ExperimentAutosaveController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new ExperimentAutosaveController(repository, delayMs);
  }
  const controller = controllerRef.current;
  const activeDocumentRef = useRef<ExperimentDocument | null>(null);
  const [activeDocument, setActiveDocument] = useState<ExperimentDocument | null>(null);
  const [recoveryDocument, setRecoveryDocument] = useState<ExperimentDocument | null>(null);
  const [checkingForRecovery, setCheckingForRecovery] = useState(repository.durable);
  const [status, setStatus] = useState<ExperimentAutosaveStatus>(() => controller.getStatus());

  const synchronizeStatus = useCallback(() => {
    setStatus(controller.getStatus());
    const saved = controller.getLastSavedDocument();
    if (saved && activeDocumentRef.current?.id === saved.id) {
      activeDocumentRef.current = saved;
      setActiveDocument(saved);
    }
  }, [controller]);

  const scheduleCurrentSnapshot = useCallback(() => {
    const active = activeDocumentRef.current;
    if (!active || useUniverseStore.getState().simulationType !== "nbody") return;
    controller.schedule(createDocumentFromLiveUniverse("Untitled orbital experiment", active));
  }, [controller]);

  useEffect(() => controller.subscribe(synchronizeStatus), [controller, synchronizeStatus]);

  useEffect(() => {
    const unsubscribe = subscribeToActiveExperiment((change) => {
      controller.discardPending();
      if (change.type === "cleared") {
        activeDocumentRef.current = null;
        setActiveDocument(null);
        setRecoveryDocument(null);
        return;
      }
      activeDocumentRef.current = change.document;
      setActiveDocument(change.document);
      setRecoveryDocument(null);
    });
    return unsubscribe;
  }, [controller]);

  useEffect(() => {
    const unsubscribe = useUniverseStore.subscribe((next, previous) => {
      if (hasAutosaveRelevantChange(next, previous)) scheduleCurrentSnapshot();
    });
    return unsubscribe;
  }, [scheduleCurrentSnapshot]);

  useEffect(() => subscribeToNotebookDraft(() => scheduleCurrentSnapshot()), [scheduleCurrentSnapshot]);

  useEffect(() => {
    let mounted = true;
    if (!repository.durable) {
      setCheckingForRecovery(false);
      return () => { mounted = false; };
    }

    const reference = getActiveExperimentReference();
    if (!reference) {
      setCheckingForRecovery(false);
      return () => { mounted = false; };
    }

    void repository.get(reference.id)
      .then((document) => {
        if (!mounted || activeDocumentRef.current) return;
        if (document) setRecoveryDocument(document);
        else clearActiveExperiment();
      })
      .catch(() => {
        // A durable read failure is not converted to a volatile success. The
        // pointer remains until the user dismisses or retries in a later load.
      })
      .finally(() => {
        if (mounted) setCheckingForRecovery(false);
      });

    return () => { mounted = false; };
  }, [repository]);

  useEffect(() => () => {
    // React cleanup cannot await, but flushing makes the latest already-built
    // snapshot durable when the app tree is replaced or unmounted.
    void controller.flush().catch(() => undefined);
  }, [controller]);

  const recoverActiveExperiment = useCallback(() => {
    if (!recoveryDocument) return;
    loadDocumentIntoLiveUniverse(recoveryDocument);
    activateExperiment(recoveryDocument, {
      persistReference: repository.durable
    });
  }, [recoveryDocument, repository.durable]);

  const dismissRecovery = useCallback(() => {
    clearActiveExperiment();
  }, []);

  const retryAutosave = useCallback(async () => {
    try {
      await controller.flush();
    } catch {
      // The status surface retains the actionable persistence error and pending document.
    }
  }, [controller]);

  const value = useMemo<ExperimentAutosaveContextValue>(() => ({
    repository,
    activeDocument,
    recoveryDocument,
    checkingForRecovery,
    status,
    recoverActiveExperiment,
    dismissRecovery,
    retryAutosave
  }), [
    activeDocument,
    checkingForRecovery,
    dismissRecovery,
    recoverActiveExperiment,
    recoveryDocument,
    repository,
    retryAutosave,
    status
  ]);

  return (
    <ExperimentAutosaveContext.Provider value={value}>
      {children}
    </ExperimentAutosaveContext.Provider>
  );
};

export function useExperimentAutosave(): ExperimentAutosaveContextValue {
  return React.useContext(ExperimentAutosaveContext);
}

function hasAutosaveRelevantChange(
  next: ReturnType<typeof useUniverseStore.getState>,
  previous: ReturnType<typeof useUniverseStore.getState>
): boolean {
  return next.simulationType !== previous.simulationType ||
    next.params !== previous.params ||
    next.bodies !== previous.bodies ||
    next.simulationTime !== previous.simulationTime ||
    next.stepCount !== previous.stepCount ||
    next.simulationEvents !== previous.simulationEvents ||
    next.viewport !== previous.viewport;
}
