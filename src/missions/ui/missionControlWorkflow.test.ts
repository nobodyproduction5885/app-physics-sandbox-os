import { describe, expect, it } from "vitest";
import { hashMissionSchedule } from "../execution";
import {
  EARTH_TRANSFER_TIMESTEP_SECONDS,
  branchEarthTransferMissionFromExecution,
  createEarthTransferOptimizationDefinition,
  executeEarthFiniteBurnMission,
  executeEarthTransferMission,
  planEarthFiniteBurnMission,
  planEarthTransferMission,
  promoteEarthTransferOptimizationCandidate,
  runEarthTransferOptimization,
  runEarthTransferUncertainty,
  validatePlannedEarthTransferMission,
} from "./missionControlWorkflow";

const input = {
  initialRadiusKilometres: 7_000,
  targetRadiusKilometres: 42_164,
  wetMassKilograms: 10_000,
  dryAndPayloadMassKilograms: 3_000,
  specificImpulseSeconds: 450
};

describe("mounted Mission Control Earth-transfer workflow", () => {
  it("plans the canonical Earth Hohmann case with explicit ideal assumptions", () => {
    const plan = planEarthTransferMission(input, "execution:reference");
    expect(plan.transfer.firstBurnDeltaV).toBeCloseTo(2.33679, 4);
    expect(plan.transfer.secondBurnDeltaV).toBeCloseTo(1.43393, 4);
    expect(plan.transfer.transferTime).toBeCloseTo(19_178.16, 0);
    expect(plan.firstBurn.status).toBe("available");
    expect(plan.secondBurn.status).toBe("available");
    expect(plan.executionInput.commands).toHaveLength(2);
    expect(plan.executionInput.predictions.map((entry) => entry.metric)).toEqual([
      "mission-duration",
      "arrival-radius",
      "periapsis-radius",
      "apoapsis-radius",
      "total-delta-v",
      "final-mass",
      "propellant-used"
    ]);
    expect(plan.executionInput.constraints).toHaveLength(4);
    expect(plan.executionInput.targetCoreStep * EARTH_TRANSFER_TIMESTEP_SECONDS)
      .toBe(plan.scheduledArrivalTimeSeconds);
    expect(Math.abs(plan.timingDiscretizationSeconds)).toBeLessThanOrEqual(EARTH_TRANSFER_TIMESTEP_SECONDS / 2);
    expect(plan.assumptions.join(" ")).toMatch(/two-body|ideal rocket equation|fixed microstep/i);
  });

  it("executes both impulses deterministically and retains replay, event, and propellant evidence", async () => {
    const plan = planEarthTransferMission(input, "execution:deterministic");
    const now = () => "2026-08-16T00:00:00.000Z";
    const first = await executeEarthTransferMission(plan, { now });
    const second = await executeEarthTransferMission(plan, { now });

    expect(first.execution.status).toBe("completed");
    expect(first.execution.appliedNodeIds).toEqual(["maneuver:departure", "maneuver:arrival"]);
    expect(first.execution.ledger).toHaveLength(2);
    expect(first.execution.events.filter((event) => event.type === "impulse")).toHaveLength(2);
    expect(first.execution.snapshot.time).toBe(plan.scheduledArrivalTimeSeconds);
    expect(first.execution.replayHash).toBe(second.execution.replayHash);
    expect(first.execution.resultHash).toBe(second.execution.resultHash);
    expect(first.finalMassKilograms).toBeCloseTo(plan.secondBurn.finalMassKilograms!, 9);
    expect(first.propellantUsedKilograms).toBeCloseTo(
      input.wetMassKilograms - plan.secondBurn.finalMassKilograms!,
      9
    );
    expect(first.finalRadiusKilometres).not.toBeNull();
    expect(Math.abs(first.radiusErrorKilometres!)).toBeLessThan(250);
    expect(first.execution.evidence[0]).toMatchObject({
      metric: "mission-duration",
      status: "available",
      absoluteError: 0
    });
    expect(first.execution.evidence).toEqual(expect.arrayContaining([
      expect.objectContaining({ metric: "arrival-radius", status: "available" }),
      expect.objectContaining({ metric: "periapsis-radius", status: "available" }),
      expect.objectContaining({ metric: "apoapsis-radius", status: "available" }),
      expect.objectContaining({ metric: "total-delta-v", status: "available", absoluteError: expect.any(Number) }),
      expect.objectContaining({ metric: "final-mass", status: "available", absoluteError: expect.any(Number) }),
      expect.objectContaining({ metric: "propellant-used", status: "available", absoluteError: expect.any(Number) })
    ]));
    expect(first.execution.constraints).toHaveLength(4);
    expect(first.execution.constraints.every((constraint) => constraint.status === "available"))
      .toBe(true);
    expect(first.execution.constraints.every((constraint) => constraint.satisfied)).toBe(true);
  });

  it("plans, validates, executes, and replays the canonical lowering transfer with reversed impulses", async () => {
    const loweringInput = {
      ...input,
      initialRadiusKilometres: 42_164,
      targetRadiusKilometres: 7_000,
    };
    const plan = planEarthTransferMission(loweringInput, "execution:lowering");
    const [departure, arrival] = plan.executionInput.commands;
    expect(plan.transfer).toMatchObject({
      firstBurnDeltaV: expect.closeTo(1.4339313757319383, 12),
      secondBurnDeltaV: expect.closeTo(2.3367956598599138, 12),
      totalDeltaV: expect.closeTo(3.770727035591852, 12),
      transferTime: expect.closeTo(19_178.155211286077, 8),
    });
    expect(departure.command.type).toBe("apply-propulsive-impulse");
    expect(arrival.command.type).toBe("apply-propulsive-impulse");
    if (departure.command.type !== "apply-propulsive-impulse" ||
        arrival.command.type !== "apply-propulsive-impulse") return;
    expect(departure.command.deltaVelocity).toEqual({
      x: 0,
      y: -plan.transfer.firstBurnDeltaV,
    });
    expect(arrival.command.deltaVelocity).toEqual({
      x: 0,
      y: plan.transfer.secondBurnDeltaV,
    });
    expect(validatePlannedEarthTransferMission(plan)).toEqual({ ok: true, value: plan });

    const now = () => "2026-08-16T00:00:00.000Z";
    const first = await executeEarthTransferMission(plan, { now });
    const replay = await executeEarthTransferMission(plan, { now });
    expect(first.execution.status).toBe("completed");
    expect(first.execution.appliedCommandIds).toEqual([
      departure.command.id,
      arrival.command.id,
    ]);
    expect(first.execution.ledger.map((entry) => entry.commandId)).toEqual(
      first.execution.appliedCommandIds,
    );
    expect(first.execution.events.filter((event) => event.type === "impulse").map((event) => ({
      time: event.simulationTime,
      deltaVelocity: event.measurements.deltaVelocity,
    }))).toEqual([
      { time: 0, deltaVelocity: plan.transfer.firstBurnDeltaV },
      { time: plan.scheduledArrivalTimeSeconds, deltaVelocity: plan.transfer.secondBurnDeltaV },
    ]);
    expect(first.finalRadiusKilometres).not.toBeNull();
    expect(Math.abs(first.radiusErrorKilometres!)).toBeLessThan(250);
    expect(first.execution.replayHash).toBe(replay.execution.replayHash);
    expect(first.execution.resultHash).toBe(replay.execution.resultHash);

    const reversedDeparture = {
      ...departure,
      command: {
        ...departure.command,
        deltaVelocity: { x: 0, y: plan.transfer.firstBurnDeltaV },
      },
    };
    const forgedCommands = [reversedDeparture, arrival];
    const forged = {
      ...plan,
      executionInput: {
        ...plan.executionInput,
        commands: forgedCommands,
        scheduleHash: hashMissionSchedule(forgedCommands),
      },
    };
    expect(validatePlannedEarthTransferMission(forged)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/direction is contradictory/i),
    });
  });

  it("compiles and executes a qualified bounded finite burn through the authoritative core", async () => {
    const plan = planEarthFiniteBurnMission(input, {
      maximumThrustNewtons: 500_000,
      throttle: 0.5,
      durationSeconds: 40,
    }, "execution:finite", "mission-plan:finite");
    expect(plan.engine.maximumThrust).toMatchObject({
      value: 500_000,
      dimension: "force",
      unitId: "si.newton",
    });
    expect(plan.maneuver).toMatchObject({
      kind: "finite-burn",
      throttle: 0.5,
      duration: 40,
      frame: { kind: "local-orbital", primaryBodyId: "earth" },
    });
    expect(plan.compiled.commands).toHaveLength(1);
    expect(plan.compiled.commands[0].command.type).toBe("start-finite-burn");
    expect(plan.compiled.ledger[0]).toMatchObject({
      kind: "finite-burn",
      startCoreStep: 0,
      endCoreStepExclusive: 2,
    });

    const evidence = await executeEarthFiniteBurnMission(plan, {
      now: () => "2026-08-16T00:00:00.000Z",
    });
    expect(evidence.execution.status).toBe("completed");
    expect(evidence.execution.ledger).toEqual([
      expect.objectContaining({ nodeId: plan.maneuver.id, phase: "burn-start" }),
    ]);
    expect(evidence.finalCheckpointHash).toMatch(/^fnv1a32:/);
    expect(evidence.execution.replayHash).toMatch(/^fnv1a32:/);
    expect(evidence.replayVerified).toBe(true);
    expect(evidence.finalMassKilograms).toBeCloseTo(plan.compiled.ledger[0].finalMass, 9);
    expect(evidence.propellantUsedKilograms).toBeCloseTo(plan.compiled.ledger[0].propellantUsed, 9);
    expect(evidence.execution.snapshot.activeFiniteBurns).toEqual([]);
  });

  it("rejects unqualified throttle and non-aligned finite-burn timing", () => {
    expect(() => planEarthFiniteBurnMission(input, {
      maximumThrustNewtons: 500_000,
      throttle: 0.05,
      durationSeconds: 40,
    })).toThrow(/throttle/i);
    expect(() => planEarthFiniteBurnMission(input, {
      maximumThrustNewtons: 500_000,
      throttle: 0.5,
      durationSeconds: 21,
    })).toThrow(/align exactly/i);
  });

  it("creates a deep-independent branch from exact retained execution evidence", async () => {
    const source = planEarthTransferMission(input, "execution:branch-source");
    const evidence = await executeEarthTransferMission(source, {
      now: () => "2026-08-16T00:00:00.000Z",
    });
    const sourceBefore = JSON.stringify(source);
    const branch = branchEarthTransferMissionFromExecution(source, evidence, "mission-plan:branch-1");
    expect(branch).toMatchObject({
      id: "mission-plan:branch-1",
      kind: "retained-execution",
      sourceResultHash: evidence.execution.resultHash,
      candidateId: null,
    });
    expect(branch.plan.executionInput.missionPlanId).toBe("mission-plan:branch-1");
    expect(branch.plan.executionInput.commands[0].command.id)
      .not.toBe(source.executionInput.commands[0].command.id);
    expect(JSON.stringify(source)).toBe(sourceBefore);
    expect(branch.plan).not.toBe(source);
  });

  it("cancels without losing a compatible resume checkpoint", async () => {
    const plan = planEarthTransferMission(input, "execution:resume");
    const controller = new AbortController();
    controller.abort();
    const cancelled = await executeEarthTransferMission(plan, { signal: controller.signal });
    expect(cancelled.execution).toMatchObject({ status: "cancelled", checkpoint: { nextCommandIndex: 0 } });

    const resumed = await executeEarthTransferMission(plan, { resume: cancelled.execution.checkpoint! });
    expect(resumed.execution.status).toBe("completed");
    expect(resumed.execution.appliedCommandIds).toHaveLength(2);
  });

  it("fails closed when propellant cannot satisfy both ideal burns", () => {
    expect(() => planEarthTransferMission({
      ...input,
      wetMassKilograms: 1_000,
      dryAndPayloadMassKilograms: 900,
      specificImpulseSeconds: 300
    })).toThrow(/exceeds the available ideal delta-v|exceeds the remaining ideal delta-v/i);
    expect(() => planEarthTransferMission({
      ...input,
      targetRadiusKilometres: input.initialRadiusKilometres,
    })).toThrow(/distinct initial and target radii/i);
  });

  it("orders seeded uncertainty identically across pool sizes and resumes a cancelled definition", async () => {
    const plan = planEarthTransferMission(input, "execution:uncertainty");
    const now = () => "2026-08-16T00:00:00.000Z";
    const single = await runEarthTransferUncertainty(plan, { workerCount: 1, now });
    const parallel = await runEarthTransferUncertainty(plan, { workerCount: 4, now });
    const bounded = await runEarthTransferUncertainty(plan, {
      workerCount: 2,
      uncertaintySampleCount: 12,
      now,
    });
    expect(bounded.samples).toHaveLength(12);
    expect(single.samples.map((sample) => ({
      index: sample.sampleIndex,
      values: sample.values,
      status: sample.status,
      replayHash: sample.replayHash,
      metrics: sample.metrics
    }))).toEqual(parallel.samples.map((sample) => ({
      index: sample.sampleIndex,
      values: sample.values,
      status: sample.status,
      replayHash: sample.replayHash,
      metrics: sample.metrics
    })));

    const controller = new AbortController();
    controller.abort();
    const cancelled = await runEarthTransferUncertainty(plan, { workerCount: 2, signal: controller.signal, now });
    expect(cancelled).toMatchObject({ cancelled: true, samples: [] });
    const resumed = await runEarthTransferUncertainty(plan, {
      workerCount: 2,
      now,
      runId: "earth-transfer-resume",
      resumeUncertainty: cancelled,
    });
    expect(resumed.cancelled).toBe(false);
    expect(resumed.samples).toHaveLength(8);
    expect(resumed.id).toBe("uncertainty-result:earth-transfer-resume");
  }, 15_000);

  it("runs a bounded-grid optimization and discloses nondominated results without a global claim", async () => {
    const plan = planEarthTransferMission(input, "execution:optimization");
    const result = await runEarthTransferOptimization(plan, {
      workerCount: 4,
      now: () => "2026-08-16T00:00:00.000Z"
    });
    expect(result).toMatchObject({
      cancelled: false,
      totalCandidateCount: 5,
      searchCompleteness: "bounded-grid-exhaustive",
      globalOptimalityClaim: false
    });
    expect(result.candidates).toHaveLength(5);
    expect(result.candidates.every((candidate) => candidate.feasible === true)).toBe(true);
    expect(result.paretoCandidateIds.length).toBeGreaterThan(0);
  });

  it("promotes only an exact feasible candidate into an independent provenance-bound branch", async () => {
    const source = planEarthTransferMission(input, "execution:promotion");
    const now = () => "2026-08-16T00:00:00.000Z";
    const definition = createEarthTransferOptimizationDefinition(source, now());
    const result = await runEarthTransferOptimization(source, {
      workerCount: 2,
      now,
      optimizationDefinition: definition,
    });
    const candidate = result.candidates.find((entry) => entry.status === "completed" && entry.feasible);
    expect(candidate).toBeDefined();
    const sourceBefore = JSON.stringify(source);
    const branch = promoteEarthTransferOptimizationCandidate({
      sourcePlan: source,
      definition,
      result,
      candidateId: candidate!.candidateId,
      newMissionPlanId: "mission-plan:promoted-1",
    });
    expect(branch).toMatchObject({
      id: "mission-plan:promoted-1",
      kind: "optimization-candidate",
      candidateId: candidate!.candidateId,
      sourceResultHash: result.resultHash,
      promotionEvidence: {
        globalOptimalityClaim: false,
        candidateHash: candidate!.candidateHash,
      },
    });
    expect(branch.plan.transfer.firstBurnDeltaV)
      .toBe(candidate!.values["departure-delta-v"].value);
    expect(branch.plan.executionInput.missionPlanId).toBe(branch.id);
    expect(JSON.stringify(source)).toBe(sourceBefore);
  });

  it("assigns caller-scoped study result, generation, and session identities without changing deterministic definitions", async () => {
    const plan = planEarthTransferMission(input, "execution:identity");
    const now = () => "2026-08-16T00:00:00.000Z";
    const first = await runEarthTransferOptimization(plan, { workerCount: 1, now, runId: "run:first" });
    const second = await runEarthTransferOptimization(plan, { workerCount: 1, now, runId: "run:second" });
    expect(first.id).toBe("optimization-result:run:first");
    expect(second.id).toBe("optimization-result:run:second");
    expect(first.definitionHash).toBe(second.definitionHash);
    expect(first.candidates.map((candidate) => candidate.executionId))
      .not.toEqual(second.candidates.map((candidate) => candidate.executionId));
  });
});
