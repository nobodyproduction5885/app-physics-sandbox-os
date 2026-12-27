import { cloneMissionPlanDocument, validateMissionPlanDocument, type MissionDecisionProvenance, type MissionPlanDocument } from "./missionPlan";

export type MissionDecisionVariableField =
  | "simulationTime"
  | "coreStep"
  | "deltaVelocity.x"
  | "deltaVelocity.y"
  | "direction.x"
  | "direction.y"
  | "throttle"
  | "duration";

export interface MissionDecisionVariable {
  readonly id: string;
  readonly maneuverId: string;
  readonly field: MissionDecisionVariableField;
  readonly value: number;
}
/**
 * Pure promotion seam. The source document is never mutated. Scientific
 * artifacts and predictions are cleared because they describe the prior hash.
 */
export function applyMissionDecisionVariables(
  document: MissionPlanDocument,
  variables: readonly MissionDecisionVariable[],
  provenance: MissionDecisionProvenance,
  expectedRevision = document.revision,
  updatedAt = document.updatedAt,
): MissionPlanDocument {
  const current = cloneMissionPlanDocument(document);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== current.revision) {
    throw new Error(`Mission revision conflict: expected ${expectedRevision}, current ${current.revision}.`);
  }
  if (variables.length === 0 || variables.length > 512) throw new Error("Mission decision variables must contain between 1 and 512 entries.");
  const keys = new Set<string>();
  const maneuvers = current.maneuvers.map((maneuver) => ({
    ...maneuver,
    frame: { ...maneuver.frame },
    ...(maneuver.kind === "impulse" ? { deltaVelocity: { ...maneuver.deltaVelocity } } : { direction: { ...maneuver.direction } }),
  }));
  for (const variable of variables) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,239}$/.test(variable.id) || !Number.isFinite(variable.value)) {
      throw new Error("Mission decision variable identity or value is invalid.");
    }
    const key = `${variable.maneuverId}:${variable.field}`;
    if (keys.has(key)) throw new Error(`Duplicate mission decision target '${key}'.`);
    keys.add(key);
    const index = maneuvers.findIndex((maneuver) => maneuver.id === variable.maneuverId);
    if (index < 0) throw new Error(`Unknown maneuver '${variable.maneuverId}'.`);
    const maneuver = maneuvers[index];
    switch (variable.field) {
      case "simulationTime": maneuvers[index] = { ...maneuver, simulationTime: variable.value }; break;
      case "coreStep": maneuvers[index] = { ...maneuver, coreStep: variable.value }; break;
      case "deltaVelocity.x":
      case "deltaVelocity.y": {
        if (maneuver.kind !== "impulse") throw new Error(`Decision field '${variable.field}' requires an impulse node.`);
        const component = variable.field.endsWith(".x") ? "x" : "y";
        maneuvers[index] = { ...maneuver, deltaVelocity: { ...maneuver.deltaVelocity, [component]: variable.value } };
        break;
      }
      case "direction.x":
      case "direction.y": {
        if (maneuver.kind !== "finite-burn") throw new Error(`Decision field '${variable.field}' requires a finite-burn node.`);
        const component = variable.field.endsWith(".x") ? "x" : "y";
        maneuvers[index] = { ...maneuver, direction: { ...maneuver.direction, [component]: variable.value } };
        break;
      }
      case "throttle":
      case "duration": {
        if (maneuver.kind !== "finite-burn") throw new Error(`Decision field '${variable.field}' requires a finite-burn node.`);
        maneuvers[index] = { ...maneuver, [variable.field]: variable.value };
        break;
      }
    }
  }
  const candidate = {
    ...current,
    revision: current.revision + 1,
    updatedAt,
    maneuvers,
    predictions: [],
    artifactRefs: { execution: [], uncertainty: [], optimization: [] },
    decisionProvenance: { ...provenance },
  };
  const validation = validateMissionPlanDocument(candidate);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}
