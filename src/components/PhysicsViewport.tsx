import React, { useEffect, useRef, useState } from "react";
import type { Body, FluidCell, Qubit, Vec2 } from "../physics/types";
import { consumeFixedSteps } from "../simulation/fixedStep";
import type { SimulationEvent } from "../simulation/core";
import { computeAccelerations } from "../simulation/forces/gravity";
import { createLiveSimulationDefinition } from "../simulation/liveAdapter";
import {
  isChallengeToolAllowed,
  isLaboratoryInteractionAllowed
} from "../challenges/runtime/challengeSession";
import {
  useUniverseStore,
  type InteractionTool,
  type Measurement
} from "../state/universeStore";
import { useLaboratoryUiStore } from "../state/laboratoryUiStore";
import {
  screenToWorld,
  zoomCameraAtScreenPoint,
  type Point2D,
  type ViewportSize
} from "../viewport/camera";
import type { EditorSelectionMode } from "../interactions/editor/editorSession";
import { resolveCameraTarget } from "../rendering/camera/cameraStory";

interface CanvasMetrics extends ViewportSize {
  dpr: number;
}

type PointerInteraction =
  | { kind: "pan"; pointerId: number; lastClient: Point2D }
  | {
      kind: "select-rectangle";
      pointerId: number;
      startWorld: Vec2;
      currentWorld: Vec2;
      mode: EditorSelectionMode;
    }
  | {
      kind: "create";
      pointerId: number;
      startWorld: Vec2;
      currentWorld: Vec2;
    }
  | {
      kind: "measure";
      pointerId: number;
      startWorld: Vec2;
      currentWorld: Vec2;
      previousMeasurement: Measurement | null;
    }
  | {
      kind: "move-body";
      pointerId: number;
      bodyId: string;
      bodyStartWorld: Vec2;
      pointerStartWorld: Vec2;
      currentWorld: Vec2;
    }
  | {
      kind: "velocity";
      pointerId: number;
      bodyId: string;
      currentWorld: Vec2;
    };

const DEFAULT_METRICS: CanvasMetrics = {
  width: 1,
  height: 1,
  dpr: 1
};
const VELOCITY_DRAG_SCALE = 0.5;
const DRAG_EPSILON = 1e-9;
const MAX_TRAIL_POINTS_PER_BODY = 240;
const TRAIL_SAMPLE_INTERVAL = 0.03;

