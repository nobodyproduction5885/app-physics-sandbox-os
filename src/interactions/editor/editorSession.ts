import type { Body, Vec2 } from "../../physics/types";

export const EDITOR_CLIPBOARD_SCHEMA_VERSION = 1 as const;
export const MAX_EDITOR_SELECTION = 5_000;
export const MAX_EDITOR_CLIPBOARD_BODIES = 500;
export const DEFAULT_PASTE_OFFSET: Vec2 = Object.freeze({ x: 12, y: 12 });

export type EditorSelectionMode = "replace" | "add" | "subtract" | "toggle";

export interface EditorClipboardPayload {
  schemaVersion: typeof EDITOR_CLIPBOARD_SCHEMA_VERSION;
  bodies: Body[];
  anchor: Vec2;
  createdAt: string;
}

export interface EditorSession {
  selectedBodyIds: string[];
  lockedBodyIds: string[];
  clipboard: EditorClipboardPayload | null;
  pasteGeneration: number;
}

export type EditorGroupOperation =
  | { type: "translate"; delta: Vec2 }
  | { type: "velocity-offset"; delta: Vec2 }
  | { type: "impulse"; impulse: Vec2 }
  | { type: "scale-mass"; factor: number }
  | { type: "scale-radius"; factor: number }
  | { type: "set-fixed"; fixed: boolean }
  | { type: "set-absorber"; absorber: boolean }
  | { type: "set-color"; color: string };

export interface EditorPasteResult {
  bodies: Body[];
  pastedBodyIds: string[];
  nextSession: EditorSession;
}

export function createEditorSession(): EditorSession {
  return {
    selectedBodyIds: [],
    lockedBodyIds: [],
    clipboard: null,
    pasteGeneration: 0
  };
}

export function cloneEditorSession(session: EditorSession): EditorSession {
  return {
    selectedBodyIds: [...session.selectedBodyIds],
    lockedBodyIds: [...session.lockedBodyIds],
    clipboard: session.clipboard ? cloneClipboard(session.clipboard) : null,
    pasteGeneration: session.pasteGeneration
  };
}

export function updateEditorSelection(
  currentIds: readonly string[],
  candidateIds: readonly string[],
  liveBodies: readonly Pick<Body, "id">[],
  mode: EditorSelectionMode
): string[] {
  const live = new Set(liveBodies.map((body) => body.id));
  const current = new Set(
    currentIds.filter((id) => live.has(id)).slice(0, MAX_EDITOR_SELECTION)
  );
  const candidates = uniqueSortedIds(candidateIds.filter((id) => live.has(id)));

  switch (mode) {
    case "replace":
      return candidates.slice(0, MAX_EDITOR_SELECTION);
    case "add":
      for (const id of candidates) current.add(id);
      break;
    case "subtract":
      for (const id of candidates) current.delete(id);
      break;
    case "toggle":
      for (const id of candidates) {
        if (current.has(id)) current.delete(id);
        else current.add(id);
      }
      break;
  }
  return [...current].sort().slice(0, MAX_EDITOR_SELECTION);
}

export function normalizeEditorSession(
  session: EditorSession,
  bodies: readonly Pick<Body, "id">[]
): EditorSession {
  const live = new Set(bodies.map((body) => body.id));
  return {
    selectedBodyIds: uniqueSortedIds(
      session.selectedBodyIds.filter((id) => live.has(id))
    ).slice(0, MAX_EDITOR_SELECTION),
    lockedBodyIds: uniqueSortedIds(
      session.lockedBodyIds.filter((id) => live.has(id))
    ).slice(0, MAX_EDITOR_SELECTION),
    clipboard: session.clipboard ? cloneClipboard(session.clipboard) : null,
    pasteGeneration: normalizePasteGeneration(session.pasteGeneration)
  };
}

export function createEditorClipboard(
  bodies: readonly Body[],
  selectedBodyIds: readonly string[],
  createdAt = new Date().toISOString()
): EditorClipboardPayload {
  if (!isIsoDate(createdAt)) throw new Error("Editor clipboard timestamp is invalid.");
  const selected = new Set(selectedBodyIds);
  const copied = bodies
    .filter((body) => selected.has(body.id))
    .sort((left, right) => left.id.localeCompare(right.id))
    .slice(0, MAX_EDITOR_CLIPBOARD_BODIES)
    .map(cloneBody);
  if (copied.length === 0) throw new Error("Editor clipboard requires at least one selected body.");
  if (copied.some((body) => !isValidBody(body))) {
    throw new Error("Editor clipboard contains an invalid body.");
  }
  return {
    schemaVersion: EDITOR_CLIPBOARD_SCHEMA_VERSION,
    bodies: copied,
    anchor: calculateSelectionCenter(copied),
    createdAt
  };
}

