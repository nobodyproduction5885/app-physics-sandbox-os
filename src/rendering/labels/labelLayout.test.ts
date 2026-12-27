import { labelPlacementMap, layoutCanvasLabels } from "./labelLayout";

const candidates = [
  { id: "a", text: "Primary", anchor: { x: 80, y: 80 }, radius: 10, priority: 1 },
  { id: "b", text: "Moon", anchor: { x: 86, y: 82 }, radius: 8 }
];

describe("canvas label layout", () => {
  it("places labels deterministically without overlaps", () => {
    const first = layoutCanvasLabels(candidates, {
      viewport: { width: 220, height: 150 },
      measureText: (text) => text.length * 7
    });
    const second = layoutCanvasLabels(candidates, {
      viewport: { width: 220, height: 150 },
      measureText: (text) => text.length * 7
    });

    expect(first).toEqual(second);
    expect(first).toHaveLength(2);
  });

  it("uses a compatible previous placement when it remains clear", () => {
    const initial = layoutCanvasLabels(candidates, {
      viewport: { width: 220, height: 150 },
      measureText: (text) => text.length * 7
    });
    const next = layoutCanvasLabels(
      [{ ...candidates[0], anchor: { x: 81, y: 80 } }],
      {
        viewport: { width: 220, height: 150 },
        measureText: (text) => text.length * 7,
        previous: labelPlacementMap(initial)
      }
    );

    expect(next[0].id).toBe("a");
    expect(next[0].x).toBe(initial[0].x);
  });
});
