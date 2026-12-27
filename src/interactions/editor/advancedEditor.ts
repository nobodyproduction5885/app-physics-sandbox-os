import type { Body, UniverseParams, Vec2 } from "../../physics/types";

export const NAMED_SELECTION_SCHEMA_VERSION = 1 as const;
export const MAX_NAMED_SELECTIONS = 100;
export const ORBIT_ASSIST_MAX_SATELLITE_MASS_RATIO = 0.01;
export const ORBIT_ASSIST_MAX_TOTAL_SATELLITE_MASS_RATIO = 0.05;
export const ORBIT_ASSIST_SOFTENING_RELATIVE_TOLERANCE = 1e-12;
/** Independent two-body assistance is withheld above 5% differential third-body versus pair-relative acceleration. */
export const ORBIT_ASSIST_MAX_THIRD_BODY_ACCELERATION_RATIO = 0.05;

export interface NamedSelectionSet {
  schemaVersion: typeof NAMED_SELECTION_SCHEMA_VERSION;
  id: string;
  name: string;
  bodyIds: string[];
  createdAt: string;
}

export type AdvancedEditorOperation =
  | { type: "align-horizontal" }
  | { type: "align-vertical" }
  | { type: "distribute-horizontal" }
  | { type: "distribute-vertical" }
  | { type: "arrange-line"; spacing: number; angleRadians: number }
  | { type: "arrange-ring"; center: Vec2; radius: number; phaseRadians: number }
  | { type: "duplicate-formation"; offset: Vec2; idFactory: (sourceId: string, index: number) => string }
  | { type: "orbit-ring"; primaryBodyId: string; radius: number; phaseRadians: number; clockwise: boolean }
  | { type: "binary-balance" };

export interface AdvancedEditorResult {
  bodies: Body[];
  selectedBodyIds: string[];
  assumption: string | null;
}

export function validateNamedSelections(
  value: unknown
): { ok: true; value: NamedSelectionSet[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length > MAX_NAMED_SELECTIONS) {
    return { ok: false, error: "Named selection collection exceeds its bound." };
  }
  const ids = new Set<string>();
  const names = new Set<string>();
  const parsed: NamedSelectionSet[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate) || candidate.schemaVersion !== NAMED_SELECTION_SCHEMA_VERSION ||
      !isIdentifier(candidate.id) || !isText(candidate.name, 160) ||
      !Array.isArray(candidate.bodyIds) || candidate.bodyIds.length > 5_000 ||
      !candidate.bodyIds.every(isIdentifier) || new Set(candidate.bodyIds).size !== candidate.bodyIds.length ||
      !isIsoDate(candidate.createdAt)) {
      return { ok: false, error: "Named selection contains invalid metadata." };
    }
    const normalizedName = candidate.name.trim().toLocaleLowerCase();
    if (ids.has(candidate.id) || names.has(normalizedName)) {
      return { ok: false, error: "Named selection ids and names must be unique." };
    }
    ids.add(candidate.id);
    names.add(normalizedName);
    parsed.push({
      schemaVersion: NAMED_SELECTION_SCHEMA_VERSION,
      id: candidate.id,
      name: candidate.name.trim(),
      bodyIds: [...candidate.bodyIds].sort(),
      createdAt: candidate.createdAt
    });
  }
  return { ok: true, value: parsed.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) };
}

