import { describe, expect, it, vi } from "vitest";
import { validateComparisonDocument } from "../comparisons/model/comparisonDocument";
import { validateStudyDefinition } from "../comparisons/sweeps/model/studyDefinition";
import { validateMeasurementDefinition } from "../measurements/definitions/measurementDefinitions";
import { EARTH_MISSION_UNIT_CONTEXT, planEarthTransferMission } from "../missions/ui";
import { validateManeuverNode } from "../maneuvers";
import { unitContextHash } from "../units";
import {
  compileLabScript,
  createDeclarativeLabScriptAdapters,
  dryRunLabScript,
  executeLabScriptTransaction,
  parseLabScript,
  type LabScriptAnalysisContext,
  type LabScriptTransactionAdapter,
} from ".";
import {
  applyLabScriptMissionOperation,
  createLabScriptMissionAuthority,
  validateLabScriptMissionAuthority,
  type LabScriptMissionAuthority,
} from "./missionControlAuthority";

const plan = planEarthTransferMission({
  initialRadiusKilometres: 7_000,
  targetRadiusKilometres: 42_164,
  wetMassKilograms: 10_000,
  dryAndPayloadMassKilograms: 3_000,
  specificImpulseSeconds: 450,
}, "mission-execution:labscript-authority-test");

const spacecraftBodyId = plan.executionInput.initialSnapshot.bodies.find((body) => !body.fixed)?.id ?? "spacecraft";
const primaryBodyId = plan.executionInput.initialSnapshot.bodies.find((body) => body.fixed)?.id ?? "earth";
const contextHash = unitContextHash(EARTH_MISSION_UNIT_CONTEXT);

function authority(): LabScriptMissionAuthority {
  return createLabScriptMissionAuthority({
    id: "labscript-authority:test",
    unitContext: EARTH_MISSION_UNIT_CONTEXT,
    missionInput: plan.executionInput,
  });
}

function analysisContext(current: LabScriptMissionAuthority): LabScriptAnalysisContext {
  return {
    unitContexts: [{ id: EARTH_MISSION_UNIT_CONTEXT.id, hash: contextHash }],
    bodyIds: [
      ...current.missionInput.initialSnapshot.bodies.map((body) => body.id),
      ...current.declaredBodies.map((body) => body.id),
    ],
    spacecraft: current.spacecraft.map((item) => ({ id: item.id, bodyId: item.bodyId })),
    maneuvers: current.maneuvers.map((item) => ({
      id: item.id,
      spacecraftId: item.spacecraftId,
      bodyId: item.bodyId,
      executionPrepared: current.maneuverPreparations.some((preparation) => preparation.maneuverId === item.id),
    })),
    extensionIds: ["builtin.speed"],
  };
}

function compile(source: string, current = authority()) {
  const parsed = parseLabScript(source);
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.message).join("\n"));
  return compileLabScript(parsed.document, analysisContext(current), createDeclarativeLabScriptAdapters());
}

function units(): string {
  return `units {action: "use", contextId: "${EARTH_MISSION_UNIT_CONTEXT.id}", contextHash: "${contextHash}"};`;
}

function fullPreparationSource(wetMass = 10_000): string {
  return `labscript 1;
${units()}
spacecraft {action: "attach", id: "script-craft", bodyId: "${spacecraftBodyId}", definition: {label: "Qualified transfer craft", dryMass: 3000, payloadMass: 0, propellantMass: 7000, wetMass: ${wetMass}, minimumReservePropellant: 0, engine: {id: "script-engine", label: "Transfer engine", maximumThrustNewtons: 100000, specificImpulseSeconds: 450, minimumThrottle: 0.1, maximumContinuousBurnDurationSeconds: 1000}}};
maneuver {action: "add", id: "script-departure", spacecraftId: "script-craft", bodyId: "${spacecraftBodyId}", coreStep: 0, simulationTime: 0, definition: {kind: "impulse", frame: {kind: "local-orbital", primaryBodyId: "${primaryBodyId}"}, label: "Prepared departure", deltaVelocity: {x: 0, y: 0.01}}};
run {duration: 10, seed: 42};
step {count: 2};
checkpoint {id: "script-checkpoint", label: "Qualified preparation checkpoint"};
measure {id: "script-speed", metric: "speed", bodyIds: ["${spacecraftBodyId}"], extensionId: "builtin.speed"};
compare {id: "script-comparison", controlId: "script-control", variantId: "script-variant"};
sweep {id: "script-study", sampleCount: 3, workerCount: 2, seed: 42, definition: {title: "Initial speed study", parameter: "initial-speed", targetBodyId: "${spacecraftBodyId}", directionDegrees: 0, minimum: 7, maximum: 8, runDuration: 60, successMeasurement: "final-speed", stopCondition: {type: "none"}, timeoutMs: 10000, maxRetries: 1}};
report {id: "script-report", format: "json"};
export {id: "script-pack", kind: "lab-pack"};
`;
}

