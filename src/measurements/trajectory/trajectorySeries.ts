import { serializeCsv } from "../../experiments/serialization/experimentSerialization";
import type { ExperimentEventType } from "../../experiments/model/experimentDocument";

export const TRAJECTORY_SERIES_SCHEMA_VERSION = 1 as const;
export const MAX_TRAJECTORY_SERIES = 64;
export const MAX_TRAJECTORY_SAMPLES_PER_SERIES = 2_000;
export const MAX_TRAJECTORY_EVENT_MARKERS = 500;

export type TrajectoryMetric =
  | "position-x" | "position-y" | "velocity-x" | "velocity-y" | "speed"
  | "separation" | "kinetic-energy" | "potential-energy" | "total-energy"
  | "angular-momentum" | "energy-drift" | "closest-approach"
  | "position-divergence" | "velocity-divergence";

export type TrajectorySource = "control" | "variant" | "timeline-replay" | "study" | "manual-snapshot";
export type TrajectoryReliability = "exact" | "numerical" | "interpolated" | "unreliable" | "unavailable";

export interface TrajectorySample {
  simulationTime: number;
  value: number | null;
  bodyIds: string[];
  unit: string;
  source: TrajectorySource;
  executionId: string;
  reliability: TrajectoryReliability;
}

export interface TrajectorySeries {
  schemaVersion: typeof TRAJECTORY_SERIES_SCHEMA_VERSION;
  id: string;
  metric: TrajectoryMetric;
  label: string;
  samples: TrajectorySample[];
}

export interface TrajectoryEventMarker {
  id: string;
  simulationTime: number;
  label: string;
  bodyIds: string[];
  source: Extract<TrajectorySource, "control" | "variant">;
  executionId: string;
  eventType: ExperimentEventType;
}

export interface AlignedTrajectoryPoint {
  simulationTime: number;
  control: TrajectorySample;
  variant: TrajectorySample;
  alignment: "exact" | "interpolated" | "unavailable";
}

const TRAJECTORY_SERIES_KEYS = ["schemaVersion", "id", "metric", "label", "samples"] as const;
const TRAJECTORY_SAMPLE_KEYS = ["simulationTime", "value", "bodyIds", "unit", "source", "executionId", "reliability"] as const;
const TRAJECTORY_EVENT_MARKER_KEYS = ["id", "simulationTime", "label", "bodyIds", "source", "executionId", "eventType"] as const;
const validatedTrajectorySeries = new WeakSet<TrajectorySeries>();

export function validateTrajectorySeries(value: unknown): { ok: true; value: TrajectorySeries } | { ok: false; error: string } {
  if (!isRecord(value) || !hasExactKeys(value, TRAJECTORY_SERIES_KEYS) ||
    value.schemaVersion !== TRAJECTORY_SERIES_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isMetric(value.metric) || !isText(value.label, 160) ||
    !Array.isArray(value.samples) || value.samples.length > MAX_TRAJECTORY_SAMPLES_PER_SERIES) {
    return { ok: false, error: "Trajectory series metadata or sample bound is invalid." };
  }
  const samples: TrajectorySample[] = [];
  let previousTime = -1;
  let identity: Pick<TrajectorySample, "source" | "bodyIds" | "unit"> | null = null;
  for (const sample of value.samples) {
    const parsed = parseSample(sample);
    if (!parsed.ok) return parsed;
    if (parsed.value.simulationTime <= previousTime) {
      return { ok: false, error: "Trajectory sample times must be strictly increasing." };
    }
    previousTime = parsed.value.simulationTime;
    if (!identity) identity = parsed.value;
    else if (parsed.value.source !== identity.source || parsed.value.unit !== identity.unit || !sameBodyIds(parsed.value.bodyIds, identity.bodyIds)) {
      return { ok: false, error: "Trajectory series source, ordered body IDs, and unit must remain stable." };
    }
    samples.push(parsed.value);
  }
  const parsed = freezeTrajectorySeries({
    schemaVersion: TRAJECTORY_SERIES_SCHEMA_VERSION,
    id: value.id,
    metric: value.metric,
    label: value.label,
    samples
  });
  validatedTrajectorySeries.add(parsed);
  return { ok: true, value: parsed };
}

