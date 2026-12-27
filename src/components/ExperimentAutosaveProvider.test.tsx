import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import {
  activateExperiment,
  activeExperimentStorageKey,
  clearActiveExperiment
} from "../experiments/persistence/activeExperimentSession";
import { initialNotebookDraft, setNotebookDraft } from "../experiments/notebookDraft";
import {
  MemoryExperimentRepository,
  type ExperimentListOptions,
  type ExperimentRepository
} from "../experiments/persistence/experimentRepository";
import type { ExperimentDocument } from "../experiments/model/experimentDocument";
import { serializeExperimentDocument } from "../experiments/serialization/experimentSerialization";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { createDocumentFromLiveUniverse } from "./experimentBridge";
import { ExperimentStudioPage } from "./ExperimentStudioPage";
import { NotebookPanel } from "./NotebookPanel";
import {
  ExperimentAutosaveProvider,
  useExperimentAutosave
} from "./ExperimentAutosaveProvider";

afterEach(() => {
  cleanup();
  clearActiveExperiment();
  setNotebookDraft(initialNotebookDraft);
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null, simulationEvents: [] });
  useLaboratoryUiStore.getState().clearEventNotices();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("ExperimentAutosaveProvider", () => {
  it("debounces real live-state and notebook edits into the same active document", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    useUniverseStore.getState().loadPreset("circular-two-body");
    useUniverseStore.setState({ playing: false });
    const source = createDocumentFromLiveUniverse("Tracked orbit");
    const initialX = source.initialUniverse.bodies[0]?.position.x;
    const repository = new MemoryExperimentRepository();
    await repository.save(source);

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <NotebookPanel />
        <AutosaveProbe />
      </ExperimentAutosaveProvider>
    );

    act(() => {
      activateExperiment(source, { persistReference: repository.durable });
      useUniverseStore.setState((state) => ({
        bodies: state.bodies?.map((body, index) => index === 0
          ? { ...body, position: { ...body.position, x: body.position.x + 7 } }
          : body
        ),
        simulationTime: 2,
        stepCount: 12
      }));
    });
    fireEvent.change(screen.getByLabelText("Experiment title"), { target: { value: "Tracked orbit" } });
    fireEvent.change(screen.getByLabelText("Hypothesis"), { target: { value: "A faster moon will escape." } });

    await waitFor(async () => {
      const saved = await repository.get(source.id);
      expect(saved).not.toBeNull();
      expect(saved?.currentUniverse.simulationTime).toBe(2);
      expect(saved?.currentUniverse.bodies[0]?.position.x).toBe((initialX ?? 0) + 7);
      expect(saved?.initialUniverse.bodies[0]?.position.x).toBe(initialX);
      expect(saved?.hypothesis).toBe("A faster moon will escape.");
      expect(saved?.checkpoints).toMatchObject([{ name: "Autosaved current state" }]);
      expect(saved?.commands).toEqual(source.commands);
      expect((await repository.list({ includeArchived: true })).map((document) => document.id)).toEqual([source.id]);
      expect(screen.getByTestId("autosave-state")).toHaveTextContent("current");
      expect(screen.getByTestId("repository-kind")).toHaveTextContent("memory:volatile");
    });
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toBeNull();
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain(
      "while rendering a different component"
    );
  });

  it("offers a durable stored active document for explicit recovery instead of replacing the live universe on mount", async () => {
    useUniverseStore.getState().loadPreset("circular-two-body");
    useUniverseStore.setState({ playing: false, simulationTime: 3, stepCount: 18 });
    const source = createDocumentFromLiveUniverse("Recoverable orbit");
    const repository = new DurableMemoryRepository();
    await repository.save(source);
    activateExperiment(source, { persistReference: repository.durable });

    useUniverseStore.getState().loadPreset("near-newtonian");

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <RecoveryProbe />
      </ExperimentAutosaveProvider>
    );

    const recoveryButton = await screen.findByRole("button", { name: "Recover local snapshot" });
    expect(useUniverseStore.getState().simulationTime).toBe(0);
    expect(screen.getByTestId("active-document")).toHaveTextContent("none");

    fireEvent.click(recoveryButton);

    expect(useUniverseStore.getState().simulationTime).toBe(3);
    expect(useUniverseStore.getState().stepCount).toBe(18);
    expect(screen.getByTestId("active-document")).toHaveTextContent(source.id);
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toContain(source.id);
  });

  it("does not offer reload recovery for an explicitly volatile repository", async () => {
    const repository = new MemoryExperimentRepository();
    const source = createDocumentFromLiveUniverse("Volatile orbit");
    await repository.save(source);
    activateExperiment(source, { persistReference: repository.durable });

    cleanup();
    clearActiveExperiment();
    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <RecoveryProbe />
      </ExperimentAutosaveProvider>
    );

    expect(screen.queryByRole("button", { name: "Recover local snapshot" })).not.toBeInTheDocument();
    expect(screen.getByTestId("repository-kind")).toHaveTextContent("memory:volatile");
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toBeNull();
  });

  it("gives the Studio and autosave consumers the exact supplied repository instance", async () => {
    const repository = new MemoryExperimentRepository();
    const save = vi.spyOn(repository, "save");
    let observedRepository: ExperimentRepository | null = null;

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <ExperimentStudioPage />
        <RepositoryIdentityProbe onRepository={(value) => { observedRepository = value; }} />
      </ExperimentAutosaveProvider>
    );

    await screen.findByText(/0 experiments held in volatile memory/i);
    expect(observedRepository).toBe(repository);

    fireEvent.click(screen.getByRole("button", { name: "Keep active experiment this session" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(observedRepository).toBe(repository);
  });

  it("shows a durable save failure without emitting a success notice or recovery pointer", async () => {
    const repository = new FailingDurableRepository("durable transaction write failed");

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <ExperimentStudioPage />
      </ExperimentAutosaveProvider>
    );

    await screen.findByText(/0 experiments stored durably/i);
    fireEvent.click(screen.getByRole("button", { name: "Save active experiment" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/durable transaction write failed/i);
    });
    const notices = useLaboratoryUiStore.getState().eventNotices;
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "warning", label: "Experiment save failed" })
    ]));
    expect(notices.some((notice) => notice.type === "success")).toBe(false);
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toBeNull();
  });

  it("shows a durable import failure without opening it or emitting a success notice", async () => {
    const repository = new FailingDurableRepository("import transaction aborted");
    const imported = createDocumentFromLiveUniverse("Import candidate");
    const serialized = serializeExperimentDocument(imported);
    const file = new File([serialized], "import-candidate.json", { type: "application/json" });
    Object.defineProperty(file, "text", {
      configurable: true,
      value: async () => serialized
    });

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <ExperimentStudioPage />
      </ExperimentAutosaveProvider>
    );

    await screen.findByText(/0 experiments stored durably/i);
    fireEvent.change(screen.getByLabelText("Import JSON"), { target: { files: [file] } });

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(/import transaction aborted/i);
    });
    const notices = useLaboratoryUiStore.getState().eventNotices;
    expect(notices).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "warning", label: "Experiment import failed" })
    ]));
    expect(notices.some((notice) => notice.label === "Experiment imported")).toBe(false);
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toBeNull();
  });

  it("labels volatile Studio storage unmistakably and keeps portable export working", async () => {
    const repository = new MemoryExperimentRepository();
    const source = createDocumentFromLiveUniverse("Portable volatile orbit");
    await repository.save(source);
    const createObjectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:volatile-export");
    const revokeObjectUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(
      <ExperimentAutosaveProvider repository={repository} delayMs={0}>
        <ExperimentStudioPage />
      </ExperimentAutosaveProvider>
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(/volatile experiment storage/i);
    expect(screen.getByRole("alert")).toHaveTextContent(/only until the page is closed or reloaded/i);
    fireEvent.click(await screen.findByRole("button", { name: "Export" }));

    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(revokeObjectUrl).toHaveBeenCalledWith("blob:volatile-export"));
    expect(screen.getByRole("status")).toHaveTextContent(/exported portable volatile orbit/i);
    expect(window.localStorage.getItem(activeExperimentStorageKey)).toBeNull();
  });
});