export function applyAdvancedEditorOperation(
  source: readonly Body[],
  selectedBodyIds: readonly string[],
  operation: AdvancedEditorOperation,
  params?: Pick<UniverseParams, "G" | "gravityExponent" | "softening" | "airDensity">
): AdvancedEditorResult {
  const selected = new Set(selectedBodyIds);
  const editable = source.filter((body) => selected.has(body.id)).sort((a, b) => a.id.localeCompare(b.id));
  if (editable.length === 0) throw new Error("Advanced editor operation requires a selection.");
  const bodies = source.map(cloneBody);
  const byId = new Map(bodies.map((body) => [body.id, body]));
  let assumption: string | null = null;

  switch (operation.type) {
    case "align-horizontal": {
      const y = editable.reduce((sum, body) => sum + body.position.y, 0) / editable.length;
      for (const body of editable) byId.get(body.id)!.position.y = y;
      break;
    }
    case "align-vertical": {
      const x = editable.reduce((sum, body) => sum + body.position.x, 0) / editable.length;
      for (const body of editable) byId.get(body.id)!.position.x = x;
      break;
    }
    case "distribute-horizontal":
      distribute(editable, byId, "x");
      break;
    case "distribute-vertical":
      distribute(editable, byId, "y");
      break;
    case "arrange-line": {
      assertPositive(operation.spacing, "Line spacing");
      assertFinite(operation.angleRadians, "Line angle");
      const center = centerOf(editable);
      editable.forEach((body, index) => {
        const offset = (index - (editable.length - 1) / 2) * operation.spacing;
        byId.get(body.id)!.position = {
          x: center.x + Math.cos(operation.angleRadians) * offset,
          y: center.y + Math.sin(operation.angleRadians) * offset
        };
      });
      break;
    }
    case "arrange-ring":
      arrangeRing(editable, byId, operation.center, operation.radius, operation.phaseRadians);
      break;
    case "duplicate-formation": {
      assertFiniteVec(operation.offset, "Formation offset");
      const existingIds = new Set(source.map((body) => body.id));
      const duplicates = editable.map((body, index) => {
        const id = operation.idFactory(body.id, index);
        if (!isIdentifier(id) || existingIds.has(id)) throw new Error(`Duplicate formation id '${id}' is invalid.`);
        existingIds.add(id);
        return {
          ...cloneBody(body),
          id,
          position: { x: body.position.x + operation.offset.x, y: body.position.y + operation.offset.y }
        };
      });
      return { bodies: [...bodies, ...duplicates], selectedBodyIds: duplicates.map((body) => body.id).sort(), assumption };
    }
    case "orbit-ring": {
      const primary = byId.get(operation.primaryBodyId)!;
      const satellites = editable.filter((body) => body.id !== primary.id);
      if (satellites.length === 0) throw new Error("Orbit ring requires selected satellites separate from the primary.");
      arrangeRing(satellites, byId, primary.position, operation.radius, operation.phaseRadians);
      const availability = orbitAssistAvailability(bodies, operation.primaryBodyId, params, satellites.map((body) => body.id));
      if (!availability.ok) throw new Error(availability.reason);
      const direction = operation.clockwise ? -1 : 1;
      for (const satellite of satellites) {
        const updated = byId.get(satellite.id)!;
        const dx = updated.position.x - primary.position.x;
        const dy = updated.position.y - primary.position.y;
        const radius = Math.hypot(dx, dy);
        const speed = Math.sqrt((params!.G * (primary.mass + satellite.mass)) / radius);
        updated.velocity = {
          x: primary.velocity.x - direction * dy / radius * speed,
          y: primary.velocity.y + direction * dx / radius * speed
        };
      }
      assumption = `Two-body circular speeds use sqrt(G(M+m)/r). Independent ring placement requires each satellite/primary mass ratio <= ${ORBIT_ASSIST_MAX_SATELLITE_MASS_RATIO}, total satellite/primary ratio <= ${ORBIT_ASSIST_MAX_TOTAL_SATELLITE_MASS_RATIO}, third-body differential-acceleration ratio <= ${ORBIT_ASSIST_MAX_THIRD_BODY_ACCELERATION_RATIO}, Newtonian inverse-square gravity, effectively zero softening, no drag, and no continuous thrust.`;
      break;
    }
    case "binary-balance": {
      if (editable.length !== 2) throw new Error("Binary balance requires exactly two selected bodies.");
      const [first, second] = editable;
      const separation = Math.hypot(second.position.x - first.position.x, second.position.y - first.position.y);
      if (!(separation > 0)) throw new Error("Binary bodies must have distinct positions.");
      const totalMass = first.mass + second.mass;
      const center = {
        x: (first.position.x * first.mass + second.position.x * second.mass) / totalMass,
        y: (first.position.y * first.mass + second.position.y * second.mass) / totalMass
      };
      const firstRadius = separation * second.mass / totalMass;
      const secondRadius = separation * first.mass / totalMass;
      const angle = Math.atan2(second.position.y - first.position.y, second.position.x - first.position.x);
      byId.get(first.id)!.position = { x: center.x - Math.cos(angle) * firstRadius, y: center.y - Math.sin(angle) * firstRadius };
      byId.get(second.id)!.position = { x: center.x + Math.cos(angle) * secondRadius, y: center.y + Math.sin(angle) * secondRadius };
      assumption = "Binary balance preserves the current center of mass; velocity assistance requires a separately validated Newtonian orbit.";
      break;
    }
  }
  return { bodies, selectedBodyIds: [...selected].sort(), assumption };
}

