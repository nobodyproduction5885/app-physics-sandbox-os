import { describe, expect, it } from "vitest";
import {
  DEFAULT_SIMULATION_DEFINITION,
  createSimulationSnapshot,
  type SimulationDefinition,
} from "../../simulation/core";
import {
  MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
  hashMissionCheckpoint,
  hashMissionExecutionResult,
  hashMissionSchedule,
  validateMissionExecutionCheckpoint,
  validateMissionExecutionInput,
  validateMissionExecutionResult,
  type MissionExecutionCheckpoint,
  type MissionExecutionInput,
  type MissionExecutionResult,
  type ScheduledMissionCommand,
} from "./executionContracts";
import { MissionExecutionMachine } from "./missionExecutionMachine";
import { executeMissionSynchronously } from "./missionExecutor";

describe("mission execution trust contracts", () => {
  it("authoritatively parses every scheduled SimulationCommand and rejects unknown nested fields", () => {
    const input = executionInput([scheduledCommand()]);
    const malformed = {
      ...input,
      commands: [{
        ...input.commands[0],
        command: { ...input.commands[0].command, unknown: true },
      }],
    };
    expect(validateMissionExecutionInput(malformed)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/missing or unknown keys/u),
    });
  });

  it("recomputes the exact schedule hash after authoritative command parsing", () => {
    const command = scheduledCommand();
    const input = executionInput([command]);
    expect(validateMissionExecutionInput(input)).toMatchObject({ ok: true });
    expect(validateMissionExecutionInput({ ...input, scheduleHash: hashMissionSchedule([]) })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/schedule hash/u),
    });
  });

  it("replays checkpoints from the baseline and rejects a self-rehashed forged snapshot", () => {
    const input = executionInput([scheduledCommand()], 4);
    const machine = new MissionExecutionMachine(input);
    const checkpoint = machine.advanceChunk(2).checkpoint;
    expect(validateMissionExecutionCheckpoint(checkpoint, input)).toEqual({ ok: true, value: checkpoint });

    const forgedWithoutHash = {
      ...checkpoint,
      snapshot: {
        ...checkpoint.snapshot,
        bodies: checkpoint.snapshot.bodies.map((body, index) => index === 0
          ? { ...body, position: { ...body.position, x: body.position.x + 0.25 } }
          : body),
      },
    };
    const forged = rehashCheckpoint(forgedWithoutHash);
    expect(validateMissionExecutionCheckpoint(forged)).toMatchObject({ ok: true });
    expect(validateMissionExecutionCheckpoint(forged, input)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/replay verification.*snapshot/u),
    });
  });

  it("rejects a self-rehashed applied-node prefix that differs from the exact schedule", () => {
    const input = executionInput([scheduledCommand()], 4);
    const checkpoint = new MissionExecutionMachine(input).advanceChunk(1).checkpoint;
    const forged = rehashCheckpoint({ ...checkpoint, appliedNodeIds: ["node:forged"] });
    expect(validateMissionExecutionCheckpoint(forged)).toMatchObject({ ok: true });
    expect(validateMissionExecutionCheckpoint(forged, input)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/applied command or node IDs/u),
    });
  });

  it("binds result identity, timestamps, and nested checkpoint authority into the result hash", () => {
    const input = executionInput([scheduledCommand()], 4);
    const controller = new AbortController();
    controller.abort();
    const result = executeMissionSynchronously(input, {
      signal: controller.signal,
      now: () => "2026-08-16T00:00:00.000Z",
    });
    expect(validateMissionExecutionResult(result, input)).toMatchObject({ ok: true });
    expect(validateMissionExecutionResult({ ...result, id: "mission-execution:forged" })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/result hash/u),
    });

    const otherInput = {
      ...input,
      executionId: "mission-execution:other",
      missionPlanId: "mission:other",
      missionDefinitionHash: "fnv1a32:other-mission",
      sourceHash: "fnv1a32:other-source",
    };
    const foreignCheckpoint = new MissionExecutionMachine(otherInput).createCheckpoint();
    const forged = rehashResult({ ...result, checkpoint: foreignCheckpoint });
    expect(validateMissionExecutionResult(forged)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/checkpoint does not match.*authority|checkpoint.*enclosing result/u),
    });
  });

  it("retains exact prediction, execution, and constraint reliability with strict semantic validation", () => {
    const base = executionInput([], 2);
    const input: MissionExecutionInput = {
      ...base,
      predictions: [
        prediction("prediction:exact", "exact-metric", 10, "exact-discrete-state"),
        prediction("prediction:analytical", "analytical-metric", 20, "analytical-estimate"),
        prediction("prediction:missing", "missing-metric", 30, "analytical-estimate"),
        prediction("prediction:outside", "outside-metric", 40, "outside-reliable-conditions"),
      ],
      constraints: [{
        id: "constraint:exact",
        metric: "constraint-metric",
        unitId: "ratio",
        operator: "greater-than-or-equal",
        threshold: 4,
      }],
    };
    const result = executeMissionSynchronously(input, {
      now: () => "2026-08-16T00:00:00.000Z",
      collectMeasurements: () => [
        measurement("exact-metric", 12, "numerical-estimate"),
        measurement("analytical-metric", 21, "numerical-estimate"),
        measurement("outside-metric", 41, "exact-discrete-state"),
        measurement("constraint-metric", 5, "exact-discrete-state"),
      ],
    });

    expect(result.evidence).toEqual([
      expect.objectContaining({
        predictionId: "prediction:exact",
        predictionReliability: "exact-discrete-state",
        executionReliability: "numerical-estimate",
        status: "available",
      }),
      expect.objectContaining({
        predictionId: "prediction:analytical",
        predictionReliability: "analytical-estimate",
        executionReliability: "numerical-estimate",
        status: "available",
      }),
      expect.objectContaining({
        predictionId: "prediction:missing",
        predictionReliability: "analytical-estimate",
        executionReliability: "unavailable",
        status: "unavailable",
      }),
      expect.objectContaining({
        predictionId: "prediction:outside",
        predictionReliability: "outside-reliable-conditions",
        executionReliability: "exact-discrete-state",
        status: "outside-reliable-conditions",
      }),
    ]);
    expect(result.constraints).toEqual([expect.objectContaining({
      constraintId: "constraint:exact",
      measurementReliability: "exact-discrete-state",
      status: "available",
      satisfied: true,
    })]);
    expect(validateMissionExecutionResult(result, input)).toMatchObject({ ok: true });
    expect(hashMissionExecutionResult({
      ...result,
      evidence: [{ ...result.evidence[0], executionReliability: "exact-discrete-state" }, ...result.evidence.slice(1)],
    })).not.toBe(result.resultHash);
    expect(hashMissionExecutionResult({
      ...result,
      constraints: [{ ...result.constraints[0], measurementReliability: "numerical-estimate" }],
    })).not.toBe(result.resultHash);

    const unknownKey = rehashResult({
      ...result,
      evidence: [{ ...result.evidence[0], unknown: true }, ...result.evidence.slice(1)],
    } as unknown as MissionExecutionResult);
    expect(validateMissionExecutionResult(unknownKey)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/scientific evidence/u),
    });
    const contradictoryReliability = rehashResult({
      ...result,
      evidence: [{ ...result.evidence[0], executionReliability: "unavailable" }, ...result.evidence.slice(1)],
    });
    expect(validateMissionExecutionResult(contradictoryReliability)).toMatchObject({ ok: false });
    const contradictoryConstraint = rehashResult({
      ...result,
      constraints: [{ ...result.constraints[0], measurementReliability: "outside-reliable-conditions" }],
    });
    expect(validateMissionExecutionResult(contradictoryConstraint)).toMatchObject({ ok: false });
  });
});

