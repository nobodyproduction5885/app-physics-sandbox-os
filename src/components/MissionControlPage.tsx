import React, { useEffect, useMemo, useRef, useState } from "react";
import { BUILT_IN_REFERENCE_CATALOG, findReferenceBody } from "../reference";
import {
  BrowserMissionWorkerPool,
  executeMission,
  validateMissionExecutionResult,
  type MissionExecutionCheckpoint,
  type MissionTaskRunner,
  type MissionWorkerPoolSnapshot
} from "../missions/execution";
import {
  createMissionArtifactDocument,
  type MissionArtifactKind,
  type MissionArtifactPayload,
  type MissionArtifactDocument,
} from "../missions/persistence";
import { useMissionControlOsStore } from "../state/missionControlOsStore";
import type { MissionUncertaintyResult } from "../missions/uncertainty";
import type {
  MissionOptimizationDefinition,
  MissionOptimizationResult,
} from "../missions/optimization";
import {
  hashMissionDefinition,
  validateMissionPlanDocument,
  type MissionPlanDocument,
} from "../missions/model";
import {
  commitEarthManeuverTimeline,
  branchEarthTransferMissionFromExecution,
  createEarthManeuverPreviewVectorGeometry,
  createEarthManeuverTimeline,
  createEarthManeuverTimelineHistory,
  createEarthTransferMissionPlanDocument,
  createEarthTransferPreviewGeometry,
  createEarthTransferOptimizationDefinition,
  executeEarthFiniteBurnMission,
  executeEarthTransferMission,
  earthManeuverTangentialDeltaVFromPreviewPointer,
  planEarthFiniteBurnMission,
  planEarthTransferMission,
  promoteEarthTransferOptimizationCandidate,
  qualifyEarthManeuverTimeline,
  redoEarthManeuverTimeline,
  runEarthTransferOptimization,
  runEarthTransferUncertainty,
  totalEarthTimelineDeltaV,
  undoEarthManeuverTimeline,
  type EarthManeuverRole,
  type EarthManeuverTimelineCommand,
  type EarthManeuverTimelineHistory,
  type EarthManeuverTimelineNode,
  type EarthFiniteBurnInput,
  type EarthFiniteBurnMissionEvidence,
  type EarthTransferMissionBranch,
  type EarthTransferMissionEvidence,
  type EarthTransferMissionInput,
  type PlannedEarthTransferMission
} from "../missions/ui";
import { downloadPortableText } from "./experimentBridge";

type DisplayMode = "si" | "astronomical";

interface ManeuverEditDraft {
  readonly nodeId: string;
  readonly label: string;
  readonly simulationTimeSeconds: string;
  readonly tangentialDeltaVKilometresPerSecond: string;
}

interface DirectManeuverEditDraft {
  readonly nodeId: string;
  readonly pointerId: number | null;
  readonly pointerStartClientY: number | null;
  readonly pointerMoved: boolean;
  readonly tangentialDeltaVKilometresPerSecond: number;
}

const DEFAULT_INPUT: EarthTransferMissionInput = {
  initialRadiusKilometres: 7_000,
  targetRadiusKilometres: 42_164,
  wetMassKilograms: 10_000,
  dryAndPayloadMassKilograms: 3_000,
  specificImpulseSeconds: 450
};

const DEFAULT_FINITE_BURN_INPUT: EarthFiniteBurnInput = {
  maximumThrustNewtons: 500_000,
  throttle: 0.5,
  durationSeconds: 40,
};

