import {
  createExperimentDocument,
  type ExperimentEvent,
  type ExperimentDocument,
  type ExperimentUniverseSnapshot
} from "../experiments/model/experimentDocument";
import type { ImportedExperiment } from "../experiments/experimentFile";
import type { SimulationEvent } from "../simulation/core";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot,
  highestRetainedCoreEventStep
} from "../simulation/liveAdapter";
import { liveWorkerTransport } from "../simulation/workers/liveWorkerTransport";
import { getNotebookDraft, setNotebookDraft } from "../experiments/notebookDraft";
import { useUniverseStore } from "../state/universeStore";
import { createEditorSession } from "../interactions/editor/editorSession";
import { resourceDiagnostics } from "../diagnostics/resourceDiagnostics";

export function snapshotLiveUniverse(): ExperimentUniverseSnapshot {
  const state = useUniverseStore.getState();
  return {
    simulationType: "nbody",
    params: { ...state.params },
    bodies: (state.bodies ?? []).map((body) => ({
      ...body,
      position: { ...body.position },
      velocity: { ...body.velocity },
      ...(body.thrust ? { thrust: { ...body.thrust } } : {})
    })),
    simulationTime: state.simulationTime,
    stepCount: state.stepCount
  };
}

/**
 * Captures the current live universe as a portable document.  Supplying a
 * source document updates that same document for recovery: its original
 * baseline and recorded metadata survive, while the latest live snapshot and
 * notebook claims replace only their corresponding values.  This deliberately
 * does not manufacture command history or imply replay support.
 */
export function createDocumentFromLiveUniverse(
  title = "Untitled orbital experiment",
  source?: ExperimentDocument
): ExperimentDocument {
  const state = useUniverseStore.getState();
  const currentUniverse = snapshotLiveUniverse();
  const initialUniverse = source?.initialUniverse ?? (state.importedBaseline
    ? snapshotImportedBaseline(state.importedBaseline)
    : currentUniverse);
  const notebook = getNotebookDraft();
  const savedAt = new Date().toISOString();
  const resolvedTitle = title === "Untitled orbital experiment"
    ? notebook.title.trim() || source?.title || title
    : title.trim() || source?.title || "Untitled orbital experiment";
  const document = createExperimentDocument({
    id: source?.id,
    unitContext: source?.unitContext ?? state.importedBaseline?.unitContext,
    title: resolvedTitle,
    description: source?.description,
    hypothesis: notebook.hypothesis,
    controlledVariable: notebook.controlledVariable,
    independentVariable: notebook.independentVariable,
    predictedResult: notebook.prediction,
    observation: notebook.observation,
    conclusion: notebook.conclusion,
    tags: source?.tags,
    modelVersion: source?.modelVersion,
    initialUniverse,
    currentUniverse,
    simulation: {
      timestep: state.params.dt,
      runDuration: state.simulationTime,
      integrator: state.params.integrator ?? "velocity-verlet",
      accuracyMode: state.params.accuracyMode ?? "interactive",
      seed: source?.simulation.seed ?? null,
      collisionPolicy: state.params.collisionPolicy ?? "elastic",
      restitution: state.params.restitution ?? 0.8
    },
    measurements: source?.measurements,
    events: state.simulationEvents.map(toExperimentEvent),
    checkpoints: [
      ...(source?.checkpoints.filter((checkpoint) => checkpoint.id !== "checkpoint:current-save") ?? []),
      {
        id: "checkpoint:current-save",
        name: source ? "Autosaved current state" : "Saved current state",
        createdAt: savedAt,
        // Existing commands are retained verbatim. Autosave represents a
        // recoverable snapshot, not a synthetic command-timeline entry.
        commandIndex: source?.commands.length ?? 0,
        eventId: state.simulationEvents.at(-1)?.id ?? null,
        snapshot: currentUniverse
      }
    ],
    commands: source?.commands,
    camera: {
      zoom: state.viewport.zoom,
      panX: state.viewport.panX,
      panY: state.viewport.panY,
      followTargetId: null,
      followMode: "none"
    },
    challengeId: source?.challengeId,
    archived: source?.archived
  });
  if (source) document.createdAt = source.createdAt;
  return document;
}

