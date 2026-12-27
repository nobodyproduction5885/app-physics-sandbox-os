import React, { useCallback, useEffect, useRef } from "react";
import {
  canvasToWorld,
  frameLabCamera,
  panLabCameraByCanvasDelta,
  worldToCanvas,
  zoomLabCameraAtCanvasPoint
} from "./camera";
import { renderOrbitalScene, type OrbitalRenderScene } from "./orbitalRenderer";
import type { CanvasViewport, LabCameraState, RenderPoint } from "./types";
import {
  cancelDirectManipulation,
  finishDirectManipulation,
  NO_DIRECT_MANIPULATION,
  startDirectManipulation,
  updateDirectManipulation,
  type DirectManipulationCommit,
  type DirectManipulationGesture,
  type DirectManipulationPreview
} from "../../interactions/gestures/directManipulation";
import {
  applySelectionChange,
  bodiesWithinWorldRectangle,
  findRenderableBodyAtPoint,
  type SelectionChangeMode
} from "../../interactions/selection/selection";
import { isEditableTarget, LAB_TOOLS, toolFromKeyboardEvent, type LabToolId } from "../../interactions/tools/toolDefinitions";

export interface OrbitalCanvasProps
  extends Omit<OrbitalRenderScene, "camera" | "selectedIds" | "interactionPreview"> {
  camera: LabCameraState;
  selectedIds?: readonly string[];
  activeTool?: LabToolId;
  editable?: boolean;
  className?: string;
  ariaLabel?: string;
  onCameraChange?: (camera: LabCameraState, reason: "pan" | "zoom" | "frame") => void;
  onSelectionChange?: (
    ids: readonly string[],
    reason: "point" | "rectangle"
  ) => void;
  onToolChange?: (tool: LabToolId) => void;
  onManipulationPreview?: (preview: DirectManipulationPreview | null) => void;
  onManipulationCommit?: (commit: DirectManipulationCommit) => void;
  onManipulationCancel?: () => void;
}

interface PanSession {
  kind: "pan";
  pointerId: number;
  lastCanvasPoint: RenderPoint;
}

interface ManipulationSession {
  kind: "manipulation";
  gesture: DirectManipulationPreview;
  selectionMode: SelectionChangeMode;
}

type PointerSession = PanSession | ManipulationSession | null;

const INITIAL_VIEWPORT: CanvasViewport = { width: 1, height: 1, dpr: 1 };

/**
 * A controlled high-DPI canvas surface. It owns only transient pointer state;
 * simulation, selection, camera, and undo policies remain supplied by its host.
 */
