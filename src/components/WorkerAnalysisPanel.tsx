import React, { useEffect, useRef, useState } from "react";
import {
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationDefinition,
  type SimulationEvent,
  type SimulationSnapshot
} from "../simulation/core";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import type { WorkerRequest, WorkerResponse } from "../simulation/workers";
import { useUniverseStore } from "../state/universeStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";

const MAX_ANALYSIS_STEPS = 512;

export const WorkerAnalysisPanel: React.FC = () => {
  const workerRef = useRef<Worker | null>(null);
  const definitionRef = useRef<SimulationDefinition | null>(null);
  const requestSequenceRef = useRef(0);
  const operationSequenceRef = useRef(0);
  const activeOperationIdRef = useRef<string | null>(null);
  const [mode, setMode] = useState<"starting" | "worker" | "fallback">("starting");
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState("Worker initialization is pending.");
  const addEventNotice = useLaboratoryUiStore((state) => state.addEventNotice);

  useEffect(() => {
    if (typeof Worker === "undefined") {
      setMode("fallback");
      setSummary("Workers are unavailable in this environment; bounded synchronous analysis remains available.");
      return;
    }
    try {
      const worker = new Worker(
        new URL("../simulation/workers/dedicatedWorker.ts", import.meta.url),
        { type: "module", name: "orbital-laboratory-analysis" }
      );
      workerRef.current = worker;
      worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
        const response = event.data;
        if (response.type === "initialized") {
          const definition = definitionRef.current;
          const operationId = activeOperationIdRef.current;
          if (!definition || !operationId) return;
          worker.postMessage({
            requestId: nextRequestId(requestSequenceRef),
            type: "advance",
            operationId,
            logicalSteps: Math.min(MAX_ANALYSIS_STEPS, definition.runtime.maxStepsPerFrame * 16)
          } satisfies WorkerRequest);
          return;
        }
        if (response.type === "advanced") {
          if (response.operationId !== activeOperationIdRef.current) return;
          activeOperationIdRef.current = null;
          finishAnalysis(response.snapshot, response.events, setSummary, setRunning, addEventNotice);
          return;
        }
        if (response.type === "cancelled") {
          if (response.operationId !== activeOperationIdRef.current) return;
          activeOperationIdRef.current = null;
          setRunning(false);
          setSummary("Worker analysis cancelled before it changed the active laboratory.");
          return;
        }
        if (response.type === "error") {
          activeOperationIdRef.current = null;
          setRunning(false);
          setSummary(`Worker reported ${response.code}: ${response.message}`);
        }
      };
      worker.onerror = () => {
        workerRef.current?.terminate();
        workerRef.current = null;
        activeOperationIdRef.current = null;
        setMode("fallback");
        setRunning(false);
        setSummary("Worker initialization failed; bounded synchronous analysis is active instead.");
      };
      setMode("worker");
      setSummary("Dedicated worker ready for bounded analysis runs.");
      return () => worker.terminate();
    } catch {
      setMode("fallback");
      setSummary("Worker initialization failed; bounded synchronous analysis is active instead.");
    }
  }, [addEventNotice]);

  const startAnalysis = () => {
    const definition = definitionFromLiveUniverse();
    operationSequenceRef.current += 1;
    const operationId = `analysis-run-${operationSequenceRef.current}`;
    definitionRef.current = definition;
    activeOperationIdRef.current = operationId;
    setRunning(true);
    if (workerRef.current && mode === "worker") {
      workerRef.current.postMessage({
        requestId: nextRequestId(requestSequenceRef),
        type: "initialize",
        definition
      } satisfies WorkerRequest);
      return;
    }

    window.setTimeout(() => {
      try {
        const initial = createSimulationSnapshot(definition);
        const result = advanceSimulation(initial, definition, MAX_ANALYSIS_STEPS);
        if (activeOperationIdRef.current !== operationId) return;
        activeOperationIdRef.current = null;
        finishAnalysis(result.snapshot, result.events, setSummary, setRunning, addEventNotice);
      } catch (error) {
        if (activeOperationIdRef.current !== operationId) return;
        activeOperationIdRef.current = null;
        setRunning(false);
        setSummary(error instanceof Error ? error.message : "Synchronous analysis failed.");
      }
    }, 0);
  };

  const cancel = () => {
    const operationId = activeOperationIdRef.current;
    if (!operationId) return;
    if (workerRef.current && mode === "worker") {
      workerRef.current.postMessage({
        requestId: nextRequestId(requestSequenceRef),
        type: "cancel",
        operationId
      } satisfies WorkerRequest);
      return;
    }
    activeOperationIdRef.current = null;
    setRunning(false);
    setSummary("Synchronous analysis cancelled before it changed the active laboratory.");
  };

  return (
    <section className="lab-section worker-analysis-panel" aria-labelledby="worker-analysis-heading">
      <div className="section-heading-row">
        <div>
          <span className="section-kicker">Accelerated execution</span>
          <h2 id="worker-analysis-heading">Analysis worker</h2>
        </div>
        <span className={mode === "worker" ? "worker-status is-ready" : "worker-status"}>{mode === "worker" ? "Ready" : mode === "fallback" ? "Fallback" : "Starting"}</span>
      </div>
      <p className="panel-hint">Runs up to {MAX_ANALYSIS_STEPS} deterministic core steps without mutating the live editor. It is intended for previewing drift and events before applying an experiment change.</p>
      <div className="worker-actions">
        <button className="btn btn-primary" disabled={running} onClick={startAnalysis}>{running ? "Analyzing…" : "Run analysis"}</button>
        {running && <button className="btn" onClick={cancel}>Cancel</button>}
      </div>
      <p className="worker-summary" role="status">{summary}</p>
    </section>
  );
};

export function definitionFromLiveUniverse(): SimulationDefinition {
  const state = useUniverseStore.getState();
  const definition = createLiveSimulationDefinition(
    state.bodies ?? [],
    state.params,
    `analysis-${state.stepCount}`
  );

  // Preserve the active live-model choice (integrator, collision rule, body
  // properties, and accuracy/substep policy) while giving the preview its own
  // bounded scheduling budget.
  return {
    ...definition,
    runtime: {
      ...definition.runtime,
      maxStepsPerFrame: MAX_ANALYSIS_STEPS
    }
  };
}

function finishAnalysis(
  snapshot: SimulationSnapshot,
  events: readonly SimulationEvent[],
  setSummary: (value: string) => void,
  setRunning: (value: boolean) => void,
  addEventNotice: ReturnType<typeof useLaboratoryUiStore.getState>["addEventNotice"]
) {
  setRunning(false);
  const metrics = snapshot.metrics;
  setSummary(
    `t = ${snapshot.time.toFixed(3)} TU · ΔE ${(metrics.energyDrift * 100).toExponential(2)}% · ${events.length} emitted event${events.length === 1 ? "" : "s"}.`
  );
  for (const event of events.slice(0, 6)) {
    addEventNotice({ type: "event", label: event.type.replaceAll("-", " "), detail: event.explanation });
  }
}

function nextRequestId(ref: React.MutableRefObject<number>): string {
  ref.current += 1;
  return `analysis-request-${ref.current}`;
}