export const PhysicsViewport: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const metricsRef = useRef<CanvasMetrics>(DEFAULT_METRICS);
  const interactionRef = useRef<PointerInteraction | null>(null);
  const accumulatorRef = useRef(0);
  const lastTimestampRef = useRef<number | null>(null);
  const activeFixedStepRef = useRef<number | null>(null);
  const fpsWindowStartRef = useRef<number | null>(null);
  const frameCountRef = useRef(0);
  const trailsRef = useRef<Map<string, Vec2[]>>(new Map());
  const lastTrailSampleTimeRef = useRef<number | null>(null);

  const simulationType = useUniverseStore((state) => state.simulationType);
  const selectedBodyId = useUniverseStore((state) => state.selectedBodyId);
  const activeTool = useUniverseStore((state) => state.activeTool);
  const setSelectedBodyId = useUniverseStore((state) => state.setSelectedBodyId);
  const setViewport = useUniverseStore((state) => state.setViewport);
  const addBody = useUniverseStore((state) => state.addBody);
  const updateBody = useUniverseStore((state) => state.updateBody);
  const removeBody = useUniverseStore((state) => state.removeBody);
  const setMeasurement = useUniverseStore((state) => state.setMeasurement);
  const setEditorSelection = useUniverseStore((state) => state.setEditorSelection);
  const selectBodiesInRectangle = useUniverseStore((state) => state.selectBodiesInRectangle);

  const [interactionKind, setInteractionKind] = useState<PointerInteraction["kind"] | null>(
    null
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, rect.width);
      const height = Math.max(1, rect.height);
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const backingWidth = Math.max(1, Math.round(width * dpr));
      const backingHeight = Math.max(1, Math.round(height * dpr));

      if (canvas.width !== backingWidth) canvas.width = backingWidth;
      if (canvas.height !== backingHeight) canvas.height = backingHeight;
      metricsRef.current = { width, height, dpr };
    };

    resizeCanvas();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(resizeCanvas);
      observer.observe(canvas);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", resizeCanvas);
    return () => window.removeEventListener("resize", resizeCanvas);
  }, []);

  useEffect(() => {
    const handleKeyPress = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLButtonElement ||
        target instanceof HTMLAnchorElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      if (
        simulationType === "nbody" &&
        selectedBodyId &&
        isChallengeToolAllowed(
          useLaboratoryUiStore.getState().activeChallenge,
          "delete-body"
        ) &&
        (event.key === "Delete" || event.key === "Backspace")
      ) {
        event.preventDefault();
        removeBody(selectedBodyId);
      }
    };

    window.addEventListener("keydown", handleKeyPress);
    return () => window.removeEventListener("keydown", handleKeyPress);
  }, [simulationType, selectedBodyId, removeBody]);

  useEffect(() => {
    const cancelActiveInteraction = () => {
      const interaction = interactionRef.current;
      if (interaction?.kind === "measure") {
        setMeasurement(interaction.previousMeasurement);
      }
      interactionRef.current = null;
      setInteractionKind(null);
    };
    document.addEventListener("orbital-cancel-interaction", cancelActiveInteraction);
    return () => document.removeEventListener("orbital-cancel-interaction", cancelActiveInteraction);
  }, [setMeasurement]);

  useEffect(() => {
    let animationId = 0;

    const render = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const context = canvas.getContext("2d");
      if (!context) return;

      const metrics = metricsRef.current;
      const state = useUniverseStore.getState();
      const laboratoryUi = useLaboratoryUiStore.getState();

      context.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);
      context.clearRect(0, 0, metrics.width, metrics.height);

      context.save();
      context.translate(
        metrics.width / 2 + state.viewport.panX,
        metrics.height / 2 + state.viewport.panY
      );
      context.scale(state.viewport.zoom, state.viewport.zoom);

      switch (state.simulationType) {
        case "nbody": {
          const bodies = state.bodies ?? [];
          recordBoundedTrails(
            trailsRef.current,
            bodies,
            state.simulationTime,
            lastTrailSampleTimeRef
          );
          if (laboratoryUi.overlays.grid || laboratoryUi.overlays.axes) {
            drawStudyGrid(
              context,
              metrics,
              state.viewport.zoom,
              laboratoryUi.overlays.grid,
              laboratoryUi.overlays.axes
            );
          }
          if (laboratoryUi.overlays.trails) {
            drawTrails(context, trailsRef.current, bodies, state.viewport.zoom);
          }
          if (laboratoryUi.overlays.orbit) {
            drawInstantaneousOrbitGuide(context, bodies, state.params, state.viewport.zoom);
          }
          const accelerations =
            laboratoryUi.overlays.acceleration || laboratoryUi.overlays.netForce
              ? calculateViewportAccelerations(bodies, state.params)
              : null;
          for (const [bodyIndex, body] of bodies.entries()) {
            drawBody(
              context,
              body,
              body.id === state.selectedBodyId,
              state.viewport.zoom
            );
            if (
              laboratoryUi.overlays.velocity ||
              state.activeTool === "velocity" ||
              body.id === state.selectedBodyId
            ) {
              drawVelocityVector(context, body, state.viewport.zoom);
            }
            const acceleration = accelerations?.[bodyIndex];
            if (acceleration && laboratoryUi.overlays.acceleration) {
              drawDynamicsVector(
                context,
                body,
                acceleration,
                "acceleration",
                state.viewport.zoom,
                "#8cd4ff"
              );
            }
            if (acceleration && laboratoryUi.overlays.netForce) {
              drawDynamicsVector(
                context,
                body,
                acceleration,
                "net-force",
                state.viewport.zoom,
                "#f6b26b"
              );
            }
          }
          if (laboratoryUi.overlays.events) {
            drawEventMarkers(context, bodies, state.simulationEvents, state.viewport.zoom);
          }
          if (laboratoryUi.overlays.centerOfMass) {
            drawCenterOfMass(context, bodies, state.viewport.zoom);
          }
          if (laboratoryUi.overlays.prediction && state.selectedBodyId) {
            const selected = bodies.find((body) => body.id === state.selectedBodyId);
            if (selected) drawVelocityProjection(context, selected, state.viewport.zoom);
          }
          drawInteractionPreview(
            context,
            interactionRef.current,
            bodies,
            state.viewport.zoom
          );
          if (state.measurement && laboratoryUi.overlays.measurement) {
            drawMeasurement(context, state.measurement, state.viewport.zoom);
          }
          break;
        }
        case "quantum":
          for (const qubit of state.qubits ?? []) {
            drawQubit(context, qubit, state.viewport.zoom);
          }
          break;
        case "fluid":
          if (state.fluidGrid) {
            drawFluid(
              context,
              state.fluidGrid,
              metrics.width / state.viewport.zoom,
              metrics.height / state.viewport.zoom,
              state.viewport.zoom
            );
          }
          break;
      }

      context.restore();
      if (state.simulationType === "nbody" && laboratoryUi.overlays.scale) {
        drawScaleIndicator(context, metrics, state.viewport.zoom);
      }
    };

    const loop = (timestamp: number) => {
      if (lastTimestampRef.current === null) {
        lastTimestampRef.current = timestamp;
        fpsWindowStartRef.current = timestamp;
      }

      const elapsedSeconds = Math.max(
        0,
        (timestamp - lastTimestampRef.current) / 1000
      );
      lastTimestampRef.current = timestamp;

      const state = useUniverseStore.getState();
      if (state.simulationType === "nbody" && state.cameraFollowMode !== "none") {
        const target = resolveCameraTarget(
          state.bodies ?? [],
          state.cameraFollowMode,
          state.cameraFollowTargetId,
          state.editorSession.selectedBodyIds
        );
        if (target) {
          state.setViewport({
            panX: -target.x * state.viewport.zoom,
            panY: -target.y * state.viewport.zoom
          });
        } else if (state.cameraFollowMode === "body" || state.cameraFollowMode === "comparison-target") {
          state.setCameraFollow("none");
        }
      }
      if (activeFixedStepRef.current !== state.params.dt) {
        activeFixedStepRef.current = state.params.dt;
        accumulatorRef.current = 0;
      }

      if (state.playing) {
        const result = consumeFixedSteps(
          accumulatorRef.current,
          elapsedSeconds,
          state.params.dt,
          state.playbackSpeed
        );
        accumulatorRef.current = result.accumulatorSeconds;
        if (result.steps > 0) state.advanceSimulation(result.steps);
      } else {
        accumulatorRef.current = 0;
      }

      frameCountRef.current += 1;
      const fpsWindowStart = fpsWindowStartRef.current ?? timestamp;
      const fpsWindowDuration = timestamp - fpsWindowStart;
      if (fpsWindowDuration >= 500) {
        const fps = Math.round((frameCountRef.current * 1000) / fpsWindowDuration);
        useUniverseStore.getState().setFps(fps);
        frameCountRef.current = 0;
        fpsWindowStartRef.current = timestamp;
      }

      render();
      animationId = requestAnimationFrame(loop);
    };

    animationId = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(animationId);
      accumulatorRef.current = 0;
      lastTimestampRef.current = null;
      activeFixedStepRef.current = null;
      fpsWindowStartRef.current = null;
      frameCountRef.current = 0;
    };
  }, []);

  const getScreenPoint = (
    event: React.PointerEvent<HTMLCanvasElement> | React.WheelEvent<HTMLCanvasElement>
  ): Point2D => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top
    };
  };

  const getWorldPoint = (
    event: React.PointerEvent<HTMLCanvasElement> | React.WheelEvent<HTMLCanvasElement>
  ): Vec2 => {
    const state = useUniverseStore.getState();
    return screenToWorld(getScreenPoint(event), state.viewport, metricsRef.current);
  };

  const handleWheel = (event: React.WheelEvent<HTMLCanvasElement>) => {
    event.preventDefault();
    const state = useUniverseStore.getState();
    const screenPoint = getScreenPoint(event);
    const zoomFactor = event.deltaY > 0 ? 0.9 : 1.1;
    setViewport(
      zoomCameraAtScreenPoint(
        state.viewport,
        metricsRef.current,
        screenPoint,
        state.viewport.zoom * zoomFactor
      )
    );
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const state = useUniverseStore.getState();
    const worldPoint = getWorldPoint(event);
    const isPanGesture =
      event.button === 1 ||
      (event.button === 0 && state.activeTool === "pan");

    if (isPanGesture) {
      event.preventDefault();
      capturePointer(event);
      startInteraction({
        kind: "pan",
        pointerId: event.pointerId,
        lastClient: { x: event.clientX, y: event.clientY }
      });
      return;
    }

    if (event.button !== 0 || state.simulationType !== "nbody") return;

    const activeChallenge = useLaboratoryUiStore.getState().activeChallenge;
    if (!isLaboratoryInteractionAllowed(activeChallenge, state.activeTool)) return;

    const body = findBodyAtPoint(state.bodies ?? [], worldPoint, state.viewport.zoom);
    switch (state.activeTool) {
      case "select":
        {
        const selectionMode = selectionModeForPointer(event);
        if (body) setEditorSelection([body.id], selectionMode);
        if (
          body &&
          selectionMode === "replace" &&
          !state.playing &&
          isChallengeToolAllowed(activeChallenge, "edit-body")
        ) {
          event.preventDefault();
          capturePointer(event);
          startInteraction({
            kind: "move-body",
            pointerId: event.pointerId,
            bodyId: body.id,
            bodyStartWorld: { ...body.position },
            pointerStartWorld: worldPoint,
            currentWorld: worldPoint
          });
        } else if (!body) {
          event.preventDefault();
          capturePointer(event);
          startInteraction({
            kind: "select-rectangle",
            pointerId: event.pointerId,
            startWorld: worldPoint,
            currentWorld: worldPoint,
            mode: selectionMode
          });
        }
        break;
        }
      case "create":
        if (state.playing) return;
        event.preventDefault();
        capturePointer(event);
        setSelectedBodyId(null);
        startInteraction({
          kind: "create",
          pointerId: event.pointerId,
          startWorld: worldPoint,
          currentWorld: worldPoint
        });
        break;
      case "velocity":
        if (state.playing || !body) return;
        event.preventDefault();
        capturePointer(event);
        setSelectedBodyId(body.id);
        startInteraction({
          kind: "velocity",
          pointerId: event.pointerId,
          bodyId: body.id,
          currentWorld: worldPoint
        });
        break;
      case "measure":
        event.preventDefault();
        capturePointer(event);
        startInteraction({
          kind: "measure",
          pointerId: event.pointerId,
          startWorld: worldPoint,
          currentWorld: worldPoint,
          previousMeasurement: state.measurement
        });
        setMeasurement({ start: worldPoint, end: worldPoint });
        break;
      case "pan":
        break;
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;

    event.preventDefault();
    if (interaction.kind === "pan") {
      const deltaX = event.clientX - interaction.lastClient.x;
      const deltaY = event.clientY - interaction.lastClient.y;
      const currentCamera = useUniverseStore.getState().viewport;
      setViewport({
        panX: currentCamera.panX + deltaX,
        panY: currentCamera.panY + deltaY
      });
      interactionRef.current = {
        ...interaction,
        lastClient: { x: event.clientX, y: event.clientY }
      };
      return;
    }

    const currentWorld = getWorldPoint(event);
    interactionRef.current = { ...interaction, currentWorld };
    if (interaction.kind === "measure") {
      setMeasurement({ start: interaction.startWorld, end: currentWorld });
    }
  };

  const endInteraction = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;

    const state = useUniverseStore.getState();
    const activeChallenge = useLaboratoryUiStore.getState().activeChallenge;
    const releaseWorld = interaction.kind === "pan" ? null : getWorldPoint(event);

    if (interaction.kind === "select-rectangle" && releaseWorld) {
      selectBodiesInRectangle(
        { start: interaction.startWorld, end: releaseWorld },
        interaction.mode
      );
    } else if (
      interaction.kind === "create" &&
      releaseWorld &&
      isChallengeToolAllowed(activeChallenge, "create-body")
    ) {
      addBody(interaction.startWorld, {
        x: (releaseWorld.x - interaction.startWorld.x) * VELOCITY_DRAG_SCALE,
        y: (releaseWorld.y - interaction.startWorld.y) * VELOCITY_DRAG_SCALE
      });
    } else if (
      interaction.kind === "move-body" &&
      releaseWorld &&
      isChallengeToolAllowed(activeChallenge, "edit-body")
    ) {
      const delta = {
        x: releaseWorld.x - interaction.pointerStartWorld.x,
        y: releaseWorld.y - interaction.pointerStartWorld.y
      };
      if (Math.hypot(delta.x, delta.y) > DRAG_EPSILON) {
        updateBody(interaction.bodyId, {
          position: {
            x: interaction.bodyStartWorld.x + delta.x,
            y: interaction.bodyStartWorld.y + delta.y
          }
        });
      }
    } else if (
      interaction.kind === "velocity" &&
      releaseWorld &&
      isChallengeToolAllowed(activeChallenge, "edit-body")
    ) {
      const body = state.bodies?.find((candidate) => candidate.id === interaction.bodyId);
      if (body) {
        updateBody(body.id, {
          velocity: {
            x: (releaseWorld.x - body.position.x) * VELOCITY_DRAG_SCALE,
            y: (releaseWorld.y - body.position.y) * VELOCITY_DRAG_SCALE
          }
        });
      }
    } else if (interaction.kind === "measure" && releaseWorld) {
      setMeasurement({ start: interaction.startWorld, end: releaseWorld });
    }

    finishInteraction(event);
  };

  const cancelInteraction = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const interaction = interactionRef.current;
    if (!interaction || interaction.pointerId !== event.pointerId) return;
    if (interaction.kind === "measure") {
      setMeasurement(interaction.previousMeasurement);
    }
    finishInteraction(event);
  };

  const startInteraction = (interaction: PointerInteraction) => {
    interactionRef.current = interaction;
    setInteractionKind(interaction.kind);
  };

  const finishInteraction = (event: React.PointerEvent<HTMLCanvasElement>) => {
    interactionRef.current = null;
    setInteractionKind(null);
    releasePointer(event);
  };

  return (
    <canvas
      ref={canvasRef}
      className="viewport-canvas"
      aria-label="Interactive toy universe"
      title="Choose a visible tool. Drag empty space to select a rectangle; Shift adds, Alt subtracts, and Ctrl/Command toggles. Middle-drag or the Pan tool pans. Scroll zooms around the pointer."
      style={{ cursor: cursorFor(activeTool, interactionKind) }}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={endInteraction}
      onPointerCancel={cancelInteraction}
      onAuxClick={(event) => event.preventDefault()}
    />
  );
};

