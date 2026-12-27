import { create } from "zustand";
import type { ExperimentDocument } from "../experiments/model/experimentDocument";
import {
  createUniverseStudioDocument,
  retainComparisonAnalysesWithinStudioBudget,
  validateUniverseStudioDocument,
  universeStudioRepository,
  type StudioStorageEstimate,
  type UniverseStudioDocument,
  type UniverseStudioRepository
} from "../experiments/studio";
import type { NamedSelectionSet } from "../interactions/editor/advancedEditor";
import type { CameraBookmark, StoryDocument } from "../rendering/camera/cameraStory";
import type { StudyDefinition } from "../comparisons/sweeps/model/studyDefinition";
import type { StudyExecutionResult } from "../comparisons/sweeps/model/studyResult";
import type { MissionDocument } from "../challenges/model/missionDocument";
import {
  MAX_COMPARISON_ANALYSIS_DOCUMENTS,
  useComparisonAnalysisStore,
  validateComparisonAnalysisDocument,
  type ComparisonAnalysisDocument
} from "../comparisons/analysis/comparisonAnalysisStore";
import { resourceDiagnostics } from "../diagnostics/resourceDiagnostics";
import {
  addTimelineCheckpoint,
  appendTimelineEntries,
  createTimelineDocument,
  deleteTimelineCheckpoint,
  renameTimelineCheckpoint,
  type TimelineCategory,
  type TimelineDocument,
  type TimelineEntry
} from "../experiments/timeline/timelineDocument";
import {
  createTimelineCheckpoint,
  replayTimeline,
  targetForTimelineEntry,
  verifyTimelineCheckpoint,
  type TimelineReplayResult,
  type TimelineReplayVerification
} from "../experiments/timeline/timelineReplay";
import {
  createExperimentLineage,
  type ExperimentLineage
} from "../experiments/lineage";
import type {
  SimulationCommand,
  SimulationDefinition,
  SimulationEvent,
  SimulationSnapshot
} from "../simulation/core";

export interface TimelinePreview {
  entryId: string | null;
  checkpointId: string | null;
  replay: TimelineReplayResult;
  verification: TimelineReplayVerification | null;
}

export type StudioPersistenceStatus = "idle" | "loading" | "pending" | "saving" | "saved" | "error";

interface UniverseStudioState {
  document: TimelineDocument | null;
  sourceDocument: ExperimentDocument | null;
  lineage: ExperimentLineage | null;
  baselineDefinition: SimulationDefinition | null;
  baselineSnapshot: SimulationSnapshot | null;
  latestDefinition: SimulationDefinition | null;
  latestSnapshot: SimulationSnapshot | null;
  latestLogicalStep: number;
  preview: TimelinePreview | null;
  namedSelections: NamedSelectionSet[];
  cameraBookmarks: CameraBookmark[];
  stories: StoryDocument[];
  studyDefinitions: StudyDefinition[];
  studyExecutions: StudyExecutionResult[];
  comparisonAnalyses: ComparisonAnalysisDocument[];
  missions: MissionDocument[];
  recoveryCandidate: UniverseStudioDocument | null;
  sessionGeneration: number;
  mutationRevision: number;
  savedRevision: number | null;
  storedSessions: UniverseStudioDocument[];
  storageKind: UniverseStudioRepository["storageKind"];
  durable: boolean;
  persistenceStatus: StudioPersistenceStatus;
  storageEstimate: StudioStorageEstimate;
  lastSaveDurationMs: number | null;
  studioCreatedAt: string | null;
  lastError: string | null;
  beginSession: (input: StudioSessionInput, lineage?: ExperimentLineage) => void;
  recordCommands: (input: StudioCommandBatch) => void;
  recordEvents: (input: StudioEventBatch) => void;
  updateLatest: (
    definition: SimulationDefinition,
    snapshot: SimulationSnapshot,
    logicalStep: number
  ) => void;
  createCheckpoint: (name: string, options?: { id?: string; createdAt?: string }) => void;
  renameCheckpoint: (checkpointId: string, name: string) => void;
  deleteCheckpoint: (checkpointId: string) => void;
  previewEntry: (entryId: string) => void;
  previewCheckpoint: (checkpointId: string) => void;
  returnToLatest: () => void;
  registerLineage: (lineage: ExperimentLineage) => void;
  saveSession: () => Promise<boolean>;
  discoverRecovery: (sourceExperimentId?: string) => Promise<boolean>;
  recoverSession: (sourceExperimentId?: string) => Promise<boolean>;
  dismissRecovery: () => void;
  listStoredSessions: () => Promise<void>;
  archiveCurrentSession: (archived: boolean) => Promise<boolean>;
  deleteCurrentSession: () => Promise<boolean>;
  saveNamedSelection: (selection: NamedSelectionSet) => void;
  deleteNamedSelection: (selectionId: string) => void;
  upsertCameraBookmark: (bookmark: CameraBookmark) => void;
  deleteCameraBookmark: (bookmarkId: string) => void;
  upsertStory: (story: StoryDocument) => void;
  deleteStory: (storyId: string) => void;
  upsertStudyDefinition: (definition: StudyDefinition) => void;
  upsertStudyExecution: (execution: StudyExecutionResult) => void;
  deleteStudyExecution: (executionId: string) => void;
  upsertComparisonAnalysis: (analysis: ComparisonAnalysisDocument) => void;
  upsertMission: (mission: MissionDocument) => void;
  deleteMission: (missionId: string) => void;
  clearError: () => void;
}

