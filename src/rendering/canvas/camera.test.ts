import {
  canvasToWorld,
  followLabCamera,
  frameLabCamera,
  panLabCameraByCanvasDelta,
  worldToCanvas,
  zoomLabCameraAtCanvasPoint
} from "./camera";

const viewport = { width: 800, height: 600 };
const camera = { center: { x: 10, y: -5 }, zoom: 4 };

describe("lab camera", () => {
  it("round-trips world and canvas positions", () => {
    const world = { x: 12.5, y: -11.25 };
    expect(canvasToWorld(worldToCanvas(world, camera, viewport), camera, viewport)).toEqual(world);
  });

  it("keeps the point under the cursor fixed while zooming", () => {
    const cursor = { x: 612, y: 154 };
    const before = canvasToWorld(cursor, camera, viewport);
    const zoomed = zoomLabCameraAtCanvasPoint(camera, viewport, cursor, 12);

    const after = canvasToWorld(cursor, zoomed, viewport);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
  });

  it("moves the camera opposite a drag so bodies follow the pointer", () => {
    expect(panLabCameraByCanvasDelta(camera, { x: 40, y: -20 })).toEqual({
      center: { x: 0, y: 0 },
      zoom: 4
    });
  });

  it("frames supplied extents and smoothly follows targets", () => {
    const framed = frameLabCamera(
      [
        { x: -20, y: -10 },
        { x: 40, y: 30 }
      ],
      viewport,
      camera,
      0
    );
    expect(framed.center).toEqual({ x: 10, y: 10 });
    expect(framed.zoom).toBeCloseTo(800 / 60);

    const followed = followLabCamera(camera, { x: 110, y: 95 }, 1, 0);
    expect(followed.center).toEqual({ x: 110, y: 95 });
  });
});
