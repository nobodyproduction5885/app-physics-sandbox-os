import type { DirectManipulationPreview } from "../../interactions/gestures/directManipulation";
import type { OverlayState } from "../overlays/overlayManager";
import { BoundedTrail, trailPointOpacity, type TrailPoint } from "../trails/BoundedTrail";
import { layoutCanvasLabels } from "../labels/labelLayout";
import { DEFAULT_LAB_THEME, getLabTheme, type LabTheme, type LabThemeId } from "../themes/labThemes";
import { worldToCanvas } from "./camera";
import type {
  CanvasViewport,
  LabCameraState,
  MeasurementRuler,
  RenderBody,
  RenderMarker,
  RenderPath,
  RenderPoint,
  RenderVectorSettings
} from "./types";

export type TrailSource = BoundedTrail | readonly TrailPoint[];

export interface RadiusOverlay {
  id: string;
  center: RenderPoint;
  radius: number;
  label?: string;
  color?: string;
}

export interface PairwiseForceOverlay {
  from: RenderPoint;
  to: RenderPoint;
  label?: string;
}

export interface OrbitalRenderScene {
  bodies: readonly RenderBody[];
  camera: LabCameraState;
  overlays: OverlayState;
  selectedIds?: ReadonlySet<string> | readonly string[];
  trails?: ReadonlyMap<string, TrailSource>;
  predictedPaths?: readonly RenderPath[];
  analyticOrbitPaths?: readonly RenderPath[];
  markers?: readonly RenderMarker[];
  centerOfMass?: RenderPoint;
  barycenter?: RenderPoint;
  measurement?: MeasurementRuler | null;
  hillSpheres?: readonly RadiusOverlay[];
  spheresOfInfluence?: readonly RadiusOverlay[];
  lagrangePoints?: readonly RenderMarker[];
  pairwiseForce?: PairwiseForceOverlay | null;
  vectorSettings?: RenderVectorSettings;
  theme?: LabThemeId | LabTheme;
  unitLabel?: string;
  interactionPreview?: DirectManipulationPreview;
}

const EMPTY_SELECTED_IDS: ReadonlySet<string> = new Set();
const DEFAULT_VECTOR_SETTINGS: Required<RenderVectorSettings> = {
  velocityScale: 1,
  accelerationScale: 18,
  forceScale: 0.5
};

/**
 * Draws a full orbital scene in CSS-pixel coordinates. The caller owns canvas
 * sizing and should invoke it whenever the immutable scene snapshot changes.
 */
export function renderOrbitalScene(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  scene: OrbitalRenderScene
): void {
  const theme = resolveTheme(scene.theme);
  const selectedIds = toSelectedSet(scene.selectedIds);
  const vectorSettings = { ...DEFAULT_VECTOR_SETTINGS, ...scene.vectorSettings };

  context.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
  context.clearRect(0, 0, viewport.width, viewport.height);
  context.fillStyle = theme.canvasBackground;
  context.fillRect(0, 0, viewport.width, viewport.height);

  if (scene.overlays.grid || scene.overlays.axes) {
    drawGrid(context, viewport, scene.camera, theme, scene.overlays.grid, scene.overlays.axes);
  }

  context.save();
  applyWorldTransform(context, viewport, scene.camera);

  if (scene.overlays["hill-sphere"]) {
    drawRadiusOverlays(context, scene.hillSpheres, scene.camera.zoom, theme.analyticOrbit);
  }
  if (scene.overlays["sphere-of-influence"]) {
    drawRadiusOverlays(context, scene.spheresOfInfluence, scene.camera.zoom, theme.predictedPath);
  }
  if (scene.overlays["analytic-orbit"]) {
    drawPaths(context, scene.analyticOrbitPaths, scene.camera.zoom, theme.analyticOrbit, true);
  }
  if (scene.overlays["predicted-path"]) {
    drawPaths(context, scene.predictedPaths, scene.camera.zoom, theme.predictedPath, true);
  }
  if (scene.overlays.trails) {
    drawTrails(context, scene.bodies, scene.trails, scene.camera.zoom);
  }
  if (scene.overlays["center-of-mass"] && scene.centerOfMass) {
    drawCross(context, scene.centerOfMass, 5 / scene.camera.zoom, theme.centerOfMass, scene.camera.zoom);
  }
  if (scene.overlays.barycenter && scene.barycenter) {
    drawDiamond(context, scene.barycenter, 5 / scene.camera.zoom, theme.measurement, scene.camera.zoom);
  }
  if (scene.overlays["lagrange-points"]) {
    drawMarkers(context, scene.lagrangePoints, scene.camera.zoom, theme);
  }
  if (
    scene.overlays["collision-markers"] ||
    scene.overlays["closest-approach-markers"] ||
    scene.overlays["periapsis-apoapsis-markers"] ||
    scene.overlays["escape-capture-markers"]
  ) {
    drawFilteredMarkers(context, scene.markers, scene.overlays, scene.camera.zoom, theme);
  }
  if (scene.overlays["selected-pairwise-force"] && scene.pairwiseForce) {
    drawArrow(context, scene.pairwiseForce.from, scene.pairwiseForce.to, theme.force, scene.camera.zoom);
  }
  if (scene.overlays["measurement-ruler"] && scene.measurement) {
    drawMeasurement(context, scene.measurement, scene.camera.zoom, theme);
  }

  for (const body of scene.bodies) {
    drawBody(context, body, selectedIds.has(body.id), scene.camera.zoom, theme);
    if (scene.overlays["velocity-vectors"]) {
      drawBodyVector(context, body, body.velocity, vectorSettings.velocityScale, theme.velocity, scene.camera.zoom);
    }
    if (scene.overlays["acceleration-vectors"] && body.acceleration) {
      drawBodyVector(context, body, body.acceleration, vectorSettings.accelerationScale, theme.acceleration, scene.camera.zoom);
    }
    if (scene.overlays["net-force-vectors"] && body.force) {
      drawBodyVector(context, body, body.force, vectorSettings.forceScale, theme.force, scene.camera.zoom);
    }
  }

  drawInteractionPreview(context, scene.interactionPreview, scene.bodies, selectedIds, scene.camera.zoom, theme);
  context.restore();

  if (scene.overlays["body-labels"]) {
    drawLabels(context, viewport, scene, selectedIds, theme);
  }
  if (scene.overlays["scale-indicator"]) {
    drawScaleIndicator(context, viewport, scene.camera, theme, scene.unitLabel ?? "u");
  }
}