export const OrbitalCanvas: React.FC<OrbitalCanvasProps> = (props) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<CanvasViewport>(INITIAL_VIEWPORT);
  const cameraRef = useRef(props.camera);
  const latestPropsRef = useRef(props);
  const pointerSessionRef = useRef<PointerSession>(null);
  const previewRef = useRef<DirectManipulationPreview | null>(null);
  const frameRef = useRef<number | null>(null);

  latestPropsRef.current = props;
  cameraRef.current = props.camera;

  const draw = useCallback(() => {
    frameRef.current = null;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const context = canvas.getContext("2d");
    if (!context) return;

    const latest = latestPropsRef.current;
    renderOrbitalScene(context, viewportRef.current, {
      ...latest,
      camera: cameraRef.current,
      selectedIds: latest.selectedIds,
      interactionPreview: previewRef.current ?? undefined
    });
    drawSelectionRectangle(context, viewportRef.current, cameraRef.current, previewRef.current);
  }, []);

  const scheduleDraw = useCallback(() => {
    if (frameRef.current !== null) return;
    frameRef.current = window.requestAnimationFrame(draw);
  }, [draw]);

  const publishCamera = useCallback(
    (camera: LabCameraState, reason: "pan" | "zoom" | "frame") => {
      cameraRef.current = camera;
      latestPropsRef.current.onCameraChange?.(camera, reason);
      scheduleDraw();
    },
    [scheduleDraw]
  );

  const publishPreview = useCallback(
    (gesture: DirectManipulationGesture) => {
      const preview = gesture.kind === "none" ? null : gesture;
      previewRef.current = preview;
      latestPropsRef.current.onManipulationPreview?.(preview);
      scheduleDraw();
    },
    [scheduleDraw]
  );

  useEffect(() => {
    scheduleDraw();
  }, [props, scheduleDraw]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(height * dpr));

      if (canvas.width !== backingWidth) canvas.width = backingWidth;
      if (canvas.height !== backingHeight) canvas.height = backingHeight;
      viewportRef.current = { width, height, dpr };
      scheduleDraw();
    };

    resize();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(resize);
      observer.observe(canvas);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [scheduleDraw]);

  useEffect(
    () => () => {
      if (frameRef.current !== null) window.cancelAnimationFrame(frameRef.current);
    },
    []
  );

  const canvasPointFor = (event: React.PointerEvent<HTMLCanvasElement> | React.WheelEvent<HTMLCanvasElement>): RenderPoint => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const capturePointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const releasePointer = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const latest = latestPropsRef.current;
    const activeTool = latest.activeTool ?? "select";
    const canvasPoint = canvasPointFor(event);
    const worldPoint = canvasToWorld(canvasPoint, cameraRef.current, viewportRef.current);
    const panRequested =
      event.button === 1 ||
      activeTool === "pan" ||
      event.shiftKey && activeTool !== "select";

    if (panRequested) {
      event.preventDefault();
      capturePointer(event);
      pointerSessionRef.current = {
        kind: "pan",
        pointerId: event.pointerId,
        lastCanvasPoint: canvasPoint
      };
      return;
    }
    if (event.button !== 0) return;

    const hit = findRenderableBodyAtPoint(latest.bodies, worldPoint, {
      zoom: cameraRef.current.zoom
    });
    const selectionMode = event.metaKey || event.ctrlKey ? "toggle" : event.shiftKey ? "add" : "replace";

    if (activeTool === "select") {
      if (hit) {
        const nextSelection = applySelectionChange(latest.selectedIds ?? [], [hit.id], selectionMode);
        latest.onSelectionChange?.(nextSelection, "point");
      } else if (selectionMode === "replace") {
        latest.onSelectionChange?.([], "point");
      }
    }

    const gesture = startDirectManipulation({
      tool: activeTool,
      pointerId: event.pointerId,
      point: worldPoint,
      targetBodyId: hit?.id,
      selectedIds: latest.selectedIds,
      canMove: latest.editable !== false && !hit?.locked && !hit?.anchored
    });
    if (gesture.kind === "none") return;

    event.preventDefault();
    capturePointer(event);
    pointerSessionRef.current = { kind: "manipulation", gesture, selectionMode };
    publishPreview(gesture);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const session = pointerSessionRef.current;
    if (!session) return;
    const canvasPoint = canvasPointFor(event);

    if (session.kind === "pan") {
      if (session.pointerId !== event.pointerId) return;
      event.preventDefault();
      const delta = {
        x: canvasPoint.x - session.lastCanvasPoint.x,
        y: canvasPoint.y - session.lastCanvasPoint.y
      };
      publishCamera(panLabCameraByCanvasDelta(cameraRef.current, delta), "pan");
      session.lastCanvasPoint = canvasPoint;
      return;
    }

    if (session.gesture.pointerId !== event.pointerId) return;
    event.preventDefault();
    const worldPoint = canvasToWorld(canvasPoint, cameraRef.current, viewportRef.current);
    const nextGesture = updateDirectManipulation(session.gesture, event.pointerId, worldPoint);
    if (nextGesture.kind === "none") return;
    session.gesture = nextGesture;
    publishPreview(session.gesture);
  };

  const finishPointerSession = (event: React.PointerEvent<HTMLCanvasElement>, cancelled: boolean) => {
    const session = pointerSessionRef.current;
    if (!session) return;
    if (session.kind === "pan") {
      if (session.pointerId === event.pointerId) pointerSessionRef.current = null;
      releasePointer(event);
      return;
    }
    if (session.gesture.pointerId !== event.pointerId) return;

    pointerSessionRef.current = null;
    if (cancelled) {
      publishPreview(cancelDirectManipulation());
      latestPropsRef.current.onManipulationCancel?.();
      releasePointer(event);
      return;
    }

    const canvasPoint = canvasPointFor(event);
    const worldPoint = canvasToWorld(canvasPoint, cameraRef.current, viewportRef.current);
    const finalGesture = updateDirectManipulation(session.gesture, event.pointerId, worldPoint);
    const commit = finishDirectManipulation(finalGesture);
    publishPreview(NO_DIRECT_MANIPULATION);
    if (commit?.type === "selection-rectangle") {
      const selected = bodiesWithinWorldRectangle(latestPropsRef.current.bodies, commit.rectangle);
      const next = applySelectionChange(
        latestPropsRef.current.selectedIds ?? [],
        selected,
        session.selectionMode
      );
      latestPropsRef.current.onSelectionChange?.(next, "rectangle");
    }
    if (commit) latestPropsRef.current.onManipulationCommit?.(commit);
    releasePointer(event);
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const canvasPoint = canvasPointFor(event);
    const factor = Math.exp(-event.deltaY * 0.0015);
    publishCamera(
      zoomLabCameraAtCanvasPoint(
        cameraRef.current,
        viewportRef.current,
        canvasPoint,
        cameraRef.current.zoom * factor
      ),
      "zoom"
    );
  };

  const cancelActiveGesture = () => {
    const session = pointerSessionRef.current;
    if (session?.kind !== "manipulation") return false;
    pointerSessionRef.current = null;
    publishPreview(cancelDirectManipulation());
    latestPropsRef.current.onManipulationCancel?.();
    return true;
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (isEditableTarget(event.target)) return;
    if (event.key === "Escape") {
      if (cancelActiveGesture()) event.preventDefault();
      return;
    }

    const tool = toolFromKeyboardEvent(event.nativeEvent);
    if (tool) {
      event.preventDefault();
      latestPropsRef.current.onToolChange?.(tool);
      return;
    }

    if (event.code === "KeyF" || event.code === "Home") {
      event.preventDefault();
      const selected = new Set(latestPropsRef.current.selectedIds ?? []);
      const visibleBodies =
        event.code === "KeyF" && selected.size > 0
          ? latestPropsRef.current.bodies.filter((body) => selected.has(body.id))
          : latestPropsRef.current.bodies;
      const points = visibleBodies.flatMap((body) => [
        { x: body.position.x - body.radius, y: body.position.y - body.radius },
        { x: body.position.x + body.radius, y: body.position.y + body.radius }
      ]);
      publishCamera(frameLabCamera(points, viewportRef.current, cameraRef.current), "frame");
    }
  };

  const activeTool = props.activeTool ?? "select";
  return (
    <canvas
      ref={canvasRef}
      className={props.className}
      tabIndex={0}
      role="application"
      aria-label={props.ariaLabel ?? "Interactive orbital simulation canvas"}
      title={`${LAB_TOOLS[activeTool].description} Scroll to zoom. Shift-drag or middle-drag pans. Escape cancels a gesture.`}
      style={{ cursor: LAB_TOOLS[activeTool].cursor, touchAction: "none" }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => finishPointerSession(event, false)}
      onPointerCancel={(event) => finishPointerSession(event, true)}
      onWheel={handleWheel}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    />
  );
};

function drawSelectionRectangle(
  context: CanvasRenderingContext2D,
  viewport: CanvasViewport,
  camera: LabCameraState,
  preview: DirectManipulationPreview | null
): void {
  if (!preview || preview.kind !== "selection-rectangle") return;
  const start = worldToCanvas(preview.start, camera, viewport);
  const end = worldToCanvas(preview.current, camera, viewport);
  context.save();
  context.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
  context.strokeStyle = "rgba(121, 223, 253, 0.95)";
  context.fillStyle = "rgba(121, 223, 253, 0.12)";
  context.lineWidth = 1;
  context.setLineDash([5, 3]);
  const x = Math.min(start.x, end.x);
  const y = Math.min(start.y, end.y);
  const width = Math.abs(end.x - start.x);
  const height = Math.abs(end.y - start.y);
  context.fillRect(x, y, width, height);
  context.strokeRect(x, y, width, height);
  context.restore();
}
