import { create } from "zustand";
import {
  parseExperimentText,
  type ExperimentParseResult,
  type ImportedExperiment
} from "../experiments/experimentFile";
import type { Body, UniverseParams, UniverseState, Vec2 } from "../physics/types";
import { stepFluid, stepQuantum } from "../physics/engine";
import { presets } from "../physics/presets";
import {
  advanceSimulation as advanceCoreSimulation,
  readTrailChronologically,
  type SimulationEvent,
  type SimulationSnapshot
} from "../simulation/core";
import {
  createLiveSimulationDefinition,
  createSeededLiveSimulationSnapshot,
  highestRetainedCoreEventStep,
  toLiveBodies
} from "../simulation/liveAdapter";
import {
  liveWorkerTransport,
  MAX_INTERACTIVE_WORKER_STEPS
} from "../simulation/workers/liveWorkerTransport";
import {
  engineFailure,
  validateNBodyInputs,
  validateNBodyResult,
  type SimulationFailure
} from "../simulation/simulationGuard";
import {
  createEditorClipboard,
  createEditorSession,
  normalizeEditorSession,
  pasteEditorClipboard,
  setEditorBodiesLocked,
  updateEditorSelection,
  type EditorGroupOperation,
  type EditorSelectionMode,
  type EditorSession
} from "../interactions/editor/editorSession";
import {
  applyAtomicEditorTransaction,
  selectBodyIdsInRectangle,
  type EditorRectangle
} from "../interactions/editor/groupTransactions";
import {
  applyAdvancedEditorOperation,
  type AdvancedEditorOperation
} from "../interactions/editor/advancedEditor";
import type { CameraFollowMode } from "../rendering/camera/cameraStory";

interface Diagnostics {
  totalKineticEnergy: number;
  totalPotentialEnergy: number;
  totalAngularMomentum: number;
}

export type InteractionTool = "select" | "create" | "velocity" | "measure" | "pan";

export interface Measurement {
  start: Vec2;
  end: Vec2;
}

interface EditSnapshot {
  bodies: Body[];
  selectedBodyId: string | null;
  editorSession: EditorSession;
}

export interface UniverseStore extends UniverseState {
  playing: boolean;
  playbackSpeed: number;
  stepCount: number;
  simulationTime: number;
  currentPresetId: keyof typeof presets;
  importedBaseline: ImportedExperiment | null;
  diagnostics: Diagnostics;
  /** Pure-core runtime state; kept separate from editable UI body state. */
  simulationSnapshot: SimulationSnapshot | null;
  /** Monotonic guard against applying a late live-worker response. */
  liveSimulationRevision: number;
  /** Bounded, deterministic events from the current run. */
  simulationEvents: readonly SimulationEvent[];
  simulationError: SimulationFailure | null;
  selectedBodyId: string | null;
  activeTool: InteractionTool;
  measurement: Measurement | null;
  editorSession: EditorSession;
  editorError: string | null;
  editPast: EditSnapshot[];
  editFuture: EditSnapshot[];
  viewport: {
    zoom: number;
    panX: number;
    panY: number;
  };
  fps: number;
  cameraFollowMode: CameraFollowMode;
  cameraFollowTargetId: string | null;
  setParams: (params: Partial<UniverseParams>) => void;
  loadPreset: (id: keyof typeof presets) => void;
  importExperimentText: (text: string) => ExperimentParseResult;
  togglePlaying: () => void;
  setPlaybackSpeed: (speed: number) => void;
  advanceSimulation: (steps?: number) => void;
  stepOnce: () => void;
  reset: () => void;
  clearSimulationError: () => void;
  setFps: (fps: number) => void;
  setSelectedBodyId: (id: string | null) => void;
  setActiveTool: (tool: InteractionTool) => void;
  setMeasurement: (measurement: Measurement | null) => void;
  setViewport: (
    viewport: Partial<{ zoom: number; panX: number; panY: number }>
  ) => void;
  setCameraFollow: (mode: CameraFollowMode, targetId?: string | null) => void;
  addBody: (position: Vec2, velocity?: Vec2) => void;
  updateBody: (id: string, patch: Partial<Omit<Body, "id">>) => void;
  applyImpulse: (id: string, impulse: Vec2) => void;
  duplicateBody: (id: string) => void;
  removeBody: (id: string) => void;
  setEditorSelection: (bodyIds: readonly string[], mode: EditorSelectionMode) => void;
  selectBodiesInRectangle: (rectangle: EditorRectangle, mode: EditorSelectionMode) => void;
  copySelectedBodies: (createdAt?: string) => void;
  pasteSelectedBodies: () => void;
  applyGroupOperation: (operation: EditorGroupOperation) => void;
  applyAdvancedGroupOperation: (operation: AdvancedEditorOperation) => void;
  deleteSelectedBodies: () => void;
  duplicateSelectedBodies: () => void;
  setSelectedBodiesLocked: (locked: boolean) => void;
  clearEditorError: () => void;
  undoEdit: () => void;
  redoEdit: () => void;
}

// Start with the documented circular two-body scene so a new visitor sees a
// stable, legible orbit before exploring more open-ended presets.
const initialPresetId: keyof typeof presets = "circular-two-body";
const initial = presets[initialPresetId];
const MAX_EDIT_HISTORY = 50;
const MAX_SIMULATION_EVENTS = 120;
let bodySequence = 0;

const emptyDiagnostics: Diagnostics = {
  totalKineticEnergy: 0,
  totalPotentialEnergy: 0,
  totalAngularMomentum: 0
};

