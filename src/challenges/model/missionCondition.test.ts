import { describe, expect, it } from "vitest";
import type { ExperimentBody, ExperimentEvent } from "../../experiments/model/experimentDocument";
import {
  MISSION_CONDITION_SCHEMA_VERSION,
  cloneMissionCondition,
  compareMissionValues,
  evaluateMissionCondition,
  validateMissionCondition,
  type MissionCondition,
  type MissionEvaluationContext,
} from "./missionCondition";

const base = {
  schemaVersion: MISSION_CONDITION_SCHEMA_VERSION,
  id: "condition:test",
  comparator: ">=" as const,
  value: 1,
  description: "Scientific acceptance condition",
};

const bodies: ExperimentBody[] = [
  {
    id: "primary",
    mass: 100,
    radius: 2,
    color: "#fff",
    position: { x: 1, y: 2 },
    velocity: { x: 3, y: 4 },
  },
  {
    id: "vehicle",
    mass: 1,
    radius: 1,
    color: "#0ff",
    position: { x: 4, y: 6 },
    velocity: { x: -5, y: 12 },
  },
];

const events: ExperimentEvent[] = [
  {
    id: "event:collision",
    type: "collision",
    simulationTime: 2,
    bodyIds: ["primary", "vehicle"],
    measurements: {},
    explanation: "contact",
    detectorVersion: "test",
  },
  {
    id: "event:impulse",
    type: "impulse",
    simulationTime: 3,
    bodyIds: ["vehicle"],
    measurements: {},
    explanation: "burn",
    detectorVersion: "test",
  },
];

const context: MissionEvaluationContext = {
  metrics: { "fuel-used": 2 },
  elapsedTime: 5,
  bodies,
  events,
};

describe("mission condition contracts", () => {
  it("validates, clones, and evaluates every authored condition family", () => {
    const cases: Array<{ value: unknown; actual: number }> = [
      { value: { ...base, type: "legacy-metric", metric: "fuel-used" }, actual: 2 },
      { value: { ...base, type: "elapsed-time" }, actual: 5 },
      { value: { ...base, type: "body-count" }, actual: 2 },
      { value: { ...base, type: "event-count", eventType: "any" }, actual: 2 },
      { value: { ...base, type: "event-count", eventType: "collision" }, actual: 1 },
      {
        value: { ...base, type: "body-distance", firstBodyId: "primary", secondBodyId: "vehicle" },
        actual: 5,
      },
      { value: { ...base, type: "body-speed", bodyId: "primary" }, actual: 5 },
      { value: { ...base, type: "body-position", bodyId: "vehicle", axis: "x" }, actual: 4 },
      { value: { ...base, type: "body-position", bodyId: "vehicle", axis: "y" }, actual: 6 },
      { value: { ...base, type: "body-velocity", bodyId: "vehicle", axis: "x" }, actual: -5 },
      { value: { ...base, type: "body-velocity", bodyId: "vehicle", axis: "y" }, actual: 12 },
    ];

    for (const item of cases) {
      const parsed = validateMissionCondition(item.value);
      expect(parsed).toMatchObject({ ok: true });
      if (!parsed.ok) continue;
      const cloned = cloneMissionCondition(parsed.value);
      expect(cloned).toEqual(parsed.value);
      expect(cloned).not.toBe(parsed.value);
      expect(evaluateMissionCondition(parsed.value, context)).toMatchObject({
        actualValue: item.actual,
        met: item.actual >= 1,
        unavailableReason: null,
      });
    }
  });

  it("reports unavailable evidence instead of manufacturing values", () => {
    const unavailable: MissionCondition[] = [
      { ...base, type: "legacy-metric", metric: "energy-drift" },
      { ...base, type: "body-distance", firstBodyId: "primary", secondBodyId: "missing" },
      { ...base, type: "body-speed", bodyId: "missing" },
      { ...base, type: "body-position", bodyId: "missing", axis: "x" },
      { ...base, type: "body-velocity", bodyId: "missing", axis: "y" },
    ];
    for (const condition of unavailable) {
      expect(evaluateMissionCondition(condition, context)).toMatchObject({
        actualValue: null,
        met: false,
        unavailableReason: expect.any(String),
      });
    }
    expect(evaluateMissionCondition(
      { ...base, type: "elapsed-time" },
      { ...context, elapsedTime: Number.NaN },
    )).toMatchObject({ actualValue: null, met: false, unavailableReason: "Elapsed time is unavailable." });
    expect(evaluateMissionCondition(
      { ...base, type: "body-position", bodyId: "primary", axis: "x" },
      { ...context, bodies: [{ ...bodies[0], position: { x: Number.NaN, y: 0 } }] },
    )).toMatchObject({ actualValue: null, met: false });
  });

  it("applies all comparators with the documented equality tolerance", () => {
    expect(compareMissionValues(1, "<", 2)).toBe(true);
    expect(compareMissionValues(2, "<=", 2)).toBe(true);
    expect(compareMissionValues(3, ">", 2)).toBe(true);
    expect(compareMissionValues(2, ">=", 2)).toBe(true);
    expect(compareMissionValues(2 + 1e-13, "=", 2)).toBe(true);
    expect(compareMissionValues(2.1, "=", 2)).toBe(false);
  });

  it("rejects malformed base fields and union-specific payloads", () => {
    const invalid: Array<[unknown, RegExp]> = [
      [null, /object/u],
      [{ ...base, schemaVersion: 2, type: "elapsed-time" }, /schemaVersion/u],
      [{ ...base, id: "", type: "elapsed-time" }, /id/u],
      [{ ...base, comparator: "!", type: "elapsed-time" }, /comparator/u],
      [{ ...base, value: Number.POSITIVE_INFINITY, type: "elapsed-time" }, /finite/u],
      [{ ...base, description: "x".repeat(501), type: "elapsed-time" }, /description/u],
      [{ ...base, type: "legacy-metric", metric: "unknown" }, /unsupported/u],
      [{ ...base, type: "event-count", eventType: "finite-burn-start" }, /event type/u],
      [{ ...base, type: "body-distance", firstBodyId: "", secondBodyId: "vehicle" }, /body ids/u],
      [{ ...base, type: "body-distance", firstBodyId: "primary", secondBodyId: "primary" }, /two bodies/u],
      [{ ...base, type: "body-speed", bodyId: "bad id" }, /body id/u],
      [{ ...base, type: "body-position", bodyId: "primary", axis: "z" }, /invalid/u],
      [{ ...base, type: "body-velocity", bodyId: [], axis: "x" }, /invalid/u],
      [{ ...base, type: "unsupported" }, /unsupported/u],
    ];
    for (const [value, message] of invalid) {
      expect(validateMissionCondition(value)).toMatchObject({ ok: false, error: expect.stringMatching(message) });
    }
  });
});
