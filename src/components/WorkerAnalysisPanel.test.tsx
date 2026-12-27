import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { advanceSimulation, createSimulationSnapshot } from "../simulation/core";
import type { WorkerRequest, WorkerResponse } from "../simulation/workers";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import { useUniverseStore } from "../state/universeStore";
import { definitionFromLiveUniverse, WorkerAnalysisPanel } from "./WorkerAnalysisPanel";

class ControlledWorker {
  public static instances: ControlledWorker[] = [];
  public onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  public onerror: ((event: ErrorEvent) => void) | null = null;
  public readonly messages: WorkerRequest[] = [];
  public readonly terminate = vi.fn();

  public constructor() {
    ControlledWorker.instances.push(this);
  }

  public postMessage(message: WorkerRequest): void {
    this.messages.push(message);
  }

  public respond(response: WorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
  }
}

beforeEach(() => {
  ControlledWorker.instances = [];
  useUniverseStore.getState().loadPreset("circular-two-body");
  useUniverseStore.setState({ playing: false, simulationSnapshot: null });
  useLaboratoryUiStore.getState().clearEventNotices();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("WorkerAnalysisPanel lifecycle", () => {
  it("runs and cancels the explicitly disclosed synchronous fallback", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", undefined);
    render(<WorkerAnalysisPanel />);
    expect(screen.getByText("Fallback")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(/Workers are unavailable/u);

    fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    expect(screen.getByRole("button", { name: "Cancel" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/u);
    await act(async () => vi.runAllTimers());
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/u);

    fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    await act(async () => vi.runAllTimers());
    expect(screen.getByRole("status")).toHaveTextContent(/t = .*TU.*emitted event/u);
    expect(screen.getByRole("button", { name: "Run analysis" })).toBeEnabled();
  });

  it("initializes, advances, cancels, errors, and terminates one dedicated Worker", () => {
    vi.stubGlobal("Worker", ControlledWorker);
    const view = render(<WorkerAnalysisPanel />);
    const worker = ControlledWorker.instances[0];
    if (!worker) throw new Error("Analysis Worker must be constructed.");
    expect(screen.getByText("Ready")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    expect(worker.messages[0]).toMatchObject({ type: "initialize" });
    const firstOperation = "analysis-run-1";
    const definition = definitionFromLiveUniverse();
    const initialSnapshot = createSimulationSnapshot(definition);
    act(() => worker.respond({
      requestId: "worker:initialized",
      type: "initialized",
      definition,
      snapshot: initialSnapshot,
    }));
    expect(worker.messages[1]).toMatchObject({ type: "advance", operationId: firstOperation, logicalSteps: 512 });

    const result = advanceSimulation(initialSnapshot, definition, 1);
    act(() => worker.respond({
      requestId: "worker:advanced",
      type: "advanced",
      operationId: firstOperation,
      snapshot: result.snapshot,
      events: [{
        id: "analysis:event",
        type: "escape",
        simulationTime: result.snapshot.time,
        involvedBodyIds: [],
        measurements: {},
        explanation: "bounded analysis event",
        source: "orbital-lab.events/1",
      }],
    }));
    expect(screen.getByRole("status")).toHaveTextContent(/1 emitted event/u);
    expect(useLaboratoryUiStore.getState().eventNotices[0]).toMatchObject({ label: "escape" });

    fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(worker.messages.at(-1)).toMatchObject({ type: "cancel", operationId: "analysis-run-2" });
    act(() => worker.respond({ requestId: "worker:cancelled", type: "cancelled", operationId: "analysis-run-2" }));
    expect(screen.getByRole("status")).toHaveTextContent(/cancelled/u);

    fireEvent.click(screen.getByRole("button", { name: "Run analysis" }));
    act(() => worker.respond({
      requestId: "worker:error",
      type: "error",
      code: "simulation-failure",
      message: "controlled failure",
    }));
    expect(screen.getByRole("status")).toHaveTextContent(/simulation-failure: controlled failure/u);

    act(() => worker.onerror?.(new ErrorEvent("error")));
    expect(screen.getByText("Fallback")).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent(/initialization failed/u);
    expect(worker.terminate).toHaveBeenCalled();
    view.unmount();
    expect(worker.terminate).toHaveBeenCalledTimes(2);
  });
});