export const useUniverseStore = create<UniverseStore>((set, get) => ({
  ...initial,
  playing: true,
  playbackSpeed: 1,
  stepCount: 0,
  simulationTime: 0,
  currentPresetId: initialPresetId,
  importedBaseline: null,
  diagnostics: emptyDiagnostics,
  simulationSnapshot: null,
  liveSimulationRevision: 0,
  simulationEvents: [],
  simulationError: null,
  selectedBodyId: null,
  activeTool: "select",
  measurement: null,
  editorSession: createEditorSession(),
  editorError: null,
  editPast: [],
  editFuture: [],
  viewport: {
    zoom: 4,
    panX: 0,
    panY: 0
  },
  fps: 0,
  cameraFollowMode: "none",
  cameraFollowTargetId: null,

  setParams: (params) => {
    liveWorkerTransport.cancel();
    set((state) => {
      const nextParams = { ...state.params, ...params };
      const simulationSnapshot = createRebasedLiveSnapshot(
        state,
        state.bodies ?? [],
        nextParams,
        state.selectedBodyId
      );
      return {
        params: nextParams,
        simulationError: null,
        // A physics-model change starts a fresh deterministic baseline at the
        // current visible time; previously recorded evidence remains intact.
        simulationSnapshot,
        ...(simulationSnapshot
          ? { diagnostics: diagnosticsFromSnapshot(simulationSnapshot) }
          : {}),
        liveSimulationRevision: state.liveSimulationRevision + 1
      };
    });
  },

  loadPreset: (id) => {
    liveWorkerTransport.cancel();
    set((state) => ({
      ...presets[id],
      playing: presets[id].simulationType === "nbody",
      stepCount: 0,
      simulationTime: 0,
      currentPresetId: id,
      importedBaseline: null,
      diagnostics: emptyDiagnostics,
      simulationSnapshot: null,
      simulationEvents: [],
      simulationError: null,
      selectedBodyId: null,
      measurement: null,
      editorSession: createEditorSession(),
      editorError: null,
      editPast: [],
      editFuture: [],
      liveSimulationRevision: state.liveSimulationRevision + 1
    }));
  },

  importExperimentText: (text) => {
    const result = parseExperimentText(text);
    if (!result.ok) return result;

    const experiment = toImportedExperiment(result.value);
    const stateExperiment = cloneImportedExperiment(experiment);
    const baseline = cloneImportedExperiment(experiment);
    const simulationSnapshot = createSeededLiveSimulationSnapshot(
      createLiveSimulationDefinition(
        stateExperiment.bodies,
        stateExperiment.params,
        "live-orbital-laboratory"
      ),
      {
        simulationTime: stateExperiment.simulationTime,
        logicalStepCount: stateExperiment.stepCount,
        selectedBodyId: null
      }
    );

    liveWorkerTransport.cancel();
    set((state) => ({
      simulationType: "nbody",
      params: stateExperiment.params,
      bodies: stateExperiment.bodies,
      qubits: undefined,
      fluidGrid: undefined,
      playing: false,
      playbackSpeed: stateExperiment.playbackSpeed,
      stepCount: stateExperiment.stepCount,
      simulationTime: stateExperiment.simulationTime,
      importedBaseline: baseline,
      diagnostics: diagnosticsFromSnapshot(simulationSnapshot),
      simulationSnapshot,
      simulationEvents: [],
      simulationError: null,
      selectedBodyId: null,
      activeTool: "select",
      measurement: null,
      editorSession: createEditorSession(),
      editorError: null,
      editPast: [],
      editFuture: [],
      viewport: stateExperiment.viewport,
      liveSimulationRevision: state.liveSimulationRevision + 1
    }));

    return result;
  },

  togglePlaying: () => {
    const current = get();
    const playing = current.simulationError ? false : !current.playing;
    if (current.playing && !playing) liveWorkerTransport.cancel();
    set((state) => ({
      playing,
      ...(state.playing && !playing
        ? { liveSimulationRevision: state.liveSimulationRevision + 1 }
        : {})
    }));
  },

  setPlaybackSpeed: (speed) =>
    set({
      playbackSpeed: Math.min(8, Math.max(0.1, speed))
    }),

  advanceSimulation: (requestedSteps = 1) => {
    const state = get();
    const steps = Math.max(0, Math.floor(requestedSteps));
    if (steps === 0 || state.simulationError) return;

    // The deterministic orbital core has a dedicated worker protocol. The
    // other historical sandbox modes intentionally retain their existing local
    // kernels because they are not represented by that protocol.
    if (state.simulationType !== "nbody") {
      set((current) => advanceSimulationSynchronously(current, steps));
      return;
    }

    const currentBodies = state.bodies ?? [];
    const inputFailure = validateNBodyInputs(currentBodies, state.params);
    if (inputFailure) {
      set((current) =>
        current.liveSimulationRevision === state.liveSimulationRevision
          ? withLiveRevision(
              failedState(
                current,
                current.bodies,
                current.qubits,
                current.fluidGrid,
                current.diagnostics,
                0,
                inputFailure
              ),
              current.liveSimulationRevision
            )
          : current
      );
      return;
    }

    const definition = createLiveSimulationDefinition(
      currentBodies,
      state.params,
      "live-orbital-laboratory"
    );
    const snapshot =
      state.simulationSnapshot ??
      createSeededLiveSimulationSnapshot(definition, {
        simulationTime: state.simulationTime,
        logicalStepCount: state.stepCount,
        selectedBodyId: state.selectedBodyId,
        minimumCoreStep: highestRetainedCoreEventStep(state.simulationEvents)
      });
    const revision = state.liveSimulationRevision;
    const dispatched = liveWorkerTransport.advance({
      revision,
      definition,
      snapshot,
      logicalSteps: steps,
      onAdvanced: (nextSnapshot, events, completedSteps, responseRevision) => {
        let nextRevision: number | null = null;
        set((current) => {
          if (
            current.liveSimulationRevision !== responseRevision ||
            current.simulationType !== "nbody"
          ) {
            return current;
          }

          // Queued Worker batches retain this callback, so validate each
          // response against the latest accepted snapshot rather than the
          // first batch's captured seed.
          const sourceSnapshot = current.simulationSnapshot ?? snapshot;
          const nextBodies = toLiveBodies(nextSnapshot.bodies, current.bodies ?? []);
          const diagnostics = diagnosticsFromSnapshot(nextSnapshot);
          const resultFailure = validateNBodyResult(nextBodies, diagnostics, current.params);
          if (resultFailure) {
            return withLiveRevision(
              failedState(
                current,
                current.bodies,
                current.qubits,
                current.fluidGrid,
                current.diagnostics,
                0,
                resultFailure
              ),
              responseRevision
            );
          }

          const continuityError = validateLiveAdvanceContinuity(
            sourceSnapshot,
            nextSnapshot,
            events,
            definition,
            completedSteps
          );
          if (continuityError) {
            return withLiveRevision(
              failedState(
                current,
                current.bodies,
                current.qubits,
                current.fluidGrid,
                current.diagnostics,
                0,
                engineFailure(continuityError)
              ),
              responseRevision
            );
          }

          nextRevision = responseRevision + 1;
          const editorSession = normalizeEditorSession(current.editorSession, nextBodies);
          return {
            bodies: nextBodies,
            diagnostics,
            simulationSnapshot: nextSnapshot,
            simulationEvents: appendSimulationEvents(current.simulationEvents, events),
            selectedBodyId: nextSnapshot.selectedBodyIds[0] ?? null,
            editorSession,
            stepCount: current.stepCount + completedSteps,
            // The accepted pure-core snapshot is authoritative for elapsed
            // time; visible logical-step counting remains intentionally local.
            simulationTime: nextSnapshot.time,
            liveSimulationRevision: nextRevision
          };
        });
        return nextRevision;
      },
      onFailure: (message, responseRevision) => {
        set((current) =>
          current.liveSimulationRevision === responseRevision
            ? withLiveRevision(
                failedState(
                  current,
                  current.bodies,
                  current.qubits,
                  current.fluidGrid,
                  current.diagnostics,
                  0,
                  engineFailure(new Error(message))
                ),
                responseRevision
              )
            : current
        );
      },
      onUnavailable: (fallbackSteps, responseRevision) => {
        set((current) =>
          current.liveSimulationRevision === responseRevision
            ? advanceSimulationSynchronously(current, fallbackSteps)
            : current
        );
      }
    });

    if (!dispatched) {
      set((current) =>
        current.liveSimulationRevision === revision
          ? advanceSimulationSynchronously(current, steps)
          : current
      );
    }
  },

  stepOnce: () => {
    if (get().simulationType === "nbody") liveWorkerTransport.cancel();
    set((state) => ({
      playing: false,
      ...(state.simulationType === "nbody"
        ? { liveSimulationRevision: state.liveSimulationRevision + 1 }
        : {})
    }));
    get().advanceSimulation(1);
  },

  reset: () => {
    liveWorkerTransport.cancel();
    set((state) => {
      if (state.importedBaseline) {
        const baseline = cloneImportedExperiment(state.importedBaseline);
        const simulationSnapshot = createSeededLiveSimulationSnapshot(
          createLiveSimulationDefinition(
            baseline.bodies,
            baseline.params,
            "live-orbital-laboratory"
          ),
          {
            simulationTime: baseline.simulationTime,
            logicalStepCount: baseline.stepCount,
            selectedBodyId: null
          }
        );
        return {
          simulationType: "nbody" as const,
          params: baseline.params,
          bodies: baseline.bodies,
          qubits: undefined,
          fluidGrid: undefined,
          playing: false,
          playbackSpeed: baseline.playbackSpeed,
          stepCount: baseline.stepCount,
          simulationTime: baseline.simulationTime,
          diagnostics: diagnosticsFromSnapshot(simulationSnapshot),
          simulationSnapshot,
          simulationEvents: [],
          simulationError: null,
          selectedBodyId: null,
          measurement: null,
          editorSession: createEditorSession(),
          editorError: null,
          editPast: [],
          editFuture: [],
          viewport: baseline.viewport,
          liveSimulationRevision: state.liveSimulationRevision + 1
        };
      }

      const resetPresetId =
        presets[state.currentPresetId].simulationType === "nbody"
          ? state.currentPresetId
          : initialPresetId;

      return {
        ...presets[resetPresetId],
        playing: false,
        stepCount: 0,
        simulationTime: 0,
        currentPresetId: resetPresetId,
        diagnostics: emptyDiagnostics,
        simulationSnapshot: null,
        simulationEvents: [],
        simulationError: null,
        selectedBodyId: null,
        measurement: null,
        editorSession: createEditorSession(),
        editorError: null,
        editPast: [],
        editFuture: [],
        liveSimulationRevision: state.liveSimulationRevision + 1
      };
    });
  },

  clearSimulationError: () => set({ simulationError: null }),

  setFps: (fps) => set({ fps }),

  setSelectedBodyId: (id) => {
    liveWorkerTransport.cancel();
    set((state) => ({
      selectedBodyId: id,
      editorSession: {
        ...normalizeEditorSession(state.editorSession, state.bodies ?? []),
        selectedBodyIds: id ? [id] : []
      },
      editorError: null,
      simulationSnapshot: state.simulationSnapshot
        ? {
            ...state.simulationSnapshot,
            selectedBodyIds: id ? [id] : []
          }
        : null,
      liveSimulationRevision: state.liveSimulationRevision + 1
    }));
  },

  setActiveTool: (tool) =>
    set({
      activeTool: tool,
      measurement: tool === "measure" ? get().measurement : null
    }),

  setMeasurement: (measurement) => set({ measurement }),

  setViewport: (viewport) =>
    set((state) => ({
      viewport: { ...state.viewport, ...viewport }
    })),

  setCameraFollow: (cameraFollowMode, cameraFollowTargetId = null) =>
    set({
      cameraFollowMode,
      cameraFollowTargetId:
        cameraFollowMode === "body" || cameraFollowMode === "comparison-target"
          ? cameraFollowTargetId
          : null
    }),

  addBody: (position, velocity = { x: 0, y: 0 }) =>
    set((state) => {
      if (
        state.simulationType !== "nbody" ||
        !state.bodies ||
        state.playing ||
        !isFiniteVec(position) ||
        !isFiniteVec(velocity)
      ) {
        return state;
      }

      const newBody: Body = {
        id: createBodyId(),
        position: { ...position },
        velocity: { ...velocity },
        mass: 1,
        radius: 5,
        color: "#ffffff"
      };

      return applyBodyEdit(state, [...state.bodies, newBody], newBody.id);
    }),

  updateBody: (id, patch) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) {
        return state;
      }

      const body = state.bodies.find((candidate) => candidate.id === id);
      if (!body) return state;

      const updated: Body = {
        ...body,
        ...patch,
        id: body.id,
        position: patch.position ? { ...patch.position } : body.position,
        velocity: patch.velocity ? { ...patch.velocity } : body.velocity
      };
      if (!isValidBody(updated)) return state;

      return applyBodyEdit(
        state,
        state.bodies.map((candidate) => (candidate.id === id ? updated : candidate)),
        id
      );
    }),

  applyImpulse: (id, impulse) =>
    set((state) => {
      if (
        state.simulationType !== "nbody" ||
        !state.bodies ||
        state.playing ||
        !isFiniteVec(impulse)
      ) {
        return state;
      }
      const body = state.bodies.find((candidate) => candidate.id === id);
      if (!body || body.fixed) return state;
      const bodies = state.bodies.map((candidate) =>
        candidate.id === id
          ? {
              ...candidate,
              velocity: {
                x: candidate.velocity.x + impulse.x / candidate.mass,
                y: candidate.velocity.y + impulse.y / candidate.mass
              }
            }
          : candidate
      );
      const edit = applyBodyEdit(state, bodies, id);
      return {
        ...edit,
        simulationEvents: appendSimulationEvents(state.simulationEvents, [
          {
            id: nextLiveCommandEventId(state.simulationEvents, "impulse"),
            type: "impulse" as const,
            simulationTime: state.simulationTime,
            involvedBodyIds: [id],
            measurements: { magnitude: Math.hypot(impulse.x, impulse.y) },
            explanation: "Instantaneous impulse applied; continuous thrust remains unchanged.",
            source: "orbital-lab.commands/1" as const
          }
        ])
      };
    }),

  duplicateBody: (id) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) {
        return state;
      }

      const body = state.bodies.find((candidate) => candidate.id === id);
      if (!body) return state;

      const duplicate: Body = {
        ...body,
        id: createBodyId(),
        position: {
          x: body.position.x + Math.max(body.radius * 2, 2),
          y: body.position.y + Math.max(body.radius * 2, 2)
        },
        velocity: { ...body.velocity }
      };

      return applyBodyEdit(state, [...state.bodies, duplicate], duplicate.id);
    }),

  removeBody: (id) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) {
        return state;
      }
      if (!state.bodies.some((body) => body.id === id)) return state;

      return applyBodyEdit(
        state,
        state.bodies.filter((body) => body.id !== id),
        state.selectedBodyId === id ? null : state.selectedBodyId
      );
    }),

  setEditorSelection: (bodyIds, mode) => {
    liveWorkerTransport.cancel();
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies) return state;
      const selectedBodyIds = updateEditorSelection(
        state.editorSession.selectedBodyIds,
        bodyIds,
        state.bodies,
        mode
      );
      return {
        editorSession: { ...state.editorSession, selectedBodyIds },
        selectedBodyId: selectedBodyIds[0] ?? null,
        simulationSnapshot: state.simulationSnapshot
          ? { ...state.simulationSnapshot, selectedBodyIds }
          : null,
        editorError: null,
        liveSimulationRevision: state.liveSimulationRevision + 1
      };
    });
  },

  selectBodiesInRectangle: (rectangle, mode) => {
    const state = get();
    if (state.simulationType !== "nbody" || !state.bodies) return;
    try {
      get().setEditorSelection(selectBodyIdsInRectangle(state.bodies, rectangle), mode);
    } catch (error) {
      set({ editorError: errorMessage(error) });
    }
  },

  copySelectedBodies: (createdAt) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies) return state;
      try {
        return {
          editorSession: {
            ...state.editorSession,
            clipboard: createEditorClipboard(
              state.bodies,
              state.editorSession.selectedBodyIds,
              createdAt
            ),
            pasteGeneration: 0
          },
          editorError: null
        };
      } catch (error) {
        return { editorError: errorMessage(error) };
      }
    }),

  pasteSelectedBodies: () =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) return state;
      try {
        const result = pasteEditorClipboard(state.bodies, state.editorSession, {
          idFactory: createPastedBodyId,
          maximumBodyCount: 5_000
        });
        return applyBodyEdit(
          state,
          result.bodies,
          result.pastedBodyIds[0] ?? null,
          result.nextSession
        );
      } catch (error) {
        return { editorError: errorMessage(error) };
      }
    }),

  applyGroupOperation: (operation) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) return state;
      try {
        const result = applyAtomicEditorTransaction(
          state.bodies,
          state.editorSession.selectedBodyIds,
          state.editorSession.lockedBodyIds,
          operation
        );
        if (result.changedBodyIds.length === 0) {
          return { editorError: "The selected bodies are locked or the operation made no change." };
        }
        return applyBodyEdit(
          state,
          result.bodies,
          state.editorSession.selectedBodyIds[0] ?? null,
          state.editorSession
        );
      } catch (error) {
        return { editorError: errorMessage(error) };
      }
    }),

  applyAdvancedGroupOperation: (operation) =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) return state;
      try {
        const locked = new Set(state.editorSession.lockedBodyIds);
        const editableIds = state.editorSession.selectedBodyIds.filter((id) => !locked.has(id));
        const result = applyAdvancedEditorOperation(
          state.bodies,
          editableIds,
          operation,
          state.params
        );
        const editorSession = normalizeEditorSession({
          ...state.editorSession,
          selectedBodyIds: result.selectedBodyIds
        }, result.bodies);
        return {
          ...applyBodyEdit(
            state,
            result.bodies,
            editorSession.selectedBodyIds[0] ?? null,
            editorSession
          ),
          editorError: result.assumption
        };
      } catch (error) {
        return { editorError: errorMessage(error) };
      }
    }),

  deleteSelectedBodies: () =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) return state;
      const selected = new Set(state.editorSession.selectedBodyIds);
      const locked = new Set(state.editorSession.lockedBodyIds);
      const deletable = new Set([...selected].filter((id) => !locked.has(id)));
      if (deletable.size === 0) {
        return { editorError: "No unlocked selected bodies can be deleted." };
      }
      const bodies = state.bodies.filter((body) => !deletable.has(body.id));
      const editorSession = normalizeEditorSession(state.editorSession, bodies);
      return applyBodyEdit(
        state,
        bodies,
        editorSession.selectedBodyIds[0] ?? null,
        editorSession
      );
    }),

  duplicateSelectedBodies: () =>
    set((state) => {
      if (state.simulationType !== "nbody" || !state.bodies || state.playing) return state;
      try {
        const clipboard = createEditorClipboard(
          state.bodies,
          state.editorSession.selectedBodyIds
        );
        const result = pasteEditorClipboard(
          state.bodies,
          { ...state.editorSession, clipboard },
          { idFactory: createPastedBodyId, maximumBodyCount: 5_000 }
        );
        return applyBodyEdit(
          state,
          result.bodies,
          result.pastedBodyIds[0] ?? null,
          result.nextSession
        );
      } catch (error) {
        return { editorError: errorMessage(error) };
      }
    }),

  setSelectedBodiesLocked: (locked) =>
    set((state) => ({
      editorSession: setEditorBodiesLocked(
        state.editorSession,
        state.editorSession.selectedBodyIds,
        locked
      ),
      editorError: null
    })),

  clearEditorError: () => set({ editorError: null }),

  undoEdit: () => {
    liveWorkerTransport.cancel();
    set((state) => {
      if (state.playing || state.editPast.length === 0 || !state.bodies) return state;

      const previous = state.editPast[state.editPast.length - 1];
      const current = snapshot(state.bodies, state.selectedBodyId, state.editorSession);
      const bodies = cloneBodies(previous.bodies);
      const editorSession = normalizeEditorSession(previous.editorSession, bodies);
      const rebasedSnapshot = createRebasedLiveSnapshot(
        state,
        bodies,
        state.params,
        previous.selectedBodyId
      );
      const simulationSnapshot = rebasedSnapshot
        ? { ...rebasedSnapshot, selectedBodyIds: editorSession.selectedBodyIds }
        : null;
      return {
        bodies,
        selectedBodyId: previous.selectedBodyId,
        editorSession,
        editorError: null,
        editPast: state.editPast.slice(0, -1),
        editFuture: [current, ...state.editFuture].slice(0, MAX_EDIT_HISTORY),
        simulationError: null,
        simulationSnapshot,
        ...(simulationSnapshot
          ? { diagnostics: diagnosticsFromSnapshot(simulationSnapshot) }
          : {}),
        liveSimulationRevision: state.liveSimulationRevision + 1
      };
    });
  },

  redoEdit: () => {
    liveWorkerTransport.cancel();
    set((state) => {
      if (state.playing || state.editFuture.length === 0 || !state.bodies) return state;

      const next = state.editFuture[0];
      const current = snapshot(state.bodies, state.selectedBodyId, state.editorSession);
      const bodies = cloneBodies(next.bodies);
      const editorSession = normalizeEditorSession(next.editorSession, bodies);
      const rebasedSnapshot = createRebasedLiveSnapshot(
        state,
        bodies,
        state.params,
        next.selectedBodyId
      );
      const simulationSnapshot = rebasedSnapshot
        ? { ...rebasedSnapshot, selectedBodyIds: editorSession.selectedBodyIds }
        : null;
      return {
        bodies,
        selectedBodyId: next.selectedBodyId,
        editorSession,
        editorError: null,
        editPast: [...state.editPast, current].slice(-MAX_EDIT_HISTORY),
        editFuture: state.editFuture.slice(1),
        simulationError: null,
        simulationSnapshot,
        ...(simulationSnapshot
          ? { diagnostics: diagnosticsFromSnapshot(simulationSnapshot) }
          : {}),
        liveSimulationRevision: state.liveSimulationRevision + 1
      };
    });
  }
}));

