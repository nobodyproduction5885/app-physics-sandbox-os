import { describe, expect, it } from "vitest";
import { createSimulationSnapshot, DEFAULT_SIMULATION_DEFINITION, type SimulationDefinition } from "../simulation/core";
import {
  compileManeuverSchedule,
  hashManeuverCompilerScientificInputs,
  type ManeuverCompilerInput,
} from "./compiler";
import { scheduleFiniteBurn } from "./finiteBurn";
import { resolveManeuverVector } from "./frames";
import { MANEUVER_NODE_SCHEMA_VERSION, type ManeuverNode, validateManeuverNode } from "./maneuverNode";

const unitContextHash = "fnv1a32:01234567";

type UncommittedCompilerInput = Omit<ManeuverCompilerInput, "scientificInputHash">;

function commitScientificInputs(input: UncommittedCompilerInput): ManeuverCompilerInput {
  return { ...input, scientificInputHash: hashManeuverCompilerScientificInputs(input) };
}

function fixture(): { definition: SimulationDefinition; snapshot: ReturnType<typeof createSimulationSnapshot> } {
  const definition: SimulationDefinition = {
    ...DEFAULT_SIMULATION_DEFINITION,
    id: "maneuver-fixture",
    runtime: { ...DEFAULT_SIMULATION_DEFINITION.runtime, timestep: 1, substeps: 2 },
    bodies: [
      { id: "primary", mass: 1_000_000, radius: 1, position: { x: 0, y: 0 }, velocity: { x: 0, y: 0 }, fixed: true },
      { id: "vehicle", mass: 1_000, radius: 0.1, position: { x: 10, y: 0 }, velocity: { x: 0, y: 1 } },
    ],
  };
  return { definition, snapshot: createSimulationSnapshot(definition, [], { time: 125, step: 500 }) };
}

function impulse(overrides: Partial<ManeuverNode> = {}): ManeuverNode {
  return {
    schemaVersion: MANEUVER_NODE_SCHEMA_VERSION,
    id: "node-1",
    spacecraftId: "craft-1",
    bodyId: "vehicle",
    sequence: 0,
    simulationTime: 125,
    coreStep: 500,
    unitContextHash,
    frame: { kind: "local-orbital", primaryBodyId: "primary" },
    label: "Prograde impulse",
    kind: "impulse",
    deltaVelocity: { x: 0, y: 1 },
    ...overrides,
  } as ManeuverNode;
}

function finiteBurn(overrides: Partial<ManeuverNode> = {}): ManeuverNode {
  return {
    schemaVersion: MANEUVER_NODE_SCHEMA_VERSION,
    id: "node-2",
    spacecraftId: "craft-1",
    bodyId: "vehicle",
    sequence: 1,
    simulationTime: 125,
    coreStep: 500,
    unitContextHash,
    frame: { kind: "local-orbital", primaryBodyId: "primary" },
    label: "Radial finite burn",
    kind: "finite-burn",
    direction: { x: 1, y: 0 },
    throttle: 0.5,
    duration: 10,
    ...overrides,
  } as ManeuverNode;
}