export function validateTrajectoryEventMarkers(value: unknown): { ok: true; value: TrajectoryEventMarker[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_TRAJECTORY_EVENT_MARKERS) {
    return { ok: false, error: "Trajectory event markers are invalid or exceed their bound." };
  }
  const markers: TrajectoryEventMarker[] = [];
  const ids = new Set<string>();
  let previousTime = -1;
  for (const marker of value) {
    if (!isRecord(marker) || !hasExactKeys(marker, TRAJECTORY_EVENT_MARKER_KEYS) ||
      !isIdentifier(marker.id) || ids.has(marker.id) ||
      !finiteBetween(marker.simulationTime, 0, 1e15) || marker.simulationTime < previousTime ||
      !isText(marker.label, 160) || !Array.isArray(marker.bodyIds) || marker.bodyIds.length > 32 ||
      !marker.bodyIds.every(isIdentifier) || new Set(marker.bodyIds).size !== marker.bodyIds.length ||
      (marker.source !== "control" && marker.source !== "variant") || !isIdentifier(marker.executionId) ||
      !isExperimentEventType(marker.eventType)) {
      return { ok: false, error: "Trajectory event marker is invalid." };
    }
    ids.add(marker.id);
    previousTime = marker.simulationTime;
    markers.push({
      id: marker.id,
      simulationTime: marker.simulationTime,
      label: marker.label,
      bodyIds: [...marker.bodyIds],
      source: marker.source,
      executionId: marker.executionId,
      eventType: marker.eventType
    });
  }
  return { ok: true, value: markers };
}

export function appendTrajectorySample(series: TrajectorySeries, sample: TrajectorySample): TrajectorySeries {
  const current = validatedTrajectorySeries.has(series) ? series : requireSeries(series);
  const parsed = parseSample(sample);
  if (!parsed.ok) throw new Error(parsed.error);
  const latest = current.samples.at(-1);
  if (latest && parsed.value.simulationTime <= latest.simulationTime) throw new Error("Trajectory sample time must advance monotonically.");
  if (latest && (parsed.value.source !== latest.source || parsed.value.unit !== latest.unit || !sameBodyIds(parsed.value.bodyIds, latest.bodyIds))) {
    throw new Error("Trajectory series source, ordered body IDs, and unit must remain stable.");
  }
  const next = freezeTrajectorySeries({
    ...current,
    samples: [...current.samples, parsed.value].slice(-MAX_TRAJECTORY_SAMPLES_PER_SERIES)
  });
  validatedTrajectorySeries.add(next);
  return next;
}

function freezeTrajectorySeries(series: TrajectorySeries): TrajectorySeries {
  const samples = series.samples.map((sample) => Object.freeze({
    ...sample,
    bodyIds: Object.freeze([...sample.bodyIds]) as unknown as string[]
  }));
  return Object.freeze({
    ...series,
    samples: Object.freeze(samples) as unknown as TrajectorySample[]
  });
}

export function alignTrajectorySeries(
  control: TrajectorySeries,
  variant: TrajectorySeries,
  options: { allowInterpolation?: boolean; maximumInterpolationGap?: number; discontinuityTimes?: readonly number[] } = {}
): AlignedTrajectoryPoint[] {
  const left = requireSeries(control);
  const right = requireSeries(variant);
  if (left.metric !== right.metric) throw new Error("Trajectory comparison requires equivalent metrics.");
  const leftIdentity = left.samples[0];
  const rightIdentity = right.samples[0];
  if (leftIdentity && leftIdentity.source !== "control") throw new Error("Trajectory comparison requires a Control source series on the left.");
  if (rightIdentity && rightIdentity.source !== "variant") throw new Error("Trajectory comparison requires a Variant source series on the right.");
  if (leftIdentity && rightIdentity && leftIdentity.source === rightIdentity.source) throw new Error("Trajectory comparison cannot compare the same source arm against itself.");
  if (leftIdentity && rightIdentity && leftIdentity.unit !== rightIdentity.unit) throw new Error("Trajectory comparison requires equivalent units.");
  if (leftIdentity && rightIdentity && !sameBodyIds(leftIdentity.bodyIds, rightIdentity.bodyIds)) throw new Error("Trajectory comparison requires the same ordered body identity.");
  const maximumGap = options.maximumInterpolationGap ?? Number.POSITIVE_INFINITY;
  const allTimes = [...new Set([...left.samples, ...right.samples].map((sample) => sample.simulationTime))].sort((a, b) => a - b);
  return allTimes.map((simulationTime) => {
    const controlSample = sampleAt(left.samples, simulationTime, options.allowInterpolation === true, maximumGap, "control", options.discontinuityTimes);
    const variantSample = sampleAt(right.samples, simulationTime, options.allowInterpolation === true, maximumGap, "variant", options.discontinuityTimes);
    const reliable = (sample: TrajectorySample) => sample.value !== null && sample.reliability !== "unavailable" && sample.reliability !== "unreliable";
    const exact = controlSample.reliability !== "interpolated" && variantSample.reliability !== "interpolated" && reliable(controlSample) && reliable(variantSample);
    const interpolated = controlSample.reliability === "interpolated" || variantSample.reliability === "interpolated";
    return {
      simulationTime,
      control: controlSample,
      variant: variantSample,
      alignment: exact ? "exact" : interpolated && reliable(controlSample) && reliable(variantSample) ? "interpolated" : "unavailable"
    };
  });
}

