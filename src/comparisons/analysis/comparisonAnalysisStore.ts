import { create } from "zustand";
import type { ExperimentDocument } from "../../experiments/model/experimentDocument";
import {
  MAX_TRAJECTORY_EVENT_MARKERS,
  MAX_TRAJECTORY_SERIES,
  appendTrajectorySample,
  validateTrajectoryEventMarkers,
  validateTrajectorySeries,
  type TrajectoryEventMarker,
  type TrajectoryMetric,
  type TrajectorySample,
  type TrajectorySeries,
  type TrajectorySource
} from "../../measurements/trajectory/trajectorySeries";
import type { Body } from "../../physics/types";
import type { ComparisonDocument } from "../model/comparisonDocument";
import { COMPARISON_MEASUREMENT_IDS } from "../execution/runComparisonExperiment";

export const COMPARISON_ANALYSIS_SCHEMA_VERSION = 1 as const;
export const MAX_COMPARISON_ANALYSIS_DOCUMENTS = 16;

const RETAINED_METRICS: readonly TrajectoryMetric[] = [
  "position-x", "position-y", "velocity-x", "velocity-y", "speed", "separation",
  "kinetic-energy", "potential-energy", "total-energy", "angular-momentum",
  "energy-drift", "closest-approach"
];

export interface ComparisonAnalysisDocument {
  schemaVersion: typeof COMPARISON_ANALYSIS_SCHEMA_VERSION;
  comparisonId: string;
  controlExperimentId: string;
  variantExperimentId: string;
  selectedBodyIds: readonly [string, string];
  latestExecutionId: string;
  series: TrajectorySeries[];
  eventMarkers: TrajectoryEventMarker[];
}

interface ComparisonAnalysisState {
  document: ComparisonAnalysisDocument | null;
  initialize: (comparison: ComparisonDocument, targetBodyId?: string) => void;
  recordExecution: (comparison: ComparisonDocument, executionId: string) => void;
  restore: (document: ComparisonAnalysisDocument | null) => void;
  clear: () => void;
}

const COMPARISON_ANALYSIS_KEYS = [
  "schemaVersion", "comparisonId", "controlExperimentId", "variantExperimentId",
  "selectedBodyIds", "latestExecutionId", "series", "eventMarkers"
] as const;

export const useComparisonAnalysisStore = create<ComparisonAnalysisState>((set, get) => ({
  document: null,
  initialize: (comparison, targetBodyId) => set({ document: createComparisonAnalysisDocument(comparison, targetBodyId) }),
  recordExecution: (comparison, executionId) => {
    const current = get().document;
    set({ document: current && current.comparisonId === comparison.id
      ? appendComparisonExecution(current, comparison, executionId)
      : createComparisonAnalysisDocument(comparison, undefined, executionId) });
  },
  restore: (document) => set({ document: document ? requireComparisonAnalysisDocument(document) : null }),
  clear: () => set({ document: null })
}));

