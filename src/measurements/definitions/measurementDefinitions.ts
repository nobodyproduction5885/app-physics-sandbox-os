export const MEASUREMENT_DEFINITION_VERSION = 1 as const;

export type MeasurementKind =
  | "position-x"
  | "position-y"
  | "speed"
  | "separation"
  | "kinetic-energy"
  | "potential-energy"
  | "total-energy"
  | "angular-momentum"
  | "energy-drift"
  | "closest-approach"
  | "orbital-period"
  | "trajectory-divergence";

export type MeasurementTarget =
  | { kind: "body"; bodyId: string }
  | { kind: "pair"; primaryBodyId: string; secondaryBodyId: string }
  | { kind: "system" };

export type MeasurementStatus =
  | "available"
  | "unavailable"
  | "outside-reliable-conditions";

export interface MeasurementDefinition {
  version: typeof MEASUREMENT_DEFINITION_VERSION;
  id: string;
  label: string;
  kind: MeasurementKind;
  target: MeasurementTarget;
  unit: string;
  sampleInterval: number;
  enabled: boolean;
}

export interface MeasurementSample {
  time: number;
  value: number | null;
  status: MeasurementStatus;
}

export type MeasurementDefinitionValidation =
  | { ok: true; value: MeasurementDefinition }
  | { ok: false; error: string };

const MEASUREMENT_KINDS: readonly MeasurementKind[] = [
  "position-x",
  "position-y",
  "speed",
  "separation",
  "kinetic-energy",
  "potential-energy",
  "total-energy",
  "angular-momentum",
  "energy-drift",
  "closest-approach",
  "orbital-period",
  "trajectory-divergence"
];

const MEASUREMENT_STATUSES: readonly MeasurementStatus[] = [
  "available",
  "unavailable",
  "outside-reliable-conditions"
];

export function createMeasurementDefinition(
  input: Omit<MeasurementDefinition, "version">
): MeasurementDefinition {
  const validation = validateMeasurementDefinition({
    ...input,
    version: MEASUREMENT_DEFINITION_VERSION
  });
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

export function validateMeasurementDefinition(
  value: unknown
): MeasurementDefinitionValidation {
  if (!isRecord(value)) return { ok: false, error: "Measurement definition must be an object." };
  if (value.version !== MEASUREMENT_DEFINITION_VERSION) {
    return { ok: false, error: `Measurement version must be ${MEASUREMENT_DEFINITION_VERSION}.` };
  }
  if (!isIdentifier(value.id)) return { ok: false, error: "Measurement id is invalid." };
  if (!isText(value.label, 160)) return { ok: false, error: "Measurement label is invalid." };
  if (!isMeasurementKind(value.kind)) return { ok: false, error: "Measurement kind is unsupported." };
  const target = parseTarget(value.target);
  if (!target.ok) return target;
  if (!isText(value.unit, 64)) return { ok: false, error: "Measurement unit is invalid." };
  if (!isFiniteInRange(value.sampleInterval, 0.000001, 86_400)) {
    return { ok: false, error: "Measurement sample interval must be between 0.000001 and 86400." };
  }
  if (typeof value.enabled !== "boolean") {
    return { ok: false, error: "Measurement enabled must be a boolean." };
  }
  if (!targetMatchesKind(value.kind, target.value)) {
    return { ok: false, error: "Measurement target does not match its measurement kind." };
  }
  return {
    ok: true,
    value: {
      version: MEASUREMENT_DEFINITION_VERSION,
      id: value.id,
      label: value.label,
      kind: value.kind,
      target: cloneTarget(target.value),
      unit: value.unit,
      sampleInterval: value.sampleInterval,
      enabled: value.enabled
    }
  };
}

export function validateMeasurementSample(value: unknown): value is MeasurementSample {
  return isRecord(value) &&
    isFiniteInRange(value.time, 0, Number.MAX_SAFE_INTEGER) &&
    (value.value === null || (typeof value.value === "number" && Number.isFinite(value.value))) &&
    typeof value.status === "string" && MEASUREMENT_STATUSES.includes(value.status as MeasurementStatus);
}

export function defaultUnitForMeasurement(kind: MeasurementKind): string {
  switch (kind) {
    case "position-x":
    case "position-y":
    case "separation":
    case "closest-approach":
      return "distance units";
    case "speed":
      return "distance units / time unit";
    case "kinetic-energy":
    case "potential-energy":
    case "total-energy":
      return "energy units";
    case "angular-momentum":
      return "mass · distance² / time";
    case "energy-drift":
      return "relative drift";
    case "orbital-period":
      return "time units";
    case "trajectory-divergence":
      return "distance units";
  }
}

function parseTarget(value: unknown):
  | { ok: true; value: MeasurementTarget }
  | { ok: false; error: string } {
  if (!isRecord(value) || typeof value.kind !== "string") {
    return { ok: false, error: "Measurement target is invalid." };
  }
  if (value.kind === "system") return { ok: true, value: { kind: "system" } };
  if (value.kind === "body" && isIdentifier(value.bodyId)) {
    return { ok: true, value: { kind: "body", bodyId: value.bodyId } };
  }
  if (
    value.kind === "pair" &&
    isIdentifier(value.primaryBodyId) &&
    isIdentifier(value.secondaryBodyId) &&
    value.primaryBodyId !== value.secondaryBodyId
  ) {
    return {
      ok: true,
      value: {
        kind: "pair",
        primaryBodyId: value.primaryBodyId,
        secondaryBodyId: value.secondaryBodyId
      }
    };
  }
  return { ok: false, error: "Measurement target is invalid." };
}

function targetMatchesKind(kind: MeasurementKind, target: MeasurementTarget): boolean {
  if (["position-x", "position-y", "speed"].includes(kind)) return target.kind === "body";
  if (["separation", "closest-approach", "orbital-period", "trajectory-divergence"].includes(kind)) {
    return target.kind === "pair";
  }
  return target.kind === "system";
}

function cloneTarget(target: MeasurementTarget): MeasurementTarget {
  if (target.kind === "body") return { ...target };
  if (target.kind === "pair") return { ...target };
  return { kind: "system" };
}

function isMeasurementKind(value: unknown): value is MeasurementKind {
  return typeof value === "string" && MEASUREMENT_KINDS.includes(value as MeasurementKind);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function isText(value: unknown, maxLength: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;
}

function isFiniteInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}