function resolveTheme(theme: OrbitalRenderScene["theme"]): LabTheme {
  if (!theme) return getLabTheme(DEFAULT_LAB_THEME);
  return typeof theme === "string" ? getLabTheme(theme) : theme;
}

function toSelectedSet(ids: OrbitalRenderScene["selectedIds"]): ReadonlySet<string> {
  if (!ids) return EMPTY_SELECTED_IDS;
  return ids instanceof Set ? ids : new Set(ids);
}

function applyWorldTransform(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  camera: LabCameraState
): void {
  context.translate(viewport.width / 2, viewport.height / 2);
  context.scale(camera.zoom, camera.zoom);
  context.translate(-camera.center.x, -camera.center.y);
}

function drawGrid(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  camera: LabCameraState,
  theme: LabTheme,
  includeGrid: boolean,
  includeAxes: boolean
): void {
  const majorWorldStep = preferredGridStep(88 / camera.zoom);
  const minorWorldStep = majorWorldStep / 5;
  const left = camera.center.x - viewport.width / 2 / camera.zoom;
  const right = camera.center.x + viewport.width / 2 / camera.zoom;
  const top = camera.center.y - viewport.height / 2 / camera.zoom;
  const bottom = camera.center.y + viewport.height / 2 / camera.zoom;

  context.save();
  context.lineWidth = 1;
  if (includeGrid) {
    context.strokeStyle = theme.gridMinor;
    drawScreenGridLines(context, left, right, top, bottom, minorWorldStep, camera, viewport);
    context.strokeStyle = theme.gridMajor;
    drawScreenGridLines(context, left, right, top, bottom, majorWorldStep, camera, viewport);
  }
  if (includeAxes) {
    const origin = worldToCanvas({ x: 0, y: 0 }, camera, viewport);
    context.strokeStyle = theme.axes;
    context.beginPath();
    context.moveTo(Math.round(origin.x) + 0.5, 0);
    context.lineTo(Math.round(origin.x) + 0.5, viewport.height);
    context.moveTo(0, Math.round(origin.y) + 0.5);
    context.lineTo(viewport.width, Math.round(origin.y) + 0.5);
    context.stroke();
  }
  context.restore();
}

