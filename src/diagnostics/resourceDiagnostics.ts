export type DiagnosticWorkerKind = "replay" | "study";

export interface ResourceDiagnosticsSnapshot {
  liveWorkers: number;
  replayWorkers: number;
  studyWorkers: number;
  activeReplayRequests: number;
  activeStudyTasks: number;
  queuedStudyTasks: number;
  activeObjectUrls: number;
  activeExportBuffers: number;
  lastReplayDurationMs: number | null;
  lastStudyDurationMs: number | null;
  lastAutosaveDurationMs: number | null;
}

class ResourceDiagnostics {
  private state: ResourceDiagnosticsSnapshot = {
    liveWorkers: 0,
    replayWorkers: 0,
    studyWorkers: 0,
    activeReplayRequests: 0,
    activeStudyTasks: 0,
    queuedStudyTasks: 0,
    activeObjectUrls: 0,
    activeExportBuffers: 0,
    lastReplayDurationMs: null,
    lastStudyDurationMs: null,
    lastAutosaveDurationMs: null
  };

  public workerStarted(kind: DiagnosticWorkerKind): void {
    this.state.liveWorkers += 1;
    if (kind === "replay") this.state.replayWorkers += 1;
    else this.state.studyWorkers += 1;
  }

  public workerStopped(kind: DiagnosticWorkerKind): void {
    this.state.liveWorkers = Math.max(0, this.state.liveWorkers - 1);
    if (kind === "replay") this.state.replayWorkers = Math.max(0, this.state.replayWorkers - 1);
    else this.state.studyWorkers = Math.max(0, this.state.studyWorkers - 1);
  }

  public replayRequestDelta(delta: 1 | -1): void {
    this.state.activeReplayRequests = Math.max(0, this.state.activeReplayRequests + delta);
  }

  public studyTaskDelta(delta: 1 | -1): void {
    this.state.activeStudyTasks = Math.max(0, this.state.activeStudyTasks + delta);
  }

  public queuedStudyDelta(delta: number): void {
    this.state.queuedStudyTasks = Math.max(0, this.state.queuedStudyTasks + delta);
  }

  public portableExportAllocated(): void {
    this.state.activeObjectUrls += 1;
    this.state.activeExportBuffers += 1;
  }

  public portableExportReleased(): void {
    this.state.activeObjectUrls = Math.max(0, this.state.activeObjectUrls - 1);
    this.state.activeExportBuffers = Math.max(0, this.state.activeExportBuffers - 1);
  }

  public recordDuration(kind: "replay" | "study" | "autosave", durationMs: number): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    if (kind === "replay") this.state.lastReplayDurationMs = durationMs;
    else if (kind === "study") this.state.lastStudyDurationMs = durationMs;
    else this.state.lastAutosaveDurationMs = durationMs;
  }

  public snapshot(): ResourceDiagnosticsSnapshot {
    return { ...this.state };
  }

  public reset(): void {
    this.state = {
      liveWorkers: 0,
      replayWorkers: 0,
      studyWorkers: 0,
      activeReplayRequests: 0,
      activeStudyTasks: 0,
      queuedStudyTasks: 0,
      activeObjectUrls: 0,
      activeExportBuffers: 0,
      lastReplayDurationMs: null,
      lastStudyDurationMs: null,
      lastAutosaveDurationMs: null
    };
  }
}

export const resourceDiagnostics = new ResourceDiagnostics();
