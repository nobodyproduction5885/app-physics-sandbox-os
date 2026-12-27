import {
  duplicateRenderBodyGroup,
  finishDirectManipulation,
  setRenderBodyFlags,
  startDirectManipulation,
  translateRenderBodies,
  updateDirectManipulation
} from "./directManipulation";
import type { RenderBody } from "../../rendering/canvas/types";

const body = (id: string, x: number, y: number): RenderBody => ({
  id,
  position: { x, y },
  velocity: { x: 1, y: 0 },
  mass: 1,
  radius: 2,
  color: "white"
});

describe("direct manipulation", () => {
  it("previews and commits a group move as one deterministic delta", () => {
    const started = startDirectManipulation({
      tool: "select",
      pointerId: 4,
      point: { x: 1, y: 1 },
      targetBodyId: "a",
      selectedIds: ["a", "b"]
    });
    const moved = updateDirectManipulation(started, 4, { x: 7, y: -2 });

    expect(moved.kind).toBe("move");
    expect(finishDirectManipulation(moved)).toEqual({
      type: "move",
      bodyIds: ["a", "b"],
      delta: { x: 6, y: -3 }
    });
  });

  it("uses explicit scales for created velocity and impulses", () => {
    const create = updateDirectManipulation(
      startDirectManipulation({ tool: "create", pointerId: 1, point: { x: 3, y: 4 } }),
      1,
      { x: 7, y: 8 }
    );
    expect(finishDirectManipulation(create, { velocityScale: 0.25 })).toEqual({
      type: "create",
      position: { x: 3, y: 4 },
      velocity: { x: 1, y: 1 }
    });

    const impulse = updateDirectManipulation(
      startDirectManipulation({
        tool: "impulse",
        pointerId: 2,
        point: { x: 2, y: 2 },
        targetBodyId: "a"
      }),
      2,
      { x: 5, y: 4 }
    );
    expect(finishDirectManipulation(impulse, { impulseScale: 2 })).toEqual({
      type: "impulse",
      bodyId: "a",
      impulse: { x: 6, y: 4 }
    });
  });

  it("preserves locked bodies while moving, clones selected bodies, and toggles flags", () => {
    const original = [body("a", 0, 0), { ...body("b", 2, 0), locked: true }];
    const translated = translateRenderBodies(original, new Set(["a", "b"]), { x: 3, y: -1 });
    expect(translated.map((candidate) => candidate.position)).toEqual([
      { x: 3, y: -1 },
      { x: 2, y: 0 }
    ]);

    const duplicated = duplicateRenderBodyGroup(original, new Set(["a"]), (source) => `${source.id}-copy`);
    expect(duplicated).toHaveLength(3);
    expect(duplicated[2]).toMatchObject({ id: "a-copy", position: { x: 12, y: 12 } });

    expect(setRenderBodyFlags(original, new Set(["a"]), { locked: true, anchored: true })[0]).toMatchObject({
      locked: true,
      anchored: true
    });
  });
});
