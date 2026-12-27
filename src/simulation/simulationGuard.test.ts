import { describe, expect, it } from "vitest";
import type { Body, UniverseParams } from "../physics/types";
import {
  engineFailure,
  validateNBodyInputs,
  validateNBodyResult
} from "./simulationGuard";

const params: UniverseParams = {
  G: 0.1,
  gravityExponent: 2,
  dt: 0.016,
  softening: 0.1
};

const body: Body = {
  id: "body-a",
  position: { x: 0, y: 0 },
  velocity: { x: 0, y: 1 },
  mass: 1,
  radius: 1,
  color: "#fff"
};

describe("simulationGuard", () => {
  it("accepts finite N-body state and diagnostics", () => {
    expect(validateNBodyInputs([body], params)).toBeNull();
    expect(
      validateNBodyResult(
        [body],
        {
          totalKineticEnergy: 0.5,
          totalPotentialEnergy: -1,
          totalAngularMomentum: 0
        },
        params
      )
    ).toBeNull();
  });

  it("identifies the invalid physics parameter", () => {
    expect(
      validateNBodyInputs([body], { ...params, dt: Number.NaN })
    ).toMatchObject({
      code: "invalid-parameter",
      field: "dt"
    });

    expect(validateNBodyInputs([body], { ...params, dt: 0 })).toMatchObject({
      code: "invalid-parameter",
      field: "dt"
    });
  });

  it("identifies the offending body and field", () => {
    expect(
      validateNBodyInputs(
        [
          {
            ...body,
            id: "broken",
            velocity: { x: Number.POSITIVE_INFINITY, y: 0 }
          }
        ],
        params
      )
    ).toMatchObject({
      code: "invalid-body",
      bodyId: "broken",
      field: "velocity.x"
    });
  });

  it("rejects non-positive body mass and radius", () => {
    expect(validateNBodyInputs([{ ...body, mass: 0 }], params)).toMatchObject({
      code: "invalid-body",
      bodyId: "body-a",
      field: "mass"
    });
    expect(validateNBodyInputs([{ ...body, radius: -1 }], params)).toMatchObject({
      code: "invalid-body",
      field: "radius"
    });
  });

  it("rejects non-finite diagnostics", () => {
    expect(
      validateNBodyResult(
        [body],
        {
          totalKineticEnergy: Number.NaN,
          totalPotentialEnergy: 0,
          totalAngularMomentum: 0
        },
        params
      )
    ).toMatchObject({
      code: "invalid-diagnostic",
      field: "totalKineticEnergy"
    });
  });

  it("normalizes thrown engine errors", () => {
    expect(engineFailure(new Error("boom"))).toEqual({
      code: "engine-error",
      message: "The simulation engine stopped unexpectedly: boom"
    });
  });
});
