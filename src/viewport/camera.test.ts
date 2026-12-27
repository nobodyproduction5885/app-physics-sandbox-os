import { describe, expect, it } from "vitest";
import {
  MAX_ZOOM,
  MIN_ZOOM,
  clampZoom,
  screenToWorld,
  worldToScreen,
  zoomCameraAtScreenPoint,
  type CameraState,
  type ViewportSize
} from "./camera";

const camera: CameraState = {
  zoom: 4,
  panX: 120,
  panY: -35
};

const viewport: ViewportSize = {
  width: 1280,
  height: 720
};

describe("camera transforms", () => {
  it("round-trips world coordinates through screen space", () => {
    const world = { x: -42.25, y: 19.75 };
    const screen = worldToScreen(world, camera, viewport);
    const roundTrip = screenToWorld(screen, camera, viewport);

    expect(roundTrip.x).toBeCloseTo(world.x, 10);
    expect(roundTrip.y).toBeCloseTo(world.y, 10);
  });

  it("keeps the world point beneath the pointer fixed while zooming", () => {
    const pointer = { x: 940, y: 260 };
    const before = screenToWorld(pointer, camera, viewport);
    const zoomed = zoomCameraAtScreenPoint(camera, viewport, pointer, 9);
    const after = screenToWorld(pointer, zoomed, viewport);

    expect(after.x).toBeCloseTo(before.x, 10);
    expect(after.y).toBeCloseTo(before.y, 10);
    expect(zoomed.zoom).toBe(9);
  });

  it("clamps unsupported zoom values", () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
  });
});