export interface StudioSessionInput {
  timelineId: string;
  sourceDocument: ExperimentDocument;
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
  logicalStep: number;
  createdAt?: string;
}

export interface StudioCommandBatch {
  commands: readonly SimulationCommand[];
  simulationTime: number;
  coreStep: number;
  logicalStep: number;
  category?: Exclude<TimelineCategory, "physics-event" | "challenge">;
  summary?: string;
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
}

export interface StudioEventBatch {
  events: readonly SimulationEvent[];
  acceptedCoreStep: number;
  logicalStep: number;
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
}

let checkpointSequence = 0;
let recoverySequence = 0;
let autosaveTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
let activeStudioRepository: UniverseStudioRepository = universeStudioRepository;
let saveQueue: Promise<void> = Promise.resolve();

export function setUniverseStudioRepository(repository: UniverseStudioRepository): void {
  cancelStudioAutosaveTimer();
  recoverySequence += 1;
  activeStudioRepository = repository;
  if (typeof useUniverseStudioStore !== "undefined") {
    useUniverseStudioStore.setState((state) => ({
      sessionGeneration: state.sessionGeneration + 1,
      recoveryCandidate: null,
      storageKind: repository.storageKind,
      durable: repository.durable,
      persistenceStatus: "idle"
    }));
  }
}

