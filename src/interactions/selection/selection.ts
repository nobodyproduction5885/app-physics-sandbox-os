import type { RenderBody, RenderPoint, WorldRect } from "../../rendering/canvas/types";

export type SelectionChangeMode = "replace" | "add" | "toggle";

export interface HitTestOptions {
  zoom: number;
  minimumHitRadiusPx?: number;
}

export function findRenderableBodyAtPoint(
  bodies: readonly RenderBody[],
  point: RenderPoint,
  options: HitTestOptions
): RenderBody | null {
  const minimumRadius = (options.minimumHitRadiusPx ?? 8) / Math.max(options.zoom, 1e-9);
  let hit: RenderBody | null = null;
  let closestDistance = Number.POSITIVE_INFINITY;

  // Iterate back to front so an equal-distance overlap prefers visually latest data.
  for (let index = bodies.length - 1; index >= 0; index -= 1) {
    const body = bodies[index];
    const distance = Math.hypot(body.position.x - point.x, body.position.y - point.y);
    if (distance <= Math.max(body.radius, minimumRadius) && distance <= closestDistance) {
      hit = body;
      closestDistance = distance;
    }
  }
  return hit;
}

export function applySelectionChange(
  current: readonly string[],
  ids: readonly string[],
  mode: SelectionChangeMode
): string[] {
  const currentSet = new Set(current);
  const uniqueIds = [...new Set(ids)];

  switch (mode) {
    case "replace":
      return uniqueIds;
    case "add":
      for (const id of uniqueIds) currentSet.add(id);
      return [...currentSet];
    case "toggle":
      for (const id of uniqueIds) {
        if (currentSet.has(id)) currentSet.delete(id);
        else currentSet.add(id);
      }
      return [...currentSet];
  }
}

export function bodiesWithinWorldRectangle(
  bodies: readonly RenderBody[],
  rectangle: WorldRect,
  fullyContained = false
): string[] {
  const normalized = normalizeWorldRectangle(rectangle);
  return bodies
    .filter((body) => {
      if (!fullyContained) {
        return (
          body.position.x >= normalized.left &&
          body.position.x <= normalized.right &&
          body.position.y >= normalized.top &&
          body.position.y <= normalized.bottom
        );
      }

      return (
        body.position.x - body.radius >= normalized.left &&
        body.position.x + body.radius <= normalized.right &&
        body.position.y - body.radius >= normalized.top &&
        body.position.y + body.radius <= normalized.bottom
      );
    })
    .map((body) => body.id);
}

export function normalizeWorldRectangle(rectangle: WorldRect): WorldRect {
  return {
    left: Math.min(rectangle.left, rectangle.right),
    right: Math.max(rectangle.left, rectangle.right),
    top: Math.min(rectangle.top, rectangle.bottom),
    bottom: Math.max(rectangle.top, rectangle.bottom)
  };
}

export function selectionBounds(
  bodies: readonly RenderBody[],
  selectedIds: ReadonlySet<string>
): WorldRect | null {
  let left = Number.POSITIVE_INFINITY;
  let right = Number.NEGATIVE_INFINITY;
  let top = Number.POSITIVE_INFINITY;
  let bottom = Number.NEGATIVE_INFINITY;

  for (const body of bodies) {
    if (!selectedIds.has(body.id)) continue;
    left = Math.min(left, body.position.x - body.radius);
    right = Math.max(right, body.position.x + body.radius);
    top = Math.min(top, body.position.y - body.radius);
    bottom = Math.max(bottom, body.position.y + body.radius);
  }

  return Number.isFinite(left) ? { left, top, right, bottom } : null;
}
