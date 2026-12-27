import {
  cloneMissionPlanDocument,
  hashMissionSourceIdentity,
  type MissionPlanDocument,
} from "../../missions/model";
import {
  createEarthManeuverTimeline,
  createEarthTransferMissionPlanDocument,
  planEarthTransferMission,
} from "../../missions/ui";
import { hashCanonical } from "../../simulation/replay";
import { createScenarioDocument, type ScenarioDocument } from "../model";
import {
  BUILT_IN_SCENARIO_TEMPLATES,
  builtInScenarioTemplateReference,
} from "../templates";

export const SCENARIO_A_ID = "scenario:custom-orbital-transfer";
export const SCENARIO_B_ID = "scenario:bounded-escape-capture";
export const SCENARIO_FIXTURE_TIMESTAMP = "2026-08-24T18:00:00.000Z";

export function createCustomOrbitalTransferScenario(
  timestamp = SCENARIO_FIXTURE_TIMESTAMP,
): ScenarioDocument {
  const plan = planEarthTransferMission({
    initialRadiusKilometres: 7_000,
    targetRadiusKilometres: 42_164,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 3_000,
    specificImpulseSeconds: 450,
  }, "execution:scenario-a", "mission-plan:scenario-a");
  const missionPlan = createEarthTransferMissionPlanDocument(
    plan,
    createEarthManeuverTimeline(plan),
    timestamp,
    "Custom raising-transfer mission authority",
  );
  const template = BUILT_IN_SCENARIO_TEMPLATES.find((entry) => entry.id === "template:raising-transfer")!;
  return createScenarioDocument({
    id: SCENARIO_A_ID,
    title: "Custom orbital raising transfer",
    summary: "User-authored planar transfer from a qualified low orbit to a higher circular target.",
    tags: ["custom", "orbital-transfer", "raising"],
    source: { kind: "user-authored", label: "Scenario Foundry authoring", uri: null, contentHash: null },
    assumptions: ["The initial and target orbits are coplanar and circular."],
    limitations: ["No out-of-plane planning or live ephemeris is available."],
    createdAt: timestamp,
    model: { family: "planar-n-body", version: "scenario-foundry.planar/1", helperRegime: "raising-transfer" },
    missionPlan,
    templateRefs: [builtInScenarioTemplateReference(template)],
  });
}

export function createBoundedEscapeCaptureScenario(
  timestamp = SCENARIO_FIXTURE_TIMESTAMP,
): ScenarioDocument {
  const planned = planEarthTransferMission({
    initialRadiusKilometres: 12_000,
    targetRadiusKilometres: 60_000,
    wetMassKilograms: 10_000,
    dryAndPayloadMassKilograms: 2_000,
    specificImpulseSeconds: 900,
  }, "execution:scenario-b", "mission-plan:scenario-b");
  const sourcePlan = createEarthTransferMissionPlanDocument(
    planned,
    createEarthManeuverTimeline(planned),
    timestamp,
    "Bounded escape-capture mission authority",
  );
  const escapeManeuver = {
    ...sourcePlan.maneuvers[0],
    id: "maneuver:escape-injection",
    label: "Bounded prograde escape injection",
    sequence: 0,
    simulationTime: 0,
    coreStep: 0,
    deltaVelocity: { x: 0, y: 4.25 },
  };
  const sourceBase = {
    ...sourcePlan.source,
    timelineHash: hashCanonical([escapeManeuver]),
  };
  const missionPlan: MissionPlanDocument = cloneMissionPlanDocument({
    ...sourcePlan,
    title: "Bounded escape-capture mission authority",
    source: { ...sourceBase, sourceHash: hashMissionSourceIdentity(sourceBase) },
    engines: sourcePlan.engines.map((engine) => ({ ...engine, label: "High-specific-impulse escape engine" })),
    spacecraft: sourcePlan.spacecraft.map((craft) => ({ ...craft, label: "Escape demonstrator" })),
    maneuvers: [escapeManeuver],
    objectives: [{
      id: "objective:maximize-final-mass",
      kind: "maximize",
      metric: "final-mass",
      bodyIds: ["spacecraft"],
      target: null,
      weight: 1,
    }],
    constraints: [sourcePlan.constraints[0]],
    predictions: [],
  });
  const template = BUILT_IN_SCENARIO_TEMPLATES.find((entry) => entry.id === "template:escape-capture")!;
  return createScenarioDocument({
    id: SCENARIO_B_ID,
    title: "Bounded escape and capture study",
    summary: "Independent planar escape-injection scenario with a mass-retention objective and explicit regime limits.",
    tags: ["escape", "capture", "finite-authority"],
    source: { kind: "user-authored", label: "Independent Scenario Foundry authoring", uri: null, contentHash: null },
    assumptions: ["The injection begins in the qualified local orbital frame."],
    limitations: ["Capture target ephemerides and unsupported hyperbolic geometry are intentionally unavailable."],
    createdAt: timestamp,
    model: { family: "planar-n-body", version: "scenario-foundry.planar/1", helperRegime: "escape-capture" },
    missionPlan,
    templateRefs: [builtInScenarioTemplateReference(template)],
  });
}
