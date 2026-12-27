export interface Point2D {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface CameraState {
  zoom: number;
  panX: number;
  panY: number;
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 20;

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function worldToScreen(
  world: Point2D,
  camera: CameraState,
  viewport: ViewportSize
): Point2D {
  return {
    x: viewport.width / 2 + camera.panX + world.x * camera.zoom,
    y: viewport.height / 2 + camera.panY + world.y * camera.zoom
  };
}

export function screenToWorld(
  screen: Point2D,
  camera: CameraState,
  viewport: ViewportSize
): Point2D {
  return {
    x: (screen.x - viewport.width / 2 - camera.panX) / camera.zoom,
    y: (screen.y - viewport.height / 2 - camera.panY) / camera.zoom
  };
}

export function zoomCameraAtScreenPoint(
  camera: CameraState,
  viewport: ViewportSize,
  screenPoint: Point2D,
  requestedZoom: number
): CameraState {
  const worldPoint = screenToWorld(screenPoint, camera, viewport);
  const zoom = clampZoom(requestedZoom);

  return {
    zoom,
    panX: screenPoint.x - viewport.width / 2 - worldPoint.x * zoom,
    panY: screenPoint.y - viewport.height / 2 - worldPoint.y * zoom
  };
}