export const MissionControlPage: React.FC = () => {
  const [input, setInput] = useState(DEFAULT_INPUT);
  const [displayMode, setDisplayMode] = useState<DisplayMode>("si");
  const [execution, setExecution] = useState<EarthTransferMissionEvidence | null>(null);
  const [branchExecution, setBranchExecution] = useState<EarthTransferMissionEvidence | null>(null);
  const [comparisonSource, setComparisonSource] = useState<{
    readonly plan: PlannedEarthTransferMission;
    readonly evidence: EarthTransferMissionEvidence | null;
  } | null>(null);
  const [replayEvidence, setReplayEvidence] = useState<{
    readonly originalReplayHash: string;
    readonly replayHash: string;
    readonly verified: boolean;
  } | null>(null);
  const [finiteBurnInput, setFiniteBurnInput] = useState(DEFAULT_FINITE_BURN_INPUT);
  const [finiteBurnExecution, setFiniteBurnExecution] = useState<EarthFiniteBurnMissionEvidence | null>(null);
  const [finiteBurnBusy, setFiniteBurnBusy] = useState(false);
  const [branchSaving, setBranchSaving] = useState(false);
  const [missionBranch, setMissionBranch] = useState<EarthTransferMissionBranch | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState("");
  const [resumeCheckpoint, setResumeCheckpoint] = useState<MissionExecutionCheckpoint | null>(null);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [studyBusy, setStudyBusy] = useState(false);
  const [workerCount, setWorkerCount] = useState(4);
  const [uncertaintySampleCount, setUncertaintySampleCount] = useState(8);
  const [uncertainty, setUncertainty] = useState<MissionUncertaintyResult | null>(null);
  const [optimization, setOptimization] = useState<MissionOptimizationResult | null>(null);
  const [poolEvidence, setPoolEvidence] = useState<{ peak: number; final: MissionWorkerPoolSnapshot; executor: "dedicated-worker" | "synchronous-fallback" } | null>(null);
  const [artifacts, setArtifacts] = useState<readonly MissionArtifactDocument[]>([]);
  const [selectedMissionArtifactId, setSelectedMissionArtifactId] = useState("");
  const [restoredMissionPlan, setRestoredMissionPlan] = useState<MissionPlanDocument | null>(null);
  const [artifactStatus, setArtifactStatus] = useState("Loading retained mission evidence…");
  const [status, setStatus] = useState("Configure the qualified Earth transfer, then execute its deterministic two-impulse schedule.");
  const [timelineHistory, setTimelineHistory] = useState<EarthManeuverTimelineHistory>(() => {
    const source = planEarthTransferMission(DEFAULT_INPUT);
    return createEarthManeuverTimelineHistory(createEarthManeuverTimeline(source));
  });
  const [maneuverDraft, setManeuverDraft] = useState<ManeuverEditDraft | null>(null);
  const [directManeuverDraft, setDirectManeuverDraft] = useState<DirectManeuverEditDraft | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const finiteBurnControllerRef = useRef<AbortController | null>(null);
  const studyControllerRef = useRef<AbortController | null>(null);
  const poolRef = useRef<BrowserMissionWorkerPool | null>(null);
  const runSequenceRef = useRef(0);
  const maneuverSequenceRef = useRef(0);
  const directManeuverDraftRef = useRef<DirectManeuverEditDraft | null>(null);
  const scientificInputGenerationRef = useRef(0);
  const finiteBurnInputGenerationRef = useRef(0);
  const resumePlanRef = useRef<PlannedEarthTransferMission | null>(null);
  const resumeTargetRef = useRef<"source" | "branch">("source");
  const uncertaintyPlanRef = useRef<PlannedEarthTransferMission | null>(null);
  const optimizationPlanRef = useRef<PlannedEarthTransferMission | null>(null);
  const optimizationDefinitionRef = useRef<MissionOptimizationDefinition | null>(null);
  const executedPlanRef = useRef<PlannedEarthTransferMission | null>(null);
  const lastRunRef = useRef<{
    readonly plan: PlannedEarthTransferMission;
    readonly evidence: EarthTransferMissionEvidence;
  } | null>(null);
  const artifactRepository = useMissionControlOsStore((state) => state.guidedEvidenceRepository);
  const planResolution = useMemo(() => resolvePlan(input), [input]);
  const finiteBurnResolution = useMemo(
    () => resolveFiniteBurnPlan(input, finiteBurnInput),
    [finiteBurnInput, input],
  );
  const timelineResolution = useMemo(
    () => planResolution.plan
      ? qualifyEarthManeuverTimeline(planResolution.plan, timelineHistory.present)
      : { ok: false as const, error: planResolution.error ?? "The source mission is unavailable." },
    [planResolution.error, planResolution.plan, timelineHistory.present],
  );
  const previewGeometry = useMemo(
    () => timelineResolution.ok ? createEarthTransferPreviewGeometry(timelineResolution.value) : null,
    [timelineResolution],
  );
  const directPreviewTimeline = useMemo(() => directManeuverDraft
    ? {
        ...timelineHistory.present,
        nodes: timelineHistory.present.nodes.map((node) => node.id === directManeuverDraft.nodeId
          ? {
              ...node,
              tangentialDeltaVKilometresPerSecond: directManeuverDraft.tangentialDeltaVKilometresPerSecond,
            }
          : node),
      }
    : timelineHistory.present,
  [directManeuverDraft, timelineHistory.present]);
  const directPreviewResolution = useMemo(() => directManeuverDraft && planResolution.plan
    ? qualifyEarthManeuverTimeline(planResolution.plan, directPreviewTimeline)
    : null,
  [directManeuverDraft, directPreviewTimeline, planResolution.plan]);
  const earth = findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth");

  useEffect(() => () => {
    controllerRef.current?.abort();
    finiteBurnControllerRef.current?.abort();
    studyControllerRef.current?.abort();
    poolRef.current?.dispose();
  }, []);

  useEffect(() => {
    let active = true;
    void artifactRepository.list().then((documents) => {
      if (!active) return;
      setArtifacts(documents);
      setArtifactStatus(`${documents.length} retained artifact(s) · ${artifactRepository.durable ? "durable IndexedDB" : "volatile memory"}.`);
    }).catch((error) => {
      if (active) setArtifactStatus(error instanceof Error ? error.message : "Retained mission evidence could not be read.");
    });
    return () => { active = false; };
  }, [artifactRepository]);

  useEffect(() => {
    if (!planResolution.plan) return;
    setTimelineHistory(createEarthManeuverTimelineHistory(createEarthManeuverTimeline(planResolution.plan)));
    setManeuverDraft(null);
    directManeuverDraftRef.current = null;
    setDirectManeuverDraft(null);
    setTimelineError(null);
  }, [planResolution.plan]);

  const nextRunId = (kind: string): string => {
    runSequenceRef.current += 1;
    const token = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${runSequenceRef.current}`;
    return `mission-${kind}:${token}`;
  };

  const retainArtifact = async (kind: MissionArtifactKind, payload: MissionArtifactPayload): Promise<void> => {
    const missionPlanId = "missionPlanId" in payload ? payload.missionPlanId : payload.id;
    const payloadIdentity = "id" in payload
      ? payload.id
      : `checkpoint:${payload.missionPlanId}:${payload.hash}`;
    const timestamp = "startedAt" in payload && typeof payload.startedAt === "string"
      ? payload.startedAt
      : new Date().toISOString();
    const artifactId = `artifact:${kind}:${payloadIdentity}`;
    const existing = await artifactRepository.get(artifactId);
    const document = createMissionArtifactDocument({
      id: artifactId,
      kind,
      missionPlanId,
      revision: existing ? existing.revision + 1 : 0,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: new Date().toISOString(),
      payload,
    });
    try {
      await artifactRepository.save(document, existing?.revision ?? null);
      const documents = await artifactRepository.list();
      setArtifacts(documents);
      setArtifactStatus(`${documents.length} retained artifact(s) · ${artifactRepository.durable ? "durable IndexedDB" : "volatile memory"}.`);
    } catch (error) {
      setArtifactStatus(`${error instanceof Error ? error.message : "Mission artifact save failed."} The current result remains visible but is not claimed durable.`);
    }
  };

  const run = async (
    checkpoint?: MissionExecutionCheckpoint,
    requestedPlan?: PlannedEarthTransferMission,
  ) => {
    if (!planResolution.plan || busy) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    let missionPlan: PlannedEarthTransferMission;
    if (requestedPlan) {
      missionPlan = requestedPlan;
    } else if (checkpoint && resumePlanRef.current) {
      missionPlan = resumePlanRef.current;
    } else {
      const missionPlanId = nextRunId("plan");
      const qualification = qualifyEarthManeuverTimeline(
        planResolution.plan,
        timelineHistory.present,
        `${missionPlanId}:execution`,
        missionPlanId,
      );
      if (!qualification.ok) {
        setStatus(qualification.error);
        return;
      }
      missionPlan = qualification.value;
    }
    const target = checkpoint ? resumeTargetRef.current : requestedPlan ? "branch" : "source";
    resumePlanRef.current = missionPlan;
    resumeTargetRef.current = target;
    if (target === "source") executedPlanRef.current = missionPlan;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setReplayEvidence(null);
    if (target === "source") setExecution(null);
    else setBranchExecution(null);
    setStatus(checkpoint ? "Resuming the compatible deterministic checkpoint…" : "Executing the deterministic maneuver schedule…");
    try {
      const persistedTimeline = createEarthManeuverTimeline(missionPlan);
      const missionDocument = createEarthTransferMissionPlanDocument(
        missionPlan,
        persistedTimeline,
        new Date().toISOString(),
        target === "branch" ? "Independent Earth transfer branch" : "Qualified Earth transfer source mission",
      );
      await retainArtifact("mission-plan", missionDocument);
      if (scientificInputGeneration !== scientificInputGenerationRef.current) return;
      const result = await executeEarthTransferMission(missionPlan, {
        signal: controller.signal,
        resume: checkpoint,
        onProgress: (next) => setProgress(next.targetCoreStep === 0 ? 1 : next.coreStep / next.targetCoreStep)
      });
      await retainArtifact("execution-result", result.execution);
      if (scientificInputGeneration !== scientificInputGenerationRef.current) return;
      if (target === "source") setExecution(result);
      else setBranchExecution(result);
      lastRunRef.current = { plan: missionPlan, evidence: result };
      setResumeCheckpoint(result.execution.checkpoint);
      setStatus(result.execution.status === "completed"
        ? "Mission execution completed with hash-verifiable replay evidence."
        : "Mission execution was cancelled; its exact compatible checkpoint remains available.");
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Mission execution failed.");
      }
    } finally {
      controllerRef.current = null;
      setBusy(false);
    }
  };

  const replayLastRun = async () => {
    const retained = lastRunRef.current;
    if (!retained || busy) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setStatus("Replaying the exact retained schedule through the deterministic core…");
    try {
      const replayed = await executeEarthTransferMission(retained.plan, { signal: controller.signal });
      const verified = replayed.execution.replayHash === retained.evidence.execution.replayHash &&
        validateMissionExecutionResult(replayed.execution, retained.plan.executionInput).ok;
      if (scientificInputGeneration !== scientificInputGenerationRef.current) return;
      setReplayEvidence({
        originalReplayHash: retained.evidence.execution.replayHash,
        replayHash: replayed.execution.replayHash,
        verified,
      });
      setStatus(verified
        ? "Exact mission replay reproduced the retained scientific-state hash."
        : "Mission replay did not reproduce the retained scientific-state hash.");
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Mission replay failed.");
      }
    } finally {
      controllerRef.current = null;
      setBusy(false);
    }
  };

  const invalidateMissionScientificEvidence = (message: string) => {
    scientificInputGenerationRef.current += 1;
    controllerRef.current?.abort();
    finiteBurnControllerRef.current?.abort();
    studyControllerRef.current?.abort();
    poolRef.current?.cancelAll();
    setExecution(null);
    setBranchExecution(null);
    setComparisonSource(null);
    setReplayEvidence(null);
    setFiniteBurnExecution(null);
    setMissionBranch(null);
    setRestoredMissionPlan(null);
    setResumeCheckpoint(null);
    setProgress(0);
    setUncertainty(null);
    setOptimization(null);
    setSelectedCandidateId("");
    setPoolEvidence(null);
    resumePlanRef.current = null;
    resumeTargetRef.current = "source";
    uncertaintyPlanRef.current = null;
    optimizationPlanRef.current = null;
    optimizationDefinitionRef.current = null;
    executedPlanRef.current = null;
    lastRunRef.current = null;
    setStatus(message);
  };

  const commitTimelineCommand = (command: EarthManeuverTimelineCommand): boolean => {
    try {
      setTimelineHistory(commitEarthManeuverTimeline(timelineHistory, command));
      setTimelineError(null);
      invalidateMissionScientificEvidence("The maneuver schedule changed; prior execution and study evidence remains historical only.");
      return true;
    } catch (error) {
      setTimelineError(error instanceof Error ? error.message : "Maneuver timeline edit failed.");
      return false;
    }
  };

  const addManeuverNode = (role: EarthManeuverRole) => {
    const source = planResolution.plan;
    if (!source) return;
    maneuverSequenceRef.current += 1;
    const template = role === "departure" ? source.executionInput.commands[0] : source.executionInput.commands[1];
    if (!template || template.command.type !== "apply-propulsive-impulse") return;
    commitTimelineCommand({
      type: "add",
      node: {
        id: `maneuver:editor-${role}-${maneuverSequenceRef.current}`,
        role,
        label: role === "departure" ? "Added departure impulse" : "Added arrival impulse",
        simulationTimeSeconds: template.simulationTime,
        tangentialDeltaVKilometresPerSecond: template.command.deltaVelocity.y,
      },
      ...(role === "departure" ? { index: 0 } : {}),
    });
  };

  const beginManeuverEdit = (node: EarthManeuverTimelineNode) => {
    setManeuverDraft({
      nodeId: node.id,
      label: node.label,
      simulationTimeSeconds: String(node.simulationTimeSeconds),
      tangentialDeltaVKilometresPerSecond: String(node.tangentialDeltaVKilometresPerSecond),
    });
    setTimelineError(null);
  };

  const saveManeuverEdit = () => {
    if (!maneuverDraft) return;
    const saved = commitTimelineCommand({
      type: "update",
      nodeId: maneuverDraft.nodeId,
      label: maneuverDraft.label,
      simulationTimeSeconds: Number(maneuverDraft.simulationTimeSeconds),
      tangentialDeltaVKilometresPerSecond: Number(maneuverDraft.tangentialDeltaVKilometresPerSecond),
    });
    if (saved) setManeuverDraft(null);
  };

  const replaceDirectManeuverDraft = (next: DirectManeuverEditDraft | null) => {
    directManeuverDraftRef.current = next;
    setDirectManeuverDraft(next);
  };

  const directManeuverNode = (nodeId: string): EarthManeuverTimelineNode | null =>
    timelineHistory.present.nodes.find((node) => node.id === nodeId) ?? null;

  const previewPointForManeuver = (node: EarthManeuverTimelineNode) => {
    if (!previewGeometry) return null;
    return node.role === "departure" ? previewGeometry.departure : previewGeometry.arrival;
  };

  const beginDirectManeuverEdit = (
    node: EarthManeuverTimelineNode,
    pointerId: number | null = null,
    pointerStartClientY: number | null = null,
  ) => {
    replaceDirectManeuverDraft({
      nodeId: node.id,
      pointerId,
      pointerStartClientY,
      pointerMoved: false,
      tangentialDeltaVKilometresPerSecond: node.tangentialDeltaVKilometresPerSecond,
    });
    setTimelineError(null);
  };

  const commitDirectManeuverEdit = (
    node: EarthManeuverTimelineNode,
    tangentialDeltaVKilometresPerSecond: number,
  ): boolean => {
    const command: EarthManeuverTimelineCommand = {
      type: "update",
      nodeId: node.id,
      label: node.label,
      simulationTimeSeconds: node.simulationTimeSeconds,
      tangentialDeltaVKilometresPerSecond,
    };
    try {
      const candidate = commitEarthManeuverTimeline(timelineHistory, command);
      const qualification = planResolution.plan
        ? qualifyEarthManeuverTimeline(planResolution.plan, candidate.present)
        : { ok: false as const, error: planResolution.error ?? "The source mission is unavailable." };
      if (!qualification.ok) {
        setTimelineError(`Direct maneuver edit unavailable: ${qualification.error}`);
        return false;
      }
      return commitTimelineCommand(command);
    } catch (error) {
      setTimelineError(error instanceof Error ? error.message : "Direct maneuver edit failed.");
      return false;
    }
  };

  const previewPointerY = (event: React.PointerEvent<SVGSVGElement>): number | null => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!Number.isFinite(bounds.height) || bounds.height <= 0) return null;
    return (event.clientY - bounds.top) * 180 / bounds.height;
  };

  const previewDirectManeuverPointer = (event: React.PointerEvent<SVGSVGElement>) => {
    const draft = directManeuverDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    if (
      !draft.pointerMoved
      && draft.pointerStartClientY !== null
      && Math.abs(event.clientY - draft.pointerStartClientY) < 2
    ) return;
    const node = directManeuverNode(draft.nodeId);
    const point = node ? previewPointForManeuver(node) : null;
    const pointerY = previewPointerY(event);
    if (!node || !point || pointerY === null) return;
    replaceDirectManeuverDraft({
      ...draft,
      pointerMoved: true,
      tangentialDeltaVKilometresPerSecond: earthManeuverTangentialDeltaVFromPreviewPointer(
        point.y,
        pointerY,
        node.tangentialDeltaVKilometresPerSecond,
      ),
    });
  };

  const finishDirectManeuverPointer = (event: React.PointerEvent<SVGSVGElement>) => {
    previewDirectManeuverPointer(event);
    const draft = directManeuverDraftRef.current;
    if (!draft || draft.pointerId !== event.pointerId) return;
    if (!draft.pointerMoved) {
      replaceDirectManeuverDraft({
        ...draft,
        pointerId: null,
        pointerStartClientY: null,
      });
      return;
    }
    const node = directManeuverNode(draft.nodeId);
    if (node && commitDirectManeuverEdit(node, draft.tangentialDeltaVKilometresPerSecond)) {
      replaceDirectManeuverDraft(null);
    }
  };

  const cancelDirectManeuverEdit = () => {
    replaceDirectManeuverDraft(null);
    setTimelineError(null);
  };

  const nudgeDirectManeuver = (direction: "increase" | "decrease") => {
    const draft = directManeuverDraftRef.current;
    const node = draft ? directManeuverNode(draft.nodeId) : null;
    if (!node) return;
    const current = draft?.tangentialDeltaVKilometresPerSecond ?? node.tangentialDeltaVKilometresPerSecond;
    const magnitude = Math.max(0.001, Math.abs(current) + (direction === "increase" ? 0.01 : -0.01));
    const next = Math.sign(current) * Math.round(magnitude * 1_000_000) / 1_000_000;
    if (commitDirectManeuverEdit(node, next)) {
      beginDirectManeuverEdit({ ...node, tangentialDeltaVKilometresPerSecond: next });
    }
  };

  const undoTimeline = () => {
    if (timelineHistory.past.length === 0) return;
    setTimelineHistory(undoEarthManeuverTimeline(timelineHistory));
    setManeuverDraft(null);
    replaceDirectManeuverDraft(null);
    setTimelineError(null);
    invalidateMissionScientificEvidence("The maneuver schedule changed; prior execution and study evidence remains historical only.");
  };

  const redoTimeline = () => {
    if (timelineHistory.future.length === 0) return;
    setTimelineHistory(redoEarthManeuverTimeline(timelineHistory));
    setManeuverDraft(null);
    replaceDirectManeuverDraft(null);
    setTimelineError(null);
    invalidateMissionScientificEvidence("The maneuver schedule changed; prior execution and study evidence remains historical only.");
  };

  const restoreMissionArtifact = async () => {
    if (!selectedMissionArtifactId) return;
    try {
      const artifact = await artifactRepository.get(selectedMissionArtifactId);
      if (!artifact || artifact.kind !== "mission-plan") throw new Error("Selected retained artifact is not a mission plan.");
      const parsed = validateMissionPlanDocument(artifact.payload);
      if (!parsed.ok) throw new Error(parsed.error);
      setRestoredMissionPlan(parsed.value);
      setStatus("Restored a strictly validated mission-plan artifact for source inspection; the active source remains unchanged.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Retained mission plan could not be restored.");
    }
  };

  const runFiniteBurn = async () => {
    if (!finiteBurnResolution.plan || finiteBurnBusy) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    const finiteBurnInputGeneration = finiteBurnInputGenerationRef.current;
    const missionPlanId = nextRunId("finite-plan");
    const burnPlan = planEarthFiniteBurnMission(
      input,
      finiteBurnInput,
      `${missionPlanId}:execution`,
      missionPlanId,
    );
    const controller = new AbortController();
    finiteBurnControllerRef.current = controller;
    setFiniteBurnBusy(true);
    setFiniteBurnExecution(null);
    setStatus("Executing the compiler-qualified finite burn through the deterministic core…");
    try {
      const result = await executeEarthFiniteBurnMission(burnPlan, { signal: controller.signal });
      await retainArtifact("execution-result", result.execution);
      if (scientificInputGeneration !== scientificInputGenerationRef.current ||
        finiteBurnInputGeneration !== finiteBurnInputGenerationRef.current) return;
      setFiniteBurnExecution(result);
      setStatus(result.replayVerified
        ? "Finite burn completed with verified checkpoint and replay evidence."
        : "Finite burn completed, but retained replay verification failed.");
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current &&
        finiteBurnInputGeneration === finiteBurnInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Finite-burn execution failed.");
      }
    } finally {
      finiteBurnControllerRef.current = null;
      setFiniteBurnBusy(false);
    }
  };

  const createExecutionBranch = async () => {
    if (!execution || !executedPlanRef.current) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    setBranchSaving(true);
    try {
      const branch = branchEarthTransferMissionFromExecution(
        executedPlanRef.current,
        execution,
        nextRunId("branch"),
      );
      setMissionBranch(branch);
      setBranchExecution(null);
      setComparisonSource({ plan: executedPlanRef.current, evidence: execution });
      const branchDocument = createEarthTransferMissionPlanDocument(
        branch.plan,
        createEarthManeuverTimeline(branch.plan),
        new Date().toISOString(),
        "Independent Earth transfer branch",
      );
      await retainArtifact("mission-plan", branchDocument);
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus("Created a deep-independent branch from validated retained execution evidence; the source remains unchanged.");
      }
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Mission branch creation failed.");
      }
    } finally {
      setBranchSaving(false);
    }
  };

  const promoteCandidate = async () => {
    const sourcePlan = optimizationPlanRef.current;
    const definition = optimizationDefinitionRef.current;
    if (!optimization || !sourcePlan || !definition || !selectedCandidateId) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    setBranchSaving(true);
    try {
      const branch = promoteEarthTransferOptimizationCandidate({
        sourcePlan,
        definition,
        result: optimization,
        candidateId: selectedCandidateId,
        newMissionPlanId: nextRunId("candidate-branch"),
      });
      setMissionBranch(branch);
      setBranchExecution(null);
      setComparisonSource({
        plan: sourcePlan,
        evidence: execution?.execution.missionPlanId === sourcePlan.executionInput.missionPlanId ? execution : null,
      });
      const branchDocument = createEarthTransferMissionPlanDocument(
        branch.plan,
        createEarthManeuverTimeline(branch.plan),
        new Date().toISOString(),
        "Promoted Earth transfer optimization branch",
      );
      await retainArtifact("mission-plan", branchDocument);
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus("Promoted the provenance-checked feasible candidate into a deep-independent mission branch; no global optimum is claimed.");
      }
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Optimization candidate promotion failed.");
      }
    } finally {
      setBranchSaving(false);
    }
  };

  const updateNumber = (key: keyof EarthTransferMissionInput, value: string) => {
    invalidateMissionScientificEvidence("Scientific inputs changed; prior execution, replay, branch, and study evidence remains available only as retained history.");
    setInput((current) => ({ ...current, [key]: Number(value) }));
  };

  const updateFiniteBurnNumber = (key: keyof EarthFiniteBurnInput, value: string) => {
    finiteBurnInputGenerationRef.current += 1;
    finiteBurnControllerRef.current?.abort();
    setFiniteBurnInput((current) => ({ ...current, [key]: Number(value) }));
    setFiniteBurnExecution(null);
  };

  const runStudy = async (kind: "uncertainty" | "optimization", resume = false) => {
    if (!planResolution.plan || studyBusy) return;
    const scientificInputGeneration = scientificInputGenerationRef.current;
    const controller = new AbortController();
    let pool: BrowserMissionWorkerPool | null = null;
    if (typeof Worker !== "undefined") {
      try { pool = new BrowserMissionWorkerPool(workerCount); } catch { pool = null; }
    }
    let executor: "dedicated-worker" | "synchronous-fallback" = pool ? "dedicated-worker" : "synchronous-fallback";
    const directRunner: MissionTaskRunner = ({ input: prepared, signal, resume: checkpoint, onProgress }) =>
      executeMission(prepared, { signal, resume: checkpoint, onProgress });
    const runner: MissionTaskRunner = pool ? async (context) => {
      try {
        return await pool.runner(context);
      } catch (error) {
        if (context.signal.aborted) throw error;
        executor = "synchronous-fallback";
        return directRunner(context);
      }
    } : directRunner;
    const planRef = kind === "uncertainty" ? uncertaintyPlanRef : optimizationPlanRef;
    const executedSourcePlan = execution && executedPlanRef.current &&
      execution.execution.missionPlanId === executedPlanRef.current.executionInput.missionPlanId
      ? executedPlanRef.current
      : null;
    const studyPlan = resume && planRef.current
      ? planRef.current
      : executedSourcePlan ?? planEarthTransferMission(input, nextRunId(kind));
    planRef.current = studyPlan;
    const runId = studyPlan.executionInput.executionId;
    studyControllerRef.current = controller;
    poolRef.current = pool;
    setStudyBusy(true);
    setPoolEvidence(null);
    setStatus(`${kind === "uncertainty" ? "Seeded uncertainty" : "Bounded-grid optimization"} is running…`);
    try {
      if (kind === "uncertainty") {
        const result = await runEarthTransferUncertainty(studyPlan, {
          workerCount,
          uncertaintySampleCount,
          signal: controller.signal,
          runner,
          runId,
          resumeUncertainty: resume ? uncertainty ?? undefined : undefined,
        });
        await retainArtifact("uncertainty-result", result);
        if (scientificInputGeneration === scientificInputGenerationRef.current) {
          setUncertainty(result);
          setStatus(summarizeUncertainty(result));
        }
      } else {
        const definition = resume && optimizationDefinitionRef.current
          ? optimizationDefinitionRef.current
          : createEarthTransferOptimizationDefinition(studyPlan);
        optimizationDefinitionRef.current = definition;
        const result = await runEarthTransferOptimization(studyPlan, {
          workerCount,
          signal: controller.signal,
          runner,
          runId,
          resumeOptimization: resume ? optimization ?? undefined : undefined,
          optimizationDefinition: definition,
        });
        await retainArtifact("optimization-result", result);
        if (scientificInputGeneration === scientificInputGenerationRef.current) {
          setOptimization(result);
          setSelectedCandidateId(
            result.paretoCandidateIds[0] ??
            result.candidates.find((candidate) => candidate.status === "completed" && candidate.feasible)?.candidateId ??
            "",
          );
          setStatus(summarizeOptimization(result));
        }
      }
    } catch (error) {
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setStatus(error instanceof Error ? error.message : "Mission study failed.");
      }
    } finally {
      const peak = pool?.snapshot().peakActiveTasks ?? 0;
      pool?.dispose();
      const final = pool?.snapshot() ?? {
        configuredWorkers: 0,
        liveWorkers: 0,
        idleWorkers: 0,
        activeTasks: 0,
        queuedTasks: 0,
        peakActiveTasks: 0
      };
      if (scientificInputGeneration === scientificInputGenerationRef.current) {
        setPoolEvidence({ peak, final, executor });
      }
      poolRef.current = null;
      studyControllerRef.current = null;
      setStudyBusy(false);
    }
  };

  const plan = timelineResolution.ok ? timelineResolution.value : null;
  const missionPlanArtifacts = artifacts.filter((artifact) => artifact.kind === "mission-plan");
  return (
    <section className="lab-workspace-page mission-control-page" aria-labelledby="mission-control-heading">
      <header className="workspace-page-header">
        <div>
          <span className="section-kicker">Physics Sandbox OS 3.0</span>
          <h2 id="mission-control-heading">Mission Control</h2>
          <p>Qualified units, offline references, analytical planning, deterministic execution, and retained scientific evidence.</p>
        </div>
        <div className="workspace-header-actions">
          <label>
            <span>Display units</span>
            <select aria-label="Mission display units" value={displayMode} onChange={(event) => setDisplayMode(event.target.value as DisplayMode)}>
              <option value="si">SI engineering</option>
              <option value="astronomical">Astronomical display</option>
            </select>
          </label>
          <button
            className="workspace-secondary-button"
            disabled={!execution}
            onClick={() => execution && downloadPortableText(
              `mission-evidence-${execution.execution.id}.json`,
              JSON.stringify(execution, null, 2),
              "application/json"
            )}
          >
            Export evidence JSON
          </button>
        </div>
      </header>

      <div className="mission-control-grid">
        <section className="workspace-card" aria-labelledby="reference-heading">
          <span className="section-kicker">Discover</span>
          <h3 id="reference-heading">Offline Earth reference</h3>
          <dl className="mission-metric-grid">
            <Metric label="Catalog" value={`${BUILT_IN_REFERENCE_CATALOG.id} ${BUILT_IN_REFERENCE_CATALOG.version}`} />
            <Metric label="Frame / epoch" value="Not applicable — static scalar reference" />
            <Metric label="Nominal GM" value={formatMu(earth?.gravitationalParameter.quantity.value ?? null, displayMode)} />
            <Metric label="Mass status" value={earth?.mass ? `${formatNumber(earth.mass.quantity.value)} kg · derived GM/G` : "Unavailable"} />
          </dl>
          <details>
            <summary>Source and limitations</summary>
            <p>{earth?.gravitationalParameter.limitations.join(" ")}</p>
            <p>{earth?.limitations.join(" ")}</p>
            <p>No live ephemeris or runtime network lookup is used.</p>
          </details>
        </section>

        <section className="workspace-card" aria-labelledby="spacecraft-heading">
          <span className="section-kicker">Design</span>
          <h3 id="spacecraft-heading">Spacecraft and orbit</h3>
          <div className="mission-input-grid">
            <NumberInput label="Initial orbital radius (km)" value={input.initialRadiusKilometres} onChange={(value) => updateNumber("initialRadiusKilometres", value)} />
            <NumberInput label="Target orbital radius (km)" value={input.targetRadiusKilometres} onChange={(value) => updateNumber("targetRadiusKilometres", value)} />
            <NumberInput label="Wet mass (kg)" value={input.wetMassKilograms} onChange={(value) => updateNumber("wetMassKilograms", value)} />
            <NumberInput label="Dry and payload mass (kg)" value={input.dryAndPayloadMassKilograms} onChange={(value) => updateNumber("dryAndPayloadMassKilograms", value)} />
            <NumberInput label="Specific impulse (s)" value={input.specificImpulseSeconds} onChange={(value) => updateNumber("specificImpulseSeconds", value)} />
            <NumberInput label="Maximum thrust (N)" value={finiteBurnInput.maximumThrustNewtons} onChange={(value) => updateFiniteBurnNumber("maximumThrustNewtons", value)} />
            <NumberInput label="Finite-burn throttle (0–1)" value={finiteBurnInput.throttle} onChange={(value) => updateFiniteBurnNumber("throttle", value)} />
            <NumberInput label="Finite-burn duration (s)" value={finiteBurnInput.durationSeconds} onChange={(value) => updateFiniteBurnNumber("durationSeconds", value)} />
          </div>
          {planResolution.error && <p className="mode-warning" role="alert">{planResolution.error}</p>}
          {finiteBurnResolution.error && finiteBurnResolution.error !== planResolution.error && (
            <p className="mode-warning" role="alert">{finiteBurnResolution.error}</p>
          )}
        </section>

        <section className="workspace-card mission-plan-card" aria-labelledby="prediction-heading">
          <span className="section-kicker">Predict</span>
          <h3 id="prediction-heading">Qualified Hohmann estimate</h3>
          {plan ? (
            <>
              <dl className="mission-metric-grid">
                <Metric label="Departure Δv" value={`${formatNumber(plan.transfer.firstBurnDeltaV)} km/s`} />
                <Metric label="Arrival Δv" value={`${formatNumber(plan.transfer.secondBurnDeltaV)} km/s`} />
                <Metric label="Total Δv" value={`${formatNumber(plan.transfer.totalDeltaV)} km/s`} />
                <Metric label="Analytical transfer time" value={formatDuration(plan.transfer.transferTime)} />
                <Metric label="Scheduled core time" value={formatDuration(plan.scheduledArrivalTimeSeconds)} />
                <Metric label="Timing discretization" value={`${formatNumber(plan.timingDiscretizationSeconds)} s`} />
                <Metric label="Ideal propellant" value={`${formatNumber(input.wetMassKilograms - plan.secondBurn.finalMassKilograms!)} kg`} />
                <Metric label="Remaining mass" value={`${formatNumber(plan.secondBurn.finalMassKilograms!)} kg`} />
              </dl>
              <details>
                <summary>Assumptions and reliability</summary>
                <ul>{plan.assumptions.map((assumption) => <li key={assumption}>{assumption}</li>)}</ul>
                <p>Reliability: analytical estimate. This is educational planning evidence, not operational navigation.</p>
              </details>
              <ol aria-label="Hohmann maneuver nodes">
                {plan.executionInput.commands.map((node) => (
                  <li key={node.nodeId}>{node.nodeId} · step {node.coreStep} · {formatDuration(node.simulationTime)}</li>
                ))}
              </ol>
            </>
          ) : <p>No numerical transfer is emitted while an assumption or input is invalid.</p>}
        </section>

        <section className="workspace-card mission-plan-card" aria-labelledby="maneuver-editor-heading">
          <span className="section-kicker">Sequence</span>
          <h3 id="maneuver-editor-heading">Bounded maneuver timeline</h3>
          <p>
            Node edits are revisioned atomically and compile back into the existing deterministic mission executor.
            This qualified workflow accepts exactly one departure followed by one arrival impulse.
          </p>
          <div className="button-row">
            <button className="workspace-secondary-button" onClick={() => addManeuverNode("departure")}>Add departure node</button>
            <button className="workspace-secondary-button" onClick={() => addManeuverNode("arrival")}>Add arrival node</button>
            <button className="workspace-secondary-button" disabled={timelineHistory.past.length === 0} onClick={undoTimeline}>Undo timeline edit</button>
            <button className="workspace-secondary-button" disabled={timelineHistory.future.length === 0} onClick={redoTimeline}>Redo timeline edit</button>
          </div>
          <ol className="mission-maneuver-list" aria-label="Editable maneuver timeline">
            {timelineHistory.present.nodes.map((node, index) => (
              <li key={node.id}>
                <div>
                  <strong>{node.label}</strong>
                  <span>{node.role} · sequence {node.sequence + 1} · {formatDuration(node.simulationTimeSeconds)} · tangential Δv {formatNumber(node.tangentialDeltaVKilometresPerSecond)} km/s</span>
                </div>
                <div className="button-row">
                  <button className="workspace-secondary-button" onClick={() => beginManeuverEdit(node)}>Edit {node.label}</button>
                  <button
                    className="workspace-secondary-button"
                    disabled={index === 0}
                    onClick={() => commitTimelineCommand({ type: "move", nodeId: node.id, direction: "earlier" })}
                  >Move {node.label} earlier</button>
                  <button
                    className="workspace-secondary-button"
                    disabled={index === timelineHistory.present.nodes.length - 1}
                    onClick={() => commitTimelineCommand({ type: "move", nodeId: node.id, direction: "later" })}
                  >Move {node.label} later</button>
                  <button
                    className="workspace-secondary-button"
                    onClick={() => commitTimelineCommand({ type: "delete", nodeId: node.id })}
                  >Delete {node.label}</button>
                </div>
              </li>
            ))}
          </ol>
          {maneuverDraft && (
            <fieldset className="mission-maneuver-editor" aria-label="Maneuver node editor">
              <legend>Edit maneuver node</legend>
              <label>
                <span>Node label</span>
                <input
                  aria-label="Maneuver node label"
                  value={maneuverDraft.label}
                  onChange={(event) => setManeuverDraft((current) => current ? { ...current, label: event.target.value } : null)}
                />
              </label>
              <label>
                <span>Simulation time (s)</span>
                <input
                  aria-label="Maneuver simulation time (s)"
                  type="number"
                  min="0"
                  step={20}
                  value={maneuverDraft.simulationTimeSeconds}
                  onChange={(event) => setManeuverDraft((current) => current ? { ...current, simulationTimeSeconds: event.target.value } : null)}
                />
              </label>
              <label>
                <span>Tangential Δv (km/s)</span>
                <input
                  aria-label="Maneuver tangential delta-v (km/s)"
                  type="number"
                  step="any"
                  value={maneuverDraft.tangentialDeltaVKilometresPerSecond}
                  onChange={(event) => setManeuverDraft((current) => current ? { ...current, tangentialDeltaVKilometresPerSecond: event.target.value } : null)}
                />
              </label>
              <div className="button-row">
                <button className="workspace-primary-button" onClick={saveManeuverEdit}>Save maneuver edit</button>
                <button className="workspace-secondary-button" onClick={() => {
                  setManeuverDraft(null);
                  setTimelineError(null);
                }}>Cancel maneuver edit</button>
              </div>
            </fieldset>
          )}
          {timelineError && <p className="mode-warning" role="alert">{timelineError}</p>}
          {!timelineResolution.ok && planResolution.plan && <p className="mode-warning" role="alert">Schedule unavailable: {timelineResolution.error}</p>}
          {timelineResolution.ok && previewGeometry && (
            <figure className="mission-preview-figure">
              <svg
                className="mission-preview-svg"
                viewBox={previewGeometry.viewBox}
                role="group"
                aria-label="Qualified Earth transfer preview path"
                onPointerMove={previewDirectManeuverPointer}
                onPointerUp={finishDirectManeuverPointer}
                onPointerCancel={cancelDirectManeuverEdit}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || !directManeuverDraftRef.current) return;
                  event.preventDefault();
                  cancelDirectManeuverEdit();
                }}
              >
                <circle className="mission-preview-orbit mission-preview-orbit-source" cx={previewGeometry.primary.x} cy={previewGeometry.primary.y} r={previewGeometry.initialOrbitRadius} />
                <circle className="mission-preview-orbit mission-preview-orbit-target" cx={previewGeometry.primary.x} cy={previewGeometry.primary.y} r={previewGeometry.targetOrbitRadius} />
                <circle className="mission-preview-primary" cx={previewGeometry.primary.x} cy={previewGeometry.primary.y} r={previewGeometry.primary.radius} />
                <path className="mission-preview-path" d={previewGeometry.transferPath} />
                {timelineHistory.present.nodes.map((node) => {
                  const point = node.role === "departure" ? previewGeometry.departure : previewGeometry.arrival;
                  const deltaV = directManeuverDraft?.nodeId === node.id
                    ? directManeuverDraft.tangentialDeltaVKilometresPerSecond
                    : node.tangentialDeltaVKilometresPerSecond;
                  const vector = createEarthManeuverPreviewVectorGeometry(point, deltaV);
                  const selected = directManeuverDraft?.nodeId === node.id;
                  return (
                    <g
                      key={node.id}
                      className={selected ? "mission-preview-maneuver is-selected" : "mission-preview-maneuver"}
                      role="button"
                      tabIndex={0}
                      aria-label={`Select and edit ${node.role} maneuver vector`}
                      aria-pressed={selected}
                      onPointerDown={(event) => {
                        event.preventDefault();
                        event.currentTarget.setPointerCapture?.(event.pointerId);
                        beginDirectManeuverEdit(node, event.pointerId, event.clientY);
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          beginDirectManeuverEdit(node);
                        } else if (event.key === "ArrowUp" || event.key === "ArrowRight") {
                          event.preventDefault();
                          const magnitude = Math.abs(node.tangentialDeltaVKilometresPerSecond) + 0.01;
                          const next = Math.sign(node.tangentialDeltaVKilometresPerSecond) * Math.round(magnitude * 1_000_000) / 1_000_000;
                          if (commitDirectManeuverEdit(node, next)) {
                            beginDirectManeuverEdit({ ...node, tangentialDeltaVKilometresPerSecond: next });
                          }
                        } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
                          event.preventDefault();
                          const magnitude = Math.max(0.001, Math.abs(node.tangentialDeltaVKilometresPerSecond) - 0.01);
                          const next = Math.sign(node.tangentialDeltaVKilometresPerSecond) * Math.round(magnitude * 1_000_000) / 1_000_000;
                          if (commitDirectManeuverEdit(node, next)) {
                            beginDirectManeuverEdit({ ...node, tangentialDeltaVKilometresPerSecond: next });
                          }
                        } else if (event.key === "Escape") {
                          event.preventDefault();
                          cancelDirectManeuverEdit();
                        }
                      }}
                    >
                      <line
                        className="mission-preview-vector"
                        x1={vector.node.x}
                        y1={vector.node.y}
                        x2={vector.handle.x}
                        y2={vector.handle.y}
                      />
                      <circle className="mission-preview-node" cx={vector.node.x} cy={vector.node.y} r="5" />
                      <circle className="mission-preview-handle" cx={vector.handle.x} cy={vector.handle.y} r="6" />
                    </g>
                  );
                })}
              </svg>
              {directManeuverDraft && (
                <div className="mission-direct-maneuver-controls" aria-label="Direct maneuver vector controls">
                  <p aria-live="polite">
                    Direct preview: {formatNumber(directManeuverDraft.tangentialDeltaVKilometresPerSecond)} km/s · {directPreviewResolution?.ok
                      ? "qualified for the existing deterministic timeline"
                      : `unavailable: ${directPreviewResolution?.error ?? "select a qualified maneuver"}`}.
                  </p>
                  <div className="button-row">
                    <button className="workspace-secondary-button" onClick={() => nudgeDirectManeuver("decrease")}>Decrease selected maneuver Δv</button>
                    <button className="workspace-secondary-button" onClick={() => nudgeDirectManeuver("increase")}>Increase selected maneuver Δv</button>
                    <button className="workspace-secondary-button" onClick={cancelDirectManeuverEdit}>Cancel direct maneuver edit</button>
                  </div>
                </div>
              )}
              <figcaption>
                Select a maneuver marker and drag its tangential vector handle, or use the keyboard controls. Release commits one
                revisioned timeline edit; Escape cancels. The schematic is not to scale for operational navigation. Revision {timelineHistory.present.revision},
                total planned Δv {formatNumber(totalEarthTimelineDeltaV(directPreviewTimeline))} km/s.
              </figcaption>
            </figure>
          )}
        </section>

        <section className="workspace-card mission-execution-card" aria-labelledby="execution-heading">
          <span className="section-kicker">Execute</span>
          <h3 id="execution-heading">Deterministic core execution</h3>
          <div className="button-row">
            <button className="workspace-primary-button" disabled={!plan || busy} onClick={() => void run()}>
              Run two-burn mission
            </button>
            <button className="workspace-secondary-button" disabled={!busy} onClick={() => controllerRef.current?.abort()}>
              Pause and retain checkpoint
            </button>
            <button className="workspace-secondary-button" disabled={!busy} onClick={() => controllerRef.current?.abort()}>
              Cancel execution
            </button>
            <button className="workspace-secondary-button" disabled={busy || !resumeCheckpoint} onClick={() => resumeCheckpoint && void run(resumeCheckpoint)}>
              Resume compatible checkpoint
            </button>
            <button className="workspace-secondary-button" disabled={busy || !lastRunRef.current} onClick={() => void replayLastRun()}>
              Replay exact last run
            </button>
            <button className="workspace-secondary-button" disabled={busy || branchSaving || !execution} onClick={() => void createExecutionBranch()}>
              Branch retained result
            </button>
          </div>
          <progress aria-label="Mission execution progress" max={1} value={progress} />
          <p role="status" aria-live="polite">{status}</p>
          {execution && executedPlanRef.current && <ExecutionEvidence evidence={execution} plan={executedPlanRef.current} />}
          {replayEvidence && (
            <dl className="mission-metric-grid" aria-label="Exact mission replay evidence">
              <Metric label="Original scientific-state hash" value={replayEvidence.originalReplayHash} />
              <Metric label="Replayed scientific-state hash" value={replayEvidence.replayHash} />
              <Metric label="Replay result" value={replayEvidence.verified ? "verified identical" : "mismatch"} />
            </dl>
          )}
          {missionBranch && (
            <div className="mission-evidence-panel" aria-label="Independent mission branch">
              <h4>Independent mission branch</h4>
              <dl className="mission-metric-grid">
                <Metric label="Branch ID" value={missionBranch.id} />
                <Metric label="Source plan" value={missionBranch.sourceMissionPlanId} />
                <Metric label="Source result" value={missionBranch.sourceResultHash} />
                <Metric label="Candidate" value={missionBranch.candidateId ?? "retained execution state"} />
                <Metric label="Provenance hash" value={missionBranch.provenanceHash} />
                <Metric label="Promotion evidence" value={missionBranch.promotionEvidence?.evidenceHash ?? "not applicable"} />
              </dl>
              <button className="workspace-secondary-button" disabled={busy || branchSaving} onClick={() => void run(undefined, missionBranch.plan)}>
                Execute independent branch
              </button>
              <p>The branch owns a deep-independent plan and execution schedule. Its retained source is not mutated.</p>
              {comparisonSource && (
                <dl className="mission-metric-grid" aria-label="Source and branch mission comparison">
                  <Metric label="Source predicted total Δv" value={`${formatNumber(totalPlanDeltaV(comparisonSource.plan))} km/s`} />
                  <Metric label="Branch predicted total Δv" value={`${formatNumber(totalPlanDeltaV(missionBranch.plan))} km/s`} />
                  <Metric label="Source executed final radius" value={formatOptionalDistance(comparisonSource.evidence?.finalRadiusKilometres ?? null)} />
                  <Metric label="Branch executed final radius" value={formatOptionalDistance(branchExecution?.finalRadiusKilometres ?? null)} />
                  <Metric label="Source replay hash" value={comparisonSource.evidence?.execution.replayHash ?? "not executed for this source"} />
                  <Metric label="Branch replay hash" value={branchExecution?.execution.replayHash ?? "run branch to compare"} />
                </dl>
              )}
            </div>
          )}
        </section>

        <section className="workspace-card mission-execution-card" aria-labelledby="finite-burn-heading">
          <span className="section-kicker">Propel</span>
          <h3 id="finite-burn-heading">Qualified finite-burn path</h3>
          {finiteBurnResolution.plan ? (
            <>
              <dl className="mission-metric-grid">
                <Metric label="Engine maximum thrust" value={`${formatNumber(finiteBurnResolution.plan.burnInput.maximumThrustNewtons)} N`} />
                <Metric label="Commanded throttle" value={`${formatNumber(finiteBurnResolution.plan.burnInput.throttle * 100)}%`} />
                <Metric label="Active thrust" value={`${formatNumber(finiteBurnResolution.plan.burnInput.maximumThrustNewtons * finiteBurnResolution.plan.burnInput.throttle)} N`} />
                <Metric label="Bounded duration" value={formatDuration(finiteBurnResolution.plan.burnInput.durationSeconds)} />
                <Metric label="Compiler hash" value={finiteBurnResolution.plan.compiled.compilerHash} />
                <Metric label="Predicted ideal Δv" value={`${formatNumber(finiteBurnResolution.plan.compiled.ledger[0].idealDeltaV)} km/s`} />
              </dl>
              <ol aria-label="Predicted finite-burn path">
                {finiteBurnResolution.plan.predictedPath.map((segment) => <li key={segment}>{segment}</li>)}
              </ol>
              <details>
                <summary>Maneuver node and compiler ledger</summary>
                <p>{finiteBurnResolution.plan.maneuver.id} · {finiteBurnResolution.plan.maneuver.frame.kind} · step {finiteBurnResolution.plan.maneuver.coreStep}</p>
                <p>Ledger: {finiteBurnResolution.plan.compiled.ledger[0].startCoreStep} → {finiteBurnResolution.plan.compiled.ledger[0].endCoreStepExclusive}; predicted propellant {formatNumber(finiteBurnResolution.plan.compiled.ledger[0].propellantUsed)} kg.</p>
              </details>
              <div className="button-row">
                <button className="workspace-primary-button" disabled={finiteBurnBusy} onClick={() => void runFiniteBurn()}>
                  Run qualified finite burn
                </button>
                <button className="workspace-secondary-button" disabled={!finiteBurnBusy} onClick={() => finiteBurnControllerRef.current?.abort()}>
                  Cancel finite burn
                </button>
              </div>
            </>
          ) : <p>No finite-burn schedule is emitted while engine or timing inputs are invalid.</p>}
          {finiteBurnExecution && (
            <dl className="mission-metric-grid">
              <Metric label="Finite-burn status" value={finiteBurnExecution.execution.status} />
              <Metric label="Burn ledger phase" value={finiteBurnExecution.execution.ledger.map((entry) => entry.phase).join(", ")} />
              <Metric label="Checkpoint hash" value={finiteBurnExecution.finalCheckpointHash ?? "unavailable"} />
              <Metric label="Replay verification" value={finiteBurnExecution.replayVerified ? "verified" : "failed"} />
              <Metric label="Replay hash" value={finiteBurnExecution.execution.replayHash} />
              <Metric label="Final mass" value={finiteBurnExecution.finalMassKilograms === null ? "unavailable" : `${formatNumber(finiteBurnExecution.finalMassKilograms)} kg`} />
            </dl>
          )}
          <p>Lambert targeting and general-purpose guidance remain unavailable. This path executes only the disclosed bounded prograde finite burn.</p>
        </section>

        <section className="workspace-card mission-study-card" aria-labelledby="study-heading">
          <span className="section-kicker">Optimize</span>
          <h3 id="study-heading">Seeded uncertainty and bounded search</h3>
          <label>
            <span>Mission Worker pool size</span>
            <select aria-label="Mission Worker pool size" value={workerCount} onChange={(event) => setWorkerCount(Number(event.target.value))}>
              {[1, 2, 4, 16].map((count) => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
          <label>
            <span>Seeded uncertainty sample count</span>
            <select
              aria-label="Seeded uncertainty sample count"
              disabled={studyBusy}
              value={uncertaintySampleCount}
              onChange={(event) => setUncertaintySampleCount(Number(event.target.value))}
            >
              {[8, 128, 512, 1_024].map((count) => <option key={count} value={count}>{count}</option>)}
            </select>
          </label>
          <div className="button-row">
            <button className="workspace-primary-button" disabled={!plan || studyBusy} onClick={() => void runStudy("uncertainty")}>
              Run seeded uncertainty
            </button>
            <button className="workspace-secondary-button" disabled={!plan || studyBusy} onClick={() => void runStudy("optimization")}>
              Run bounded optimization
            </button>
            <button className="workspace-secondary-button" disabled={studyBusy || !uncertainty?.cancelled} onClick={() => void runStudy("uncertainty", true)}>
              Resume uncertainty
            </button>
            <button className="workspace-secondary-button" disabled={studyBusy || !optimization?.cancelled} onClick={() => void runStudy("optimization", true)}>
              Resume optimization
            </button>
            <button className="workspace-secondary-button" disabled={!studyBusy} onClick={() => {
              studyControllerRef.current?.abort();
              poolRef.current?.cancelAll();
            }}>
              Cancel study
            </button>
          </div>
          {uncertainty && (
            <dl className="mission-metric-grid">
              <Metric label="Seeded samples" value={`${uncertainty.samples.length} · ${uncertainty.cancelled ? "partial" : "complete"}`} />
              <Metric label="Definition hash" value={uncertainty.definitionHash} />
              <Metric label="Result hash" value={uncertainty.resultHash} />
              <Metric label="Stable ordering" value={uncertainty.samples.every((sample, index) => sample.sampleIndex === index) ? "verified" : "invalid"} />
            </dl>
          )}
          {optimization && (
            <>
              <dl className="mission-metric-grid">
                <Metric label="Candidates" value={`${optimization.candidates.length}/${optimization.totalCandidateCount}`} />
                <Metric label="Nondominated" value={String(optimization.paretoCandidateIds.length)} />
                <Metric label="Search completeness" value={optimization.searchCompleteness} />
                <Metric label="Global optimum claim" value="none" />
              </dl>
              <label>
                <span>Completed feasible candidate</span>
                <select aria-label="Completed feasible candidate" value={selectedCandidateId} onChange={(event) => setSelectedCandidateId(event.target.value)}>
                  <option value="">Select a candidate</option>
                  {optimization.candidates.filter((candidate) => candidate.status === "completed" && candidate.feasible).map((candidate) => (
                    <option key={candidate.candidateId} value={candidate.candidateId}>
                      {candidate.candidateId}{optimization.paretoCandidateIds.includes(candidate.candidateId) ? " · nondominated" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {optimization.candidates.map((candidate) => (
                <details key={candidate.candidateId}>
                  <summary>{candidate.candidateId} · {candidate.status}{candidate.status === "completed" ? ` · ${candidate.feasible ? "feasible" : "infeasible"}` : ""}</summary>
                  <p>Candidate status: {candidate.status}; feasibility: {candidate.feasible === null ? "unavailable" : candidate.feasible ? "feasible" : "infeasible"}.</p>
                  <p>Departure Δv: {formatNumber(candidate.values["departure-delta-v"]?.value ?? Number.NaN)} km/s.</p>
                  <p>Execution result: {candidate.executionResultHash ?? "unavailable"}; replay: {candidate.replayHash ?? "unavailable"}.</p>
                  {candidate.error && <p>Candidate error: {candidate.error}</p>}
                  <ul>{candidate.objectives.map((objective) => (
                    <li key={objective.objectiveId}>{objective.metric}: {objective.value === null ? "unavailable" : `${formatNumber(objective.value)} ${objective.unitId}`}</li>
                  ))}</ul>
                  <ul>{candidate.constraints.map((constraint) => (
                    <li key={constraint.constraintId}>
                      {constraint.metric}: {constraint.actualValue === null ? "unavailable" : `${formatNumber(constraint.actualValue)} ${constraint.unitId}`} · threshold {formatNumber(constraint.threshold)} {constraint.unitId} · satisfied {constraint.satisfied === null ? "unavailable" : constraint.satisfied ? "yes" : "no"} · {constraint.reliability}
                    </li>
                  ))}</ul>
                </details>
              ))}
              <button className="workspace-secondary-button" disabled={!selectedCandidateId || studyBusy || branchSaving} onClick={() => void promoteCandidate()}>
                Promote candidate to independent branch
              </button>
            </>
          )}
          {poolEvidence && (
            <p className="resource-summary">
              Executor: {poolEvidence.executor === "dedicated-worker" ? "dedicated Worker pool" : "synchronous fallback"}. Worker resources: peak active {poolEvidence.peak}; final live {poolEvidence.final.liveWorkers}, active {poolEvidence.final.activeTasks}, queued {poolEvidence.final.queuedTasks}.
            </p>
          )}
          <p>Dedicated Worker startup failures retry the exact prepared input through the cooperative synchronous executor and disclose the executor used.</p>
          <p>{artifactStatus}</p>
          {missionPlanArtifacts.length > 0 && (
            <div className="mission-artifact-restore">
              <label>
                <span>Retained mission source or branch</span>
                <select
                  aria-label="Retained mission source or branch"
                  value={selectedMissionArtifactId}
                  onChange={(event) => setSelectedMissionArtifactId(event.target.value)}
                >
                  <option value="">Select a validated mission plan</option>
                  {missionPlanArtifacts.map((artifact) => (
                    <option key={artifact.id} value={artifact.id}>{artifact.missionPlanId} · revision {artifact.revision}</option>
                  ))}
                </select>
              </label>
              <button className="workspace-secondary-button" disabled={!selectedMissionArtifactId} onClick={() => void restoreMissionArtifact()}>
                Restore mission artifact for inspection
              </button>
            </div>
          )}
          {restoredMissionPlan && (
            <dl className="mission-metric-grid" aria-label="Restored mission source evidence">
              <Metric label="Restored mission" value={restoredMissionPlan.id} />
              <Metric label="Restored title" value={restoredMissionPlan.title} />
              <Metric label="Restored source hash" value={restoredMissionPlan.source.sourceHash} />
              <Metric label="Restored definition hash" value={hashMissionDefinition(restoredMissionPlan)} />
              <Metric label="Restored maneuver nodes" value={String(restoredMissionPlan.maneuvers.length)} />
              <Metric label="Restore mode" value="validated inspection; active source unchanged" />
            </dl>
          )}
          {artifacts.length > 0 && (
            <details>
              <summary>Retained evidence history ({artifacts.length})</summary>
              <ul>{artifacts.slice(0, 12).map((artifact) => (
                <li key={artifact.id}>{artifact.kind} · {artifact.id} · {artifact.payloadHash}</li>
              ))}</ul>
            </details>
          )}
        </section>
      </div>
    </section>
  );
};

const ExecutionEvidence: React.FC<{
  evidence: EarthTransferMissionEvidence;
  plan: PlannedEarthTransferMission;
}> = ({ evidence, plan }) => {
  const verification = validateMissionExecutionResult(evidence.execution, plan.executionInput);
  return <div className="mission-evidence-panel">
    <dl className="mission-metric-grid">
      <Metric label="Status" value={evidence.execution.status} />
      <Metric label="Applied maneuver nodes" value={String(evidence.execution.appliedNodeIds.length)} />
      <Metric label="Retained events" value={String(evidence.execution.events.length)} />
      <Metric label="Final radius" value={evidence.finalRadiusKilometres === null ? "Unavailable" : `${formatNumber(evidence.finalRadiusKilometres)} km`} />
      <Metric label="Radius error" value={evidence.radiusErrorKilometres === null ? "Unavailable" : `${formatNumber(evidence.radiusErrorKilometres)} km`} />
      <Metric label="Propellant used" value={evidence.propellantUsedKilograms === null ? "Unavailable" : `${formatNumber(evidence.propellantUsedKilograms)} kg`} />
      <Metric label="Replay hash" value={evidence.execution.replayHash} />
      <Metric label="Replay verification" value={verification.ok ? "verified" : "failed"} />
      <Metric label="Checkpoint hash" value={evidence.execution.checkpoint?.hash ?? "unavailable"} />
      <Metric label="Result hash" value={evidence.execution.resultHash} />
    </dl>
    <p>
      Prediction versus execution retains identity-qualified duration, arrival radius, osculating periapsis and apoapsis,
      total delta-v, final mass, and propellant evidence. Scheduled arrival {formatDuration(plan.scheduledArrivalTimeSeconds)};
      executed core time {formatDuration(evidence.execution.snapshot.time)}.
    </p>
    <p>
      Comparable evidence: {evidence.execution.evidence.filter((item) => item.status === "available").length}/
      {evidence.execution.evidence.length}. Constraints satisfied: {evidence.execution.constraints.filter((item) => item.satisfied).length}/
      {evidence.execution.constraints.length}.
    </p>
    <details>
      <summary>Execution ledger ({evidence.execution.ledger.length})</summary>
      <ol>{evidence.execution.ledger.map((entry) => (
        <li key={entry.id}>{entry.nodeId} · {entry.phase} · step {entry.coreStep} · {formatDuration(entry.simulationTime)}</li>
      ))}</ol>
    </details>
  </div>;
};

const NumberInput: React.FC<{ label: string; value: number; onChange: (value: string) => void }> = ({ label, value, onChange }) => (
  <label>
    <span>{label}</span>
    <input type="number" value={value} min="0" step="any" onChange={(event) => onChange(event.target.value)} />
  </label>
);

const Metric: React.FC<{ label: string; value: string }> = ({ label, value }) => (
  <div>
    <dt>{label}</dt>
    <dd>{value}</dd>
  </div>
);

function resolvePlan(input: EarthTransferMissionInput): { plan: PlannedEarthTransferMission | null; error: string | null } {
  try {
    return { plan: planEarthTransferMission(input), error: null };
  } catch (error) {
    return { plan: null, error: error instanceof Error ? error.message : "Mission inputs are invalid." };
  }
}

function resolveFiniteBurnPlan(
  input: EarthTransferMissionInput,
  burnInput: EarthFiniteBurnInput,
): { plan: ReturnType<typeof planEarthFiniteBurnMission> | null; error: string | null } {
  try {
    return { plan: planEarthFiniteBurnMission(input, burnInput), error: null };
  } catch (error) {
    return { plan: null, error: error instanceof Error ? error.message : "Finite-burn inputs are invalid." };
  }
}

function summarizeUncertainty(result: MissionUncertaintyResult): string {
  const completed = result.samples.filter((sample) => sample.status === "completed").length;
  const unavailable = result.samples.filter((sample) => sample.status === "failed" || sample.status === "numerical-failure").length;
  const infeasible = result.samples.filter((sample) => sample.status === "infeasible").length;
  if (result.cancelled) {
    return `Uncertainty execution cancelled with ${result.samples.length} retained sample(s); compatible pending samples may be resumed.`;
  }
  return unavailable > 0
    ? `Uncertainty run finished with ${completed} completed, ${infeasible} infeasible, and ${unavailable} unavailable sample(s); no complete-study claim is made.`
    : `Seeded uncertainty completed in stable sample order: ${completed} completed and ${infeasible} infeasible sample(s).`;
}

function summarizeOptimization(result: MissionOptimizationResult): string {
  const completed = result.candidates.filter((candidate) => candidate.status === "completed").length;
  const unavailable = result.candidates.filter((candidate) => candidate.status === "failed" || candidate.status === "numerical-failure").length;
  const infeasible = result.candidates.filter((candidate) => candidate.status === "infeasible").length;
  if (result.cancelled) {
    return `Optimization cancelled with ${result.candidates.length}/${result.totalCandidateCount} retained candidate(s); compatible pending candidates may be resumed.`;
  }
  return unavailable > 0
    ? `Bounded-grid run finished with ${completed} completed, ${infeasible} infeasible, and ${unavailable} unavailable candidate(s); no complete-search claim is made.`
    : `Bounded-grid optimization ${result.searchCompleteness === "bounded-grid-exhaustive" ? "exhausted its declared grid" : "remains partial"}; nondominated candidates carry no global-optimum claim.`;
}

function formatNumber(value: number): string {
  return Math.abs(value) >= 0.001 && Math.abs(value) < 1_000_000
    ? value.toLocaleString(undefined, { maximumFractionDigits: 4 })
    : value.toExponential(4);
}

function formatDuration(seconds: number): string {
  return `${formatNumber(seconds)} s (${formatNumber(seconds / 3_600)} h)`;
}

function totalPlanDeltaV(plan: PlannedEarthTransferMission): number {
  return plan.executionInput.commands.reduce((sum, scheduled) =>
    scheduled.command.type === "apply-propulsive-impulse"
      ? sum + Math.hypot(scheduled.command.deltaVelocity.x, scheduled.command.deltaVelocity.y)
      : sum,
  0);
}

function formatOptionalDistance(value: number | null): string {
  return value === null ? "not executed for this arm" : `${formatNumber(value)} km`;
}

function formatMu(value: number | null, mode: DisplayMode): string {
  if (value === null) return "Unavailable";
  return mode === "si"
    ? `${formatNumber(value)} m³/s²`
    : `${formatNumber(value / 1_000_000_000)} km³/s² · astronomical display`;
}
