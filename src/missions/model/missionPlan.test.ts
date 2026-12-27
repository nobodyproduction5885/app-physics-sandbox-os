import { describe, expect, it } from "vitest";
import { DEFAULT_SIMULATION_DEFINITION, createSimulationSnapshot, type SimulationDefinition } from "../../simulation/core";
import { hashSimulationSnapshot } from "../../simulation/replay";
import { EPOCH_NOT_APPLICABLE, SIMULATION_PLANE_FRAME } from "../../reference";
import { SI_UNIT_CONTEXT, unitContextHash, unitQualifiedScalar } from "../../units";
import { applyMissionDecisionVariables } from "./missionDecisionVariables";
import {
  MISSION_PLAN_SCHEMA_VERSION,
  attachMissionArtifactRef,
  cloneMissionPlanDocument,
  hashMissionBaselineDefinition,
  hashMissionDefinition,
  hashMissionSourceIdentity,
  parseMissionPlanDocumentText,
  serializeMissionPlanDocument,
  validateMissionPlanDocument,
  type MissionPlanDocument,
  type MissionSourceIdentity,
} from "./missionPlan";

function fixture(): MissionPlanDocument {
  const contextHash = unitContextHash(SI_UNIT_CONTEXT);
  const definition: SimulationDefinition = {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "mission-baseline",
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 1, substeps: 2 },
    bodies: [
      { id: "primary", mass: 1e9, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "vehicle", mass: 1_000, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 1 } },
    ],
  };
  const snapshot = createSimulationSnapshot(definition);
  const sourceWithoutHash = {
    experimentId: "experiment-1",
    studioId: "studio-1",
    lineageNodeId: "lineage-1",
    experimentHash: "fnv1a32:11111111",
    studioHash: "fnv1a32:22222222",
    timelineHash: "fnv1a32:33333333",
  };
  const source: MissionSourceIdentity = {
    ...sourceWithoutHash,
    sourceHash: hashMissionSourceIdentity(sourceWithoutHash),
  };
  return {
    schemaVersion: MISSION_PLAN_SCHEMA_VERSION,
    id: "mission-1",
    title: "Reference mission",
    revision: 0,
    createdAt: "2026-08-16T00:00:00.000Z",
    updatedAt: "2026-08-16T00:00:00.000Z",
    unitContext: SI_UNIT_CONTEXT,
    unitContextHash: contextHash,
    source,
    reference: { frame: SIMULATION_PLANE_FRAME, epoch: EPOCH_NOT_APPLICABLE, provenance: null },
    baseline: {
      definition,
      snapshot,
      logicalStep: 0,
      definitionHash: hashMissionBaselineDefinition(definition),
      snapshotHash: hashSimulationSnapshot(snapshot),
    },
    engines: [{
      schemaVersion: 1,
      id: "engine-1",
      label: "Reference engine",
      maximumThrust: unitQualifiedScalar(20_000, "force", "si.newton"),
      specificImpulse: unitQualifiedScalar(300, "specific-impulse", "si.second-specific-impulse"),
      minimumThrottle: 0.1,
      maximumContinuousBurnDuration: unitQualifiedScalar(1_000, "time", "si.second"),
    }],
    spacecraft: [{
      schemaVersion: 1,
      id: "craft-1",
      bodyId: "vehicle",
      label: "Reference craft",
      unitContextHash: contextHash,
      engineId: "engine-1",
      dryMass: unitQualifiedScalar(600, "mass", "si.kilogram"),
      payloadMass: unitQualifiedScalar(100, "mass", "si.kilogram"),
      propellantMass: unitQualifiedScalar(300, "mass", "si.kilogram"),
      wetMass: unitQualifiedScalar(1_000, "mass", "si.kilogram"),
      minimumReservePropellant: unitQualifiedScalar(10, "mass", "si.kilogram"),
    }],
    maneuvers: [{
      schemaVersion: 1,
      id: "node-1",
      spacecraftId: "craft-1",
      bodyId: "vehicle",
      sequence: 0,
      simulationTime: 0,
      coreStep: 0,
      unitContextHash: contextHash,
      frame: { kind: "local-orbital", primaryBodyId: "primary" },
      label: "Prograde impulse",
      kind: "impulse",
      deltaVelocity: { x: 0, y: 1 },
    }],
    objectives: [{
      id: "objective-1",
      kind: "minimize",
      metric: "total-delta-v",
      bodyIds: ["vehicle"],
      target: null,
      weight: 1,
    }],
    constraints: [{
      id: "constraint-1",
      metric: "propellant-used",
      bodyIds: ["vehicle"],
      operator: "less-than-or-equal",
      threshold: unitQualifiedScalar(250, "mass", "si.kilogram"),
    }],
    predictions: [{
      id: "prediction-1",
      maneuverId: "node-1",
      metric: "total-delta-v",
      bodyIds: ["vehicle"],
      value: unitQualifiedScalar(1, "velocity", "si.meter-per-second"),
      reliability: "analytical-estimate",
      modelVersion: "physics-sandbox.transfer/1",
      assumptions: ["Planar calibrated SI fixture."],
      failedAssumptions: [],
    }],
    artifactRefs: { execution: [], uncertainty: [], optimization: [] },
    decisionProvenance: null,
  };
}