function drawScreenGridLines(
  context: CanvasRenderingContext2D,
  left: number,
  right: number,
  top: number,
  bottom: number,
  step: number,
  camera: LabCameraState,
  viewport: CanvasViewport
): void {
  if (!Number.isFinite(step) || step <= 0) return;
  const firstX = Math.ceil(left / step) * step;
  const firstY = Math.ceil(top / step) * step;
  context.beginPath();
  for (let x = firstX; x <= right; x += step) {
    const screenX = Math.round(worldToCanvas({ x, y: 0 }, camera, viewport).x) + 0.5;
    context.moveTo(screenX, 0);
    context.lineTo(screenX, viewport.height);
  }
  for (let y = firstY; y <= bottom; y += step) {
    const screenY = Math.round(worldToCanvas({ x: 0, y }, camera, viewport).y) + 0.5;
    context.moveTo(0, screenY);
    context.lineTo(viewport.width, screenY);
  }
  context.stroke();
}

function preferredGridStep(target: number): number {
  const power = Math.pow(10, Math.floor(Math.log10(Math.max(target, 1e-12))));
  const normalized = target / power;
  const factor = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return factor * power;
}

function drawPaths(
  context: CanvasRenderingContext2D,
  paths: readonly RenderPath[] | undefined,
  zoom: number,
  fallbackColor: string,
  defaultDashed: boolean
): void {
  if (!paths) return;
  context.save();
  context.lineWidth = 1.25 / zoom;
  for (const path of paths) {
    if (path.points.length < 2) continue;
    context.strokeStyle = path.color ?? fallbackColor;
    context.setLineDash(path.dashed ?? defaultDashed ? [5 / zoom, 4 / zoom] : []);
    context.beginPath();
    context.moveTo(path.points[0].x, path.points[0].y);
    for (let index = 1; index < path.points.length; index += 1) {
      context.lineTo(path.points[index].x, path.points[index].y);
    }
    context.stroke();
  }
  context.restore();
}

function drawTrails(
  context: CanvasRenderingContext2D,
  bodies: readonly RenderBody[],
  trails: ReadonlyMap<string, TrailSource> | undefined,
  zoom: number
): void {
  if (!trails) return;
  for (const body of bodies) {
    const trail = trails.get(body.id);
    if (!trail) continue;
    drawTrail(context, trail, body.color, zoom);
  }
}

function drawTrail(
  context: CanvasRenderingContext2D,
  source: TrailSource,
  color: string,
  zoom: number
): void {
  const pointCount = source instanceof BoundedTrail ? source.size : source.length;
  if (pointCount < 2) return;
  const chunks = Math.min(10, Math.max(2, Math.ceil(pointCount / 60)));
  let previous: RenderPoint | null = null;
  let lastChunk = -1;

  context.save();
  context.strokeStyle = color;
  context.lineWidth = 1.2 / zoom;
  context.lineCap = "round";
  iterateTrail(source, (point, index) => {
    const chunk = Math.min(chunks - 1, Math.floor((index * chunks) / pointCount));
    if (previous === null) {
      context.globalAlpha = trailPointOpacity(index, pointCount, 0.08);
      context.beginPath();
      context.moveTo(point.x, point.y);
      previous = point;
      lastChunk = chunk;
      return;
    }
    if (chunk !== lastChunk) {
      context.lineTo(previous.x, previous.y);
      context.stroke();
      context.globalAlpha = trailPointOpacity(index, pointCount, 0.08);
      context.beginPath();
      context.moveTo(previous.x, previous.y);
      lastChunk = chunk;
    }
    context.lineTo(point.x, point.y);
    previous = point;
  });
  context.stroke();
  context.restore();
}

function iterateTrail(source: TrailSource, callback: (point: RenderPoint, index: number) => void): void {
  if (source instanceof BoundedTrail) {
    source.forEachRaw((x, y, _time, index) => callback({ x, y }, index));
    return;
  }
  for (let index = 0; index < source.length; index += 1) callback(source[index], index);
}

function drawRadiusOverlays(
  context: CanvasRenderingContext2D,
  overlays: readonly RadiusOverlay[] | undefined,
  zoom: number,
  fallbackColor: string
): void {
  if (!overlays) return;
  context.save();
  context.lineWidth = 1 / zoom;
  context.setLineDash([4 / zoom, 3 / zoom]);
  for (const overlay of overlays) {
    if (!Number.isFinite(overlay.radius) || overlay.radius <= 0) continue;
    context.strokeStyle = overlay.color ?? fallbackColor;
    context.beginPath();
    context.arc(overlay.center.x, overlay.center.y, overlay.radius, 0, Math.PI * 2);
    context.stroke();
  }
  context.restore();
}