function capturePointer(event: React.PointerEvent<HTMLCanvasElement>) {
  event.currentTarget.setPointerCapture?.(event.pointerId);
}

function releasePointer(event: React.PointerEvent<HTMLCanvasElement>) {
  if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }
}

function findBodyAtPoint(bodies: Body[], point: Vec2, zoom: number): Body | null {
  const tolerance = 6 / zoom;
  let closestBody: Body | null = null;
  let minimumDistance = Number.POSITIVE_INFINITY;

  for (const body of bodies) {
    const distance = Math.hypot(
      body.position.x - point.x,
      body.position.y - point.y
    );
    if (distance <= body.radius + tolerance && distance < minimumDistance) {
      closestBody = body;
      minimumDistance = distance;
    }
  }
  return closestBody;
}

function cursorFor(
  activeTool: InteractionTool,
  interactionKind: PointerInteraction["kind"] | null
): React.CSSProperties["cursor"] {
  if (interactionKind === "pan") return "grabbing";
  if (interactionKind) return "crosshair";
  if (activeTool === "pan") return "grab";
  return activeTool === "select" ? "default" : "crosshair";
}

function selectionModeForPointer(
  event: Pick<React.PointerEvent<HTMLCanvasElement>, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">
): EditorSelectionMode {
  if (event.altKey) return "subtract";
  if (event.ctrlKey || event.metaKey) return "toggle";
  if (event.shiftKey) return "add";
  return "replace";
}