export function loadDocumentIntoLiveUniverse(document: ExperimentDocument): void {
  const current = document.currentUniverse;
  const camera = document.camera;
  // The document's simulation settings are authoritative when reopening an
  // experiment. Keeping them separate from the snapshot lets older documents
  // retain their original bodies while still replaying under their recorded
  // collision/integrator choices.
  const runtimeParams = {
    ...current.params,
    dt: document.simulation.timestep,
    // Legacy document migrations retain their historical identifier, while
    // the live kernel intentionally exposes only its two supported methods.
    integrator:
      document.simulation.integrator === "legacy-euler"
        ? "velocity-verlet"
        : document.simulation.integrator,
    accuracyMode: document.simulation.accuracyMode,
    collisionPolicy: document.simulation.collisionPolicy,
    restitution: document.simulation.restitution
  };
  const liveBodies = current.bodies.map((body) => ({
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  }));
  const simulationEvents = document.events.map(toSimulationEvent);
  const simulationSnapshot = createSeededLiveSimulationSnapshot(
    createLiveSimulationDefinition(
      liveBodies,
      runtimeParams,
      "live-orbital-laboratory"
    ),
    {
      simulationTime: current.simulationTime,
      logicalStepCount: current.stepCount,
      selectedBodyId: null,
      minimumCoreStep: highestRetainedCoreEventStep(simulationEvents)
    }
  );
  setNotebookDraft({
    title: document.title,
    hypothesis: document.hypothesis,
    controlledVariable: document.controlledVariable,
    independentVariable: document.independentVariable,
    prediction: document.predictedResult,
    observation: document.observation,
    conclusion: document.conclusion
  });
  liveWorkerTransport.cancel();
  useUniverseStore.setState((state) => ({
    simulationType: "nbody",
    params: runtimeParams,
    bodies: liveBodies,
    qubits: undefined,
    fluidGrid: undefined,
    playing: false,
    playbackSpeed: 1,
    stepCount: current.stepCount,
    simulationTime: current.simulationTime,
    diagnostics: {
      totalKineticEnergy: simulationSnapshot.metrics.conservation.kineticEnergy,
      totalPotentialEnergy: simulationSnapshot.metrics.conservation.potentialEnergy,
      totalAngularMomentum: simulationSnapshot.metrics.conservation.angularMomentum
    },
    simulationSnapshot,
    simulationEvents,
    simulationError: null,
    selectedBodyId: null,
    editorSession: createEditorSession(),
    editorError: null,
    measurement: null,
    editPast: [],
    editFuture: [],
    importedBaseline: {
      params: {
        ...document.initialUniverse.params,
        dt: document.simulation.timestep,
        integrator:
          document.simulation.integrator === "legacy-euler"
            ? "velocity-verlet"
            : document.simulation.integrator,
        accuracyMode: document.simulation.accuracyMode,
        collisionPolicy: document.simulation.collisionPolicy,
        restitution: document.simulation.restitution
      },
      bodies: document.initialUniverse.bodies.map((body) => ({
        ...body,
        position: { ...body.position },
        velocity: { ...body.velocity },
        ...(body.thrust ? { thrust: { ...body.thrust } } : {})
      })),
      viewport: camera
        ? { zoom: camera.zoom, panX: camera.panX, panY: camera.panY }
        : state.viewport,
      stepCount: document.initialUniverse.stepCount,
      simulationTime: document.initialUniverse.simulationTime,
      playbackSpeed: 1
    },
    viewport: camera
      ? { zoom: camera.zoom, panX: camera.panX, panY: camera.panY }
      : state.viewport,
    liveSimulationRevision: state.liveSimulationRevision + 1
  }));
}

export function downloadPortableText(fileName: string, text: string, type = "application/json") {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  resourceDiagnostics.portableExportAllocated();
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileName;
  anchor.click();
  window.setTimeout(() => {
    try { URL.revokeObjectURL(url); } finally { resourceDiagnostics.portableExportReleased(); }
  }, 0);
}

function toExperimentEvent(event: SimulationEvent): ExperimentEvent {
  return {
    id: event.id,
    type:
      event.type === "body-creation"
        ? "body-created"
        : event.type === "body-deletion"
          ? "body-deleted"
          : event.type,
    simulationTime: event.simulationTime,
    bodyIds: [...event.involvedBodyIds],
    measurements: { ...event.measurements },
    explanation: event.explanation,
    detectorVersion: event.source
  };
}

function snapshotImportedBaseline(baseline: ImportedExperiment): ExperimentUniverseSnapshot {
  return {
    simulationType: "nbody",
    params: { ...baseline.params },
    bodies: baseline.bodies.map((body) => ({
      ...body,
      position: { ...body.position },
      velocity: { ...body.velocity },
      ...(body.thrust ? { thrust: { ...body.thrust } } : {})
    })),
    simulationTime: baseline.simulationTime,
    stepCount: baseline.stepCount
  };
}

function toSimulationEvent(event: ExperimentEvent): SimulationEvent {
  return {
    id: event.id,
    type:
      event.type === "body-created"
        ? "body-creation"
        : event.type === "body-deleted"
          ? "body-deletion"
          : event.type,
    simulationTime: event.simulationTime,
    involvedBodyIds: [...event.bodyIds],
    measurements: { ...event.measurements },
    explanation: event.explanation,
    source:
      event.detectorVersion === "orbital-lab.commands/1"
        ? "orbital-lab.commands/1"
        : "orbital-lab.events/1"
  };
}
