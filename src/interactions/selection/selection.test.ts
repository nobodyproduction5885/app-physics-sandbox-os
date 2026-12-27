import {
  applySelectionChange,
  bodiesWithinWorldRectangle,
  findRenderableBodyAtPoint,
  selectionBounds
} from "./selection";
import type { RenderBody } from "../../rendering/canvas/types";

const bodies: RenderBody[] = [
  {
    id: "left",
    position: { x: -4, y: 0 },
    velocity: { x: 0, y: 0 },
    mass: 1,
    radius: 2,
    color: "white"
  },
  {
    id: "right",
    position: { x: 5, y: 3 },
    velocity: { x: 0, y: 0 },
    mass: 2,
    radius: 1,
    color: "gold"
  }
];

describe("render selection", () => {
  it("uses a zoom-aware hit target", () => {
    expect(findRenderableBodyAtPoint(bodies, { x: -2, y: 0 }, { zoom: 4 })?.id).toBe("left");
    expect(findRenderableBodyAtPoint(bodies, { x: 9, y: 3 }, { zoom: 4 })).toBeNull();
  });

  it("supports replace, additive, and toggle selection", () => {
    expect(applySelectionChange(["left"], ["right"], "replace")).toEqual(["right"]);
    expect(applySelectionChange(["left"], ["right"], "add")).toEqual(["left", "right"]);
    expect(applySelectionChange(["left", "right"], ["left"], "toggle")).toEqual(["right"]);
  });

  it("selects bodies in a rectangle and produces group framing bounds", () => {
    expect(
      bodiesWithinWorldRectangle(bodies, { left: -6, top: -2, right: 0, bottom: 2 })
    ).toEqual(["left"]);
    expect(selectionBounds(bodies, new Set(["left", "right"]))).toEqual({
      left: -6,
      top: -2,
      right: 6,
      bottom: 4
    });
  });
});