function bodyDragPosition(interaction: Extract<PointerInteraction, { kind: "move-body" }>) {
  return {
    x:
      interaction.bodyStartWorld.x +
      interaction.currentWorld.x -
      interaction.pointerStartWorld.x,
    y:
      interaction.bodyStartWorld.y +
      interaction.currentWorld.y -
      interaction.pointerStartWorld.y
  };
}

function recordBoundedTrails(
  trails: Map<string, Vec2[]>,
  bodies: readonly Body[],
  simulationTime: number,
  lastSampleTimeRef: { current: number | null }
) {
  const lastSampleTime = lastSampleTimeRef.current;
  if (lastSampleTime !== null && simulationTime < lastSampleTime) {
    trails.clear();
    lastSampleTimeRef.current = null;
  }
  if (
    lastSampleTimeRef.current !== null &&
    simulationTime - lastSampleTimeRef.current < TRAIL_SAMPLE_INTERVAL
  ) {
    return;
  }

  const activeIds = new Set(bodies.map((body) => body.id));
  for (const bodyId of trails.keys()) {
    if (!activeIds.has(bodyId)) trails.delete(bodyId);
  }
  for (const body of bodies) {
    const trail = trails.get(body.id) ?? [];
    trail.push({ ...body.position });
    if (trail.length > MAX_TRAIL_POINTS_PER_BODY) {
      trail.splice(0, trail.length - MAX_TRAIL_POINTS_PER_BODY);
    }
    trails.set(body.id, trail);
  }
  lastSampleTimeRef.current = simulationTime;
}

