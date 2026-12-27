import type { ExperimentCameraState } from "../../experiments/model/experimentDocument";
import type { ComparisonSynchronizationSettings } from "../model/comparisonDocument";

export interface ComparisonRuntimeState {
  playing: boolean;
  playbackSpeed: number;
  simulationTime: number;
  stepCount: number;
  camera: ExperimentCameraState | null;
}

export type ComparisonSyncCommand =
  | { type: "play" }
  | { type: "pause" }
  | { type: "step"; count?: number }
  | { type: "reset" }
  | { type: "set-playback-speed"; playbackSpeed: number }
  | { type: "set-camera"; camera: ExperimentCameraState | null };

export interface ComparisonSynchronizationResult {
  control: ComparisonRuntimeState;
  variant: ComparisonRuntimeState;
  ignored: boolean;
}

export function synchronizeComparisonCommand(
  control: ComparisonRuntimeState,
  variant: ComparisonRuntimeState,
  settings: ComparisonSynchronizationSettings,
  command: ComparisonSyncCommand
): ComparisonSynchronizationResult {
  const nextControl = cloneRuntimeState(control);
  const nextVariant = cloneRuntimeState(variant);
  const synchronizesPlayback = settings.synchronizedPlayback;

  switch (command.type) {
    case "play":
      nextControl.playing = true;
      if (synchronizesPlayback) nextVariant.playing = true;
      break;
    case "pause":
      nextControl.playing = false;
      if (synchronizesPlayback) nextVariant.playing = false;
      break;
    case "step": {
      const count = command.count ?? 1;
      if (!Number.isSafeInteger(count) || count < 1) {
        return { control: nextControl, variant: nextVariant, ignored: true };
      }
      nextControl.playing = false;
      nextControl.stepCount += count;
      if (synchronizesPlayback) {
        nextVariant.playing = false;
        nextVariant.stepCount += count;
      }
      break;
    }
    case "reset":
      resetRuntime(nextControl);
      if (synchronizesPlayback) resetRuntime(nextVariant);
      break;
    case "set-playback-speed":
      if (!Number.isFinite(command.playbackSpeed) || command.playbackSpeed <= 0) {
        return { control: nextControl, variant: nextVariant, ignored: true };
      }
      nextControl.playbackSpeed = command.playbackSpeed;
      if (synchronizesPlayback) nextVariant.playbackSpeed = command.playbackSpeed;
      break;
    case "set-camera":
      nextControl.camera = cloneCamera(command.camera);
      if (settings.synchronizedCamera) nextVariant.camera = cloneCamera(command.camera);
      break;
  }
  return { control: nextControl, variant: nextVariant, ignored: false };
}

export function synchronizeRuntimeState(
  control: ComparisonRuntimeState,
  variant: ComparisonRuntimeState,
  settings: ComparisonSynchronizationSettings
): ComparisonSynchronizationResult {
  const nextControl = cloneRuntimeState(control);
  const nextVariant = cloneRuntimeState(variant);
  if (settings.synchronizedPlayback) {
    nextVariant.playing = nextControl.playing;
    nextVariant.playbackSpeed = nextControl.playbackSpeed;
  }
  if (settings.synchronizedCamera) nextVariant.camera = cloneCamera(nextControl.camera);
  return { control: nextControl, variant: nextVariant, ignored: false };
}

function resetRuntime(state: ComparisonRuntimeState): void {
  state.playing = false;
  state.simulationTime = 0;
  state.stepCount = 0;
}

function cloneRuntimeState(state: ComparisonRuntimeState): ComparisonRuntimeState {
  return { ...state, camera: cloneCamera(state.camera) };
}

function cloneCamera(camera: ExperimentCameraState | null): ExperimentCameraState | null {
  return camera ? { ...camera } : null;
}