function failedState(
  state: UniverseStore,
  bodies: Body[] | undefined,
  qubits: UniverseStore["qubits"],
  fluidGrid: UniverseStore["fluidGrid"],
  diagnostics: Diagnostics,
  completedSteps: number,
  simulationError: SimulationFailure
): Partial<UniverseStore> {
  const completedDuration =
    completedSteps === 0 ? 0 : state.params.dt * completedSteps;

  return {
    bodies,
    qubits,
    fluidGrid,
    diagnostics,
    playing: false,
    simulationError,
    stepCount: state.stepCount + completedSteps,
    simulationTime: state.simulationTime + completedDuration
  };
}

/**
 * Preserves the legacy local stepping path for environments without Worker
 * support and for the non-orbital sandbox modes outside the core protocol.
 */
function advanceSimulationSynchronously(
  state: UniverseStore,
  requestedSteps: number
): Partial<UniverseStore> {
  const steps = Math.max(0, Math.floor(requestedSteps));
  if (steps === 0 || state.simulationError) return state;

  let diagnostics = state.diagnostics;
  let bodies = state.bodies;
  let qubits = state.qubits;
  let fluidGrid = state.fluidGrid;
  let simulationSnapshot = state.simulationSnapshot;
  let simulationEvents = state.simulationEvents;
  let selectedBodyId = state.selectedBodyId;
  let completedSteps = 0;

  for (let step = 0; step < steps;) {
    let iterationSteps = 1;
    try {
      switch (state.simulationType) {
        case "nbody": {
          iterationSteps = Math.min(
            MAX_INTERACTIVE_WORKER_STEPS,
            steps - step
          );
          const currentBodies = bodies ?? [];
          const inputFailure = validateNBodyInputs(currentBodies, state.params);
          if (inputFailure) {
            return failedSynchronousNBodyState(
              state,
              bodies,
              qubits,
              fluidGrid,
              diagnostics,
              completedSteps,
              inputFailure,
              simulationSnapshot,
              simulationEvents,
              selectedBodyId
            );
          }

          const definition = createLiveSimulationDefinition(
            currentBodies,
            state.params,
            "live-orbital-laboratory"
          );
          const currentSnapshot =
            simulationSnapshot ??
            createSeededLiveSimulationSnapshot(definition, {
              simulationTime: state.simulationTime,
              logicalStepCount: state.stepCount,
              selectedBodyId,
              minimumCoreStep: highestRetainedCoreEventStep(simulationEvents)
            });
          const result = advanceCoreSimulation(
            currentSnapshot,
            definition,
            iterationSteps
          );
          const nextBodies = toLiveBodies(result.snapshot.bodies, currentBodies);
          const nextDiagnostics = diagnosticsFromSnapshot(result.snapshot);
          const resultFailure = validateNBodyResult(nextBodies, nextDiagnostics, state.params);
          if (resultFailure) {
            return failedSynchronousNBodyState(
              state,
              bodies,
              qubits,
              fluidGrid,
              diagnostics,
              completedSteps,
              resultFailure,
              simulationSnapshot,
              simulationEvents,
              selectedBodyId
            );
          }

          const continuityError = validateLiveAdvanceContinuity(
            currentSnapshot,
            result.snapshot,
            result.events,
            definition,
            iterationSteps
          );
          if (continuityError) {
            return failedSynchronousNBodyState(
              state,
              bodies,
              qubits,
              fluidGrid,
              diagnostics,
              completedSteps,
              engineFailure(continuityError),
              simulationSnapshot,
              simulationEvents,
              selectedBodyId
            );
          }

          bodies = nextBodies;
          diagnostics = nextDiagnostics;
          simulationSnapshot = result.snapshot;
          simulationEvents = appendSimulationEvents(simulationEvents, result.events);
          selectedBodyId = result.snapshot.selectedBodyIds[0] ?? null;
          break;
        }
        case "quantum": {
          const result = stepQuantum(qubits ?? [], state.params);
          qubits = result.qubits;
          diagnostics = result.diagnostics;
          break;
        }
        case "fluid": {
          const result = stepFluid(fluidGrid ?? [], state.params);
          fluidGrid = result.fluidGrid;
          diagnostics = result.diagnostics;
          break;
        }
      }
      completedSteps += iterationSteps;
      step += iterationSteps;
    } catch (error) {
      const failed = failedState(
        state,
        bodies,
        qubits,
        fluidGrid,
        diagnostics,
        completedSteps,
        engineFailure(error)
      );
      return state.simulationType === "nbody"
        ? failedSynchronousNBodyState(
            state,
            bodies,
            qubits,
            fluidGrid,
            diagnostics,
            completedSteps,
            engineFailure(error),
            simulationSnapshot,
            simulationEvents,
            selectedBodyId
          )
        : failed;
    }
  }

  const advanced = {
    bodies,
    qubits,
    fluidGrid,
    diagnostics,
    simulationSnapshot,
    simulationEvents,
    selectedBodyId,
    editorSession: normalizeEditorSession(state.editorSession, bodies ?? []),
    stepCount: state.stepCount + completedSteps,
    simulationTime:
      state.simulationType === "nbody" && simulationSnapshot
        ? simulationSnapshot.time
        : state.simulationTime + state.params.dt * completedSteps
  };
  return state.simulationType === "nbody"
    ? withLiveRevision(advanced, state.liveSimulationRevision)
    : advanced;
}

