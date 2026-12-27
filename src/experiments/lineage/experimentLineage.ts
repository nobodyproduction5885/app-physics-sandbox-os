import {
  cloneExperimentDocument,
  createExperimentDocument,
  type ExperimentDocument,
  type ExperimentUniverseSnapshot
} from "../model/experimentDocument";
import { toLiveBodies } from "../../simulation/liveAdapter";
import type { TimelineReplayResult } from "../timeline";

export const EXPERIMENT_LINEAGE_SCHEMA_VERSION = 1 as const;
export const MAX_LINEAGE_NODES = 1_024;

export interface ExperimentBranchPoint {
  timelineEntryId: string | null;
  simulationTime: number;
  coreStep: number;
  logicalStep: number;
  replayHash: string;
}

export interface ExperimentLineageNode {
  experimentId: string;
  title: string;
  parentExperimentId: string | null;
  branchPoint: ExperimentBranchPoint | null;
  createdAt: string;
}

export interface ExperimentLineageEdge {
  parentExperimentId: string;
  childExperimentId: string;
  branchPoint: ExperimentBranchPoint;
}

export interface ExperimentLineage {
  schemaVersion: typeof EXPERIMENT_LINEAGE_SCHEMA_VERSION;
  id: string;
  rootExperimentId: string;
  nodes: ExperimentLineageNode[];
  edges: ExperimentLineageEdge[];
}

export type LineageValidationResult =
  | { ok: true; value: ExperimentLineage }
  | { ok: false; error: string };

export interface BranchExperimentResult {
  source: ExperimentDocument;
  child: ExperimentDocument;
  lineage: ExperimentLineage;
}

export function createExperimentLineage(
  source: Pick<ExperimentDocument, "id" | "title" | "createdAt">,
  id = `lineage:${source.id}`
): ExperimentLineage {
  return validateLineageOrThrow({
    schemaVersion: EXPERIMENT_LINEAGE_SCHEMA_VERSION,
    id,
    rootExperimentId: source.id,
    nodes: [{
      experimentId: source.id,
      title: source.title,
      parentExperimentId: null,
      branchPoint: null,
      createdAt: source.createdAt
    }],
    edges: []
  });
}

export function branchExperimentFromReplay(
  source: ExperimentDocument,
  lineage: ExperimentLineage,
  replay: TimelineReplayResult,
  options: {
    id: string;
    title: string;
    timelineEntryId: string | null;
    logicalStep: number;
    createdAt?: string;
  }
): BranchExperimentResult {
  const currentLineage = validateLineageOrThrow(lineage);
  if (!currentLineage.nodes.some((node) => node.experimentId === source.id)) {
    throw new Error(`Lineage does not contain source experiment '${source.id}'.`);
  }
  if (currentLineage.nodes.some((node) => node.experimentId === options.id)) {
    throw new Error(`Lineage already contains experiment '${options.id}'.`);
  }
  const createdAt = options.createdAt ?? new Date().toISOString();
  const universe = replayUniverse(source, replay, options.logicalStep);
  const child = createExperimentDocument({
    id: options.id,
    unitContext: source.unitContext,
    title: options.title,
    description: source.description,
    hypothesis: source.hypothesis,
    controlledVariable: source.controlledVariable,
    independentVariable: source.independentVariable,
    predictedResult: source.predictedResult,
    observation: "",
    conclusion: "",
    tags: [...source.tags, "timeline-branch"],
    modelVersion: source.modelVersion,
    initialUniverse: universe,
    currentUniverse: universe,
    simulation: {
      integrator:
        replay.definition.integrator.id,
      timestep: replay.definition.runtime.timestep,
      accuracyMode: replay.definition.runtime.accuracyMode,
      seed: source.simulation.seed,
      collisionPolicy: replay.definition.collisionPolicy.type,
      restitution:
        replay.definition.collisionPolicy.type === "elastic"
          ? replay.definition.collisionPolicy.restitution ?? source.simulation.restitution
          : source.simulation.restitution,
      runDuration: replay.snapshot.time
    },
    measurements: [],
    events: [],
    checkpoints: [],
    commands: [],
    camera: source.camera,
    challengeId: source.challengeId,
    archived: false
  }, { now: createdAt });

  const branchPoint: ExperimentBranchPoint = {
    timelineEntryId: options.timelineEntryId,
    simulationTime: replay.snapshot.time,
    coreStep: replay.snapshot.step,
    logicalStep: options.logicalStep,
    replayHash: replay.replayHash
  };
  const nextLineage = validateLineageOrThrow({
    ...currentLineage,
    nodes: [
      ...currentLineage.nodes.map(cloneNode),
      {
        experimentId: child.id,
        title: child.title,
        parentExperimentId: source.id,
        branchPoint: { ...branchPoint },
        createdAt
      }
    ],
    edges: [
      ...currentLineage.edges.map(cloneEdge),
      {
        parentExperimentId: source.id,
        childExperimentId: child.id,
        branchPoint: { ...branchPoint }
      }
    ]
  });
  return {
    source: cloneExperiment(source),
    child,
    lineage: nextLineage
  };
}

