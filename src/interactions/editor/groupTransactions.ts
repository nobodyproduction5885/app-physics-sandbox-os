import type { Body, Vec2 } from "../../physics/types";
import { toSimulationBody } from "../../simulation/liveAdapter";
import type { SimulationCommand } from "../../simulation/core";
import {
  applyEditorGroupOperation,
  type EditorGroupOperation
} from "./editorSession";

export const EDITOR_TRANSACTION_CONTRACT_VERSION = 1 as const;

export interface EditorRectangle {
  start: Vec2;
  end: Vec2;
}

export interface EditorViewportTransform {
  width: number;
  height: number;
  zoom: number;
  panX: number;
  panY: number;
}

export interface EditorTransactionResult {
  bodies: Body[];
  changedBodyIds: string[];
  skippedLockedBodyIds: string[];
}

export function screenRectangleToWorld(
  rectangle: EditorRectangle,
  viewport: EditorViewportTransform
): EditorRectangle {
  if (!isFiniteRectangle(rectangle) || !isValidViewport(viewport)) {
    throw new Error("Editor rectangle or viewport transform is invalid.");
  }
  return {
    start: screenToWorld(rectangle.start, viewport),
    end: screenToWorld(rectangle.end, viewport)
  };
}

export function selectBodyIdsInRectangle(
  bodies: readonly Body[],
  rectangle: EditorRectangle
): string[] {
  if (!isFiniteRectangle(rectangle)) throw new Error("Editor rectangle must be finite.");
  const minimumX = Math.min(rectangle.start.x, rectangle.end.x);
  const maximumX = Math.max(rectangle.start.x, rectangle.end.x);
  const minimumY = Math.min(rectangle.start.y, rectangle.end.y);
  const maximumY = Math.max(rectangle.start.y, rectangle.end.y);
  return bodies
    .filter((body) =>
      body.position.x >= minimumX && body.position.x <= maximumX &&
      body.position.y >= minimumY && body.position.y <= maximumY)
    .map((body) => body.id)
    .sort();
}

export function applyAtomicEditorTransaction(
  bodies: readonly Body[],
  selectedBodyIds: readonly string[],
  lockedBodyIds: readonly string[],
  operation: EditorGroupOperation
): EditorTransactionResult {
  const bodyIds = new Set(bodies.map((body) => body.id));
  const selected = [...new Set(selectedBodyIds)].filter((id) => bodyIds.has(id)).sort();
  if (selected.length === 0) throw new Error("Editor transaction requires a live selection.");
  const locked = new Set(lockedBodyIds.filter((id) => bodyIds.has(id)));
  const next = applyEditorGroupOperation(bodies, selected, [...locked], operation);
  const changedBodyIds = selected.filter((id) => {
    if (locked.has(id)) return false;
    const before = bodies.find((body) => body.id === id);
    const after = next.find((body) => body.id === id);
    return JSON.stringify(before) !== JSON.stringify(after);
  });
  return {
    bodies: next,
    changedBodyIds,
    skippedLockedBodyIds: selected.filter((id) => locked.has(id))
  };
}

export function bodyDiffToSimulationCommands(
  before: readonly Body[],
  after: readonly Body[],
  commandPrefix: string
): SimulationCommand[] {
  if (!commandPrefix.trim()) throw new Error("Editor command prefix is required.");
  const beforeById = new Map(before.map((body) => [body.id, body]));
  const afterById = new Map(after.map((body) => [body.id, body]));
  const commands: SimulationCommand[] = [];
  let sequence = 0;
  const id = () => `${commandPrefix}:${String(sequence++).padStart(5, "0")}`;
  for (const bodyId of [...beforeById.keys()].filter((bodyId) => !afterById.has(bodyId)).sort()) {
    commands.push({ id: id(), type: "delete-body", bodyId });
  }
  for (const bodyId of [...afterById.keys()].filter((bodyId) => !beforeById.has(bodyId)).sort()) {
    commands.push({ id: id(), type: "create-body", body: toSimulationBody(afterById.get(bodyId)!) });
  }
  for (const bodyId of [...afterById.keys()].filter((candidate) => beforeById.has(candidate)).sort()) {
    const previous = beforeById.get(bodyId)!;
    const current = afterById.get(bodyId)!;
    if (!samePhysicsBody(previous, current)) {
      commands.push({ id: id(), type: "replace-body", body: toSimulationBody(current) });
    }
  }
  return commands;
}

function samePhysicsBody(left: Body, right: Body): boolean {
  return JSON.stringify(toSimulationBody(left)) === JSON.stringify(toSimulationBody(right));
}

function screenToWorld(point: Vec2, viewport: EditorViewportTransform): Vec2 {
  return {
    x: (point.x - viewport.width / 2 - viewport.panX) / viewport.zoom,
    y: (viewport.height / 2 + viewport.panY - point.y) / viewport.zoom
  };
}

function isFiniteRectangle(value: EditorRectangle): boolean {
  return isFiniteVec(value.start) && isFiniteVec(value.end);
}

function isFiniteVec(value: Vec2): boolean {
  return Number.isFinite(value.x) && Number.isFinite(value.y);
}

function isValidViewport(value: EditorViewportTransform): boolean {
  return Number.isFinite(value.width) && value.width > 0 &&
    Number.isFinite(value.height) && value.height > 0 &&
    Number.isFinite(value.zoom) && value.zoom > 0 &&
    Number.isFinite(value.panX) && Number.isFinite(value.panY);
}