export function orbitAssistAvailability(
  bodies: readonly Body[],
  primaryBodyId: string,
  params?: Pick<UniverseParams, "G" | "gravityExponent" | "softening" | "airDensity">,
  selectedSatelliteIds?: readonly string[]
): { ok: true; reason: string } | { ok: false; reason: string } {
  const primary = bodies.find((body) => body.id === primaryBodyId);
  if (!primary) return { ok: false, reason: "Orbit assist primary is unavailable." };
  if (!Number.isFinite(primary.mass) || !(primary.mass > 0) || !Number.isFinite(primary.position.x) || !Number.isFinite(primary.position.y)) {
    return { ok: false, reason: "Orbit assist requires a finite positive-mass primary." };
  }
  if (!params || !Number.isFinite(params.G) || !(params.G > 0) || params.gravityExponent !== 2) {
    return { ok: false, reason: "Orbit assist requires positive Newtonian inverse-square gravity." };
  }
  const selectedIds = selectedSatelliteIds ? new Set(selectedSatelliteIds) : null;
  const satellites = bodies.filter((body) => body.id !== primary.id && (!selectedIds || selectedIds.has(body.id)));
  if (selectedIds && satellites.length !== selectedIds.size) {
    return { ok: false, reason: "Orbit assist selected-system boundary references an unavailable satellite." };
  }
  const orbitalRadii = satellites.map((body) => Math.hypot(body.position.x - primary.position.x, body.position.y - primary.position.y));
  const systemScale = Math.min(...orbitalRadii);
  if (!(systemScale > 0) || !Number.isFinite(systemScale)) {
    return { ok: false, reason: "Orbit assist requires every satellite to have finite nonzero separation from the primary." };
  }
  if (!Number.isFinite(params.softening) || params.softening < 0 || params.softening > ORBIT_ASSIST_SOFTENING_RELATIVE_TOLERANCE * systemScale) {
    return { ok: false, reason: `Orbit assist requires softening <= ${ORBIT_ASSIST_SOFTENING_RELATIVE_TOLERANCE} times the selected-system scale.` };
  }
  if ((params.airDensity ?? 0) > 0) {
    return { ok: false, reason: "Orbit assist is unavailable while drag is active." };
  }
  if (bodies.some((body) => body.thrust && Math.hypot(body.thrust.x, body.thrust.y) > 0)) {
    return { ok: false, reason: "Orbit assist is unavailable while continuous thrust is active." };
  }
  if (satellites.length === 0 || satellites.some((body) => !Number.isFinite(body.mass) || !(body.mass > 0))) {
    return { ok: false, reason: "Orbit assist requires at least one finite positive-mass satellite." };
  }
  const largestRatio = Math.max(...satellites.map((body) => body.mass / primary.mass));
  if (largestRatio > ORBIT_ASSIST_MAX_SATELLITE_MASS_RATIO) {
    return { ok: false, reason: `Primary is not sufficiently dominant: satellite/primary mass ratio ${largestRatio.toExponential(3)} exceeds ${ORBIT_ASSIST_MAX_SATELLITE_MASS_RATIO}.` };
  }
  const totalRatio = satellites.reduce((sum, body) => sum + body.mass, 0) / primary.mass;
  if (totalRatio > ORBIT_ASSIST_MAX_TOTAL_SATELLITE_MASS_RATIO) {
    return { ok: false, reason: `Many-satellite coupling is significant: total satellite/primary mass ratio ${totalRatio.toExponential(3)} exceeds ${ORBIT_ASSIST_MAX_TOTAL_SATELLITE_MASS_RATIO}.` };
  }
  const thirdBodyRatio = maximumThirdBodyAccelerationRatio(bodies, primary, satellites);
  if (!Number.isFinite(thirdBodyRatio) || thirdBodyRatio > ORBIT_ASSIST_MAX_THIRD_BODY_ACCELERATION_RATIO) {
    return { ok: false, reason: `Third-body differential-acceleration ratio ${formatRatio(thirdBodyRatio)} exceeds ${ORBIT_ASSIST_MAX_THIRD_BODY_ACCELERATION_RATIO}; independent Keplerian assistance is outside reliable conditions.` };
  }
  return { ok: true, reason: `Dominant-primary Newtonian approximation passes mass-ratio bounds (${largestRatio.toExponential(3)} individual, ${totalRatio.toExponential(3)} total) and third-body differential-acceleration ratio ${thirdBodyRatio.toExponential(3)}.` };
}