function drawStudyGrid(
  context: CanvasRenderingContext2D,
  metrics: CanvasMetrics,
  zoom: number,
  showGrid: boolean,
  showAxes: boolean
) {
  const halfWidth = metrics.width / zoom / 2 + 30;
  const halfHeight = metrics.height / zoom / 2 + 30;
  const desiredSpacing = 54 / zoom;
  const power = 10 ** Math.floor(Math.log10(Math.max(desiredSpacing, 1e-9)));
  const normalized = desiredSpacing / power;
  const spacing = (normalized < 1.5 ? 1 : normalized < 3.5 ? 2 : normalized < 7.5 ? 5 : 10) * power;

  context.save();
  if (showGrid) {
    context.strokeStyle = "rgba(114, 150, 196, 0.13)";
    context.lineWidth = 1 / zoom;
    context.beginPath();
    for (let x = Math.floor(-halfWidth / spacing) * spacing; x <= halfWidth; x += spacing) {
      context.moveTo(x, -halfHeight);
      context.lineTo(x, halfHeight);
    }
    for (let y = Math.floor(-halfHeight / spacing) * spacing; y <= halfHeight; y += spacing) {
      context.moveTo(-halfWidth, y);
      context.lineTo(halfWidth, y);
    }
    context.stroke();
  }
  if (showAxes) {
    context.strokeStyle = "rgba(178, 209, 245, 0.45)";
    context.lineWidth = 1.25 / zoom;
    context.beginPath();
    context.moveTo(-halfWidth, 0);
    context.lineTo(halfWidth, 0);
    context.moveTo(0, -halfHeight);
    context.lineTo(0, halfHeight);
    context.stroke();
  }
  context.restore();
}

function drawTrails(
  context: CanvasRenderingContext2D,
  trails: ReadonlyMap<string, readonly Vec2[]>,
  bodies: readonly Body[],
  zoom: number
) {
  const colors = new Map(bodies.map((body) => [body.id, body.color]));
  for (const [bodyId, trail] of trails) {
    if (trail.length < 2) continue;
    context.save();
    context.strokeStyle = `${colors.get(bodyId) ?? "#70d7ff"}aa`;
    context.lineWidth = 1.2 / zoom;
    context.beginPath();
    trail.forEach((point, index) => {
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    });
    context.stroke();
    context.restore();
  }
}