export function validateComparisonAnalysisDocument(
  value: unknown
): { ok: true; value: ComparisonAnalysisDocument } | { ok: false; error: string } {
  if (!isRecord(value) || !hasExactKeys(value, COMPARISON_ANALYSIS_KEYS) ||
    value.schemaVersion !== COMPARISON_ANALYSIS_SCHEMA_VERSION ||
    !isIdentifier(value.comparisonId) || !isIdentifier(value.controlExperimentId) ||
    !isIdentifier(value.variantExperimentId) || !isIdentifier(value.latestExecutionId) ||
    !Array.isArray(value.selectedBodyIds) || value.selectedBodyIds.length !== 2 ||
    !value.selectedBodyIds.every(isIdentifier) || new Set(value.selectedBodyIds).size !== 2 ||
    !Array.isArray(value.series) || value.series.length === 0 || value.series.length > MAX_TRAJECTORY_SERIES) {
    return { ok: false, error: "Comparison analysis identity or retained-series bound is invalid." };
  }
  if (value.controlExperimentId === value.variantExperimentId) {
    return { ok: false, error: "Comparison analysis requires distinct Control and Variant experiment identities." };
  }
  const selectedBodyIds = value.selectedBodyIds as [string, string];
  const series: TrajectorySeries[] = [];
  const seriesIds = new Set<string>();
  const semanticIds = new Set<string>();
  const retainedSources = new Set<string>();
  for (const candidate of value.series) {
    const parsed = validateTrajectorySeries(candidate);
    if (!parsed.ok) return { ok: false, error: `Comparison analysis contains invalid trajectory evidence: ${parsed.error}` };
    const identity = parsed.value.samples[0];
    if (!identity || (identity.source !== "control" && identity.source !== "variant")) {
      return { ok: false, error: "Comparison analysis may retain only explicit Control and Variant arm series." };
    }
    const expectedBodyIds = requiresPair(parsed.value.metric) ? selectedBodyIds : [selectedBodyIds[0]];
    if (!sameBodyIds(identity.bodyIds, expectedBodyIds)) {
      return { ok: false, error: "Comparison analysis series does not match its ordered selected-body identity." };
    }
    const semanticId = `${identity.source}:${parsed.value.metric}`;
    const expectedSeriesId = `trajectory:${value.comparisonId}:${identity.source}:${parsed.value.metric}`;
    if (parsed.value.id !== expectedSeriesId) {
      return { ok: false, error: "Comparison analysis series ID disagrees with its comparison, arm, or metric provenance." };
    }
    if (seriesIds.has(parsed.value.id) || semanticIds.has(semanticId)) {
      return { ok: false, error: "Comparison analysis series IDs and arm/metric identities must be unique." };
    }
    seriesIds.add(parsed.value.id);
    semanticIds.add(semanticId);
    retainedSources.add(identity.source);
    if (parsed.value.samples.at(-1)?.executionId !== value.latestExecutionId) {
      return { ok: false, error: "Comparison analysis latest execution must identify the final retained sample in every series." };
    }
    series.push(parsed.value);
  }
  if (!retainedSources.has("control") || !retainedSources.has("variant")) {
    return { ok: false, error: "Comparison analysis requires independent Control and Variant evidence." };
  }
  const markers = validateTrajectoryEventMarkers(value.eventMarkers);
  if (!markers.ok) return { ok: false, error: markers.error };
  if (markers.value.some((marker) => !marker.id.startsWith(`${marker.source}:`))) {
    return { ok: false, error: "Comparison event marker ID disagrees with its source arm." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: COMPARISON_ANALYSIS_SCHEMA_VERSION,
      comparisonId: value.comparisonId,
      controlExperimentId: value.controlExperimentId,
      variantExperimentId: value.variantExperimentId,
      selectedBodyIds,
      latestExecutionId: value.latestExecutionId,
      series,
      eventMarkers: markers.value
    }
  };
}

export function createComparisonAnalysisDocument(
  comparison: ComparisonDocument,
  targetBodyId?: string,
  executionId = `comparison-initial:${comparison.id}`
): ComparisonAnalysisDocument {
  assertIndependentArms(comparison);
  const ordered = [...comparison.control.experiment.currentUniverse.bodies]
    .sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id));
  const target = ordered.find((body) => body.id === targetBodyId) ?? ordered[1] ?? ordered[0];
  const pair = ordered.find((body) => body.id !== target?.id);
  if (!target || !pair) throw new Error("Comparison trajectory analysis requires two retained bodies.");
  const document: ComparisonAnalysisDocument = {
    schemaVersion: COMPARISON_ANALYSIS_SCHEMA_VERSION,
    comparisonId: comparison.id,
    controlExperimentId: comparison.control.experiment.id,
    variantExperimentId: comparison.variant.experiment.id,
    selectedBodyIds: [target.id, pair.id],
    latestExecutionId: executionId,
    series: [],
    eventMarkers: []
  };
  return appendComparisonExecution(document, comparison, executionId);
}