export function trajectorySeriesToCsv(
  rows: readonly AlignedTrajectoryPoint[],
  context: {
    comparisonId: string;
    controlExperimentId: string;
    variantExperimentId: string;
    executionId: string;
    metric: TrajectoryMetric;
    lineageId?: string;
    studyId?: string | null;
    eventMarkers?: readonly TrajectoryEventMarker[];
  }
): string {
  const markerValidation = validateTrajectoryEventMarkers(context.eventMarkers ?? []);
  if (!markerValidation.ok) throw new Error(markerValidation.error);
  type CsvRow = { simulationTime: number; sample: AlignedTrajectoryPoint | null; marker: TrajectoryEventMarker | null };
  const csvRows: CsvRow[] = [
    ...rows.map((sample) => ({ simulationTime: sample.simulationTime, sample, marker: null })),
    ...markerValidation.value.map((marker) => ({ simulationTime: marker.simulationTime, sample: null, marker }))
  ].sort((left, right) => left.simulationTime - right.simulationTime ||
    Number(left.sample === null) - Number(right.sample === null) ||
    (left.marker?.id ?? "").localeCompare(right.marker?.id ?? ""));
  return serializeCsv(
    [
      { header: "simulationTime", value: (row) => row.simulationTime },
      { header: "recordType", value: (row) => row.sample ? "sample" : "event" },
      { header: "control", value: (row) => row.sample?.control.value },
      { header: "variant", value: (row) => row.sample?.variant.value },
      { header: "alignment", value: (row) => row.sample?.alignment },
      { header: "controlReliability", value: (row) => row.sample?.control.reliability },
      { header: "variantReliability", value: (row) => row.sample?.variant.reliability },
      { header: "unit", value: (row) => row.sample ? row.sample.control.unit || row.sample.variant.unit : "" },
      { header: "metric", value: () => context.metric },
      { header: "controlSource", value: (row) => row.sample?.control.source },
      { header: "variantSource", value: (row) => row.sample?.variant.source },
      { header: "controlExecutionId", value: (row) => row.sample?.control.executionId },
      { header: "variantExecutionId", value: (row) => row.sample?.variant.executionId },
      { header: "orderedBodyIds", value: (row) => row.sample ? row.sample.control.bodyIds.join(" | ") || row.sample.variant.bodyIds.join(" | ") : row.marker?.bodyIds.join(" | ") },
      { header: "comparisonId", value: () => context.comparisonId },
      { header: "controlExperimentId", value: () => context.controlExperimentId },
      { header: "variantExperimentId", value: () => context.variantExperimentId },
      { header: "executionId", value: () => context.executionId },
      { header: "lineageId", value: () => context.lineageId ?? "" },
      { header: "studyId", value: () => context.studyId ?? null },
      { header: "eventId", value: (row) => row.marker?.id },
      { header: "eventLabel", value: (row) => row.marker?.label },
      { header: "eventSource", value: (row) => row.marker?.source },
      { header: "eventExecutionId", value: (row) => row.marker?.executionId },
      { header: "eventType", value: (row) => row.marker?.eventType }
    ],
    csvRows
  );
}

export interface TrajectoryChartPoint {
  simulationTime: number;
  value: number;
}

export function segmentTrajectoryRows(
  rows: readonly AlignedTrajectoryPoint[],
  source: "control" | "variant",
  options: { maximumGap?: number; discontinuityTimes?: readonly number[] } = {}
): TrajectoryChartPoint[][] {
  const segments: TrajectoryChartPoint[][] = [];
  let active: TrajectoryChartPoint[] = [];
  const flush = () => {
    if (active.length > 0) segments.push(active);
    active = [];
  };
  for (const row of rows) {
    const sample = row[source];
    if (sample.value === null || sample.reliability === "unavailable" || sample.reliability === "unreliable") {
      flush();
      continue;
    }
    const previous = active.at(-1);
    const maximumGap = options.maximumGap ?? Number.POSITIVE_INFINITY;
    if (previous && (row.simulationTime - previous.simulationTime > maximumGap ||
      (options.discontinuityTimes ?? []).some((time) => time > previous.simulationTime && time <= row.simulationTime))) {
      flush();
    }
    active.push({ simulationTime: row.simulationTime, value: sample.value });
  }
  flush();
  return segments;
}

