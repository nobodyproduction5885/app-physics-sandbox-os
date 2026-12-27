import { serializeCsv } from "../../experiments/serialization/experimentSerialization";
import type {
  ExperimentDocument,
  ExperimentMeasurement,
  JsonValue
} from "../../experiments/model/experimentDocument";
import { createLiveSimulationDefinition } from "../../simulation/liveAdapter";
import type { ComparisonDivergence } from "../divergence/comparisonDivergence";
import {
  getUncontrolledDifferences,
  setDeclaredComparisonChanges,
  type ComparisonDocument
} from "../model/comparisonDocument";
import { COMPARISON_MEASUREMENT_IDS } from "../execution/runComparisonExperiment";

export interface ComparisonMetricEvidence {
  value: number | null;
  time: number | null;
  unit: string | null;
  status: ExperimentMeasurement["status"] | null;
}

export type ComparisonEvidenceStatus =
  | "like-for-like"
  | "unavailable-in-one-arm"
  | "units-differ"
  | "outside-reliable-conditions"
  | "sample-times-differ"
  | "measurement-semantics-differ";

export interface ComparisonMeasurementDifference {
  definitionId: string;
  control: ComparisonMetricEvidence;
  variant: ComparisonMetricEvidence;
  difference: number | null;
  comparable: boolean;
  comparisonStatus: ComparisonEvidenceStatus;
}

export interface ComparisonEvidence {
  closestApproach: {
    control: ComparisonMetricEvidence;
    variant: ComparisonMetricEvidence;
  };
  energyDrift: {
    control: ComparisonMetricEvidence;
    variant: ComparisonMetricEvidence;
    difference: number | null;
    comparable: boolean;
    comparisonStatus: ComparisonEvidenceStatus;
  };
  measurements: readonly ComparisonMeasurementDifference[];
}

const UNAVAILABLE_METRIC: ComparisonMetricEvidence = Object.freeze({
  value: null,
  time: null,
  unit: null,
  status: null
});

/**
 * Reads only retained, typed document measurements. It never estimates a
 * missing value from a current body position, which keeps comparison evidence
 * honest after importing or partially running an experiment.
 */
export function buildComparisonEvidence(
  control: ExperimentDocument,
  variant: ExperimentDocument
): ComparisonEvidence {
  const controlMeasurements = latestMeasurementsByDefinition(control.measurements);
  const variantMeasurements = latestMeasurementsByDefinition(variant.measurements);
  const definitionIds = [...new Set([
    ...controlMeasurements.keys(),
    ...variantMeasurements.keys()
  ])].sort();
  const driftSemanticsMatch = energyDriftSemanticsKey(control) === energyDriftSemanticsKey(variant);
  const measurements = definitionIds.map((definitionId) => {
    const controlReading = toEvidence(controlMeasurements.get(definitionId));
    const variantReading = toEvidence(variantMeasurements.get(definitionId));
    const comparisonStatus = measurementComparisonStatus(
      controlReading,
      variantReading,
      definitionId === COMPARISON_MEASUREMENT_IDS.energyDrift
        ? { requireSameTime: true, semanticsMatch: driftSemanticsMatch }
        : undefined
    );
    const comparable = comparisonStatus === "like-for-like";
    return {
      definitionId,
      control: controlReading,
      variant: variantReading,
      difference: comparable && controlReading.value !== null && variantReading.value !== null
        ? variantReading.value - controlReading.value
        : null,
      comparable,
      comparisonStatus
    };
  });

  const controlEnergyDrift = controlReadingFor(COMPARISON_MEASUREMENT_IDS.energyDrift, controlMeasurements);
  const variantEnergyDrift = controlReadingFor(COMPARISON_MEASUREMENT_IDS.energyDrift, variantMeasurements);
  const energyDriftStatus = measurementComparisonStatus(controlEnergyDrift, variantEnergyDrift, {
    requireSameTime: true,
    semanticsMatch: driftSemanticsMatch
  });
  const energyDriftComparable = energyDriftStatus === "like-for-like";

  return {
    closestApproach: {
      control: controlReadingFor(COMPARISON_MEASUREMENT_IDS.closestApproach, controlMeasurements),
      variant: controlReadingFor(COMPARISON_MEASUREMENT_IDS.closestApproach, variantMeasurements)
    },
    energyDrift: {
      control: controlEnergyDrift,
      variant: variantEnergyDrift,
      difference: energyDriftComparable && controlEnergyDrift.value !== null && variantEnergyDrift.value !== null
        ? variantEnergyDrift.value - controlEnergyDrift.value
        : null,
      comparable: energyDriftComparable,
      comparisonStatus: energyDriftStatus
    },
    measurements
  };
}

