import type { SimulationSnapshot } from "../../simulation/core";
import type {
  MissionConstraintDefinition,
  MissionConstraintResult,
  MissionEvidenceComparison,
  MissionExecutedMeasurement,
  MissionPredictionEvidence,
} from "./executionContracts";

const RELIABLE_EXECUTED = new Set<MissionExecutedMeasurement["reliability"]>([
  "exact-discrete-state",
  "numerical-estimate",
]);

export function defaultMissionMeasurements(snapshot: SimulationSnapshot): MissionExecutedMeasurement[] {
  return [
    measurement("simulation-time", "simulation-time", snapshot.time, "exact-discrete-state"),
    measurement("total-energy", "simulation-energy", snapshot.metrics.conservation.totalEnergy, "numerical-estimate"),
    measurement("energy-drift", "ratio", snapshot.metrics.energyDrift, snapshot.metrics.conservationExpected
      ? "numerical-estimate"
      : "outside-reliable-conditions"),
    measurement("linear-momentum-drift", "ratio", snapshot.metrics.momentumDrift, snapshot.metrics.conservationExpected
      ? "numerical-estimate"
      : "outside-reliable-conditions"),
    measurement("angular-momentum-drift", "ratio", snapshot.metrics.angularMomentumDrift, snapshot.metrics.conservationExpected
      ? "numerical-estimate"
      : "outside-reliable-conditions"),
  ];
}

export function compareMissionEvidence(
  predictions: readonly MissionPredictionEvidence[],
  executed: readonly MissionExecutedMeasurement[],
): MissionEvidenceComparison[] {
  return predictions.map((prediction) => {
    const candidate = executed.find((entry) => sameIdentity(prediction, entry));
    if (!candidate) return unavailableComparison(prediction, "No executed measurement has matching metric, unit, frame, and ordered bodies.");
    if (prediction.reliability === "unavailable" || candidate.reliability === "unavailable") {
      return unavailableComparison(prediction, "Prediction or execution evidence is unavailable.", candidate.value, candidate.reliability);
    }
    if (prediction.reliability === "outside-reliable-conditions" ||
        candidate.reliability === "outside-reliable-conditions") {
      return {
        ...unavailableComparison(
          prediction,
          "Prediction and execution are outside comparable reliable conditions.",
          candidate.value,
          candidate.reliability,
        ),
        status: "outside-reliable-conditions",
      };
    }
    if (prediction.value === null || candidate.value === null || !RELIABLE_EXECUTED.has(candidate.reliability)) {
      return unavailableComparison(
        prediction,
        "Prediction and execution do not provide comparable finite values.",
        candidate.value,
        candidate.reliability,
      );
    }
    const signedError = candidate.value - prediction.value;
    return {
      predictionId: prediction.id,
      predictionReliability: prediction.reliability,
      executionReliability: candidate.reliability,
      metric: prediction.metric,
      unitId: prediction.unitId,
      frameId: prediction.frameId,
      bodyIds: [...prediction.bodyIds],
      predictedValue: prediction.value,
      executedValue: candidate.value,
      signedError,
      absoluteError: Math.abs(signedError),
      relativeError: prediction.value === 0 ? null : Math.abs(signedError / prediction.value),
      status: "available",
      explanation: "Prediction and executed measurement use matching identity semantics; retained reliability labels disclose each method.",
    };
  });
}

export function evaluateMissionConstraints(
  constraints: readonly MissionConstraintDefinition[],
  executed: readonly MissionExecutedMeasurement[],
): MissionConstraintResult[] {
  return constraints.map((constraint) => {
    const candidate = executed.find((entry) => entry.metric === constraint.metric && entry.unitId === constraint.unitId);
    if (!candidate) {
      return constraintResult(constraint, null, null, "unavailable", "unavailable");
    }
    if (candidate.value === null || candidate.reliability === "unavailable") {
      return constraintResult(constraint, candidate.value, null, "unavailable", candidate.reliability);
    }
    if (candidate.reliability === "outside-reliable-conditions") {
      return constraintResult(constraint, candidate.value, null, "outside-reliable-conditions", candidate.reliability);
    }
    const satisfied = compare(candidate.value, constraint.operator, constraint.threshold);
    return constraintResult(constraint, candidate.value, satisfied, "available", candidate.reliability);
  });
}

function measurement(
  metric: string,
  unitId: string,
  value: number,
  reliability: MissionExecutedMeasurement["reliability"],
): MissionExecutedMeasurement {
  return { metric, unitId, frameId: "simulation-frame", bodyIds: [], value, reliability };
}

function sameIdentity(
  prediction: MissionPredictionEvidence,
  executed: MissionExecutedMeasurement,
): boolean {
  return prediction.metric === executed.metric && prediction.unitId === executed.unitId &&
    prediction.frameId === executed.frameId && prediction.bodyIds.length === executed.bodyIds.length &&
    prediction.bodyIds.every((id, index) => id === executed.bodyIds[index]);
}

function unavailableComparison(
  prediction: MissionPredictionEvidence,
  explanation: string,
  executedValue: number | null = null,
  executionReliability: MissionExecutedMeasurement["reliability"] = "unavailable",
): MissionEvidenceComparison {
  return {
    predictionId: prediction.id,
    predictionReliability: prediction.reliability,
    executionReliability,
    metric: prediction.metric,
    unitId: prediction.unitId,
    frameId: prediction.frameId,
    bodyIds: [...prediction.bodyIds],
    predictedValue: prediction.value,
    executedValue,
    signedError: null,
    absoluteError: null,
    relativeError: null,
    status: "unavailable",
    explanation,
  };
}

function compare(
  actual: number,
  operator: MissionConstraintDefinition["operator"],
  threshold: number,
): boolean {
  switch (operator) {
    case "less-than": return actual < threshold;
    case "less-than-or-equal": return actual <= threshold;
    case "greater-than": return actual > threshold;
    case "greater-than-or-equal": return actual >= threshold;
  }
}

function constraintResult(
  constraint: MissionConstraintDefinition,
  actualValue: number | null,
  satisfied: boolean | null,
  status: MissionConstraintResult["status"],
  measurementReliability: MissionExecutedMeasurement["reliability"],
): MissionConstraintResult {
  return {
    constraintId: constraint.id,
    measurementReliability,
    metric: constraint.metric,
    unitId: constraint.unitId,
    actualValue,
    threshold: constraint.threshold,
    satisfied,
    status,
  };
}
