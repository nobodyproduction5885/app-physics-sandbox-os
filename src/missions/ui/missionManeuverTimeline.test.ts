import { describe, expect, it } from "vitest";
import { hashCanonical } from "../../simulation/replay";
import { validateMissionPlanDocument } from "../model";
import { hashMissionSchedule, validateMissionExecutionInput } from "../execution";
import {
  branchEarthTransferMissionFromExecution,
  executeEarthTransferMission,
  hashEarthTransferScientificDefinition,
  planEarthTransferMission,
  validatePlannedEarthTransferMission,
} from "./missionControlWorkflow";
import {
  applyEarthManeuverTimelineCommand,
  commitEarthManeuverTimeline,
  createEarthManeuverTimeline,
  createEarthManeuverTimelineHistory,
  createEarthManeuverPreviewVectorGeometry,
  createEarthTransferMissionPlanDocument,
  createEarthTransferPreviewGeometry,
  earthManeuverTangentialDeltaVFromPreviewPointer,
  qualifyEarthManeuverTimeline,
  redoEarthManeuverTimeline,
  undoEarthManeuverTimeline,
  validateEarthManeuverTimeline,
} from "./missionManeuverTimeline";

const INPUT = {
  initialRadiusKilometres: 7_000,
  targetRadiusKilometres: 42_164,
  wetMassKilograms: 10_000,
  dryAndPayloadMassKilograms: 3_000,
  specificImpulseSeconds: 450,
};