export function appendComparisonExecution(
  source: ComparisonAnalysisDocument,
  comparison: ComparisonDocument,
  executionId: string
): ComparisonAnalysisDocument {
  assertIndependentArms(comparison);
  if (comparison.id !== source.comparisonId) throw new Error("Comparison analysis cannot mix comparison identities.");
  if (comparison.control.experiment.id !== source.controlExperimentId || comparison.variant.experiment.id !== source.variantExperimentId) {
    throw new Error("Comparison analysis cannot replace Control or Variant experiment provenance.");
  }
  const series = source.series.map((value) => ({ ...value, samples: value.samples.map((sample) => ({ ...sample, bodyIds: [...sample.bodyIds] })) }));
  for (const [role, experiment] of [
    ["control", comparison.control.experiment],
    ["variant", comparison.variant.experiment]
  ] as const) {
    for (const metric of RETAINED_METRICS) {
      const sample = measureComparisonArm(experiment, role, metric, source.selectedBodyIds, executionId);
      const id = `trajectory:${source.comparisonId}:${role}:${metric}`;
      const index = series.findIndex((candidate) => candidate.id === id);
      if (index < 0) {
        series.push(appendTrajectorySample({ schemaVersion: 1, id, metric, label: `${role} ${metric}`, samples: [] }, sample));
      } else if ((series[index].samples.at(-1)?.simulationTime ?? -1) < sample.simulationTime) {
        series[index] = appendTrajectorySample(series[index], sample);
      }
    }
  }
  if (series.length > MAX_TRAJECTORY_SERIES) throw new Error("Comparison trajectory series bound exceeded.");
  for (const value of series) {
    const validation = validateTrajectorySeries(value);
    if (!validation.ok) throw new Error(validation.error);
  }
  return requireComparisonAnalysisDocument({
    ...source,
    latestExecutionId: executionId,
    series: series.sort((left, right) => left.id.localeCompare(right.id)),
    eventMarkers: comparisonEventMarkers(source.eventMarkers, comparison, executionId)
  });
}

export function comparisonSeries(
  document: ComparisonAnalysisDocument,
  metric: TrajectoryMetric,
  source: Extract<TrajectorySource, "control" | "variant">
): TrajectorySeries | null {
  return document.series.find((series) => series.metric === metric && series.samples[0]?.source === source) ?? null;
}

function measureComparisonArm(
  experiment: ExperimentDocument,
  source: "control" | "variant",
  metric: TrajectoryMetric,
  bodyIds: readonly [string, string],
  executionId: string
): TrajectorySample {
  const [targetId, pairId] = bodyIds;
  const target = experiment.currentUniverse.bodies.find((body) => body.id === targetId);
  const pair = experiment.currentUniverse.bodies.find((body) => body.id === pairId);
  const measurement = measure(metric, target, pair, experiment);
  return {
    simulationTime: experiment.currentUniverse.simulationTime,
    value: measurement.value,
    bodyIds: requiresPair(metric) ? [targetId, pairId] : [targetId],
    unit: measurement.unit,
    source,
    executionId,
    reliability: measurement.reliability
  };
}

function measure(metric: TrajectoryMetric, body: Body | undefined, pair: Body | undefined, experiment: ExperimentDocument): Pick<TrajectorySample, "value" | "unit" | "reliability"> {
  if (!body) return { value: null, unit: unitFor(metric), reliability: "unavailable" };
  const gravity = experiment.currentUniverse.params.G;
  switch (metric) {
    case "position-x": return { value: body.position.x, unit: "LU", reliability: "numerical" };
    case "position-y": return { value: body.position.y, unit: "LU", reliability: "numerical" };
    case "velocity-x": return { value: body.velocity.x, unit: "LU/TU", reliability: "numerical" };
    case "velocity-y": return { value: body.velocity.y, unit: "LU/TU", reliability: "numerical" };
    case "speed": return { value: Math.hypot(body.velocity.x, body.velocity.y), unit: "LU/TU", reliability: "numerical" };
    case "separation": return pair ? { value: distance(body, pair), unit: "LU", reliability: "numerical" } : { value: null, unit: "LU", reliability: "unavailable" };
    case "kinetic-energy": return { value: 0.5 * body.mass * (body.velocity.x ** 2 + body.velocity.y ** 2), unit: "EU", reliability: "numerical" };
    case "potential-energy": return pair && gravity > 0 ? { value: -gravity * body.mass * pair.mass / Math.max(1e-15, distance(body, pair)), unit: "EU", reliability: "numerical" } : { value: null, unit: "EU", reliability: "unavailable" };
    case "total-energy": return retainedMeasurement(experiment, COMPARISON_MEASUREMENT_IDS.totalMechanicalEnergy, "EU");
    case "energy-drift": return retainedMeasurement(experiment, COMPARISON_MEASUREMENT_IDS.energyDrift, "relative");
    case "closest-approach": return retainedMeasurement(experiment, COMPARISON_MEASUREMENT_IDS.closestApproach, "LU");
    case "angular-momentum": return {
      value: experiment.currentUniverse.bodies.reduce((sum, candidate) => sum + candidate.mass * (candidate.position.x * candidate.velocity.y - candidate.position.y * candidate.velocity.x), 0),
      unit: "EU·TU",
      reliability: "numerical"
    };
    default: return { value: null, unit: unitFor(metric), reliability: "unavailable" };
  }
}