function drawBody(
  context: CanvasRenderingContext2D,
  body: RenderBody,
  selected: boolean,
  zoom: number,
  theme: LabTheme
): void {
  context.save();
  context.shadowBlur = Math.min(18 / zoom, Math.max(2 / zoom, body.radius * 1.3));
  context.shadowColor = body.color;
  context.fillStyle = body.color;
  context.beginPath();
  context.arc(body.position.x, body.position.y, Math.max(0.5 / zoom, body.radius), 0, Math.PI * 2);
  context.fill();
  context.shadowBlur = 0;

  if (selected) {
    context.strokeStyle = theme.selection;
    context.lineWidth = 1.75 / zoom;
    context.beginPath();
    context.arc(body.position.x, body.position.y, body.radius + 3.5 / zoom, 0, Math.PI * 2);
    context.stroke();
  }
  if (body.locked || body.anchored) {
    const size = 3 / zoom;
    context.strokeStyle = theme.text;
    context.lineWidth = 1 / zoom;
    context.beginPath();
    context.rect(body.position.x - size, body.position.y - size, size * 2, size * 2);
    context.stroke();
  }
  context.restore();
}

function drawBodyVector(
  context: CanvasRenderingContext2D,
  body: RenderBody,
  vector: RenderPoint,
  scale: number,
  color: string,
  zoom: number
): void {
  if (!Number.isFinite(vector.x) || !Number.isFinite(vector.y)) return;
  const end = {
    x: body.position.x + vector.x * scale,
    y: body.position.y + vector.y * scale
  };
  drawArrow(context, body.position, end, color, zoom);
}

function drawArrow(
  context: CanvasRenderingContext2D,
  start: RenderPoint,
  end: RenderPoint,
  color: string,
  zoom: number
): void {
  const deltaX = end.x - start.x;
  const deltaY = end.y - start.y;
  const distance = Math.hypot(deltaX, deltaY);
  if (distance < 1e-9) return;
  const head = Math.min(distance * 0.45, 8 / zoom);
  const angle = Math.atan2(deltaY, deltaX);
  context.save();
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineWidth = 1.25 / zoom;
  context.lineCap = "round";
  context.beginPath();
  context.moveTo(start.x, start.y);
  context.lineTo(end.x, end.y);
  context.stroke();
  context.beginPath();
  context.moveTo(end.x, end.y);
  context.lineTo(
    end.x - head * Math.cos(angle - Math.PI / 6),
    end.y - head * Math.sin(angle - Math.PI / 6)
  );
  context.lineTo(
    end.x - head * Math.cos(angle + Math.PI / 6),
    end.y - head * Math.sin(angle + Math.PI / 6)
  );
  context.closePath();
  context.fill();
  context.restore();
}

function drawCross(
  context: CanvasRenderingContext2D,
  point: RenderPoint,
  radius: number,
  color: string,
  zoom: number
): void {
  context.save();
  context.strokeStyle = color;
  context.lineWidth = 1.5 / zoom;
  context.beginPath();
  context.moveTo(point.x - radius, point.y);
  context.lineTo(point.x + radius, point.y);
  context.moveTo(point.x, point.y - radius);
  context.lineTo(point.x, point.y + radius);
  context.stroke();
  context.restore();
}

function drawDiamond(
  context: CanvasRenderingContext2D,
  point: RenderPoint,
  radius: number,
  color: string,
  zoom: number
): void {
  context.save();
  context.strokeStyle = color;
  context.lineWidth = 1.5 / zoom;
  context.beginPath();
  context.moveTo(point.x, point.y - radius);
  context.lineTo(point.x + radius, point.y);
  context.lineTo(point.x, point.y + radius);
  context.lineTo(point.x - radius, point.y);
  context.closePath();
  context.stroke();
  context.restore();
}