describe("Earth maneuver timeline", () => {
  it("strictly validates a bounded source schedule and rejects malformed nested data", () => {
    const source = planEarthTransferMission(INPUT);
    const timeline = createEarthManeuverTimeline(source);
    expect(validateEarthManeuverTimeline(timeline)).toEqual({ ok: true, value: timeline });
    expect(validateEarthManeuverTimeline({ ...timeline, unknown: true })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/unknown/i),
    });
    expect(validateEarthManeuverTimeline({
      ...timeline,
      nodes: [{ ...timeline.nodes[0], tangentialDeltaVKilometresPerSecond: Number.NaN }, timeline.nodes[1]],
    })).toMatchObject({ ok: false });
    expect(validateEarthManeuverTimeline({
      ...timeline,
      nodes: [{ ...timeline.nodes[0], nestedSurprise: true }, timeline.nodes[1]],
    })).toMatchObject({ ok: false, error: expect.stringMatching(/unknown/i) });
    expect(validateEarthManeuverTimeline({
      ...timeline,
      nodes: [timeline.nodes[0], { ...timeline.nodes[1], id: timeline.nodes[0].id }],
    })).toMatchObject({ ok: false, error: expect.stringMatching(/duplicate/i) });
  });

  it("applies add, edit, delete, and reorder atomically with bounded undo and redo", () => {
    const source = planEarthTransferMission(INPUT);
    const initial = createEarthManeuverTimeline(source);
    const sourceHash = hashCanonical(initial);
    let history = createEarthManeuverTimelineHistory(initial);
    history = commitEarthManeuverTimeline(history, {
      type: "update",
      nodeId: initial.nodes[1].id,
      label: "Edited arrival",
      simulationTimeSeconds: initial.nodes[1].simulationTimeSeconds + 20,
      tangentialDeltaVKilometresPerSecond: initial.nodes[1].tangentialDeltaVKilometresPerSecond,
    });
    expect(history.present.nodes[1].label).toBe("Edited arrival");
    expect(hashCanonical(initial)).toBe(sourceHash);

    history = commitEarthManeuverTimeline(history, {
      type: "add",
      node: {
        id: "maneuver:extra-arrival",
        role: "arrival",
        label: "Extra arrival",
        simulationTimeSeconds: history.present.nodes[1].simulationTimeSeconds + 20,
        tangentialDeltaVKilometresPerSecond: -0.001,
      },
    });
    expect(history.present.nodes).toHaveLength(3);
    history = commitEarthManeuverTimeline(history, {
      type: "move",
      nodeId: "maneuver:extra-arrival",
      direction: "earlier",
    });
    expect(history.present.nodes[1].id).toBe("maneuver:extra-arrival");
    history = commitEarthManeuverTimeline(history, { type: "delete", nodeId: "maneuver:extra-arrival" });
    expect(history.present.nodes).toHaveLength(2);

    const undone = undoEarthManeuverTimeline(history);
    expect(undone.present.nodes).toHaveLength(3);
    const redone = redoEarthManeuverTimeline(undone);
    expect(redone.present.nodes).toHaveLength(2);
    expect(() => applyEarthManeuverTimelineCommand(redone.present, {
      type: "delete",
      nodeId: "missing",
    }, redone.present.revision)).toThrow(/does not exist/i);
    expect(() => applyEarthManeuverTimelineCommand(redone.present, {
      type: "delete",
      nodeId: redone.present.nodes[0].id,
    }, 0)).toThrow(/revision conflict/i);
  });

  it("qualifies edited nodes into the existing executor and withholds invalid schedules", async () => {
    const source = planEarthTransferMission(INPUT);
    const timeline = createEarthManeuverTimeline(source);
    const edited = applyEarthManeuverTimelineCommand(timeline, {
      type: "update",
      nodeId: timeline.nodes[1].id,
      label: "Delayed arrival",
      simulationTimeSeconds: timeline.nodes[1].simulationTimeSeconds + 20,
      tangentialDeltaVKilometresPerSecond: timeline.nodes[1].tangentialDeltaVKilometresPerSecond,
    }, timeline.revision);
    const qualified = qualifyEarthManeuverTimeline(source, edited, "execution:edited", "mission-plan:edited");
    expect(qualified.ok).toBe(true);
    if (!qualified.ok) return;
    expect(qualified.value.executionInput.compilerVersion).toBe("mission-control.timeline-editor/1");
    expect(qualified.value.scheduledArrivalTimeSeconds).toBe(source.scheduledArrivalTimeSeconds + 20);
    expect(validateMissionExecutionInput(qualified.value.executionInput).ok).toBe(true);
    const result = await executeEarthTransferMission(qualified.value, {
      now: () => "2026-08-16T00:00:00.000Z",
    });
    expect(result.execution.status).toBe("completed");
    expect(result.execution.appliedNodeIds).toEqual(edited.nodes.map((node) => node.id));
    const sourceBeforeBranch = hashCanonical(qualified.value);
    const branch = branchEarthTransferMissionFromExecution(
      qualified.value,
      result,
      "mission-plan:edited-branch",
    );
    expect(branch.plan.scheduledArrivalTimeSeconds).toBe(qualified.value.scheduledArrivalTimeSeconds);
    expect(branch.plan.executionInput.commands.map((command) => command.simulationTime))
      .toEqual(qualified.value.executionInput.commands.map((command) => command.simulationTime));
    expect(hashCanonical(qualified.value)).toBe(sourceBeforeBranch);

    const reordered = applyEarthManeuverTimelineCommand(timeline, {
      type: "move",
      nodeId: timeline.nodes[1].id,
      direction: "earlier",
    }, timeline.revision);
    expect(qualifyEarthManeuverTimeline(source, reordered)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/departure followed by.*arrival/i),
    });
    const deleted = applyEarthManeuverTimelineCommand(timeline, {
      type: "delete",
      nodeId: timeline.nodes[1].id,
    }, timeline.revision);
    expect(qualifyEarthManeuverTimeline(source, deleted)).toMatchObject({ ok: false });
  });

  it("retains the reversed lowering-transfer directions through mounted timeline qualification", async () => {
    const source = planEarthTransferMission({
      ...INPUT,
      initialRadiusKilometres: INPUT.targetRadiusKilometres,
      targetRadiusKilometres: INPUT.initialRadiusKilometres,
    }, "execution:lowering-timeline", "mission-plan:lowering-timeline");
    const timeline = createEarthManeuverTimeline(source);
    expect(timeline.nodes.map((node) => node.tangentialDeltaVKilometresPerSecond)).toEqual([
      -source.transfer.firstBurnDeltaV,
      source.transfer.secondBurnDeltaV,
    ]);
    const qualified = qualifyEarthManeuverTimeline(
      source,
      timeline,
      "execution:lowering-qualified",
      "mission-plan:lowering-qualified",
    );
    expect(qualified.ok).toBe(true);
    if (!qualified.ok) return;
    expect(qualified.value.executionInput.commands.map((scheduled) =>
      scheduled.command.type === "apply-propulsive-impulse"
        ? scheduled.command.deltaVelocity.y
        : null)).toEqual(timeline.nodes.map((node) => node.tangentialDeltaVKilometresPerSecond));
    const result = await executeEarthTransferMission(qualified.value, {
      now: () => "2026-08-16T00:00:00.000Z",
    });
    expect(result.execution.status).toBe("completed");
    expect(result.execution.appliedNodeIds).toEqual(timeline.nodes.map((node) => node.id));
    expect(Math.abs(result.radiusErrorKilometres!)).toBeLessThan(250);

    const wrongDirection = applyEarthManeuverTimelineCommand(timeline, {
      type: "update",
      nodeId: timeline.nodes[0].id,
      label: timeline.nodes[0].label,
      simulationTimeSeconds: timeline.nodes[0].simulationTimeSeconds,
      tangentialDeltaVKilometresPerSecond: Math.abs(
        timeline.nodes[0].tangentialDeltaVKilometresPerSecond,
      ),
    }, timeline.revision);
    expect(qualifyEarthManeuverTimeline(source, wrongDirection)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/raising\/lowering tangential directions/i),
    });
  });

  it("creates stable preview geometry and strict durable mission source documents", () => {
    const source = planEarthTransferMission(INPUT);
    const timeline = createEarthManeuverTimeline(source);
    const geometry = createEarthTransferPreviewGeometry(source);
    expect(geometry).toMatchObject({ viewBox: "0 0 320 180", primary: { x: 112, y: 90 } });
    expect(geometry.transferPath).toMatch(/^M .* A .*$/);
    const document = createEarthTransferMissionPlanDocument(
      source,
      timeline,
      "2026-08-16T00:00:00.000Z",
    );
    expect(validateMissionPlanDocument(document)).toEqual({ ok: true, value: document });
    expect(document.maneuvers).toHaveLength(2);
    expect(document.source.timelineHash).toBe(hashCanonical(timeline));
  });

  it("maps direct preview handles to bounded tangential delta-v without changing direction", () => {
    expect(createEarthManeuverPreviewVectorGeometry({ x: 180, y: 90 }, 2.5)).toEqual({
      node: { x: 180, y: 90 },
      handle: { x: 180, y: 60 },
    });
    expect(createEarthManeuverPreviewVectorGeometry({ x: 44, y: 90 }, -2.5)).toEqual({
      node: { x: 44, y: 90 },
      handle: { x: 44, y: 120 },
    });
    expect(earthManeuverTangentialDeltaVFromPreviewPointer(90, 42, 2)).toBe(4);
    expect(earthManeuverTangentialDeltaVFromPreviewPointer(90, 42, -2)).toBe(-4);
    expect(earthManeuverTangentialDeltaVFromPreviewPointer(90, 90, 2)).toBe(0.001);
    expect(earthManeuverTangentialDeltaVFromPreviewPointer(90, -1_000, 2)).toBe(10);
    expect(() => earthManeuverTangentialDeltaVFromPreviewPointer(90, 80, 0)).toThrow(/qualified direction/i);
  });

  it("rejects stale or tampered source physics before timeline qualification", () => {
    const source = planEarthTransferMission(INPUT);
    const sourceBefore = hashCanonical(source);
    const timeline = createEarthManeuverTimeline(source);
    expect(validatePlannedEarthTransferMission(source)).toEqual({ ok: true, value: source });
    const tamperedInput = {
      ...source,
      input: { ...source.input, wetMassKilograms: source.input.wetMassKilograms + 500 },
    };
    expect(validateMissionExecutionInput(tamperedInput.executionInput).ok).toBe(true);
    expect(validatePlannedEarthTransferMission(tamperedInput)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/input.*baseline|baseline.*stale/i),
    });
    expect(qualifyEarthManeuverTimeline(tamperedInput, timeline)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/source plan is invalid/i),
    });

    const changedPhysicalSource = planEarthTransferMission({
      ...INPUT,
      wetMassKilograms: INPUT.wetMassKilograms + 500,
    });
    const staleHashSource = {
      ...changedPhysicalSource,
      executionInput: {
        ...changedPhysicalSource.executionInput,
        missionDefinitionHash: source.executionInput.missionDefinitionHash,
      },
    };
    const staleTimeline = createEarthManeuverTimeline(staleHashSource);
    expect(qualifyEarthManeuverTimeline(staleHashSource, staleTimeline)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/missionDefinitionHash is stale/i),
    });

    const departure = source.executionInput.commands[0];
    expect(departure.command.type).toBe("apply-propulsive-impulse");
    if (departure.command.type !== "apply-propulsive-impulse") return;
    const commands = [
      {
        ...departure,
        command: { ...departure.command, postBurnMass: departure.command.postBurnMass - 1 },
      },
      source.executionInput.commands[1],
    ];
    const forgedMassLedger = {
      ...source,
      executionInput: {
        ...source.executionInput,
        commands,
        scheduleHash: hashMissionSchedule(commands),
      },
    };
    expect(validateMissionExecutionInput(forgedMassLedger.executionInput).ok).toBe(true);
    expect(validatePlannedEarthTransferMission(forgedMassLedger)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/mass.*stale/i),
    });

    const qualified = qualifyEarthManeuverTimeline(source, timeline);
    expect(qualified.ok).toBe(true);
    if (qualified.ok) {
      expect(qualified.value.executionInput.missionDefinitionHash)
        .toBe(hashEarthTransferScientificDefinition(qualified.value));
      expect(qualified.value.executionInput.missionDefinitionHash)
        .not.toBe(source.executionInput.missionDefinitionHash);
    }
    expect(hashCanonical(source)).toBe(sourceBefore);
  });
});