export const useUniverseStudioStore = create<UniverseStudioState>((set, get) => ({
  document: null,
  sourceDocument: null,
  lineage: null,
  baselineDefinition: null,
  baselineSnapshot: null,
  latestDefinition: null,
  latestSnapshot: null,
  latestLogicalStep: 0,
  preview: null,
  namedSelections: [],
  cameraBookmarks: [],
  stories: [],
  studyDefinitions: [],
  studyExecutions: [],
  comparisonAnalyses: [],
  missions: [],
  recoveryCandidate: null,
  sessionGeneration: 0,
  mutationRevision: 0,
  savedRevision: null,
  storedSessions: [],
  storageKind: activeStudioRepository.storageKind,
  durable: activeStudioRepository.durable,
  persistenceStatus: "idle",
  storageEstimate: { usage: null, quota: null },
  lastSaveDurationMs: null,
  studioCreatedAt: null,
  lastError: null,

  beginSession: (input, lineage) => {
    cancelStudioAutosaveTimer();
    recoverySequence += 1;
    useComparisonAnalysisStore.getState().clear();
    const sessionGeneration = get().sessionGeneration + 1;
    const document = createTimelineDocument({
      id: input.timelineId,
      sourceExperimentId: input.sourceDocument.id,
      createdAt: input.createdAt ?? input.sourceDocument.createdAt
    });
    set({
      document,
      sourceDocument: cloneExperiment(input.sourceDocument),
      lineage: lineage ?? createExperimentLineage(input.sourceDocument),
      baselineDefinition: clonePlain(input.definition),
      baselineSnapshot: clonePlain(input.snapshot),
      latestDefinition: clonePlain(input.definition),
      latestSnapshot: clonePlain(input.snapshot),
      latestLogicalStep: input.logicalStep,
      preview: null,
      namedSelections: [],
      cameraBookmarks: [],
      stories: [],
      studyDefinitions: [],
      studyExecutions: [],
      comparisonAnalyses: [],
      missions: [],
      recoveryCandidate: null,
      sessionGeneration,
      mutationRevision: 0,
      savedRevision: null,
      storageKind: activeStudioRepository.storageKind,
      durable: activeStudioRepository.durable,
      persistenceStatus: "idle",
      studioCreatedAt: input.createdAt ?? input.sourceDocument.createdAt,
      lastError: null
    });
    if (activeStudioRepository.durable) {
      void get().discoverRecovery(input.sourceDocument.id);
    }
  },

  recordCommands: (input) => {
    try {
      const state = get();
      if (!state.document) throw new Error("Timeline session is not initialized.");
      const firstSequence = nextTimelineSequence(state.document);
      const entries: TimelineEntry[] = input.commands.map((command, index) => ({
        id: `timeline:${firstSequence + index}:${command.id}`,
        kind: "command",
        category: input.category ?? categoryForCommand(command),
        sequence: firstSequence + index,
        simulationTime: input.simulationTime,
        coreStep: input.coreStep,
        logicalStep: input.logicalStep,
        bodyIds: commandBodyIds(command),
        summary: input.summary ?? summaryForCommand(command),
        sourceVersion: "orbital-lab.commands/1",
        command: clonePlain(command)
      }));
      set({
        document: appendTimelineEntries(state.document, entries),
        latestDefinition: clonePlain(input.definition),
        latestSnapshot: clonePlain(input.snapshot),
        latestLogicalStep: input.logicalStep,
        preview: null,
        mutationRevision: state.mutationRevision + 1,
        persistenceStatus: "pending",
        lastError: null
      });
      scheduleStudioAutosave(get);
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  recordEvents: (input) => {
    try {
      const state = get();
      if (!state.document) throw new Error("Timeline session is not initialized.");
      const firstSequence = nextTimelineSequence(state.document);
      const ordered = [...input.events].sort((left, right) =>
        left.simulationTime - right.simulationTime ||
        eventCoreStep(left, input.acceptedCoreStep) - eventCoreStep(right, input.acceptedCoreStep) ||
        left.id.localeCompare(right.id)
      );
      const entries: TimelineEntry[] = ordered.map((event, index) => ({
        id: `timeline:${firstSequence + index}:${event.id}`,
        kind: "event",
        category: event.type.startsWith("challenge-") ? "challenge" : "physics-event",
        sequence: firstSequence + index,
        simulationTime: event.simulationTime,
        coreStep: eventCoreStep(event, input.acceptedCoreStep),
        logicalStep: input.logicalStep,
        bodyIds: [...event.involvedBodyIds].sort(),
        summary: event.explanation,
        sourceVersion: event.source,
        event: clonePlain(event)
      }));
      set({
        document: appendTimelineEntries(state.document, entries),
        latestDefinition: clonePlain(input.definition),
        latestSnapshot: clonePlain(input.snapshot),
        latestLogicalStep: input.logicalStep,
        mutationRevision: state.mutationRevision + 1,
        persistenceStatus: "pending",
        lastError: null
      });
      scheduleStudioAutosave(get);
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  updateLatest: (definition, snapshot, logicalStep) => {
    set((state) => ({
      latestDefinition: clonePlain(definition),
      latestSnapshot: clonePlain(snapshot),
      latestLogicalStep: logicalStep,
      mutationRevision: state.mutationRevision + 1,
      persistenceStatus: "pending"
    }));
    scheduleStudioAutosave(get);
  },

  createCheckpoint: (name, options) => {
    try {
      const state = get();
      if (!state.document || !state.latestDefinition || !state.latestSnapshot) {
        throw new Error("Timeline has no latest state to checkpoint.");
      }
      checkpointSequence += 1;
      const checkpoint = createTimelineCheckpoint({
        id: options?.id ?? `timeline-checkpoint:${checkpointSequence}`,
        name,
        entryId: state.document.entries.at(-1)?.id ?? null,
        logicalStep: state.latestLogicalStep,
        definition: state.latestDefinition,
        snapshot: state.latestSnapshot,
        createdAt: options?.createdAt
      });
      set({
        document: addTimelineCheckpoint(state.document, checkpoint),
        mutationRevision: state.mutationRevision + 1,
        persistenceStatus: "pending",
        lastError: null
      });
      scheduleStudioAutosave(get);
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  renameCheckpoint: (checkpointId, name) => {
    try {
      const document = get().document;
      if (!document) throw new Error("Timeline session is not initialized.");
      set((state) => ({ document: renameTimelineCheckpoint(document, checkpointId, name), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending", lastError: null }));
      scheduleStudioAutosave(get);
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  deleteCheckpoint: (checkpointId) => {
    try {
      const document = get().document;
      if (!document) throw new Error("Timeline session is not initialized.");
      set((state) => ({ document: deleteTimelineCheckpoint(document, checkpointId), preview: null, mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending", lastError: null }));
      scheduleStudioAutosave(get);
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  previewEntry: (entryId) => {
    try {
      const state = get();
      const required = replayInputs(state);
      const entry = required.document.entries.find((candidate) => candidate.id === entryId);
      if (!entry) throw new Error(`Unknown timeline entry '${entryId}'.`);
      const replay = replayTimeline(
        required.definition,
        required.snapshot,
        required.document,
        targetForTimelineEntry(entry)
      );
      set({
        preview: { entryId, checkpointId: null, replay, verification: null },
        lastError: null
      });
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  previewCheckpoint: (checkpointId) => {
    try {
      const state = get();
      const required = replayInputs(state);
      const checkpoint = required.document.checkpoints.find(
        (candidate) => candidate.id === checkpointId
      );
      if (!checkpoint) throw new Error(`Unknown timeline checkpoint '${checkpointId}'.`);
      const verification = verifyTimelineCheckpoint(
        required.definition,
        required.snapshot,
        required.document,
        checkpoint
      );
      set({
        preview: {
          entryId: checkpoint.entryId,
          checkpointId,
          replay: verification.replay,
          verification
        },
        lastError: null
      });
    } catch (error) {
      set({ lastError: errorMessage(error) });
    }
  },

  returnToLatest: () => set({ preview: null, lastError: null }),
  registerLineage: (lineage) => {
    set((state) => ({ lineage: clonePlain(lineage), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending", lastError: null }));
    scheduleStudioAutosave(get);
  },

  saveSession: async () => {
    const state = get();
    try {
      const persisted = studioDocumentFromState(state);
      const repository = activeStudioRepository;
      const generation = state.sessionGeneration;
      const revision = state.mutationRevision;
      const sourceId = state.sourceDocument?.id;
      const started = performanceNow();
      set({ persistenceStatus: "saving", lastError: null });
      let result = false;
      const operation = saveQueue.then(async () => {
        const before = get();
        if (activeStudioRepository !== repository || before.sessionGeneration !== generation || before.sourceDocument?.id !== sourceId) return;
        try {
          const saved = await repository.save(persisted);
          const storageEstimate = await repository.estimateStorage();
          const current = get();
          if (activeStudioRepository !== repository || current.sessionGeneration !== generation || current.sourceDocument?.id !== sourceId) return;
          const newestSavedRevision = Math.max(current.savedRevision ?? -1, revision);
          set({
            persistenceStatus: current.mutationRevision === newestSavedRevision ? "saved" : "pending",
            storageKind: repository.storageKind,
            durable: repository.durable,
            storageEstimate,
            lastSaveDurationMs: performanceNow() - started,
            studioCreatedAt: saved.createdAt,
            savedRevision: newestSavedRevision,
            lastError: null
          });
          resourceDiagnostics.recordDuration("autosave", performanceNow() - started);
          result = true;
        } catch (error) {
          const current = get();
          if (activeStudioRepository === repository && current.sessionGeneration === generation && current.sourceDocument?.id === sourceId) {
            set({ persistenceStatus: "error", storageKind: repository.storageKind, durable: repository.durable, lastError: errorMessage(error) });
          }
        }
      });
      saveQueue = operation.catch(() => undefined);
      await operation;
      return result;
    } catch (error) {
      set({
        persistenceStatus: "error",
        storageKind: activeStudioRepository.storageKind,
        durable: activeStudioRepository.durable,
        lastError: errorMessage(error)
      });
      return false;
    }
  },

  discoverRecovery: async (sourceExperimentId) => {
    const sourceId = sourceExperimentId ?? get().sourceDocument?.id;
    if (!sourceId) return false;
    const requestSequence = ++recoverySequence;
    const generation = get().sessionGeneration;
    const repository = activeStudioRepository;
    set({ persistenceStatus: "loading", lastError: null });
    try {
      const recovered = await repository.get(studioId(sourceId));
      if (requestSequence !== recoverySequence || activeStudioRepository !== repository || get().sessionGeneration !== generation || get().sourceDocument?.id !== sourceId) return false;
      if (!recovered) {
        set({ persistenceStatus: get().mutationRevision === 0 ? "idle" : "pending", recoveryCandidate: null });
        return false;
      }
      set({ recoveryCandidate: recovered, persistenceStatus: get().mutationRevision === 0 ? "idle" : "pending", lastError: null });
      return true;
    } catch (error) {
      if (requestSequence === recoverySequence) {
        set({ persistenceStatus: "error", lastError: errorMessage(error) });
      }
      return false;
    }
  },

  recoverSession: async (sourceExperimentId) => {
    const sourceId = sourceExperimentId ?? get().sourceDocument?.id;
    if (!sourceId) return false;
    const candidate = get().recoveryCandidate;
    if (!candidate || candidate.sourceExperimentId !== sourceId || get().sourceDocument?.id !== sourceId) return false;
    const validation = validateUniverseStudioDocument(candidate);
    if (!validation.ok) {
      set({ persistenceStatus: "error", lastError: `Recovered Studio data was rejected atomically: ${validation.error}` });
      return false;
    }
    cancelStudioAutosaveTimer();
    recoverySequence += 1;
    const generation = get().sessionGeneration + 1;
    set({
      ...stateFromStudioDocument(validation.value),
      recoveryCandidate: null,
      sessionGeneration: generation,
      mutationRevision: 0,
      savedRevision: 0
    });
    useComparisonAnalysisStore.getState().restore(validation.value.comparisonAnalyses.at(-1) ?? null);
    return true;
  },

  dismissRecovery: () => {
    recoverySequence += 1;
    set((state) => ({
      recoveryCandidate: null,
      persistenceStatus: state.mutationRevision === (state.savedRevision ?? -1) ? "saved" : state.mutationRevision === 0 ? "idle" : "pending",
      lastError: null
    }));
  },

  listStoredSessions: async () => {
    try {
      const storedSessions = await activeStudioRepository.list({ includeArchived: true });
      set({
        storedSessions,
        storageKind: activeStudioRepository.storageKind,
        durable: activeStudioRepository.durable,
        lastError: null
      });
    } catch (error) {
      set({ persistenceStatus: "error", lastError: errorMessage(error) });
    }
  },

  archiveCurrentSession: async (archived) => {
    const sourceId = get().sourceDocument?.id;
    if (!sourceId) return false;
    try {
      const updated = await activeStudioRepository.setArchived(studioId(sourceId), archived);
      await get().listStoredSessions();
      return updated !== null;
    } catch (error) {
      set({ persistenceStatus: "error", lastError: errorMessage(error) });
      return false;
    }
  },

  deleteCurrentSession: async () => {
    const sourceId = get().sourceDocument?.id;
    if (!sourceId) return false;
    try {
      cancelStudioAutosaveTimer();
      recoverySequence += 1;
      set((state) => ({ sessionGeneration: state.sessionGeneration + 1, recoveryCandidate: null }));
      const deleted = await activeStudioRepository.delete(studioId(sourceId));
      await get().listStoredSessions();
      return deleted;
    } catch (error) {
      set({ persistenceStatus: "error", lastError: errorMessage(error) });
      return false;
    }
  },

  saveNamedSelection: (selection) => {
    set((state) => ({ namedSelections: upsertById(state.namedSelections, selection), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  deleteNamedSelection: (selectionId) => {
    set((state) => ({ namedSelections: state.namedSelections.filter((selection) => selection.id !== selectionId), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  upsertCameraBookmark: (bookmark) => {
    set((state) => ({ cameraBookmarks: upsertById(state.cameraBookmarks, bookmark), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  deleteCameraBookmark: (bookmarkId) => {
    set((state) => ({ cameraBookmarks: state.cameraBookmarks.filter((bookmark) => bookmark.id !== bookmarkId), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  upsertStory: (story) => {
    set((state) => ({ stories: upsertById(state.stories, story), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  deleteStory: (storyId) => {
    set((state) => ({ stories: state.stories.filter((story) => story.id !== storyId), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  upsertStudyDefinition: (definition) => {
    set((state) => ({ studyDefinitions: upsertById(state.studyDefinitions, definition), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  upsertStudyExecution: (execution) => {
    set((state) => ({ studyExecutions: upsertById(state.studyExecutions, execution), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  deleteStudyExecution: (executionId) => {
    set((state) => ({ studyExecutions: state.studyExecutions.filter((execution) => execution.id !== executionId), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  upsertComparisonAnalysis: (analysis) => {
    const active = get();
    if (!active.document || !active.sourceDocument) return;
    const validation = validateComparisonAnalysisDocument(analysis);
    if (!validation.ok) {
      set({ lastError: validation.error });
      return;
    }
    set((state) => ({
      comparisonAnalyses: [
        ...state.comparisonAnalyses.filter((candidate) => candidate.comparisonId !== validation.value.comparisonId),
        clonePlain(validation.value)
      ].slice(-MAX_COMPARISON_ANALYSIS_DOCUMENTS),
      mutationRevision: state.mutationRevision + 1,
      persistenceStatus: "pending",
      lastError: null
    }));
    scheduleStudioAutosave(get);
  },
  upsertMission: (mission) => {
    set((state) => ({ missions: upsertById(state.missions, mission), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  deleteMission: (missionId) => {
    set((state) => ({ missions: state.missions.filter((mission) => mission.id !== missionId), mutationRevision: state.mutationRevision + 1, persistenceStatus: "pending" }));
    scheduleStudioAutosave(get);
  },
  clearError: () => set({ lastError: null })
}));

function replayInputs(state: UniverseStudioState): {
  document: TimelineDocument;
  definition: SimulationDefinition;
  snapshot: SimulationSnapshot;
} {
  if (!state.document || !state.baselineDefinition || !state.baselineSnapshot) {
    throw new Error("Timeline replay baseline is unavailable.");
  }
  return {
    document: state.document,
    definition: state.baselineDefinition,
    snapshot: state.baselineSnapshot
  };
}

function nextTimelineSequence(document: TimelineDocument): number {
  return (document.entries.at(-1)?.sequence ?? -1) + 1;
}

function eventCoreStep(event: SimulationEvent, fallback: number): number {
  const match = /^event:v2:(\d+):/.exec(event.id);
  const parsed = match ? Number(match[1]) : fallback;
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : fallback;
}

function categoryForCommand(
  command: SimulationCommand
): Exclude<TimelineCategory, "physics-event" | "challenge"> {
  switch (command.type) {
    case "set-selection":
      return "selection";
    case "set-collision-policy":
    case "set-force-model":
    case "set-integrator":
    case "set-timestep":
      return "model";
    case "start-finite-burn":
    case "stop-finite-burn":
    case "apply-propulsive-impulse":
      return "maneuver";
    default:
      return "body";
  }
}

function summaryForCommand(command: SimulationCommand): string {
  switch (command.type) {
    case "create-body": return `Created body ${command.body.id}`;
    case "delete-body": return `Deleted body ${command.bodyId}`;
    case "replace-body": return `Edited body ${command.body.id}`;
    case "set-body-fixed": return `${command.fixed ? "Fixed" : "Released"} body ${command.bodyId}`;
    case "set-body-thrust": return `${command.thrust ? "Set" : "Cleared"} thrust on ${command.bodyId}`;
    case "apply-impulse": return `Applied impulse to ${command.bodyId}`;
    case "apply-propulsive-impulse": return `Applied propulsive impulse to ${command.bodyId}`;
    case "start-finite-burn": return `Started finite burn ${command.burn.id} on ${command.burn.bodyId}`;
    case "stop-finite-burn": return `Stopped finite burn ${command.burnId} on ${command.bodyId}`;
    case "set-selection": return `Selected ${command.bodyIds.length} bodies`;
    case "set-collision-policy": return `Changed collision policy to ${command.policy.type}`;
    case "set-force-model": return "Changed force model";
    case "set-integrator": return `Changed integrator to ${command.integrator.label}`;
    case "set-timestep": return `Changed timestep to ${command.timestep}`;
  }
}

function commandBodyIds(command: SimulationCommand): string[] {
  switch (command.type) {
    case "create-body":
    case "replace-body":
      return [command.body.id];
    case "delete-body":
    case "set-body-fixed":
    case "set-body-thrust":
    case "apply-impulse":
    case "apply-propulsive-impulse":
    case "stop-finite-burn":
      return [command.bodyId];
    case "start-finite-burn":
      return [command.burn.bodyId];
    case "set-selection":
      return [...command.bodyIds].sort();
    default:
      return [];
  }
}

function cloneExperiment(document: ExperimentDocument): ExperimentDocument {
  return clonePlain(document);
}

function studioDocumentFromState(state: UniverseStudioState): UniverseStudioDocument {
  if (!state.document || !state.sourceDocument || !state.lineage ||
    !state.baselineDefinition || !state.baselineSnapshot ||
    !state.latestDefinition || !state.latestSnapshot) {
    throw new Error("Universe Studio session is incomplete and cannot be persisted.");
  }
  const now = new Date().toISOString();
  const input = {
    id: studioId(state.sourceDocument.id),
    sourceExperimentId: state.sourceDocument.id,
    title: state.sourceDocument.title,
    sourceDocument: state.sourceDocument,
    timeline: state.document,
    lineage: state.lineage,
    baselineDefinition: state.baselineDefinition,
    baselineSnapshot: state.baselineSnapshot,
    latestDefinition: state.latestDefinition,
    latestSnapshot: state.latestSnapshot,
    latestLogicalStep: state.latestLogicalStep,
    namedSelections: state.namedSelections,
    cameraBookmarks: state.cameraBookmarks,
    stories: state.stories,
    studyDefinitions: state.studyDefinitions,
    studyExecutions: state.studyExecutions,
    missions: state.missions,
    createdAt: state.studioCreatedAt ?? state.document.createdAt,
    updatedAt: now
  };
  const base = createUniverseStudioDocument({ ...input, comparisonAnalyses: [] });
  return createUniverseStudioDocument({
    ...input,
    comparisonAnalyses: retainComparisonAnalysesWithinStudioBudget(base, state.comparisonAnalyses)
  });
}

function stateFromStudioDocument(
  document: UniverseStudioDocument
): Partial<UniverseStudioState> {
  return {
    document: clonePlain(document.timeline),
    sourceDocument: clonePlain(document.sourceDocument),
    lineage: clonePlain(document.lineage),
    baselineDefinition: clonePlain(document.baselineDefinition),
    baselineSnapshot: clonePlain(document.baselineSnapshot),
    latestDefinition: clonePlain(document.latestDefinition),
    latestSnapshot: clonePlain(document.latestSnapshot),
    latestLogicalStep: document.latestLogicalStep,
    preview: null,
    namedSelections: clonePlain(document.namedSelections),
    cameraBookmarks: clonePlain(document.cameraBookmarks),
    stories: clonePlain(document.stories),
    studyDefinitions: clonePlain(document.studyDefinitions),
    studyExecutions: clonePlain(document.studyExecutions),
    comparisonAnalyses: clonePlain(document.comparisonAnalyses),
    missions: clonePlain(document.missions),
    storageKind: activeStudioRepository.storageKind,
    durable: activeStudioRepository.durable,
    persistenceStatus: "saved",
    studioCreatedAt: document.createdAt,
    lastError: null
  };
}

function scheduleStudioAutosave(get: () => UniverseStudioState): void {
  cancelStudioAutosaveTimer();
  const state = get();
  const generation = state.sessionGeneration;
  const revision = state.mutationRevision;
  const sourceId = state.sourceDocument?.id;
  autosaveTimer = globalThis.setTimeout(() => {
    autosaveTimer = null;
    const current = get();
    if (current.sessionGeneration !== generation || current.mutationRevision !== revision || current.sourceDocument?.id !== sourceId) return;
    void get().saveSession();
  }, 500);
}

function cancelStudioAutosaveTimer(): void {
  if (autosaveTimer !== null) globalThis.clearTimeout(autosaveTimer);
  autosaveTimer = null;
}

function studioId(sourceExperimentId: string): string {
  return `studio:${sourceExperimentId}`;
}

function upsertById<T extends { id: string }>(values: readonly T[], next: T): T[] {
  return [
    ...values.filter((value) => value.id !== next.id).map(clonePlain),
    clonePlain(next)
  ].sort((left, right) => left.id.localeCompare(right.id));
}

function performanceNow(): number {
  return typeof performance === "undefined" ? Date.now() : performance.now();
}

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
