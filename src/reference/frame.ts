export const REFERENCE_FRAME_SCHEMA_VERSION = 1 as const;
export const REFERENCE_EPOCH_SCHEMA_VERSION = 1 as const;

export type ReferenceTimeScale = "UTC" | "TT" | "TDB";

export interface ReferenceFrameDefinition {
  readonly schemaVersion: typeof REFERENCE_FRAME_SCHEMA_VERSION;
  readonly id: string;
  readonly label: string;
  readonly kind: "inertial" | "body-fixed" | "simulation-plane" | "not-applicable";
  readonly centerBodyId: string | null;
  readonly axesDescription: string;
  readonly transformCapability: "metadata-only" | "projection-only" | "identity-only";
  readonly source: string;
}

export type ReferenceEpoch =
  | {
      readonly schemaVersion: typeof REFERENCE_EPOCH_SCHEMA_VERSION;
      readonly kind: "julian-date";
      readonly julianDate: number;
      readonly timeScale: ReferenceTimeScale;
    }
  | {
      readonly schemaVersion: typeof REFERENCE_EPOCH_SCHEMA_VERSION;
      readonly kind: "iso-8601";
      readonly iso8601: string;
      readonly timeScale: "UTC";
    }
  | {
      readonly schemaVersion: typeof REFERENCE_EPOCH_SCHEMA_VERSION;
      readonly kind: "not-applicable";
      readonly explanation: string;
    };

export const ICRF_FRAME: ReferenceFrameDefinition = Object.freeze({
  schemaVersion: REFERENCE_FRAME_SCHEMA_VERSION,
  id: "frame.icrf",
  label: "International Celestial Reference Frame",
  kind: "inertial",
  centerBodyId: null,
  axesDescription: "ICRF inertial axes; the vector document separately declares its center body.",
  transformCapability: "metadata-only",
  source: "NAIF Frames Required Reading and JPL Horizons reference-system documentation"
});

export const ECLIPJ2000_FRAME: ReferenceFrameDefinition = Object.freeze({
  schemaVersion: REFERENCE_FRAME_SCHEMA_VERSION,
  id: "frame.eclipj2000",
  label: "Mean ecliptic and equinox of J2000",
  kind: "inertial",
  centerBodyId: null,
  axesDescription: "J2000 mean ecliptic plane; no frame transformation is implied by this metadata.",
  transformCapability: "metadata-only",
  source: "JPL Horizons reference-system documentation"
});

export const SIMULATION_PLANE_FRAME: ReferenceFrameDefinition = Object.freeze({
  schemaVersion: REFERENCE_FRAME_SCHEMA_VERSION,
  id: "frame.physics-sandbox-plane-v1",
  label: "Physics Sandbox 2D simulation plane",
  kind: "simulation-plane",
  centerBodyId: null,
  axesDescription: "+x and +y are the persisted simulation axes; z must be exactly zero.",
  transformCapability: "identity-only",
  source: "Physics Sandbox OS Mission Control 3.0"
});

export const FRAME_NOT_APPLICABLE: ReferenceFrameDefinition = Object.freeze({
  schemaVersion: REFERENCE_FRAME_SCHEMA_VERSION,
  id: "frame.not-applicable",
  label: "Frame not applicable",
  kind: "not-applicable",
  centerBodyId: null,
  axesDescription: "Scalar frame-invariant reference parameter.",
  transformCapability: "metadata-only",
  source: "Physics Sandbox OS Mission Control 3.0"
});

export const EPOCH_NOT_APPLICABLE: ReferenceEpoch = Object.freeze({
  schemaVersion: REFERENCE_EPOCH_SCHEMA_VERSION,
  kind: "not-applicable",
  explanation: "Static scalar reference parameter; no state-vector epoch is asserted."
});

export function validateReferenceFrame(value: unknown):
  | { readonly ok: true; readonly value: ReferenceFrameDefinition }
  | { readonly ok: false; readonly error: string } {
  const keys = ["schemaVersion", "id", "label", "kind", "centerBodyId", "axesDescription", "transformCapability", "source"];
  if (!isRecord(value) || !hasExactKeys(value, keys) || value.schemaVersion !== REFERENCE_FRAME_SCHEMA_VERSION ||
    !isIdentifier(value.id) || !isText(value.label, 160) ||
    !["inertial", "body-fixed", "simulation-plane", "not-applicable"].includes(String(value.kind)) ||
    (value.centerBodyId !== null && !isIdentifier(value.centerBodyId)) || !isText(value.axesDescription, 1_024) ||
    !["metadata-only", "projection-only", "identity-only"].includes(String(value.transformCapability)) || !isText(value.source, 1_024)) {
    return { ok: false, error: "Reference frame is malformed or contains unknown fields." };
  }
  return {
    ok: true,
    value: {
      schemaVersion: REFERENCE_FRAME_SCHEMA_VERSION,
      id: value.id,
      label: value.label,
      kind: value.kind as ReferenceFrameDefinition["kind"],
      centerBodyId: value.centerBodyId as string | null,
      axesDescription: value.axesDescription,
      transformCapability: value.transformCapability as ReferenceFrameDefinition["transformCapability"],
      source: value.source
    }
  };
}

export function validateReferenceEpoch(value: unknown):
  | { readonly ok: true; readonly value: ReferenceEpoch }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || value.schemaVersion !== REFERENCE_EPOCH_SCHEMA_VERSION || typeof value.kind !== "string") {
    return { ok: false, error: "Reference epoch is malformed." };
  }
  if (value.kind === "julian-date" && hasExactKeys(value, ["schemaVersion", "kind", "julianDate", "timeScale"]) &&
    typeof value.julianDate === "number" && Number.isFinite(value.julianDate) && value.julianDate > 0 &&
    ["UTC", "TT", "TDB"].includes(String(value.timeScale))) {
    return {
      ok: true,
      value: { schemaVersion: REFERENCE_EPOCH_SCHEMA_VERSION, kind: "julian-date", julianDate: value.julianDate, timeScale: value.timeScale as ReferenceTimeScale }
    };
  }
  if (value.kind === "iso-8601" && hasExactKeys(value, ["schemaVersion", "kind", "iso8601", "timeScale"]) && value.timeScale === "UTC" &&
    typeof value.iso8601 === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(value.iso8601) &&
    Number.isFinite(Date.parse(value.iso8601))) {
    return { ok: true, value: { schemaVersion: REFERENCE_EPOCH_SCHEMA_VERSION, kind: "iso-8601", iso8601: value.iso8601, timeScale: "UTC" } };
  }
  if (value.kind === "not-applicable" && hasExactKeys(value, ["schemaVersion", "kind", "explanation"]) && isText(value.explanation, 1_024)) {
    return { ok: true, value: { schemaVersion: REFERENCE_EPOCH_SCHEMA_VERSION, kind: "not-applicable", explanation: value.explanation } };
  }
  return { ok: false, error: "Reference epoch kind, time scale, or value is unsupported." };
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-z0-9][a-z0-9._:-]*$/u.test(value);
}

function isText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  return actual.length === expected.length && actual.every((key, index) => key === expected[index]);
}