function diagnosticsFromSnapshot(snapshot: SimulationSnapshot): Diagnostics {
  return {
    totalKineticEnergy: snapshot.metrics.conservation.kineticEnergy,
    totalPotentialEnergy: snapshot.metrics.conservation.potentialEnergy,
    totalAngularMomentum: snapshot.metrics.conservation.angularMomentum
  };
}

function validateLiveAdvanceContinuity(
  source: SimulationSnapshot,
  next: SimulationSnapshot,
  events: readonly SimulationEvent[],
  definition: ReturnType<typeof createLiveSimulationDefinition>,
  completedSteps: number
): Error | null {
  if (
    !Number.isSafeInteger(completedSteps) ||
    completedSteps < 1 ||
    completedSteps > MAX_INTERACTIVE_WORKER_STEPS
  ) {
    return new Error("Live execution returned an invalid completed logical-step count.");
  }

  const advancedMicrosteps = completedSteps * definition.runtime.substeps;
  const expectedStep = source.step + advancedMicrosteps;
  if (
    !Number.isSafeInteger(advancedMicrosteps) ||
    !Number.isSafeInteger(expectedStep) ||
    next.step !== expectedStep
  ) {
    return new Error("Live execution returned a non-monotonic or unexpected core step.");
  }

  const expectedTime = source.time + definition.runtime.timestep * completedSteps;
  const tolerance = liveTimeTolerance(
    source.time,
    expectedTime,
    next.time,
    definition.runtime.timestep
  );
  if (
    !Number.isFinite(next.time) ||
    next.time < source.time ||
    Math.abs(next.time - expectedTime) > tolerance
  ) {
    return new Error("Live execution returned a non-monotonic or unexpected simulation time.");
  }

  let previousEventTime = source.time;
  const eventIds = new Set<string>();
  for (const event of events) {
    if (
      !Number.isFinite(event.simulationTime) ||
      event.simulationTime < source.time ||
      event.simulationTime > next.time ||
      event.simulationTime < previousEventTime ||
      eventIds.has(event.id)
    ) {
      return new Error("Live execution returned invalid or non-monotonic event evidence.");
    }
    eventIds.add(event.id);
    previousEventTime = event.simulationTime;
  }

  const nextBodyIds = new Set(next.bodies.map((body) => body.id));
  for (const bodyId of nextBodyIds) {
    const trail = next.trails[bodyId];
    if (
      !trail ||
      !Number.isSafeInteger(trail.capacity) ||
      trail.capacity < 1 ||
      !Number.isSafeInteger(trail.size) ||
      trail.size < 0 ||
      trail.size > trail.capacity ||
      !Number.isSafeInteger(trail.head) ||
      trail.head < 0 ||
      trail.head >= trail.capacity ||
      trail.points.length !== trail.capacity
    ) {
      return new Error("Live execution returned an invalid trail buffer.");
    }

    const points = readTrailChronologically(trail);
    if (points.length !== trail.size) {
      return new Error("Live execution returned an incomplete trail buffer.");
    }
    let previousTrailTime = Number.NEGATIVE_INFINITY;
    for (const point of points) {
      if (
        !Number.isFinite(point.time) ||
        !Number.isFinite(point.position.x) ||
        !Number.isFinite(point.position.y) ||
        point.time < previousTrailTime ||
        point.time > next.time
      ) {
        return new Error("Live execution returned invalid or non-monotonic trail evidence.");
      }
      previousTrailTime = point.time;
    }

    const previousPoints = source.trails[bodyId]
      ? readTrailChronologically(source.trails[bodyId])
      : [];
    const previousLatest = previousPoints.at(-1)?.time;
    const nextLatest = points.at(-1)?.time;
    if (
      previousLatest !== undefined &&
      (nextLatest === undefined || nextLatest < previousLatest)
    ) {
      return new Error("Live execution rolled a retained trail backward.");
    }
  }

  return null;
}