/** Serializes comparison evidence with formula-safe CSV escaping. */
export function comparisonResultsToCsv(
  comparison: ComparisonDocument,
  divergence: ComparisonDivergence,
  evidence: ComparisonEvidence
): string {
  const reconciled = setDeclaredComparisonChanges(
    comparison,
    comparison.changedVariables,
    comparison.updatedAt
  );
  const uncontrolled = getUncontrolledDifferences(reconciled);
  const rows: ComparisonCsvRow[] = [
    ...reconciled.changedVariables.map((change) => ({
      category: "declared difference",
      label: change.label,
      control: jsonValueText(change.controlValue),
      variant: jsonValueText(change.variantValue),
      difference: null,
      unit: null,
      status: "declared intentional change"
    })),
    ...uncontrolled.map((change) => ({
      category: "uncontrolled difference",
      label: change.label,
      control: jsonValueText(change.controlValue),
      variant: jsonValueText(change.variantValue),
      difference: null,
      unit: null,
      status: "uncontrolled; comparison interpretation requires review"
    })),
    ...evidence.measurements.map((measurement) => ({
      category: "measurement",
      label: measurement.definitionId,
      control: measurement.control.value,
      variant: measurement.variant.value,
      difference: measurement.difference,
      unit: measurement.control.unit === measurement.variant.unit
        ? measurement.control.unit
        : null,
      status: measurement.comparable
        ? "like-for-like"
        : comparisonEvidenceStatusText(measurement.comparisonStatus)
    })),
    ...divergence.eventTimeDifferences.map((event) => ({
      category: "event time",
      label: event.eventKey,
      control: event.controlTime,
      variant: event.variantTime,
      difference: event.difference,
      unit: "simulation-time",
      status: event.difference === null ? "event absent in one arm" : "paired event"
    })),
    {
      category: "summary",
      label: "selected-body positional divergence",
      control: 0,
      variant: divergence.selectedBody?.positional ?? null,
      difference: divergence.selectedBody?.positional ?? null,
      unit: "simulation-length",
      status: divergence.selectedBody ? "available" : "unavailable"
    },
    {
      category: "summary",
      label: "selected-body velocity divergence",
      control: 0,
      variant: divergence.selectedBody?.velocity ?? null,
      difference: divergence.selectedBody?.velocity ?? null,
      unit: "simulation-speed",
      status: divergence.selectedBody ? "available" : "unavailable"
    },
    {
      category: "summary",
      label: "closest-approach difference",
      control: evidence.closestApproach.control.value,
      variant: evidence.closestApproach.variant.value,
      difference: numericDifference(evidence.closestApproach.control, evidence.closestApproach.variant),
      unit: evidence.closestApproach.control.unit === evidence.closestApproach.variant.unit
        ? evidence.closestApproach.control.unit
        : null,
      status: comparisonEvidenceStatus(evidence.closestApproach.control, evidence.closestApproach.variant)
    },
    {
      category: "summary",
      label: "energy-drift difference",
      control: evidence.energyDrift.control.value,
      variant: evidence.energyDrift.variant.value,
      difference: evidence.energyDrift.difference,
      unit: evidence.energyDrift.control.unit === evidence.energyDrift.variant.unit
        ? evidence.energyDrift.control.unit
        : null,
      status: comparisonEvidenceStatusText(evidence.energyDrift.comparisonStatus)
    }
  ];
  return serializeCsv(
    [
      { header: "category", value: (row) => row.category },
      { header: "label", value: (row) => row.label },
      { header: "control", value: (row) => row.control },
      { header: "variant", value: (row) => row.variant },
      { header: "difference (variant-control)", value: (row) => row.difference },
      { header: "unit", value: (row) => row.unit },
      { header: "status", value: (row) => row.status }
    ],
    rows
  );
}