function lifecycleAuthoritySource(assertedCommandCount = 13): string {
  const spacecraftDefinition = `{label: "Lifecycle craft", dryMass: 3000, payloadMass: 0, propellantMass: 7000, wetMass: 10000, minimumReservePropellant: 0, engine: {id: "lifecycle-engine", label: "Lifecycle engine", maximumThrustNewtons: 100000, specificImpulseSeconds: 450, minimumThrottle: 0.1, maximumContinuousBurnDurationSeconds: 1000}}`;
  const maneuverDefinition = (label: string, deltaVelocity: number) => `{kind: "impulse", frame: {kind: "local-orbital", primaryBodyId: "${primaryBodyId}"}, label: "${label}", deltaVelocity: {x: 0, y: ${deltaVelocity}}}`;
  return `labscript 1;
${units()}
body {action: "create", id: "scratch-body", definition: {mass: 1, fixed: false}};
body {action: "replace", id: "scratch-body", definition: {mass: 2, fixed: true}};
body {action: "delete", id: "scratch-body"};
spacecraft {action: "attach", id: "temporary-craft", bodyId: "${spacecraftBodyId}", definition: ${spacecraftDefinition}};
spacecraft {action: "detach", id: "temporary-craft", bodyId: "${spacecraftBodyId}"};
spacecraft {action: "attach", id: "lifecycle-craft", bodyId: "${spacecraftBodyId}", definition: ${spacecraftDefinition}};
maneuver {action: "add", id: "burn-1", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 0, simulationTime: 0, definition: ${maneuverDefinition("Lifecycle burn one", 0.01)}};
maneuver {action: "execute", id: "burn-1", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 0, simulationTime: 0};
maneuver {action: "add", id: "burn-2", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 1, simulationTime: 1, definition: ${maneuverDefinition("Lifecycle burn two", 0.02)}};
maneuver {action: "remove", id: "burn-2", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 1, simulationTime: 1};
maneuver {action: "add", id: "burn-2", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 2, simulationTime: 2, definition: ${maneuverDefinition("Recreated lifecycle burn two", 0.03)}};
maneuver {action: "execute", id: "burn-2", spacecraftId: "lifecycle-craft", bodyId: "${spacecraftBodyId}", coreStep: 2, simulationTime: 2};
assert {path: "commandCount", operator: "equals", value: ${assertedCommandCount}};
`;
}

function transaction(
  state: { authority: LabScriptMissionAuthority; revision: number },
): LabScriptTransactionAdapter<LabScriptMissionAuthority> {
  return {
    apply: applyLabScriptMissionOperation,
    validate(candidate) {
      const validation = validateLabScriptMissionAuthority(candidate);
      return validation.ok ? { ok: true } : { ok: false, error: validation.error };
    },
    async commitAtomically(input) {
      if (input.expectedRevision !== state.revision) return { ok: false, error: "stale revision" };
      const validation = validateLabScriptMissionAuthority(input.candidate);
      if (!validation.ok) return { ok: false, error: validation.error };
      state.authority = validation.value;
      state.revision += 1;
      return { ok: true, revision: state.revision, committedHash: validation.value.authorityHash };
    },
  };
}