function liveTimeTolerance(...values: readonly number[]): number {
  const scale = Math.max(1, ...values.filter(Number.isFinite).map(Math.abs));
  return Math.max(1e-12, scale * Number.EPSILON * 16);
}

function createRebasedLiveSnapshot(
  state: Pick<
    UniverseStore,
    | "simulationType"
    | "simulationTime"
    | "stepCount"
    | "simulationSnapshot"
    | "simulationEvents"
  >,
  bodies: readonly Body[],
  params: UniverseParams,
  selectedBodyId: string | null
): SimulationSnapshot | null {
  if (state.simulationType !== "nbody") return null;
  const definition = createLiveSimulationDefinition(
    bodies,
    params,
    "live-orbital-laboratory"
  );
  return createSeededLiveSimulationSnapshot(definition, {
    simulationTime: state.simulationTime,
    logicalStepCount: state.stepCount,
    selectedBodyId,
    ...(state.simulationSnapshot ? { coreStep: state.simulationSnapshot.step } : {}),
    minimumCoreStep: highestRetainedCoreEventStep(state.simulationEvents)
  });
}

function appendSimulationEvents(
  current: readonly SimulationEvent[],
  incoming: readonly SimulationEvent[]
): readonly SimulationEvent[] {
  const eventIds = new Set(current.map((event) => event.id));
  const appended = [...current];
  for (const event of incoming) {
    if (eventIds.has(event.id)) continue;
    eventIds.add(event.id);
    appended.push(event);
  }
  return appended
    // Modern JavaScript sorting is stable, so equal-time command events retain
    // their actual application order instead of being lexically reordered.
    .sort((left, right) => left.simulationTime - right.simulationTime)
    .slice(-MAX_SIMULATION_EVENTS);
}