export function validateExperimentLineage(value: unknown): LineageValidationResult {
  if (!isRecord(value) || value.schemaVersion !== EXPERIMENT_LINEAGE_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isIdentifier(value.rootExperimentId) ||
    !Array.isArray(value.nodes) || !Array.isArray(value.edges) ||
    value.nodes.length === 0 || value.nodes.length > MAX_LINEAGE_NODES ||
    value.edges.length > MAX_LINEAGE_NODES - 1) {
    return { ok: false, error: "Experiment lineage metadata or bounds are invalid." };
  }
  const nodes: ExperimentLineageNode[] = [];
  const nodeIds = new Set<string>();
  for (const candidate of value.nodes) {
    const parsed = parseNode(candidate);
    if (!parsed.ok) return parsed;
    if (nodeIds.has(parsed.value.experimentId)) {
      return { ok: false, error: `Duplicate lineage node '${parsed.value.experimentId}'.` };
    }
    nodeIds.add(parsed.value.experimentId);
    nodes.push(parsed.value);
  }
  const root = nodes.find((node) => node.experimentId === value.rootExperimentId);
  if (!root || root.parentExperimentId !== null || root.branchPoint !== null) {
    return { ok: false, error: "Lineage root node is missing or invalid." };
  }

  const edges: ExperimentLineageEdge[] = [];
  const children = new Set<string>();
  for (const candidate of value.edges) {
    const parsed = parseEdge(candidate);
    if (!parsed.ok) return parsed;
    if (!nodeIds.has(parsed.value.parentExperimentId) ||
      !nodeIds.has(parsed.value.childExperimentId) ||
      parsed.value.parentExperimentId === parsed.value.childExperimentId ||
      children.has(parsed.value.childExperimentId)) {
      return { ok: false, error: "Lineage contains an invalid or duplicate edge." };
    }
    const child = nodes.find((node) => node.experimentId === parsed.value.childExperimentId);
    if (!child || child.parentExperimentId !== parsed.value.parentExperimentId ||
      JSON.stringify(child.branchPoint) !== JSON.stringify(parsed.value.branchPoint)) {
      return { ok: false, error: "Lineage edge disagrees with its child node." };
    }
    children.add(parsed.value.childExperimentId);
    edges.push(parsed.value);
  }
  if (nodes.some((node) => node.experimentId !== value.rootExperimentId &&
    (!children.has(node.experimentId) || node.parentExperimentId === null))) {
    return { ok: false, error: "Every non-root lineage node must have exactly one parent edge." };
  }
  if (hasCycle(nodes)) return { ok: false, error: "Experiment lineage contains a cycle." };
  return {
    ok: true,
    value: {
      schemaVersion: EXPERIMENT_LINEAGE_SCHEMA_VERSION,
      id: value.id,
      rootExperimentId: value.rootExperimentId,
      nodes: nodes.sort((left, right) => left.createdAt.localeCompare(right.createdAt) ||
        left.experimentId.localeCompare(right.experimentId)),
      edges: edges.sort((left, right) => left.childExperimentId.localeCompare(right.childExperimentId))
    }
  };
}