export function pasteEditorClipboard(
  existingBodies: readonly Body[],
  session: EditorSession,
  options: {
    idFactory: (sourceId: string, generation: number, index: number) => string;
    offset?: Vec2;
    maximumBodyCount?: number;
  }
): EditorPasteResult {
  if (!session.clipboard) throw new Error("Editor clipboard is empty.");
  const clipboard = validateEditorClipboard(session.clipboard);
  if (!clipboard.ok) throw new Error(clipboard.error);
  const maximumBodyCount = options.maximumBodyCount ?? MAX_EDITOR_SELECTION;
  if (!Number.isSafeInteger(maximumBodyCount) || maximumBodyCount < 1) {
    throw new Error("Editor maximum body count is invalid.");
  }
  if (existingBodies.length + clipboard.value.bodies.length > maximumBodyCount) {
    throw new Error("Pasting the editor clipboard would exceed the body limit.");
  }
  const baseOffset = options.offset ?? DEFAULT_PASTE_OFFSET;
  if (!isFiniteVec(baseOffset)) throw new Error("Editor paste offset must be finite.");
  const generation = normalizePasteGeneration(session.pasteGeneration) + 1;
  const offset = {
    x: baseOffset.x * generation,
    y: baseOffset.y * generation
  };
  const existingIds = new Set(existingBodies.map((body) => body.id));
  const pastedIds = new Set<string>();
  const pasted = clipboard.value.bodies.map((source, index) => {
    const id = options.idFactory(source.id, generation, index);
    if (!isIdentifier(id) || existingIds.has(id) || pastedIds.has(id)) {
      throw new Error(`Editor paste generated invalid or duplicate body id '${id}'.`);
    }
    pastedIds.add(id);
    return {
      ...cloneBody(source),
      id,
      position: {
        x: source.position.x + offset.x,
        y: source.position.y + offset.y
      }
    };
  });
  if (pasted.some((body) => !isValidBody(body))) {
    throw new Error("Editor paste produced an invalid body.");
  }

  return {
    bodies: [...existingBodies.map(cloneBody), ...pasted],
    pastedBodyIds: [...pastedIds].sort(),
    nextSession: {
      ...cloneEditorSession(session),
      selectedBodyIds: [...pastedIds].sort(),
      pasteGeneration: generation
    }
  };
}

export function applyEditorGroupOperation(
  bodies: readonly Body[],
  selectedBodyIds: readonly string[],
  lockedBodyIds: readonly string[],
  operation: EditorGroupOperation
): Body[] {
  const selected = new Set(selectedBodyIds);
  const locked = new Set(lockedBodyIds);
  const next = bodies.map((body) => {
    if (!selected.has(body.id) || locked.has(body.id)) return cloneBody(body);
    const updated = applyOperation(body, operation);
    if (!isValidBody(updated)) {
      throw new Error(`Editor group operation produced an invalid body '${body.id}'.`);
    }
    return updated;
  });
  return next;
}

export function setEditorBodiesLocked(
  session: EditorSession,
  bodyIds: readonly string[],
  locked: boolean
): EditorSession {
  const next = new Set(session.lockedBodyIds);
  for (const id of bodyIds) {
    if (!isIdentifier(id)) continue;
    if (locked) next.add(id);
    else next.delete(id);
  }
  return {
    ...cloneEditorSession(session),
    lockedBodyIds: [...next].sort().slice(0, MAX_EDITOR_SELECTION)
  };
}

export function validateEditorClipboard(
  value: unknown
): { ok: true; value: EditorClipboardPayload } | { ok: false; error: string } {
  if (!isRecord(value) || value.schemaVersion !== EDITOR_CLIPBOARD_SCHEMA_VERSION ||
    !Array.isArray(value.bodies) || value.bodies.length === 0 ||
    value.bodies.length > MAX_EDITOR_CLIPBOARD_BODIES || !isRecord(value.anchor) ||
    !isFiniteVec(value.anchor) || !isIsoDate(value.createdAt)) {
    return { ok: false, error: "Editor clipboard payload is invalid." };
  }
  const bodies: Body[] = [];
  for (const body of value.bodies) {
    if (!isValidBody(body)) {
      return { ok: false, error: "Editor clipboard contains an invalid body." };
    }
    bodies.push(cloneBody(body));
  }
  if (new Set(bodies.map((body) => body.id)).size !== bodies.length) {
    return { ok: false, error: "Editor clipboard body ids must be unique." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: EDITOR_CLIPBOARD_SCHEMA_VERSION,
      bodies: bodies.sort((left, right) => left.id.localeCompare(right.id)),
      anchor: { x: value.anchor.x, y: value.anchor.y },
      createdAt: value.createdAt
    }
  };
}