function nextLiveCommandEventId(
  current: readonly SimulationEvent[],
  type: SimulationEvent["type"]
): string {
  let greatestSequence = 0n;
  for (const event of current) {
    const match = /^live-command-(\d+)-/.exec(event.id);
    if (!match) continue;
    const sequence = BigInt(match[1]);
    if (sequence > greatestSequence) greatestSequence = sequence;
  }
  return `live-command-${greatestSequence + 1n}-${type}`;
}

function withLiveRevision<T extends Partial<UniverseStore>>(
  state: T,
  revision: number
): T & Pick<UniverseStore, "liveSimulationRevision"> {
  return { ...state, liveSimulationRevision: revision + 1 };
}

function applyBodyEdit(
  state: UniverseStore,
  bodies: Body[],
  selectedBodyId: string | null,
  requestedEditorSession?: EditorSession
): Partial<UniverseStore> {
  liveWorkerTransport.cancel();
  const previous = snapshot(state.bodies ?? [], state.selectedBodyId, state.editorSession);
  let editorSession = normalizeEditorSession(
    requestedEditorSession ?? state.editorSession,
    bodies
  );
  if (!requestedEditorSession && selectedBodyId !== state.selectedBodyId) {
    editorSession = { ...editorSession, selectedBodyIds: selectedBodyId ? [selectedBodyId] : [] };
  }
  const rebasedSnapshot = createRebasedLiveSnapshot(
    state,
    bodies,
    state.params,
    selectedBodyId
  );
  const simulationSnapshot = rebasedSnapshot
    ? { ...rebasedSnapshot, selectedBodyIds: editorSession.selectedBodyIds }
    : null;
  return {
    bodies,
    selectedBodyId,
    editorSession,
    editorError: null,
    editPast: [...state.editPast, previous].slice(-MAX_EDIT_HISTORY),
    editFuture: [],
    simulationError: null,
    simulationSnapshot,
    ...(simulationSnapshot
      ? { diagnostics: diagnosticsFromSnapshot(simulationSnapshot) }
      : {}),
    liveSimulationRevision: state.liveSimulationRevision + 1
  };
}