function drawInstantaneousOrbitGuide(
  context: CanvasRenderingContext2D,
  bodies: readonly Body[],
  params: {
    G: number;
    gravityExponent: number;
    softening: number;
    airDensity?: number;
  },
  zoom: number
) {
  if (!isKeplerianOrbitGuideEligible(bodies, params)) return;
  const ordered = [...bodies].sort((left, right) => right.mass - left.mass || left.id.localeCompare(right.id));
  const primary = ordered[0];
  const target = ordered[1];
  const rx = target.position.x - primary.position.x;
  const ry = target.position.y - primary.position.y;
  const vx = target.velocity.x - primary.velocity.x;
  const vy = target.velocity.y - primary.velocity.y;
  const separation = Math.hypot(rx, ry);
  if (separation <= 1e-8) return;
  const mu = params.G * (primary.mass + target.mass);
  const speedSquared = vx * vx + vy * vy;
  const specificEnergy = speedSquared / 2 - mu / separation;
  if (specificEnergy >= -1e-9) return;
  const a = -mu / (2 * specificEnergy);
  const radialVelocity = rx * vx + ry * vy;
  const eVectorX = ((speedSquared - mu / separation) * rx - radialVelocity * vx) / mu;
  const eVectorY = ((speedSquared - mu / separation) * ry - radialVelocity * vy) / mu;
  const eccentricity = Math.hypot(eVectorX, eVectorY);
  if (!Number.isFinite(a) || eccentricity >= 0.985) return;
  const b = a * Math.sqrt(Math.max(0, 1 - eccentricity * eccentricity));
  if (!Number.isFinite(b) || a > 100_000) return;
  const rotation = Math.atan2(eVectorY, eVectorX);
  context.save();
  context.translate(primary.position.x, primary.position.y);
  context.rotate(rotation);
  context.setLineDash([4 / zoom, 4 / zoom]);
  context.strokeStyle = "rgba(205, 224, 252, 0.48)";
  context.lineWidth = 1 / zoom;
  context.beginPath();
  context.ellipse(-a * eccentricity, 0, a, b, 0, 0, Math.PI * 2);
  context.stroke();
  context.restore();
}

/**
 * The conic guide is an exact two-body result only under the same conditions
 * assumed by the equation below.  In particular, a softened law, drag,
 * continuous thrust, extra bodies, or an anchored body changes the model.
 */
export function isKeplerianOrbitGuideEligible(
  bodies: readonly Body[],
  params: {
    G: number;
    gravityExponent: number;
    softening: number;
    airDensity?: number;
  }
): boolean {
  return (
    bodies.length === 2 &&
    params.G > 0 &&
    params.gravityExponent === 2 &&
    params.softening === 0 &&
    !(params.airDensity && params.airDensity > 0) &&
    bodies.every(
      (body) =>
        body.mass > 0 &&
        !body.fixed &&
        (!body.thrust || (body.thrust.x === 0 && body.thrust.y === 0))
    )
  );
}

/**
 * Delegates to the production core rather than recreating its force law in
 * the canvas.  This keeps softened gravity, quadratic drag, thrust, signed
 * gravity strength, and fixed-body behavior identical to the live runtime.
 */
export function calculateViewportAccelerations(
  bodies: readonly Body[],
  params: Parameters<typeof createLiveSimulationDefinition>[1]
): readonly Vec2[] {
  const definition = createLiveSimulationDefinition(
    bodies,
    params,
    "viewport-vector-overlay"
  );
  return computeAccelerations(definition.bodies, definition.forceModel).map(
    (acceleration) => ({ ...acceleration })
  );
}

export function toViewportDynamicVector(
  body: Pick<Body, "mass">,
  acceleration: Vec2,
  kind: "acceleration" | "net-force"
): Vec2 {
  if (kind === "acceleration") return acceleration;
  return {
    x: acceleration.x * body.mass,
    y: acceleration.y * body.mass
  };
}

function drawDynamicsVector(
  context: CanvasRenderingContext2D,
  body: Body,
  acceleration: Vec2,
  kind: "acceleration" | "net-force",
  zoom: number,
  color: string
) {
  const vector = toViewportDynamicVector(body, acceleration, kind);
  const magnitude = Math.hypot(vector.x, vector.y);
  if (magnitude <= 1e-8 || !Number.isFinite(magnitude)) return;
  // Arrow lengths are logarithmically encoded for legibility, but their
  // direction and ordering always come from the exact live force model.
  const length = Math.min(26 / zoom, (5 + 6 * Math.log1p(magnitude)) / zoom);
  context.save();
  if (kind === "net-force") context.setLineDash([3 / zoom, 2 / zoom]);
  drawArrow(
    context,
    body.position,
    {
      x: body.position.x + (vector.x / magnitude) * length,
      y: body.position.y + (vector.y / magnitude) * length
    },
    color,
    zoom
  );
  context.restore();
}