function drawMarkers(
  context: CanvasRenderingContext2D,
  markers: readonly RenderMarker[] | undefined,
  zoom: number,
  theme: LabTheme
): void {
  if (!markers) return;
  for (const marker of markers) {
    const radius = 4 / zoom;
    context.save();
    context.fillStyle = marker.color ?? theme.event;
    context.beginPath();
    context.arc(marker.position.x, marker.position.y, radius, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }
}

function drawFilteredMarkers(
  context: CanvasRenderingContext2D,
  markers: readonly RenderMarker[] | undefined,
  overlays: OverlayState,
  zoom: number,
  theme: LabTheme
): void {
  if (!markers) return;
  const visible = markers.filter((marker) => {
    if (marker.kind === "collision") return overlays["collision-markers"];
    if (marker.kind === "closest-approach") return overlays["closest-approach-markers"];
    if (marker.kind === "periapsis" || marker.kind === "apoapsis") {
      return overlays["periapsis-apoapsis-markers"];
    }
    if (marker.kind === "escape" || marker.kind === "capture") {
      return overlays["escape-capture-markers"];
    }
    return false;
  });
  drawMarkers(context, visible, zoom, theme);
}

function drawMeasurement(
  context: CanvasRenderingContext2D,
  measurement: MeasurementRuler,
  zoom: number,
  theme: LabTheme
): void {
  context.save();
  context.strokeStyle = theme.measurement;
  context.lineWidth = 1.25 / zoom;
  context.setLineDash([4 / zoom, 3 / zoom]);
  context.beginPath();
  context.moveTo(measurement.start.x, measurement.start.y);
  context.lineTo(measurement.end.x, measurement.end.y);
  context.stroke();
  context.restore();
}

function drawInteractionPreview(
  context: CanvasRenderingContext2D,
  preview: DirectManipulationPreview | undefined,
  bodies: readonly RenderBody[],
  selectedIds: ReadonlySet<string>,
  zoom: number,
  theme: LabTheme
): void {
  if (!preview || preview.kind === "selection-rectangle") return;
  if (preview.kind === "create") {
    context.save();
    context.globalAlpha = 0.62;
    context.fillStyle = theme.text;
    context.beginPath();
    context.arc(preview.start.x, preview.start.y, 4 / zoom, 0, Math.PI * 2);
    context.fill();
    context.restore();
    drawArrow(context, preview.start, preview.current, theme.velocity, zoom);
    return;
  }
  if (preview.kind === "impulse") {
    drawArrow(context, preview.start, preview.current, theme.force, zoom);
    return;
  }
  if (preview.kind === "measure") {
    drawMeasurement(context, { start: preview.start, end: preview.current }, zoom, theme);
    return;
  }
  const delta = { x: preview.current.x - preview.start.x, y: preview.current.y - preview.start.y };
  const movingIds = new Set(preview.bodyIds);
  context.save();
  context.globalAlpha = 0.45;
  for (const body of bodies) {
    if (!movingIds.has(body.id) || body.locked || body.anchored) continue;
    drawBody(
      context,
      { ...body, position: { x: body.position.x + delta.x, y: body.position.y + delta.y } },
      selectedIds.has(body.id),
      zoom,
      theme
    );
  }
  context.restore();
}

function drawLabels(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  scene: OrbitalRenderScene,
  selectedIds: ReadonlySet<string>,
  theme: LabTheme
): void {
  context.save();
  context.font = "500 12px ui-sans-serif, system-ui, sans-serif";
  const placements = layoutCanvasLabels(
    scene.bodies.map((body) => ({
      id: body.id,
      text: body.label ?? body.id,
      anchor: worldToCanvas(body.position, scene.camera, viewport),
      radius: Math.max(3, body.radius * scene.camera.zoom),
      priority: selectedIds.has(body.id) ? 1 : 0
    })),
    {
      viewport,
      fontSize: 12,
      measureText: (text) => context.measureText(text).width
    }
  );
  context.fillStyle = theme.text;
  context.shadowColor = theme.canvasBackground;
  context.shadowBlur = 3;
  for (const placement of placements) {
    context.textAlign = placement.align;
    context.textBaseline = placement.baseline;
    context.fillText(placement.text, placement.x, placement.y);
  }
  context.restore();
}

function drawScaleIndicator(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  camera: LabCameraState,
  theme: LabTheme,
  unitLabel: string
): void {
  const targetPixels = Math.max(56, Math.min(112, viewport.width * 0.16));
  const worldLength = preferredGridStep(targetPixels / camera.zoom);
  const pixels = worldLength * camera.zoom;
  const x = 18;
  const y = viewport.height - 20;
  context.save();
  context.strokeStyle = theme.text;
  context.fillStyle = theme.mutedText;
  context.lineWidth = 1.5;
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + pixels, y);
  context.moveTo(x, y - 4);
  context.lineTo(x, y + 4);
  context.moveTo(x + pixels, y - 4);
  context.lineTo(x + pixels, y + 4);
  context.stroke();
  context.font = "500 11px ui-sans-serif, system-ui, sans-serif";
  context.textBaseline = "bottom";
  context.fillText(`${formatScale(worldLength)} ${unitLabel}`, x, y - 7);
  context.restore();
}

function formatScale(value: number): string {
  if (value >= 1000 || value < 0.01) return value.toExponential(1);
  if (value >= 100) return value.toFixed(0);
  if (value >= 1) return value.toFixed(value >= 10 ? 0 : 1).replace(/\.0$/, "");
  return value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}