interface ComparisonCsvRow {
  category: string;
  label: string;
  control: string | number | null;
  variant: string | number | null;
  difference: number | null;
  unit: string | null;
  status: string;
}

function latestMeasurementsByDefinition(
  measurements: readonly ExperimentMeasurement[]
): ReadonlyMap<string, ExperimentMeasurement> {
  const latest = new Map<string, ExperimentMeasurement>();
  for (const measurement of measurements) {
    const prior = latest.get(measurement.definitionId);
    if (!prior || measurement.time > prior.time ||
      (measurement.time === prior.time && measurement.id.localeCompare(prior.id) > 0)) {
      latest.set(measurement.definitionId, measurement);
    }
  }
  return latest;
}

function controlReadingFor(
  definitionId: string,
  measurements: ReadonlyMap<string, ExperimentMeasurement>
): ComparisonMetricEvidence {
  return toEvidence(measurements.get(definitionId));
}

function toEvidence(measurement: ExperimentMeasurement | undefined): ComparisonMetricEvidence {
  if (!measurement || measurement.value === null || !Number.isFinite(measurement.value)) {
    return UNAVAILABLE_METRIC;
  }
  return {
    value: measurement.value,
    time: measurement.time,
    unit: measurement.unit,
    status: measurement.status
  };
}

interface MeasurementComparisonOptions {
  requireSameTime?: boolean;
  semanticsMatch?: boolean;
}

function measurementComparisonStatus(
  control: ComparisonMetricEvidence,
  variant: ComparisonMetricEvidence,
  options: MeasurementComparisonOptions = {}
): ComparisonEvidenceStatus {
  if (control.value === null || variant.value === null) return "unavailable-in-one-arm";
  if (control.unit === null || control.unit !== variant.unit) return "units-differ";
  if (control.status !== "available" || variant.status !== "available") {
    return "outside-reliable-conditions";
  }
  if (options.requireSameTime && control.time !== variant.time) return "sample-times-differ";
  if (options.semanticsMatch === false) return "measurement-semantics-differ";
  return "like-for-like";
}

function numericDifference(
  control: ComparisonMetricEvidence,
  variant: ComparisonMetricEvidence
): number | null {
  return control.value !== null && variant.value !== null &&
    control.unit !== null && control.unit === variant.unit
    ? variant.value - control.value
    : null;
}

function comparisonEvidenceStatus(
  control: ComparisonMetricEvidence,
  variant: ComparisonMetricEvidence
): string {
  return comparisonEvidenceStatusText(measurementComparisonStatus(control, variant));
}

function comparisonEvidenceStatusText(status: ComparisonEvidenceStatus): string {
  switch (status) {
    case "like-for-like": return "like-for-like";
    case "unavailable-in-one-arm": return "unavailable in one arm";
    case "units-differ": return "units differ";
    case "outside-reliable-conditions": return "outside reliable conditions";
    case "sample-times-differ": return "sample times differ";
    case "measurement-semantics-differ": return "measurement semantics differ";
  }
}

function energyDriftSemanticsKey(document: ExperimentDocument): string {
  const definition = createLiveSimulationDefinition(
    document.currentUniverse.bodies,
    document.currentUniverse.params,
    "comparison-energy-drift-semantics"
  );
  return JSON.stringify({
    forceModel: definition.forceModel,
    collisionPolicy: definition.collisionPolicy,
    integrator: definition.integrator.id,
    runtime: {
      timestep: definition.runtime.timestep,
      substeps: definition.runtime.substeps,
      accuracyMode: definition.runtime.accuracyMode
    }
  });
}

function jsonValueText(value: JsonValue): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}
