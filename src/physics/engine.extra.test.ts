import { describe, expect, it } from "vitest";
import { stepUniverse } from "./engine";
import type { Body, UniverseParams } from "./types";

const params: UniverseParams = {
  G: 1,
  gravityExponent: 2,
  dt: 0.01,
  softening: 0.1
};

const bodies: Body[] = [
  {
    id: "a",
    position: { x: -10, y: 0 },
    velocity: { x: 0, y: 1 },
    mass: 10,
    radius: 0.5,
    color: "#fff"
  },
  {
    id: "b",
    position: { x: 10, y: 0 },
    velocity: { x: 0, y: -1 },
    mass: 10,
    radius: 0.5,
    color: "#fff"
  },
  {
    id: "c",
    position: { x: 0, y: 15 },
    velocity: { x: -0.5, y: 0 },
    mass: 3,
    radius: 0.5,
    color: "#fff"
  }
];

describe("stepUniverse extra tests", () => {
  it("two equal masses experience equal and opposite accelerations", () => {
    const pair = bodies.slice(0, 2);
    const result = stepUniverse(pair, params);
    const accelerationA =
      (result.bodies[0].velocity.x - pair[0].velocity.x) / params.dt;
    const accelerationB =
      (result.bodies[1].velocity.x - pair[1].velocity.x) / params.dt;

    expect(accelerationA).toBeCloseTo(-accelerationB, 6);
    expect(result.bodies[0].position.x).not.toBeNaN();
    expect(result.bodies[1].position.x).not.toBeNaN();
  });

  it("produces the same body state when input order changes", () => {
    const forward = stepUniverse(bodies, params);
    const reversed = stepUniverse([...bodies].reverse(), params);
    const reversedById = new Map(
      reversed.bodies.map((body) => [body.id, body])
    );

    for (const body of forward.bodies) {
      const comparison = reversedById.get(body.id);
      expect(comparison).toBeDefined();
      expect(comparison?.position.x).toBeCloseTo(body.position.x, 12);
      expect(comparison?.position.y).toBeCloseTo(body.position.y, 12);
      expect(comparison?.velocity.x).toBeCloseTo(body.velocity.x, 12);
      expect(comparison?.velocity.y).toBeCloseTo(body.velocity.y, 12);
    }
  });
});
