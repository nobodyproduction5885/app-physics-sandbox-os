import { describe, expect, it } from "vitest";
import { resolveCollisions } from "./policies";
import type { SimulationBody } from "../core/contracts";

function body(
  id: string,
  x: number,
  velocityX: number,
  mass = 1,
  absorber = false,
): SimulationBody {
  return {
    id,
    mass,
    radius: 1,
    position: { x, y: 0 },
    velocity: { x: velocityX, y: 0 },
    ...(absorber ? { absorber: true } : {}),
  };
}

describe("collision policies", () => {
  it("resolves an elastic impact with conserved momentum", () => {
    const result = resolveCollisions([body("a", -0.5, 1), body("b", 0.5, -1)], { type: "elastic", restitution: 1 });
    expect(result.bodies.map((candidate) => candidate.velocity.x)).toEqual([-1, 1]);
    expect(result.collisions[0]).toMatchObject({ action: "bounced", policy: "elastic" });
  });

  it("merges deterministically and retains a selected survivor", () => {
    const result = resolveCollisions(
      [body("z", 0, -1, 2), body("a", 1, 3, 1)],
      { type: "merge", survivor: "lowest-id" },
      ["z"],
    );
    expect(result.bodies).toHaveLength(1);
    expect(result.bodies[0]).toMatchObject({ id: "a", mass: 3, velocity: { x: 1 / 3, y: 0 } });
    expect(result.selectedBodyIds).toEqual(["a"]);
    expect(result.bodyIdMap).toEqual({ z: "a" });
  });

  it("only absorbs when one body is explicitly an absorber", () => {
    const skipped = resolveCollisions([body("a", 0, 0), body("b", 1, 0)], { type: "absorb" });
    const absorbed = resolveCollisions([body("a", 0, 0, 1, true), body("b", 1, 0)], { type: "absorb" });
    expect(skipped.bodies).toHaveLength(2);
    expect(skipped.collisions[0].action).toBe("ignored");
    expect(absorbed.bodies).toHaveLength(1);
    expect(absorbed.bodies[0].id).toBe("a");
  });

  it("passes bodies through without mutation", () => {
    const result = resolveCollisions([body("a", 0, 1), body("b", 1, -1)], { type: "pass-through" });
    expect(result.bodies).toHaveLength(2);
    expect(result.bodies.find((candidate) => candidate.id === "a")?.velocity.x).toBe(1);
    expect(result.collisions[0].action).toBe("passed-through");
  });
});