function drawVelocityProjection(context: CanvasRenderingContext2D, body: Body, zoom: number) {
  const horizon = 2;
  context.save();
  context.setLineDash([3 / zoom, 3 / zoom]);
  context.strokeStyle = "rgba(117, 219, 255, 0.72)";
  context.lineWidth = 1.2 / zoom;
  context.beginPath();
  context.moveTo(body.position.x, body.position.y);
  context.lineTo(body.position.x + body.velocity.x * horizon, body.position.y + body.velocity.y * horizon);
  context.stroke();
  context.restore();
}

function drawScaleIndicator(context: CanvasRenderingContext2D, metrics: CanvasMetrics, zoom: number) {
  const pixelLength = 72;
  const x = 22;
  const y = metrics.height - 24;
  const units = pixelLength / zoom;
  context.save();
  context.strokeStyle = "rgba(225, 237, 255, 0.82)";
  context.fillStyle = "rgba(225, 237, 255, 0.82)";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + pixelLength, y);
  context.moveTo(x, y - 4);
  context.lineTo(x, y + 4);
  context.moveTo(x + pixelLength, y - 4);
  context.lineTo(x + pixelLength, y + 4);
  context.stroke();
  context.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
  context.fillText(`${units.toFixed(units < 10 ? 1 : 0)} u`, x, y - 8);
  context.restore();
}

function drawBody(
  context: CanvasRenderingContext2D,
  body: Body,
  isSelected: boolean,
  zoom: number
) {
  context.beginPath();
  context.fillStyle = body.color;
  context.arc(body.position.x, body.position.y, body.radius, 0, Math.PI * 2);
  context.fill();

  if (isSelected) {
    context.strokeStyle = "#ffffff";
    context.lineWidth = 2 / zoom;
    context.stroke();
  }
}

function drawVelocityVector(
  context: CanvasRenderingContext2D,
  body: Body,
  zoom: number
) {
  drawArrow(
    context,
    body.position,
    {
      x: body.position.x + body.velocity.x / VELOCITY_DRAG_SCALE,
      y: body.position.y + body.velocity.y / VELOCITY_DRAG_SCALE
    },
    "#66d9ff",
    zoom
  );
}

function drawCenterOfMass(
  context: CanvasRenderingContext2D,
  bodies: Body[],
  zoom: number
) {
  const totalMass = bodies.reduce((sum, body) => sum + body.mass, 0);
  if (!(totalMass > 0)) return;

  const center = bodies.reduce(
    (point, body) => ({
      x: point.x + body.position.x * body.mass,
      y: point.y + body.position.y * body.mass
    }),
    { x: 0, y: 0 }
  );
  center.x /= totalMass;
  center.y /= totalMass;

  const radius = 4 / zoom;
  context.strokeStyle = "#ffd166";
  context.lineWidth = 1.5 / zoom;
  context.beginPath();
  context.moveTo(center.x - radius, center.y);
  context.lineTo(center.x + radius, center.y);
  context.moveTo(center.x, center.y - radius);
  context.lineTo(center.x, center.y + radius);
  context.stroke();
}

function drawEventMarkers(
  context: CanvasRenderingContext2D,
  bodies: readonly Body[],
  events: readonly SimulationEvent[],
  zoom: number
) {
  if (events.length === 0) return;
  const recent = events.slice(-8);
  const bodyIds = new Set(recent.flatMap((event) => event.involvedBodyIds));
  for (const body of bodies) {
    if (!bodyIds.has(body.id)) continue;
    const lastEvent = [...recent]
      .reverse()
      .find((event) => event.involvedBodyIds.includes(body.id));
    const color =
      lastEvent?.type === "collision" || lastEvent?.type === "merge"
        ? "#ffbb6b"
        : lastEvent?.type === "escape"
          ? "#ff8399"
          : "#78e2aa";
    context.save();
    context.strokeStyle = color;
    context.lineWidth = 1.35 / zoom;
    context.globalAlpha = 0.9;
    context.beginPath();
    context.arc(body.position.x, body.position.y, body.radius + 5 / zoom, 0, Math.PI * 2);
    context.stroke();
    context.restore();
  }
}

function drawInteractionPreview(
  context: CanvasRenderingContext2D,
  interaction: PointerInteraction | null,
  bodies: Body[],
  zoom: number
) {
  if (!interaction || interaction.kind === "pan" || interaction.kind === "measure") {
    return;
  }

  if (interaction.kind === "select-rectangle") {
    const left = Math.min(interaction.startWorld.x, interaction.currentWorld.x);
    const top = Math.min(interaction.startWorld.y, interaction.currentWorld.y);
    const width = Math.abs(interaction.currentWorld.x - interaction.startWorld.x);
    const height = Math.abs(interaction.currentWorld.y - interaction.startWorld.y);
    context.save();
    context.fillStyle = "rgba(102, 217, 255, 0.12)";
    context.strokeStyle = "#66d9ff";
    context.lineWidth = 1.5 / zoom;
    context.setLineDash([6 / zoom, 4 / zoom]);
    context.fillRect(left, top, width, height);
    context.strokeRect(left, top, width, height);
    context.restore();
    return;
  }

  if (interaction.kind === "create") {
    context.save();
    context.globalAlpha = 0.7;
    context.fillStyle = "#ffffff";
    context.beginPath();
    context.arc(interaction.startWorld.x, interaction.startWorld.y, 5, 0, Math.PI * 2);
    context.fill();
    context.restore();
    drawArrow(
      context,
      interaction.startWorld,
      interaction.currentWorld,
      "#66d9ff",
      zoom
    );
    return;
  }

  const body = bodies.find((candidate) => candidate.id === interaction.bodyId);
  if (!body) return;

  if (interaction.kind === "move-body") {
    const position = bodyDragPosition(interaction);
    context.save();
    context.globalAlpha = 0.65;
    context.fillStyle = body.color;
    context.beginPath();
    context.arc(position.x, position.y, body.radius, 0, Math.PI * 2);
    context.fill();
    context.restore();
    return;
  }

  drawArrow(context, body.position, interaction.currentWorld, "#ff8fab", zoom);
}