function failedSynchronousNBodyState(
  state: UniverseStore,
  bodies: Body[] | undefined,
  qubits: UniverseStore["qubits"],
  fluidGrid: UniverseStore["fluidGrid"],
  diagnostics: Diagnostics,
  completedSteps: number,
  simulationError: SimulationFailure,
  simulationSnapshot: SimulationSnapshot | null,
  simulationEvents: readonly SimulationEvent[],
  selectedBodyId: string | null
): Partial<UniverseStore> {
  return withLiveRevision({
    ...failedState(
      state,
      bodies,
      qubits,
      fluidGrid,
      diagnostics,
      completedSteps,
      simulationError
    ),
    simulationSnapshot,
    simulationEvents,
    selectedBodyId,
    simulationTime: simulationSnapshot?.time ?? state.simulationTime
  }, state.liveSimulationRevision);
}

function snapshot(
  bodies: Body[],
  selectedBodyId: string | null,
  editorSession: EditorSession
): EditSnapshot {
  return {
    bodies: cloneBodies(bodies),
    selectedBodyId,
    editorSession: normalizeEditorSession(editorSession, bodies)
  };
}

function cloneBodies(bodies: Body[]): Body[] {
  return bodies.map((body) => ({
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  }));
}

function isFiniteVec(value: Vec2): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}