describe("deterministic maneuver compilation", () => {
  it("strictly validates nodes and rejects unsafe additions", () => {
    expect(validateManeuverNode(impulse())).toMatchObject({ ok: true });
    expect(validateManeuverNode({ ...impulse(), unexpected: true })).toMatchObject({ ok: false, error: expect.stringMatching(/unsupported/i) });
    expect(validateManeuverNode({ ...impulse(), deltaVelocity: { x: 0, y: 0 } })).toMatchObject({ ok: false });
  });

  it("resolves local radial/tangential vectors at the exact ignition state", () => {
    const { snapshot } = fixture();
    expect(resolveManeuverVector({ kind: "local-orbital", primaryBodyId: "primary" }, { x: 2, y: 3 }, "vehicle", snapshot)).toMatchObject({
      inertialVector: { x: 2, y: 3 },
      resolvedAtSimulationTime: 125,
      resolvedAtCoreStep: 500,
      explanation: expect.stringMatching(/fixed inertial vector at ignition/i),
    });
  });

  it("requires exact microstep alignment rather than silently snapping burn duration", () => {
    expect(scheduleFiniteBurn({ duration: 10, startStep: 500, startTime: 125, timestep: 1, substeps: 2 })).toMatchObject({ microstepCount: 20, endStepExclusive: 520, endTime: 135 });
    expect(() => scheduleFiniteBurn({ duration: 10.1, startStep: 500, startTime: 125, timestep: 1, substeps: 2 })).toThrow(/align exactly/i);
  });

  it("compiles atomic impulse mass and core-owned finite-burn boundaries deterministically", () => {
    const { definition, snapshot } = fixture();
    const finite = finiteBurn({
      coreStep: 501,
      simulationTime: 125.5,
      frame: { kind: "inertial" },
    });
    const finiteSnapshot = createSimulationSnapshot(definition, [], { time: 125.5, step: 501 });
    const input = commitScientificInputs({
      missionPlanId: "mission-1",
      missionDefinitionHash: "fnv1a32:abcdef12",
      executionId: "execution-1",
      definition,
      cursor: { coreStep: 500, simulationTime: 125 },
      maneuvers: [finite, impulse()],
      spacecraft: [{ spacecraftId: "craft-1", bodyId: "vehicle", dryAndPayloadMass: 700, maximumThrust: 20, specificImpulseSimulationTime: 300, standardGravity: 9.80665, minimumThrottle: 0.1, maximumContinuousBurnDuration: 1_000, unitContextHash }],
      ignitionSnapshots: { "node-1": snapshot, "node-2": finiteSnapshot },
    });
    const first = compileManeuverSchedule(input);
    const second = compileManeuverSchedule(input);
    expect(first).toEqual(second);
    expect(first.commands.map((entry) => entry.command.type)).toEqual(["apply-propulsive-impulse", "start-finite-burn"]);
    expect(first.commands[0].command).toMatchObject({ postBurnMass: expect.any(Number), deltaVelocity: { x: 0, y: 1 } });
    expect(first.commands[1].command).toMatchObject({ burn: { startStep: 501, endStepExclusive: 521, inertialThrust: { x: 10, y: 0 } } });
    expect(first.scientificInputHash).toBe(input.scientificInputHash);
    expect(first.ledger).toEqual([
      expect.objectContaining({ nodeId: "node-1", kind: "impulse", propellantUsed: expect.any(Number), idealDeltaV: 1 }),
      expect.objectContaining({ nodeId: "node-2", kind: "finite-burn", endCoreStepExclusive: 521, propellantUsed: expect.any(Number) }),
    ]);
  });

  it("rejects missing ignition states, incompatible units, overlap, and propellant exhaustion", () => {
    const { definition, snapshot } = fixture();
    const finite = finiteBurn({ id: "node-1", sequence: 0, throttle: 1 });
    const base: UncommittedCompilerInput = {
      missionPlanId: "mission-1", missionDefinitionHash: "fnv1a32:abcdef12", executionId: "execution-1", definition,
      cursor: { coreStep: 500, simulationTime: 125 },
      maneuvers: [finite], spacecraft: [{ spacecraftId: "craft-1", bodyId: "vehicle", dryAndPayloadMass: 999.99, maximumThrust: 20_000, specificImpulseSimulationTime: 300, standardGravity: 9.80665, minimumThrottle: 0.1, maximumContinuousBurnDuration: 1_000, unitContextHash }],
      ignitionSnapshots: { "node-1": snapshot },
    };
    expect(() => compileManeuverSchedule(commitScientificInputs({ ...base, ignitionSnapshots: {} }))).toThrow(/ignition snapshot/i);
    expect(() => compileManeuverSchedule(commitScientificInputs({ ...base, spacecraft: [{ ...base.spacecraft[0], unitContextHash: "other" }] }))).toThrow(/unit context/i);
    expect(() => compileManeuverSchedule(commitScientificInputs(base))).toThrow(/mass floor/i);
    expect(() => compileManeuverSchedule(commitScientificInputs({ ...base, cursor: { coreStep: 501, simulationTime: 125 } }))).toThrow(/behind the execution cursor/i);
    expect(() => compileManeuverSchedule(commitScientificInputs({ ...base, spacecraft: [{ ...base.spacecraft[0], dryAndPayloadMass: 700, minimumThrottle: 0.9 }], maneuvers: [finiteBurn({ id: "node-1", sequence: 0, throttle: 0.5 })] }))).toThrow(/minimum/i);
  });

  it("rejects same-step stale ignition states before compiling any command", () => {
    const { definition, snapshot } = fixture();
    const base: Omit<UncommittedCompilerInput, "maneuvers"> = {
      missionPlanId: "mission-1",
      missionDefinitionHash: "fnv1a32:abcdef12",
      executionId: "execution-1",
      definition,
      cursor: { coreStep: 500, simulationTime: 125 },
      spacecraft: [{ spacecraftId: "craft-1", bodyId: "vehicle", dryAndPayloadMass: 700, maximumThrust: 20, specificImpulseSimulationTime: 300, standardGravity: 9.80665, minimumThrottle: 0.1, maximumContinuousBurnDuration: 1_000, unitContextHash }],
      ignitionSnapshots: { "node-1": snapshot, "node-2": snapshot },
    };

    expect(() => compileManeuverSchedule(commitScientificInputs({
      ...base,
      maneuvers: [impulse(), finiteBurn()],
    }))).toThrow(/shares a core step|stale/i);
    expect(() => compileManeuverSchedule(commitScientificInputs({
      ...base,
      maneuvers: [impulse(), impulse({ id: "node-2", sequence: 1 })],
    }))).toThrow(/shares a core step|stale/i);

    const duringBurn = createSimulationSnapshot(definition, [], { time: 130, step: 510 });
    expect(() => compileManeuverSchedule(commitScientificInputs({
      ...base,
      maneuvers: [
        finiteBurn({ id: "node-1", sequence: 0 }),
        impulse({ id: "node-2", sequence: 1, coreStep: 510, simulationTime: 130 }),
      ],
      ignitionSnapshots: { "node-1": snapshot, "node-2": duringBurn },
    }))).toThrow(/overlaps an earlier finite burn/i);
  });

  it("fails closed when mission-bound scientific inputs drift", () => {
    const { definition, snapshot } = fixture();
    const committed = commitScientificInputs({
      missionPlanId: "mission-1",
      missionDefinitionHash: "fnv1a32:abcdef12",
      executionId: "execution-1",
      definition,
      cursor: { coreStep: 500, simulationTime: 125 },
      maneuvers: [impulse()],
      spacecraft: [{ spacecraftId: "craft-1", bodyId: "vehicle", dryAndPayloadMass: 700, maximumThrust: 20, specificImpulseSimulationTime: 300, standardGravity: 9.80665, minimumThrottle: 0.1, maximumContinuousBurnDuration: 1_000, unitContextHash }],
      ignitionSnapshots: { "node-1": snapshot },
    });

    expect(() => compileManeuverSchedule({
      ...committed,
      missionDefinitionHash: "fnv1a32:changed",
    })).toThrow(/scientific input hash/i);
    expect(() => compileManeuverSchedule(commitScientificInputs({
      ...committed,
      maneuvers: [impulse({ coreStep: 501, simulationTime: 125 })],
    }))).toThrow(/causally aligned/i);
  });
});
