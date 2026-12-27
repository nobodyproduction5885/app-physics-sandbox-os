import type { RenderBody, RenderPoint, WorldRect } from "../../rendering/canvas/types";
import type { LabToolId } from "../tools/toolDefinitions";

export type DirectManipulationGesture =
  | { kind: "none" }
  | {
      kind: "move";
      pointerId: number;
      start: RenderPoint;
      current: RenderPoint;
      bodyIds: readonly string[];
    }
  | {
      kind: "create";
      pointerId: number;
      start: RenderPoint;
      current: RenderPoint;
    }
  | {
      kind: "impulse";
      pointerId: number;
      start: RenderPoint;
      current: RenderPoint;
      bodyId: string;
    }
  | {
      kind: "measure";
      pointerId: number;
      start: RenderPoint;
      current: RenderPoint;
    }
  | {
      kind: "selection-rectangle";
      pointerId: number;
      start: RenderPoint;
      current: RenderPoint;
    };

export type DirectManipulationPreview = Exclude<DirectManipulationGesture, { kind: "none" }>;

export type DirectManipulationCommit =
  | { type: "move"; bodyIds: readonly string[]; delta: RenderPoint }
  | { type: "create"; position: RenderPoint; velocity: RenderPoint }
  | { type: "impulse"; bodyId: string; impulse: RenderPoint }
  | { type: "measure"; start: RenderPoint; end: RenderPoint }
  | { type: "selection-rectangle"; rectangle: WorldRect };

export interface StartManipulationOptions {
  tool: LabToolId;
  pointerId: number;
  point: RenderPoint;
  targetBodyId?: string;
  selectedIds?: readonly string[];
  canMove?: boolean;
}

export interface FinishManipulationOptions {
  velocityScale?: number;
  impulseScale?: number;
  minimumDistance?: number;
}

export const NO_DIRECT_MANIPULATION: DirectManipulationGesture = { kind: "none" };

export function startDirectManipulation(
  options: StartManipulationOptions
): DirectManipulationGesture {
  const point = copyPoint(options.point);
  switch (options.tool) {
    case "pan":
      return NO_DIRECT_MANIPULATION;
    case "create":
      return { kind: "create", pointerId: options.pointerId, start: point, current: point };
    case "measure":
      return { kind: "measure", pointerId: options.pointerId, start: point, current: point };
    case "impulse":
      return options.targetBodyId
        ? {
            kind: "impulse",
            pointerId: options.pointerId,
            start: point,
            current: point,
            bodyId: options.targetBodyId
          }
        : NO_DIRECT_MANIPULATION;
    case "select": {
      if (options.targetBodyId && options.canMove !== false) {
        const selected = options.selectedIds ?? [];
        const bodyIds = selected.includes(options.targetBodyId)
          ? [...selected]
          : [options.targetBodyId];
        return {
          kind: "move",
          pointerId: options.pointerId,
          start: point,
          current: point,
          bodyIds
        };
      }
      return {
        kind: "selection-rectangle",
        pointerId: options.pointerId,
        start: point,
        current: point
      };
    }
  }
}

export function updateDirectManipulation(
  gesture: DirectManipulationGesture,
  pointerId: number,
  point: RenderPoint
): DirectManipulationGesture {
  if (gesture.kind === "none" || gesture.pointerId !== pointerId) return gesture;
  return { ...gesture, current: copyPoint(point) };
}

export function finishDirectManipulation(
  gesture: DirectManipulationGesture,
  options: FinishManipulationOptions = {}
): DirectManipulationCommit | null {
  if (gesture.kind === "none") return null;
  const delta = difference(gesture.current, gesture.start);
  const minimumDistance = Math.max(0, options.minimumDistance ?? 1e-9);

  switch (gesture.kind) {
    case "move":
      return length(delta) >= minimumDistance
        ? { type: "move", bodyIds: gesture.bodyIds, delta }
        : null;
    case "create":
      return {
        type: "create",
        position: copyPoint(gesture.start),
        velocity: scale(delta, options.velocityScale ?? 0.5)
      };
    case "impulse":
      return gesture.bodyId
        ? { type: "impulse", bodyId: gesture.bodyId, impulse: scale(delta, options.impulseScale ?? 1) }
        : null;
    case "measure":
      return { type: "measure", start: copyPoint(gesture.start), end: copyPoint(gesture.current) };
    case "selection-rectangle":
      return {
        type: "selection-rectangle",
        rectangle: {
          left: Math.min(gesture.start.x, gesture.current.x),
          right: Math.max(gesture.start.x, gesture.current.x),
          top: Math.min(gesture.start.y, gesture.current.y),
          bottom: Math.max(gesture.start.y, gesture.current.y)
        }
      };
  }
}

export function cancelDirectManipulation(): DirectManipulationGesture {
  return NO_DIRECT_MANIPULATION;
}

export function translateRenderBodies(
  bodies: readonly RenderBody[],
  bodyIds: ReadonlySet<string>,
  delta: RenderPoint
): RenderBody[] {
  return bodies.map((body) => {
    if (!bodyIds.has(body.id) || body.locked || body.anchored) return body;
    return {
      ...body,
      position: {
        x: body.position.x + delta.x,
        y: body.position.y + delta.y
      }
    };
  });
}

export function duplicateRenderBodyGroup(
  bodies: readonly RenderBody[],
  selectedIds: ReadonlySet<string>,
  createId: (source: RenderBody, index: number) => string,
  offset: RenderPoint = { x: 12, y: 12 }
): RenderBody[] {
  const copies: RenderBody[] = [];
  let copyIndex = 0;
  for (const body of bodies) {
    if (!selectedIds.has(body.id)) continue;
    copies.push({
      ...body,
      id: createId(body, copyIndex),
      position: { x: body.position.x + offset.x, y: body.position.y + offset.y },
      velocity: { ...body.velocity },
      acceleration: body.acceleration ? { ...body.acceleration } : undefined,
      force: body.force ? { ...body.force } : undefined
    });
    copyIndex += 1;
  }
  return [...bodies, ...copies];
}

export function setRenderBodyFlags(
  bodies: readonly RenderBody[],
  bodyIds: ReadonlySet<string>,
  flags: Pick<RenderBody, "locked" | "anchored">
): RenderBody[] {
  return bodies.map((body) => (bodyIds.has(body.id) ? { ...body, ...flags } : body));
}

function copyPoint(point: RenderPoint): RenderPoint {
  return { x: point.x, y: point.y };
}

function difference(end: RenderPoint, start: RenderPoint): RenderPoint {
  return { x: end.x - start.x, y: end.y - start.y };
}

function scale(point: RenderPoint, factor: number): RenderPoint {
  return { x: point.x * factor, y: point.y * factor };
}

function length(point: RenderPoint): number {
  return Math.hypot(point.x, point.y);
}