function isValidBody(body: Body): boolean {
  return (
    isFiniteVec(body.position) &&
    isFiniteVec(body.velocity) &&
    Number.isFinite(body.mass) &&
    body.mass > 0 &&
    Number.isFinite(body.radius) &&
    body.radius > 0 &&
    typeof body.color === "string" &&
    body.color.trim().length > 0 &&
    (body.fixed === undefined || typeof body.fixed === "boolean") &&
    (body.absorber === undefined || typeof body.absorber === "boolean") &&
    (body.density === undefined ||
      (Number.isFinite(body.density) && body.density > 0)) &&
    (body.restitution === undefined ||
      (Number.isFinite(body.restitution) &&
        body.restitution >= 0 &&
        body.restitution <= 1)) &&
    (body.thrust === undefined || isFiniteVec(body.thrust)) &&
    (body.dragCoefficient === undefined ||
      (Number.isFinite(body.dragCoefficient) && body.dragCoefficient >= 0))
  );
}

function createBodyId(): string {
  bodySequence += 1;
  return `body-user-${Date.now()}-${bodySequence}`;
}

function createPastedBodyId(
  sourceId: string,
  generation: number,
  index: number
): string {
  return `body-copy:${sourceId}:${generation}:${index}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toImportedExperiment(value: ImportedExperiment): ImportedExperiment {
  return {
    ...(value.unitContext ? { unitContext: structuredClone(value.unitContext) } : {}),
    params: value.params,
    bodies: value.bodies,
    viewport: value.viewport,
    stepCount: value.stepCount,
    simulationTime: value.simulationTime,
    playbackSpeed: value.playbackSpeed
  };
}

function cloneImportedExperiment(experiment: ImportedExperiment): ImportedExperiment {
  return {
    ...(experiment.unitContext ? { unitContext: structuredClone(experiment.unitContext) } : {}),
    params: { ...experiment.params },
    bodies: cloneBodies(experiment.bodies),
    viewport: { ...experiment.viewport },
    stepCount: experiment.stepCount,
    simulationTime: experiment.simulationTime,
    playbackSpeed: experiment.playbackSpeed
  };
}