describe("MissionPlanDocument", () => {
  it("strictly validates and canonically round-trips a bounded mission", () => {
    const document = fixture();
    expect(validateMissionPlanDocument(document)).toEqual({ ok: true, value: document });
    expect(parseMissionPlanDocumentText(serializeMissionPlanDocument(document))).toEqual({ ok: true, value: document });
    expect(validateMissionPlanDocument({ ...document, unknown: true })).toMatchObject({ ok: false, error: expect.stringMatching(/unknown/i) });
    expect(parseMissionPlanDocumentText(serializeMissionPlanDocument(document).replace('"title":"Reference mission"', '"__proto__":{},"title":"Reference mission"'))).toMatchObject({ ok: false, error: expect.stringMatching(/unsafe/i) });
  });

  it("rejects contradictory hashes, body bindings, mass budgets, metrics, and node ordering", () => {
    const document = fixture();
    expect(validateMissionPlanDocument({ ...document, unitContextHash: "fnv1a32:bad" })).toMatchObject({ ok: false });
    expect(validateMissionPlanDocument({ ...document, baseline: { ...document.baseline, snapshotHash: "fnv1a32:bad" } })).toMatchObject({ ok: false });
    expect(validateMissionPlanDocument({ ...document, spacecraft: [{ ...document.spacecraft[0], bodyId: "missing" }] })).toMatchObject({ ok: false });
    expect(validateMissionPlanDocument({ ...document, spacecraft: [{ ...document.spacecraft[0], wetMass: unitQualifiedScalar(999, "mass", "si.kilogram") }] })).toMatchObject({ ok: false, error: expect.stringMatching(/wetMass/i) });
    expect(validateMissionPlanDocument({ ...document, constraints: [{ ...document.constraints[0], threshold: unitQualifiedScalar(1, "time", "si.second") }] })).toMatchObject({ ok: false, error: expect.stringMatching(/dimension/i) });
    expect(validateMissionPlanDocument({ ...document, maneuvers: [document.maneuvers[0], { ...document.maneuvers[0], id: "node-2" }] })).toMatchObject({ ok: false });
  });

  it("deep-clones and hashes only immutable scientific definition inputs", () => {
    const document = fixture();
    const impulse = document.maneuvers[0];
    if (impulse.kind !== "impulse") throw new Error("Fixture requires an impulse node.");
    const clone = cloneMissionPlanDocument(document);
    expect(clone).toEqual(document);
    expect(clone).not.toBe(document);
    expect(clone.baseline.snapshot).not.toBe(document.baseline.snapshot);
    const hash = hashMissionDefinition(document);
    expect(hashMissionDefinition({ ...document, title: "Renamed", revision: 99, updatedAt: "2026-08-16T01:00:00.000Z", predictions: [] })).toBe(hash);
    expect(hashMissionDefinition({ ...document, maneuvers: [{ ...impulse, deltaVelocity: { x: 0, y: 2 } }] })).not.toBe(hash);
  });

  it("attaches immutable result refs with revision CAS and source/hash cross-validation", () => {
    const document = fixture();
    const ref = {
      id: "execution-1",
      definitionHash: hashMissionDefinition(document),
      sourceHash: document.source.sourceHash,
      resultHash: "fnv1a32:result123",
      status: "completed" as const,
      algorithmVersion: "mission-control.execution/1",
    };
    const attached = attachMissionArtifactRef(document, "execution", ref, 0);
    expect(attached.revision).toBe(1);
    expect(attached.artifactRefs.execution).toEqual([ref]);
    expect(() => attachMissionArtifactRef(attached, "execution", { ...ref, id: "execution-2" }, 0)).toThrow(/revision conflict/i);
    expect(() => attachMissionArtifactRef(document, "execution", { ...ref, sourceHash: "fnv1a32:other" }, 0)).toThrow(/source/i);
  });

  it("promotes decision variables without mutating source and invalidates stale evidence", () => {
    const source = fixture();
    const result = applyMissionDecisionVariables(source, [{ id: "variable-1", maneuverId: "node-1", field: "deltaVelocity.y", value: 2 }], {
      sourceArtifactId: "optimization-1",
      sourceResultHash: "fnv1a32:result123",
      candidateId: "candidate-2",
      algorithmVersion: "mission-control.optimization/1",
    });
    expect(source.maneuvers[0]).toMatchObject({ deltaVelocity: { y: 1 } });
    expect(result.maneuvers[0]).toMatchObject({ deltaVelocity: { y: 2 } });
    expect(result).toMatchObject({ revision: 1, predictions: [], artifactRefs: { execution: [], uncertainty: [], optimization: [] } });
    expect(hashMissionDefinition(result)).not.toBe(hashMissionDefinition(source));
  });
});
