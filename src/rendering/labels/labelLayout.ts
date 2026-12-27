import type { RenderPoint, ScreenRect } from "../canvas/types";

export interface LabelCandidate {
  id: string;
  text: string;
  anchor: RenderPoint;
  radius: number;
  /** Larger values win scarce space first. */
  priority?: number;
}

export interface LabelPlacement {
  id: string;
  text: string;
  x: number;
  y: number;
  align: CanvasTextAlign;
  baseline: CanvasTextBaseline;
  bounds: ScreenRect;
}

export interface LabelLayoutOptions {
  viewport: Pick<ScreenRect, "width" | "height">;
  measureText: (text: string) => number;
  fontSize?: number;
  padding?: number;
  previous?: ReadonlyMap<string, LabelPlacement>;
}

const CANDIDATE_OFFSETS: ReadonlyArray<Readonly<RenderPoint>> = [
  { x: 1, y: -1 },
  { x: 1, y: 1 },
  { x: -1, y: -1 },
  { x: -1, y: 1 },
  { x: 0, y: -1 },
  { x: 0, y: 1 },
  { x: 1, y: 0 },
  { x: -1, y: 0 }
];

/**
 * Deterministic, low-cost label placement. It favors a compatible placement from
 * the preceding frame to reduce label jitter, then considers the same ordered set
 * of offsets for every frame.
 */
export function layoutCanvasLabels(
  candidates: readonly LabelCandidate[],
  options: LabelLayoutOptions
): LabelPlacement[] {
  const fontSize = options.fontSize ?? 12;
  const padding = options.padding ?? 5;
  const ordered = [...candidates]
    .filter((candidate) => candidate.text.trim().length > 0)
    .sort((left, right) => {
      const priorityDifference = (right.priority ?? 0) - (left.priority ?? 0);
      return priorityDifference !== 0 ? priorityDifference : left.id.localeCompare(right.id);
    });
  const placed: LabelPlacement[] = [];

  for (const candidate of ordered) {
    const width = Math.max(1, options.measureText(candidate.text));
    const height = fontSize + padding * 2;
    const candidatesForLabel = previousFirst(candidate, options.previous, width, height, padding);
    const placement = candidatesForLabel.find((next) => canPlace(next, placed, options.viewport));
    if (placement) placed.push(placement);
  }

  return placed;
}

export function labelPlacementMap(
  placements: readonly LabelPlacement[]
): ReadonlyMap<string, LabelPlacement> {
  return new Map(placements.map((placement) => [placement.id, placement]));
}

function previousFirst(
  candidate: LabelCandidate,
  previous: ReadonlyMap<string, LabelPlacement> | undefined,
  width: number,
  height: number,
  padding: number
): LabelPlacement[] {
  const placements: LabelPlacement[] = [];
  const old = previous?.get(candidate.id);
  if (old) {
    const deltaX = old.x - candidate.anchor.x;
    const deltaY = old.y - candidate.anchor.y;
    placements.push(createPlacement(candidate, deltaX, deltaY, width, height, padding));
  }

  for (const offset of CANDIDATE_OFFSETS) {
    const safeRadius = Math.max(0, candidate.radius);
    const x = offset.x * (safeRadius + padding);
    const y = offset.y * (safeRadius + padding);
    placements.push(createPlacement(candidate, x, y, width, height, padding));
  }
  return placements;
}

function createPlacement(
  candidate: LabelCandidate,
  offsetX: number,
  offsetY: number,
  width: number,
  height: number,
  padding: number
): LabelPlacement {
  const align: CanvasTextAlign = offsetX < 0 ? "right" : "left";
  const baseline: CanvasTextBaseline = offsetY < 0 ? "bottom" : "top";
  const x = Math.round(candidate.anchor.x + offsetX);
  const y = Math.round(candidate.anchor.y + offsetY);
  const left = align === "right" ? x - width - padding : x - padding;
  const top = baseline === "bottom" ? y - height - padding : y - padding;

  return {
    id: candidate.id,
    text: candidate.text,
    x,
    y,
    align,
    baseline,
    bounds: { x: left, y: top, width: width + padding * 2, height }
  };
}

function canPlace(
  candidate: LabelPlacement,
  placed: readonly LabelPlacement[],
  viewport: Pick<ScreenRect, "width" | "height">
): boolean {
  if (
    candidate.bounds.x < 0 ||
    candidate.bounds.y < 0 ||
    candidate.bounds.x + candidate.bounds.width > viewport.width ||
    candidate.bounds.y + candidate.bounds.height > viewport.height
  ) {
    return false;
  }
  return !placed.some((placement) => rectanglesIntersect(candidate.bounds, placement.bounds));
}

function rectanglesIntersect(first: ScreenRect, second: ScreenRect): boolean {
  return (
    first.x < second.x + second.width &&
    first.x + first.width > second.x &&
    first.y < second.y + second.height &&
    first.y + first.height > second.y
  );
}