function drawMeasurement(
  context: CanvasRenderingContext2D,
  measurement: Measurement,
  zoom: number
) {
  const distance = Math.hypot(
    measurement.end.x - measurement.start.x,
    measurement.end.y - measurement.start.y
  );
  context.strokeStyle = "#b8f2e6";
  context.lineWidth = 1.5 / zoom;
  context.setLineDash([4 / zoom, 3 / zoom]);
  context.beginPath();
  context.moveTo(measurement.start.x, measurement.start.y);
  context.lineTo(measurement.end.x, measurement.end.y);
  context.stroke();
  context.setLineDash([]);

  const midpoint = {
    x: (measurement.start.x + measurement.end.x) / 2,
    y: (measurement.start.y + measurement.end.y) / 2
  };
  context.save();
  context.translate(midpoint.x, midpoint.y);
  context.scale(1 / zoom, 1 / zoom);
  context.fillStyle = "#b8f2e6";
  context.font = "12px system-ui";
  context.fillText(`${distance.toFixed(2)} units`, 6, -6);
  context.restore();
}

function drawArrow(
  context: CanvasRenderingContext2D,
  start: Vec2,
  end: Vec2,
  color: string,
  zoom: number
) {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  const head = 7 / zoom;
  context.strokeStyle = color;
  context.fillStyle = color;
  context.lineWidth = 1.5 / zoom;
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
}

function drawQubit(
  context: CanvasRenderingContext2D,
  qubit: Qubit,
  zoom: number
) {
  const radius = 20;
  const probabilityZero = qubit.alpha * qubit.alpha;
  const probabilityOne = qubit.beta * qubit.beta;

  context.beginPath();
  context.strokeStyle = "#666666";
  context.lineWidth = 2 / zoom;
  context.arc(qubit.position.x, qubit.position.y, radius, 0, Math.PI * 2);
  context.stroke();

  context.fillStyle = "#4CAF50";
  context.fillRect(
    qubit.position.x - radius,
    qubit.position.y - radius,
    radius * 2 * probabilityZero,
    radius
  );

  context.fillStyle = "#2196F3";
  context.fillRect(
    qubit.position.x - radius,
    qubit.position.y,
    radius * 2 * probabilityOne,
    radius
  );

  context.beginPath();
  context.fillStyle = "#FF5722";
  context.arc(
    qubit.position.x + Math.cos(qubit.phase) * (radius - 5),
    qubit.position.y + Math.sin(qubit.phase) * (radius - 5),
    3,
    0,
    Math.PI * 2
  );
  context.fill();
}

function drawFluid(
  context: CanvasRenderingContext2D,
  grid: FluidCell[][],
  width: number,
  height: number,
  zoom: number
) {
  if (grid.length === 0 || !grid[0] || grid[0].length === 0) return;

  const cellWidth = width / grid[0].length;
  const cellHeight = height / grid.length;

  for (let y = 0; y < grid.length; y++) {
    for (let x = 0; x < grid[y].length; x++) {
      const cell = grid[y][x];
      const screenX = (x - grid[y].length / 2) * cellWidth;
      const screenY = (y - grid.length / 2) * cellHeight;
      const speed = Math.hypot(cell.velocityX, cell.velocityY);
      const intensity = Math.min(speed * 10, 1);
      const hue = (speed * 240) % 360;

      context.fillStyle = `hsl(${hue}, 70%, ${50 + intensity * 25}%)`;
      context.fillRect(screenX, screenY, cellWidth, cellHeight);

      if (speed > 0.01) {
        const vectorScale = 5;
        context.strokeStyle = "#ffffff";
        context.lineWidth = 1 / zoom;
        context.beginPath();
        context.moveTo(screenX + cellWidth / 2, screenY + cellHeight / 2);
        context.lineTo(
          screenX + cellWidth / 2 + cell.velocityX * vectorScale,
          screenY + cellHeight / 2 + cell.velocityY * vectorScale
        );
        context.stroke();
      }
    }
  }
}