function replayUniverse(
  source: ExperimentDocument,
  replay: TimelineReplayResult,
  logicalStep: number
): ExperimentUniverseSnapshot {
  const sourceBodies = [
    ...source.currentUniverse.bodies,
    ...source.initialUniverse.bodies.filter((body) =>
      !source.currentUniverse.bodies.some((candidate) => candidate.id === body.id))
  ];
  return {
    simulationType: "nbody",
    params: {
      ...source.currentUniverse.params,
      G: replay.definition.forceModel.gravity.strength,
      gravityExponent: replay.definition.forceModel.gravity.exponent,
      softening: replay.definition.forceModel.gravity.softening,
      airDensity: replay.definition.forceModel.drag?.coefficient ?? 0,
      dt: replay.definition.runtime.timestep,
      substeps: replay.definition.runtime.substeps,
      integrator:
        replay.definition.integrator.id,
      accuracyMode: replay.definition.runtime.accuracyMode,
      collisionPolicy: replay.definition.collisionPolicy.type,
      restitution:
        replay.definition.collisionPolicy.type === "elastic"
          ? replay.definition.collisionPolicy.restitution ?? source.simulation.restitution
          : source.simulation.restitution
    },
    bodies: toLiveBodies(replay.snapshot.bodies, sourceBodies),
    simulationTime: replay.snapshot.time,
    stepCount: logicalStep
  };
}

function parseNode(
  value: unknown
): { ok: true; value: ExperimentLineageNode } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.experimentId) || !isText(value.title, 160) ||
    (value.parentExperimentId !== null && !isIdentifier(value.parentExperimentId)) ||
    !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Experiment lineage contains an invalid node." };
  }
  const branchPoint = value.branchPoint === null ? null : parseBranchPoint(value.branchPoint);
  if (branchPoint && !branchPoint.ok) return branchPoint;
  return {
    ok: true,
    value: {
      experimentId: value.experimentId,
      title: value.title,
      parentExperimentId: value.parentExperimentId,
      branchPoint: branchPoint?.value ?? null,
      createdAt: value.createdAt
    }
  };
}

function parseEdge(
  value: unknown
): { ok: true; value: ExperimentLineageEdge } | { ok: false; error: string } {
  if (!isRecord(value) || !isIdentifier(value.parentExperimentId) ||
    !isIdentifier(value.childExperimentId)) {
    return { ok: false, error: "Experiment lineage contains an invalid edge." };
  }
  const branchPoint = parseBranchPoint(value.branchPoint);
  if (!branchPoint.ok) return branchPoint;
  return {
    ok: true,
    value: {
      parentExperimentId: value.parentExperimentId,
      childExperimentId: value.childExperimentId,
      branchPoint: branchPoint.value
    }
  };
}

function parseBranchPoint(
  value: unknown
): { ok: true; value: ExperimentBranchPoint } | { ok: false; error: string } {
  if (!isRecord(value) || (value.timelineEntryId !== null && !isIdentifier(value.timelineEntryId)) ||
    !finiteBetween(value.simulationTime, 0, 1e15) ||
    !safeInteger(value.coreStep) || !safeInteger(value.logicalStep) ||
    typeof value.replayHash !== "string" || !/^fnv1a32:[0-9a-f]{8}$/.test(value.replayHash)) {
    return { ok: false, error: "Experiment lineage contains an invalid branch point." };
  }
  return {
    ok: true,
    value: {
      timelineEntryId: value.timelineEntryId,
      simulationTime: value.simulationTime,
      coreStep: value.coreStep,
      logicalStep: value.logicalStep,
      replayHash: value.replayHash
    }
  };
}

function hasCycle(nodes: readonly ExperimentLineageNode[]): boolean {
  const parentById = new Map(nodes.map((node) => [node.experimentId, node.parentExperimentId]));
  for (const node of nodes) {
    const seen = new Set<string>();
    let current: string | null = node.experimentId;
    while (current !== null) {
      if (seen.has(current)) return true;
      seen.add(current);
      current = parentById.get(current) ?? null;
    }
  }
  return false;
}

function cloneNode(node: ExperimentLineageNode): ExperimentLineageNode {
  return { ...node, branchPoint: node.branchPoint ? { ...node.branchPoint } : null };
}

function cloneEdge(edge: ExperimentLineageEdge): ExperimentLineageEdge {
  return { ...edge, branchPoint: { ...edge.branchPoint } };
}

function cloneExperiment(document: ExperimentDocument): ExperimentDocument {
  return cloneExperimentDocument(document);
}

function validateLineageOrThrow(value: ExperimentLineage): ExperimentLineage {
  const validation = validateExperimentLineage(value);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 240 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

function finiteBetween(value: unknown, minimum: number, maximum: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum;
}

function safeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