function applyOperation(body: Body, operation: EditorGroupOperation): Body {
  switch (operation.type) {
    case "translate":
      assertFiniteVec(operation.delta, "Editor translation delta");
      return {
        ...cloneBody(body),
        position: {
          x: body.position.x + operation.delta.x,
          y: body.position.y + operation.delta.y
        }
      };
    case "velocity-offset":
      assertFiniteVec(operation.delta, "Editor velocity delta");
      return {
        ...cloneBody(body),
        velocity: {
          x: body.velocity.x + operation.delta.x,
          y: body.velocity.y + operation.delta.y
        }
      };
    case "impulse":
      assertFiniteVec(operation.impulse, "Editor impulse");
      if (body.fixed) return cloneBody(body);
      return {
        ...cloneBody(body),
        velocity: {
          x: body.velocity.x + operation.impulse.x / body.mass,
          y: body.velocity.y + operation.impulse.y / body.mass
        }
      };
    case "scale-mass":
      assertPositiveFactor(operation.factor, "Editor mass factor");
      return { ...cloneBody(body), mass: body.mass * operation.factor };
    case "scale-radius":
      assertPositiveFactor(operation.factor, "Editor radius factor");
      return { ...cloneBody(body), radius: body.radius * operation.factor };
    case "set-fixed":
      return { ...cloneBody(body), fixed: operation.fixed };
    case "set-absorber":
      return { ...cloneBody(body), absorber: operation.absorber };
    case "set-color":
      if (operation.color.trim().length === 0 || operation.color.length > 128) {
        throw new Error("Editor color is invalid.");
      }
      return { ...cloneBody(body), color: operation.color };
  }
}

function calculateSelectionCenter(bodies: readonly Body[]): Vec2 {
  const totalMass = bodies.reduce((total, body) => total + body.mass, 0);
  if (totalMass > 0 && Number.isFinite(totalMass)) {
    return {
      x: bodies.reduce((total, body) => total + body.position.x * body.mass, 0) / totalMass,
      y: bodies.reduce((total, body) => total + body.position.y * body.mass, 0) / totalMass
    };
  }
  return {
    x: bodies.reduce((total, body) => total + body.position.x, 0) / bodies.length,
    y: bodies.reduce((total, body) => total + body.position.y, 0) / bodies.length
  };
}

function cloneClipboard(clipboard: EditorClipboardPayload): EditorClipboardPayload {
  return {
    schemaVersion: EDITOR_CLIPBOARD_SCHEMA_VERSION,
    bodies: clipboard.bodies.map(cloneBody),
    anchor: { ...clipboard.anchor },
    createdAt: clipboard.createdAt
  };
}

function cloneBody(body: Body): Body {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  };
}

function uniqueSortedIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter(isIdentifier))].sort();
}

function normalizePasteGeneration(value: number): number {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function assertFiniteVec(value: Vec2, label: string): void {
  if (!isFiniteVec(value)) throw new Error(`${label} must be finite.`);
}

function assertPositiveFactor(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be finite and positive.`);
}

function isValidBody(value: unknown): value is Body {
  if (!isRecord(value) || !isIdentifier(value.id) || !isRecord(value.position) ||
    !isRecord(value.velocity) || !isFiniteVec(value.position) || !isFiniteVec(value.velocity) ||
    typeof value.mass !== "number" || !Number.isFinite(value.mass) || value.mass <= 0 ||
    typeof value.radius !== "number" || !Number.isFinite(value.radius) || value.radius <= 0 ||
    typeof value.color !== "string" || value.color.trim().length === 0 ||
    value.color.length > 128) {
    return false;
  }
  return (
    (value.fixed === undefined || typeof value.fixed === "boolean") &&
    (value.absorber === undefined || typeof value.absorber === "boolean") &&
    (value.density === undefined || (typeof value.density === "number" && Number.isFinite(value.density) && value.density > 0)) &&
    (value.restitution === undefined || (typeof value.restitution === "number" && Number.isFinite(value.restitution) && value.restitution >= 0 && value.restitution <= 1)) &&
    (value.dragCoefficient === undefined || (typeof value.dragCoefficient === "number" && Number.isFinite(value.dragCoefficient) && value.dragCoefficient >= 0)) &&
    (value.thrust === undefined || (isRecord(value.thrust) && isFiniteVec(value.thrust)))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 160 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(value);
}

function isFiniteVec(value: unknown): value is Vec2 {
  return isRecord(value) && typeof value.x === "number" && Number.isFinite(value.x) &&
    typeof value.y === "number" && Number.isFinite(value.y);
}

function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}
