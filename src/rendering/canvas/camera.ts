import type {
  CanvasViewport,
  LabCameraState,
  RenderPoint,
  ScreenRect,
  WorldRect
} from "./types";

export const MIN_LAB_ZOOM = 0.02;
export const MAX_LAB_ZOOM = 2_000;

const FRAME_PADDING = 0.16;

export const DEFAULT_LAB_CAMERA: LabCameraState = {
  center: { x: 0, y: 0 },
  zoom: 1
};

export function clampLabZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_LAB_CAMERA.zoom;
  return Math.max(MIN_LAB_ZOOM, Math.min(MAX_LAB_ZOOM, zoom));
}

export function worldToCanvas(
  point: RenderPoint,
  camera: LabCameraState,
  viewport: Pick<CanvasViewport, "width" | "height">
): RenderPoint {
  return {
    x: viewport.width / 2 + (point.x - camera.center.x) * camera.zoom,
    y: viewport.height / 2 + (point.y - camera.center.y) * camera.zoom
  };
}

export function canvasToWorld(
  point: RenderPoint,
  camera: LabCameraState,
  viewport: Pick<CanvasViewport, "width" | "height">
): RenderPoint {
  const zoom = clampLabZoom(camera.zoom);
  return {
    x: camera.center.x + (point.x - viewport.width / 2) / zoom,
    y: camera.center.y + (point.y - viewport.height / 2) / zoom
  };
}

/** Keeps the world point below the cursor stationary while changing zoom. */
export function zoomLabCameraAtCanvasPoint(
  camera: LabCameraState,
  viewport: Pick<CanvasViewport, "width" | "height">,
  canvasPoint: RenderPoint,
  requestedZoom: number
): LabCameraState {
  const anchoredWorld = canvasToWorld(canvasPoint, camera, viewport);
  const zoom = clampLabZoom(requestedZoom);

  return {
    zoom,
    center: {
      x: anchoredWorld.x - (canvasPoint.x - viewport.width / 2) / zoom,
      y: anchoredWorld.y - (canvasPoint.y - viewport.height / 2) / zoom
    }
  };
}

/** Pans in screen pixels, matching the direction a user dragged the canvas. */
export function panLabCameraByCanvasDelta(
  camera: LabCameraState,
  canvasDelta: RenderPoint
): LabCameraState {
  const zoom = clampLabZoom(camera.zoom);
  return {
    zoom,
    center: {
      x: camera.center.x - canvasDelta.x / zoom,
      y: camera.center.y - canvasDelta.y / zoom
    }
  };
}

export function worldRectFromCanvasRect(
  rectangle: ScreenRect,
  camera: LabCameraState,
  viewport: Pick<CanvasViewport, "width" | "height">
): WorldRect {
  const first = canvasToWorld({ x: rectangle.x, y: rectangle.y }, camera, viewport);
  const second = canvasToWorld(
    { x: rectangle.x + rectangle.width, y: rectangle.y + rectangle.height },
    camera,
    viewport
  );
  return {
    left: Math.min(first.x, second.x),
    right: Math.max(first.x, second.x),
    top: Math.min(first.y, second.y),
    bottom: Math.max(first.y, second.y)
  };
}

export function frameLabCamera(
  points: readonly RenderPoint[],
  viewport: Pick<CanvasViewport, "width" | "height">,
  current: LabCameraState = DEFAULT_LAB_CAMERA,
  padding = FRAME_PADDING
): LabCameraState {
  if (points.length === 0 || viewport.width <= 0 || viewport.height <= 0) {
    return current;
  }

  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }

  if (!Number.isFinite(left)) return current;

  const extentX = Math.max(right - left, 1e-9);
  const extentY = Math.max(bottom - top, 1e-9);
  const safePadding = Math.max(0, Math.min(0.45, padding));
  const availableWidth = Math.max(1, viewport.width * (1 - safePadding * 2));
  const availableHeight = Math.max(1, viewport.height * (1 - safePadding * 2));

  return {
    center: { x: (left + right) / 2, y: (top + bottom) / 2 },
    zoom: clampLabZoom(Math.min(availableWidth / extentX, availableHeight / extentY))
  };
}

/**
 * Moves toward a target with a frame-rate independent smoothing response.
 * A response of 0 is an immediate snap; a larger value follows more slowly.
 */
export function followLabCamera(
  camera: LabCameraState,
  target: RenderPoint,
  elapsedSeconds: number,
  responseSeconds = 0.18
): LabCameraState {
  if (
    !Number.isFinite(target.x) ||
    !Number.isFinite(target.y) ||
    !Number.isFinite(elapsedSeconds)
  ) {
    return camera;
  }

  const duration = Math.max(0, responseSeconds);
  const alpha = duration === 0 ? 1 : 1 - Math.exp(-Math.max(0, elapsedSeconds) / duration);

  return {
    zoom: clampLabZoom(camera.zoom),
    center: {
      x: camera.center.x + (target.x - camera.center.x) * alpha,
      y: camera.center.y + (target.y - camera.center.y) * alpha
    }
  };
}