const AutosaveProbe: React.FC = () => {
  const { repository, status } = useExperimentAutosave();
  return (
    <>
      <output data-testid="autosave-state">{status.pending || status.saving ? "saving" : "current"}</output>
      <output data-testid="repository-kind">{repository.storageKind}:{repository.durable ? "durable" : "volatile"}</output>
    </>
  );
};

const RecoveryProbe: React.FC = () => {
  const { repository, activeDocument, recoveryDocument, recoverActiveExperiment } = useExperimentAutosave();
  return (
    <>
      {recoveryDocument && (
        <button onClick={recoverActiveExperiment}>Recover local snapshot</button>
      )}
      <output data-testid="active-document">{activeDocument?.id ?? "none"}</output>
      <output data-testid="repository-kind">{repository.storageKind}:{repository.durable ? "durable" : "volatile"}</output>
    </>
  );
};

const RepositoryIdentityProbe: React.FC<{
  onRepository: (repository: ExperimentRepository) => void;
}> = ({ onRepository }) => {
  const { repository } = useExperimentAutosave();
  React.useEffect(() => onRepository(repository), [onRepository, repository]);
  return null;
};

class DurableMemoryRepository implements ExperimentRepository {
  readonly storageKind = "indexeddb" as const;
  readonly durable = true;
  private readonly delegate = new MemoryExperimentRepository();

  list(options?: ExperimentListOptions): Promise<ExperimentDocument[]> {
    return this.delegate.list(options);
  }

  get(id: string): Promise<ExperimentDocument | null> {
    return this.delegate.get(id);
  }

  save(document: ExperimentDocument): Promise<ExperimentDocument> {
    return this.delegate.save(document);
  }

  delete(id: string): Promise<boolean> {
    return this.delegate.delete(id);
  }

  duplicate(id: string, title?: string): Promise<ExperimentDocument | null> {
    return this.delegate.duplicate(id, title);
  }

  rename(id: string, title: string): Promise<ExperimentDocument | null> {
    return this.delegate.rename(id, title);
  }

  setArchived(id: string, archived: boolean): Promise<ExperimentDocument | null> {
    return this.delegate.setArchived(id, archived);
  }

  getRecoveryIssues() {
    return this.delegate.getRecoveryIssues();
  }
}

class FailingDurableRepository extends DurableMemoryRepository {
  constructor(private readonly failureMessage: string) {
    super();
  }

  override save(document: ExperimentDocument): Promise<ExperimentDocument> {
    void document;
    return Promise.reject(new DOMException(this.failureMessage, "UnknownError"));
  }
}