function prediction(
  id: string,
  metric: string,
  value: number,
  reliability: MissionExecutionInput["predictions"][number]["reliability"],
): MissionExecutionInput["predictions"][number] {
  return { id, metric, unitId: "ratio", frameId: "simulation-frame", bodyIds: [], value, reliability };
}

function measurement(
  metric: string,
  value: number,
  reliability: MissionExecutionInput["predictions"][number]["reliability"],
) {
  return { metric, unitId: "ratio", frameId: "simulation-frame", bodyIds: [], value, reliability };
}

function executionInput(commands: readonly ScheduledMissionCommand[], targetCoreStep = 2): MissionExecutionInput {
  const definition = simulationDefinition();
  return {
    schemaVersion: MISSION_EXECUTION_INPUT_SCHEMA_VERSION,
    executionId: "mission-execution:contract",
    missionPlanId: "mission:contract",
    missionDefinitionHash: "fnv1a32:mission",
    sourceHash: "fnv1a32:source",
    unitSystemHash: "fnv1a32:units",
    compilerVersion: "mission-compiler:test",
    scheduleHash: hashMissionSchedule(commands),
    initialDefinition: definition,
    initialSnapshot: createSimulationSnapshot(definition),
    initialLogicalStep: 0,
    targetCoreStep,
    commands,
    predictions: [],
    constraints: [],
  };
}

function scheduledCommand(): ScheduledMissionCommand {
  return {
    nodeId: "node:timestep",
    coreStep: 0,
    simulationTime: 0,
    sequence: 0,
    command: { id: "command:timestep", type: "set-timestep", timestep: 0.05 },
  };
}

function simulationDefinition(): SimulationDefinition {
  return {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "mission-contract-model",
    bodies: [{
      id: "vehicle",
      mass: 1_000,
      radius: 0.1,
      position: { x: 0, y: 0 },
      velocity: { x: 1, y: 0 },
    }],
    forceModel: { gravity: { kind: "gravity", strength: 0, exponent: 2, softening: 0 } },
    collisionPolicy: { type: "pass-through" },
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 0.1, substeps: 1 },
  };
}

function rehashCheckpoint(
  checkpoint: Omit<MissionExecutionCheckpoint, "hash"> | MissionExecutionCheckpoint,
): MissionExecutionCheckpoint {
  const { hash, ...withoutHash } = checkpoint as MissionExecutionCheckpoint;
  void hash;
  return { ...withoutHash, hash: hashMissionCheckpoint(withoutHash) };
}

function rehashResult(
  result: Omit<MissionExecutionResult, "resultHash"> | MissionExecutionResult,
): MissionExecutionResult {
  const { resultHash, ...withoutHash } = result as MissionExecutionResult;
  void resultHash;
  return { ...withoutHash, resultHash: hashMissionExecutionResult(withoutHash) };
}