export function trajectoryTimeX(time: number, minimumTime: number, maximumTime: number): number {
  if (![time, minimumTime, maximumTime].every(Number.isFinite)) throw new Error("Trajectory chart times must be finite.");
  if (maximumTime <= minimumTime) return 0;
  return ((time - minimumTime) / (maximumTime - minimumTime)) * 100;
}

function sampleAt(samples: readonly TrajectorySample[], time: number, interpolate: boolean, maximumGap: number, source: "control" | "variant", discontinuityTimes: readonly number[] = []): TrajectorySample {
  const exact = samples.find((sample) => sample.simulationTime === time);
  if (exact) return { ...exact, bodyIds: [...exact.bodyIds] };
  const unavailable = (): TrajectorySample => ({ simulationTime: time, value: null, bodyIds: [...(samples[0]?.bodyIds ?? [])], unit: samples[0]?.unit ?? "unavailable", source, executionId: "unavailable", reliability: "unavailable" });
  if (!interpolate) return unavailable();
  const upperIndex = samples.findIndex((sample) => sample.simulationTime > time);
  if (upperIndex <= 0) return unavailable();
  const lower = samples[upperIndex - 1];
  const upper = samples[upperIndex];
  const gap = upper.simulationTime - lower.simulationTime;
  if (!(gap > 0) || gap > maximumGap || lower.value === null || upper.value === null ||
    !["exact", "numerical", "interpolated"].includes(lower.reliability) ||
    !["exact", "numerical", "interpolated"].includes(upper.reliability) ||
    lower.unit !== upper.unit || !sameBodyIds(lower.bodyIds, upper.bodyIds) ||
    discontinuityTimes.some((eventTime) => eventTime > lower.simulationTime && eventTime <= upper.simulationTime)) return unavailable();
  const ratio = (time - lower.simulationTime) / gap;
  return { simulationTime: time, value: lower.value + (upper.value - lower.value) * ratio, bodyIds: [...lower.bodyIds], unit: lower.unit, source, executionId: "interpolated", reliability: "interpolated" };
}

function requireSeries(series: TrajectorySeries): TrajectorySeries {
  const validation = validateTrajectorySeries(series);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function parseSample(value: unknown): { ok: true; value: TrajectorySample } | { ok: false; error: string } {
  if (!isRecord(value) || !hasExactKeys(value, TRAJECTORY_SAMPLE_KEYS) ||
    !finiteBetween(value.simulationTime, 0, 1e15) ||
    (value.value !== null && (typeof value.value !== "number" || !Number.isFinite(value.value))) ||
    !Array.isArray(value.bodyIds) || value.bodyIds.length > 2 || !value.bodyIds.every(isIdentifier) ||
    new Set(value.bodyIds).size !== value.bodyIds.length || !isText(value.unit, 64) ||
    !isSource(value.source) || !isIdentifier(value.executionId) || !isReliability(value.reliability)) return { ok: false, error: "Trajectory sample is invalid." };
  if (value.value === null && value.reliability !== "unavailable" && value.reliability !== "unreliable") return { ok: false, error: "Null trajectory values require an unavailable or unreliable state." };
  return { ok: true, value: { simulationTime: value.simulationTime, value: value.value, bodyIds: [...value.bodyIds], unit: value.unit, source: value.source, executionId: value.executionId, reliability: value.reliability } };
}

function sameBodyIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}
function isIdentifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value); }
function isText(value: unknown, maximum: number): value is string { return typeof value === "string" && value.length > 0 && value.length <= maximum; }
function finiteBetween(value: unknown, minimum: number, maximum: number): value is number { return typeof value === "number" && Number.isFinite(value) && value >= minimum && value <= maximum; }
function isExperimentEventType(value: unknown): value is ExperimentEventType {
  return typeof value === "string" && [
    "collision", "merge", "closest-approach", "periapsis", "apoapsis", "escape", "capture",
    "body-created", "body-deleted", "impulse", "challenge-success", "challenge-failure",
    "simulation-instability", "numerical-tolerance-violation"
  ].includes(value);
}
function isMetric(value: unknown): value is TrajectoryMetric { return typeof value === "string" && ["position-x","position-y","velocity-x","velocity-y","speed","separation","kinetic-energy","potential-energy","total-energy","angular-momentum","energy-drift","closest-approach","position-divergence","velocity-divergence"].includes(value); }
function isSource(value: unknown): value is TrajectorySource { return value === "control" || value === "variant" || value === "timeline-replay" || value === "study" || value === "manual-snapshot"; }
function isReliability(value: unknown): value is TrajectoryReliability { return value === "exact" || value === "numerical" || value === "interpolated" || value === "unreliable" || value === "unavailable"; }