describe("LabScript Mission Control scientific authority", () => {
  it("applies valid lifecycle transitions to one isolated candidate and commits once", async () => {
    const initial = authority();
    const initialSnapshot = structuredClone(initial);
    const parsed = parseLabScript(lifecycleAuthoritySource());
    if (!parsed.ok) throw new Error(parsed.diagnostics.map((entry) => entry.message).join("\n"));
    const adapters = createDeclarativeLabScriptAdapters();
    const dryRun = dryRunLabScript(parsed.document, analysisContext(initial), adapters);
    const compiled = compileLabScript(parsed.document, analysisContext(initial), adapters);
    expect(dryRun).toEqual(compiled);
    expect(initial).toEqual(initialSnapshot);

    const state = { authority: initial, revision: 0 };
    const adapter = transaction(state);
    const commit = vi.spyOn(adapter, "commitAtomically");
    const result = await executeLabScriptTransaction(compiled, initial, 0, adapter);

    expect(result).toMatchObject({ status: "completed", operationsApplied: 14, resultingRevision: 1 });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.calls[0][0].candidate).not.toBe(initial);
    expect(initial).toEqual(initialSnapshot);
    expect(state.authority.declaredBodies).toEqual([]);
    expect(state.authority.spacecraft.map(({ id }) => id)).toEqual(["lifecycle-craft"]);
    expect(state.authority.maneuvers.map(({ id }) => id)).toEqual(["burn-1", "burn-2"]);
    expect(state.authority.maneuverPreparations.map(({ maneuverId }) => maneuverId)).toEqual(["burn-1", "burn-2"]);
    expect(validateLabScriptMissionAuthority(state.authority)).toMatchObject({ ok: true });
  });

  it("keeps lifecycle authority unchanged after late assertion, cancellation, or stale CAS failure", async () => {
    const initial = authority();
    const compiledFailure = compile(lifecycleAuthoritySource(999), initial);
    const assertionState = { authority: initial, revision: 0 };
    const assertionAdapter = transaction(assertionState);
    const assertionCommit = vi.spyOn(assertionAdapter, "commitAtomically");
    const failed = await executeLabScriptTransaction(compiledFailure, initial, 0, assertionAdapter);
    expect(failed).toMatchObject({ status: "assertion-failed", operationsApplied: 13 });
    expect(assertionCommit).not.toHaveBeenCalled();
    expect(assertionState).toEqual({ authority: initial, revision: 0 });

    const compiled = compile(lifecycleAuthoritySource(), initial);
    const cancelledState = { authority: initial, revision: 0 };
    const cancelledAdapter = transaction(cancelledState);
    const cancelledCommit = vi.spyOn(cancelledAdapter, "commitAtomically");
    const cancelled = await executeLabScriptTransaction(compiled, initial, 0, cancelledAdapter, { aborted: true });
    expect(cancelled.status).toBe("cancelled");
    expect(cancelledCommit).not.toHaveBeenCalled();
    expect(cancelledState).toEqual({ authority: initial, revision: 0 });

    const staleState = { authority: initial, revision: 1 };
    const staleAdapter = transaction(staleState);
    const staleCommit = vi.spyOn(staleAdapter, "commitAtomically");
    const stale = await executeLabScriptTransaction(compiled, initial, 0, staleAdapter);
    expect(stale).toMatchObject({ status: "commit-failed", error: "stale revision" });
    expect(staleCommit).toHaveBeenCalledTimes(1);
    expect(staleState).toEqual({ authority: initial, revision: 1 });
  });

  it("atomically prepares validated spacecraft, maneuver, measurement, independent arms, study, and Lab Pack evidence", async () => {
    const state = { authority: authority(), revision: 0 };
    const result = await executeLabScriptTransaction(
      compile(fullPreparationSource(), state.authority),
      state.authority,
      0,
      transaction(state),
    );

    expect(result).toMatchObject({ status: "completed", operationsApplied: 11, resultingRevision: 1 });
    expect(validateLabScriptMissionAuthority(state.authority)).toMatchObject({ ok: true });
    expect(state.authority.spacecraft).toHaveLength(1);
    expect(state.authority.spacecraft[0].spacecraft.bodyId).toBe(spacecraftBodyId);
    expect(state.authority.spacecraft[0].engine.maximumThrust.value).toBe(100_000);
    expect(state.authority.maneuvers).toHaveLength(1);
    expect(validateManeuverNode(state.authority.maneuvers[0])).toMatchObject({ ok: true });
    expect(validateMeasurementDefinition(state.authority.measurements[0])).toMatchObject({ ok: true });
    expect(validateComparisonDocument(state.authority.comparisons[0])).toMatchObject({ ok: true });
    expect(state.authority.comparisons[0].control.experiment.id).toBe("script-control");
    expect(state.authority.comparisons[0].variant.experiment.id).toBe("script-variant");
    expect(validateStudyDefinition(state.authority.studies[0].definition)).toMatchObject({ ok: true });
    expect(state.authority.studies[0].deterministicSeed).toBe(42);
    expect(state.authority.exports).toEqual([
      expect.objectContaining({ id: "script-pack", kind: "lab-pack", status: "prepared" }),
    ]);
    expect(state.authority.exports[0].contentHash).toMatch(/^fnv1a32:/);
    expect(state.authority.checkpoints).toHaveLength(1);
    expect(state.authority.reports).toHaveLength(1);
    expect(state.authority.manualScientificHash).not.toBe(state.authority.scriptedScientificHash);
  });

  it("prepares an existing maneuver explicitly without claiming arbitrary runtime execution", async () => {
    const state = { authority: authority(), revision: 0 };
    await executeLabScriptTransaction(compile(fullPreparationSource(), state.authority), state.authority, 0, transaction(state));
    const baselineSnapshotHash = state.authority.baselineCheckpoint.hash;
    const executeSource = `labscript 1;
${units()}
maneuver {action: "execute", id: "script-departure", spacecraftId: "script-craft", bodyId: "${spacecraftBodyId}", coreStep: 0, simulationTime: 0};
export {id: "script-report-export", kind: "report"};
`;

    const result = await executeLabScriptTransaction(
      compile(executeSource, state.authority),
      state.authority,
      1,
      transaction(state),
    );

    expect(result.status).toBe("completed");
    expect(state.authority.baselineCheckpoint.hash).toBe(baselineSnapshotHash);
    expect(state.authority.maneuverPreparations).toEqual([
      expect.objectContaining({
        maneuverId: "script-departure",
        status: "prepared-not-executed",
        reason: expect.stringMatching(/mission executor and exact ignition state/i),
      }),
    ]);
    expect(state.authority.exports.at(-1)).toEqual(expect.objectContaining({
      kind: "report",
      status: "unavailable",
      reason: expect.stringMatching(/no safe mounted document adapter/i),
    }));
  });

  it("rolls back invalid preparation and rejects a stale CAS exactly once", async () => {
    const initial = authority();
    const invalidState = { authority: initial, revision: 0 };
    const invalidCommit = vi.spyOn(transaction(invalidState), "commitAtomically");
    const invalidAdapter: LabScriptTransactionAdapter<LabScriptMissionAuthority> = {
      ...transaction(invalidState),
      commitAtomically: invalidCommit,
    };
    const invalid = await executeLabScriptTransaction(
      compile(fullPreparationSource(9_999), initial),
      initial,
      0,
      invalidAdapter,
    );
    expect(invalid.status).toBe("runtime-failed");
    expect(invalid.error).toMatch(/wetMass/i);
    expect(invalidCommit).not.toHaveBeenCalled();
    expect(invalidState).toEqual({ authority: initial, revision: 0 });

    const staleState = { authority: initial, revision: 1 };
    const staleCommit = vi.spyOn(transaction(staleState), "commitAtomically");
    const staleAdapter: LabScriptTransactionAdapter<LabScriptMissionAuthority> = {
      ...transaction(staleState),
      commitAtomically: staleCommit,
    };
    const stale = await executeLabScriptTransaction(
      compile(fullPreparationSource(), initial),
      initial,
      0,
      staleAdapter,
    );
    expect(stale).toMatchObject({ status: "commit-failed", error: "stale revision" });
    expect(staleCommit).toHaveBeenCalledTimes(1);
    expect(staleState).toEqual({ authority: initial, revision: 1 });
  });

  it("rejects tampered derived artifacts instead of trusting retained hashes", async () => {
    const state = { authority: authority(), revision: 0 };
    await executeLabScriptTransaction(compile(fullPreparationSource(), state.authority), state.authority, 0, transaction(state));
    const tampered = structuredClone(state.authority);
    (tampered.measurements[0] as { unit: string }).unit = "unqualified-furlongs";
    expect(validateLabScriptMissionAuthority(tampered)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/derived scientific artifacts/i),
    });
  });

  it("canonically resequences remove-and-add operations and rejects persisted duplicate sequences", async () => {
    const state = { authority: authority(), revision: 0 };
    await executeLabScriptTransaction(compile(fullPreparationSource(), state.authority), state.authority, 0, transaction(state));

    const addSecond = `labscript 1;
${units()}
maneuver {action: "add", id: "script-arrival", spacecraftId: "script-craft", bodyId: "${spacecraftBodyId}", coreStep: 1, simulationTime: 1, definition: {kind: "impulse", frame: {kind: "local-orbital", primaryBodyId: "${primaryBodyId}"}, label: "Prepared arrival", deltaVelocity: {x: 0, y: 0.02}}};
`;
    await executeLabScriptTransaction(compile(addSecond, state.authority), state.authority, 1, transaction(state));
    expect(state.authority.maneuvers.map(({ id, sequence }) => [id, sequence])).toEqual([
      ["script-departure", 0],
      ["script-arrival", 1],
    ]);

    const removeThenAdd = `labscript 1;
${units()}
maneuver {action: "remove", id: "script-departure", spacecraftId: "script-craft", bodyId: "${spacecraftBodyId}", coreStep: 0, simulationTime: 0};
maneuver {action: "add", id: "script-correction", spacecraftId: "script-craft", bodyId: "${spacecraftBodyId}", coreStep: 2, simulationTime: 2, definition: {kind: "impulse", frame: {kind: "local-orbital", primaryBodyId: "${primaryBodyId}"}, label: "Prepared correction", deltaVelocity: {x: 0, y: 0.03}}};
`;
    const result = await executeLabScriptTransaction(
      compile(removeThenAdd, state.authority),
      state.authority,
      2,
      transaction(state),
    );

    expect(result.status).toBe("completed");
    expect(state.authority.maneuvers.map(({ id, sequence }) => [id, sequence])).toEqual([
      ["script-arrival", 0],
      ["script-correction", 1],
    ]);
    expect(validateLabScriptMissionAuthority(state.authority)).toMatchObject({ ok: true });

    const malformed = structuredClone(state.authority);
    (malformed.maneuvers[1] as { sequence: number }).sequence = 0;
    expect(validateLabScriptMissionAuthority(malformed)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/maneuver sequence|derived scientific artifacts/i),
    });
  });
});