function maximumThirdBodyAccelerationRatio(bodies: readonly Body[], primary: Body, satellites: readonly Body[]): number {
  let maximum = 0;
  for (const satellite of satellites) {
    const primaryRadius = Math.hypot(satellite.position.x - primary.position.x, satellite.position.y - primary.position.y);
    const selectedPairAcceleration = (primary.mass + satellite.mass) / (primaryRadius * primaryRadius);
    if (!(selectedPairAcceleration > 0) || !Number.isFinite(selectedPairAcceleration)) return Number.POSITIVE_INFINITY;
    let differentialAcceleration = 0;
    for (const body of bodies) {
      if (body.id === primary.id || body.id === satellite.id) continue;
      const onPrimary = pointMassAcceleration(primary.position, body);
      const onSatellite = pointMassAcceleration(satellite.position, body);
      if (!onPrimary || !onSatellite) return Number.POSITIVE_INFINITY;
      differentialAcceleration += Math.hypot(
        onSatellite.x - onPrimary.x,
        onSatellite.y - onPrimary.y
      );
    }
    maximum = Math.max(maximum, differentialAcceleration / selectedPairAcceleration);
  }
  return satellites.length > 0 ? maximum : Number.POSITIVE_INFINITY;
}

function pointMassAcceleration(position: Vec2, source: Pick<Body, "mass" | "position">): Vec2 | null {
  const dx = source.position.x - position.x;
  const dy = source.position.y - position.y;
  const radius = Math.hypot(dx, dy);
  if (!(source.mass > 0) || !(radius > 0) || !Number.isFinite(radius)) return null;
  const scale = source.mass / (radius * radius * radius);
  return { x: dx * scale, y: dy * scale };
}

function formatRatio(value: number): string {
  return Number.isFinite(value) ? value.toExponential(3) : "unavailable";
}

function arrangeRing(bodies: readonly Body[], byId: Map<string, Body>, center: Vec2, radius: number, phase: number): void {
  assertFiniteVec(center, "Ring center");
  assertPositive(radius, "Ring radius");
  assertFinite(phase, "Ring phase");
  bodies.forEach((body, index) => {
    const angle = phase + index * Math.PI * 2 / bodies.length;
    byId.get(body.id)!.position = { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
  });
}

function distribute(bodies: readonly Body[], byId: Map<string, Body>, axis: "x" | "y"): void {
  if (bodies.length < 3) return;
  const ordered = [...bodies].sort((a, b) => a.position[axis] - b.position[axis] || a.id.localeCompare(b.id));
  const start = ordered[0].position[axis];
  const end = ordered.at(-1)!.position[axis];
  ordered.forEach((body, index) => { byId.get(body.id)!.position[axis] = start + (end - start) * index / (ordered.length - 1); });
}

function centerOf(bodies: readonly Body[]): Vec2 {
  return {
    x: bodies.reduce((sum, body) => sum + body.position.x, 0) / bodies.length,
    y: bodies.reduce((sum, body) => sum + body.position.y, 0) / bodies.length
  };
}

function cloneBody(body: Body): Body {
  return { ...body, position: { ...body.position }, velocity: { ...body.velocity }, ...(body.thrust ? { thrust: { ...body.thrust } } : {}) };
}

function assertPositive(value: number, label: string): void {
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${label} must be finite and positive.`);
}

function assertFinite(value: number, label: string): void {
  if (!Number.isFinite(value)) throw new Error(`${label} must be finite.`);
}

function assertFiniteVec(value: Vec2, label: string): void {
  if (!Number.isFinite(value.x) || !Number.isFinite(value.y)) throw new Error(`${label} must be finite.`);
}

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function isIdentifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(value); }
function isText(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }
function isIsoDate(value: unknown): value is string { if (typeof value !== "string") return false; const time = Date.parse(value); return Number.isFinite(time) && new Date(time).toISOString() === value; }