function retainedMeasurement(experiment: ExperimentDocument, definitionId: string, unit: string): Pick<TrajectorySample, "value" | "unit" | "reliability"> {
  const measurement = [...experiment.measurements].reverse().find((candidate) => candidate.definitionId === definitionId);
  return {
    value: measurement?.value ?? null,
    unit,
    reliability: measurement?.value === null || measurement === undefined ? "unavailable" : measurement.status === "available" ? "numerical" : "unreliable"
  };
}

function comparisonEventMarkers(
  retained: readonly TrajectoryEventMarker[],
  comparison: ComparisonDocument,
  executionId: string
): TrajectoryEventMarker[] {
  const existing = new Map(retained.map((marker) => [marker.id, marker]));
  return ([
    ...comparison.control.experiment.events.map((event) => existing.get(`control:${event.id}`) ?? ({
      id: `control:${event.id}`,
      simulationTime: event.simulationTime,
      label: `Control ${event.type}`,
      bodyIds: [...event.bodyIds],
      source: "control" as const,
      executionId,
      eventType: event.type
    })),
    ...comparison.variant.experiment.events.map((event) => existing.get(`variant:${event.id}`) ?? ({
      id: `variant:${event.id}`,
      simulationTime: event.simulationTime,
      label: `Variant ${event.type}`,
      bodyIds: [...event.bodyIds],
      source: "variant" as const,
      executionId,
      eventType: event.type
    }))
  ] as TrajectoryEventMarker[])
    .sort((left, right) => left.simulationTime - right.simulationTime || left.id.localeCompare(right.id))
    .slice(-MAX_TRAJECTORY_EVENT_MARKERS);
}

function requiresPair(metric: TrajectoryMetric): boolean {
  return metric === "separation" || metric === "potential-energy" || metric === "closest-approach";
}

function unitFor(metric: TrajectoryMetric): string {
  if (metric.startsWith("position") || metric === "separation" || metric === "closest-approach") return "LU";
  if (metric.startsWith("velocity") || metric === "speed") return "LU/TU";
  if (metric === "energy-drift") return "relative";
  return metric === "angular-momentum" ? "EU·TU" : "EU";
}

function distance(left: Body, right: Body): number {
  return Math.hypot(left.position.x - right.position.x, left.position.y - right.position.y);
}

function assertIndependentArms(comparison: ComparisonDocument): void {
  if (comparison.control.role !== "control" || comparison.variant.role !== "variant" ||
    comparison.control.experiment.id === comparison.variant.experiment.id ||
    comparison.control.experiment === comparison.variant.experiment ||
    comparison.control.experiment.currentUniverse === comparison.variant.experiment.currentUniverse ||
    comparison.control.experiment.currentUniverse.bodies === comparison.variant.experiment.currentUniverse.bodies) {
    throw new Error("Comparison analysis requires independently retained Control and Variant arm documents.");
  }
}

function requireComparisonAnalysisDocument(value: unknown): ComparisonAnalysisDocument {
  const result = validateComparisonAnalysisDocument(value);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

function sameBodyIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value);
}
