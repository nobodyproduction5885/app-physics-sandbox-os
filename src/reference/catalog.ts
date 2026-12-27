import { unitQualifiedScalar } from "../units/quantity";
import { EPOCH_NOT_APPLICABLE, FRAME_NOT_APPLICABLE } from "./frame";
import {
  REFERENCE_BODY_SCHEMA_VERSION,
  REFERENCE_VALUE_SCHEMA_VERSION,
  validateReferenceBody,
  type ReferenceBodyDefinition,
  type ReferenceValue
} from "./referenceBody";
import { REFERENCE_PROVENANCE_SCHEMA_VERSION, type ReferenceProvenance } from "./provenance";

export const REFERENCE_CATALOG_SCHEMA_VERSION = 1 as const;
export const MAX_REFERENCE_CATALOG_BODIES = 64;
export const MAX_REFERENCE_CATALOG_BYTES = 262_144;

export interface ReferenceCatalog {
  readonly schemaVersion: typeof REFERENCE_CATALOG_SCHEMA_VERSION;
  readonly id: string;
  readonly version: string;
  readonly builtIn: boolean;
  readonly bodies: readonly ReferenceBodyDefinition[];
}

const IAU_B3_PROVENANCE: ReferenceProvenance = {
  schemaVersion: REFERENCE_PROVENANCE_SCHEMA_VERSION,
  id: "source.iau-2015-b3",
  kind: "standards-body",
  publisher: "International Astronomical Union",
  title: "IAU 2015 Resolution B3 recommended nominal conversion constants",
  sourceVersion: "Resolution B3 (2015)",
  sourceUri: "https://www.iau.org/common/Uploaded%20files/IAUGA2015-Resolution-B3-recommended-nominal-conversion.pdf",
  publishedAt: "2015-08-13",
  retrievedAt: "2026-08-16",
  license: null,
  dataStatus: "static-reference",
  limitations: [
    "Nominal values are exact conversion factors, not measured current body properties.",
    "These values do not provide a live ephemeris or operational navigation solution."
  ]
};

const DERIVED_MASS_PROVENANCE: ReferenceProvenance = {
  schemaVersion: REFERENCE_PROVENANCE_SCHEMA_VERSION,
  id: "source.mission-control-gm-over-g-v1",
  kind: "derived",
  publisher: "Physics Sandbox OS",
  title: "Educational mass estimate derived from nominal GM divided by CODATA G",
  sourceVersion: "mission-control.reference-mass/1",
  sourceUri: "https://physics.nist.gov/cgi-bin/cuu/Value?bg",
  publishedAt: null,
  retrievedAt: "2026-08-16",
  license: null,
  dataStatus: "static-reference",
  limitations: [
    "Mass is derived from a nominal GM conversion constant and the CODATA gravitational constant.",
    "The uncertainty of G dominates; this estimate is educational and not an operational reference."
  ]
};

const CODATA_G = 6.67430e-11;
const CODATA_G_UNCERTAINTY = 0.00015e-11;

function nominalValue<D extends "length" | "gravitational-parameter">(
  value: number,
  dimension: D,
  unitId: string
): ReferenceValue<D> {
  return {
    schemaVersion: REFERENCE_VALUE_SCHEMA_VERSION,
    quantity: unitQualifiedScalar(value, dimension, unitId),
    uncertainty: null,
    status: "nominal-exact",
    provenanceId: IAU_B3_PROVENANCE.id,
    limitations: ["Exact as a nominal conversion constant; not an exact physical measurement."]
  };
}

function derivedMass(gravitationalParameter: number): ReferenceValue<"mass"> {
  const mass = gravitationalParameter / CODATA_G;
  return {
    schemaVersion: REFERENCE_VALUE_SCHEMA_VERSION,
    quantity: unitQualifiedScalar(mass, "mass", "si.kilogram"),
    uncertainty: unitQualifiedScalar(mass * CODATA_G_UNCERTAINTY / CODATA_G, "mass", "si.kilogram"),
    status: "derived",
    provenanceId: DERIVED_MASS_PROVENANCE.id,
    limitations: ["Derived from nominal GM/G; do not treat this as an exact mass."]
  };
}

const EARTH_GM = 3.986004e14;
const SUN_GM = 1.3271244e20;

const EARTH: ReferenceBodyDefinition = {
  schemaVersion: REFERENCE_BODY_SCHEMA_VERSION,
  id: "body.earth",
  name: "Earth",
  naifId: 399,
  classification: "planet",
  builtIn: true,
  frame: FRAME_NOT_APPLICABLE,
  epoch: EPOCH_NOT_APPLICABLE,
  gravitationalParameter: nominalValue(EARTH_GM, "gravitational-parameter", "si.cubic-meter-per-second-squared"),
  mass: derivedMass(EARTH_GM),
  meanRadius: null,
  equatorialRadius: nominalValue(6.3781e6, "length", "si.meter"),
  polarRadius: nominalValue(6.3568e6, "length", "si.meter"),
  provenance: [IAU_B3_PROVENANCE, DERIVED_MASS_PROVENANCE],
  limitations: [
    "Static educational reference values only; no live position or velocity is included.",
    "Oblateness and higher-order gravity terms are not encoded by the scalar GM."
  ]
};

const SUN: ReferenceBodyDefinition = {
  schemaVersion: REFERENCE_BODY_SCHEMA_VERSION,
  id: "body.sun",
  name: "Sun",
  naifId: 10,
  classification: "star",
  builtIn: true,
  frame: FRAME_NOT_APPLICABLE,
  epoch: EPOCH_NOT_APPLICABLE,
  gravitationalParameter: nominalValue(SUN_GM, "gravitational-parameter", "si.cubic-meter-per-second-squared"),
  mass: derivedMass(SUN_GM),
  meanRadius: nominalValue(6.957e8, "length", "si.meter"),
  equatorialRadius: null,
  polarRadius: null,
  provenance: [IAU_B3_PROVENANCE, DERIVED_MASS_PROVENANCE],
  limitations: [
    "Static educational reference values only; no live position or velocity is included.",
    "The nominal radius and GM are conversion constants, not current measured state."
  ]
};

export const BUILT_IN_REFERENCE_CATALOG: ReferenceCatalog = deepFreeze({
  schemaVersion: REFERENCE_CATALOG_SCHEMA_VERSION,
  id: "mission-control.offline-reference-v1",
  version: "1.0.0",
  builtIn: true,
  bodies: [SUN, EARTH]
});

export function validateReferenceCatalog(value: unknown):
  | { readonly ok: true; readonly value: ReferenceCatalog }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(value) || !hasExactKeys(value, ["schemaVersion", "id", "version", "builtIn", "bodies"]) ||
    value.schemaVersion !== REFERENCE_CATALOG_SCHEMA_VERSION || !isIdentifier(value.id) || !isText(value.version, 80) ||
    typeof value.builtIn !== "boolean" || !Array.isArray(value.bodies) || value.bodies.length > MAX_REFERENCE_CATALOG_BODIES) {
    return { ok: false, error: "Reference catalog is malformed or exceeds its body bound." };
  }
  const bodies: ReferenceBodyDefinition[] = [];
  for (const candidate of value.bodies) {
    const parsed = validateReferenceBody(candidate);
    if (!parsed.ok) return parsed;
    if (value.builtIn && !parsed.value.builtIn) {
      return { ok: false, error: "An immutable built-in catalog cannot contain mutable imported bodies." };
    }
    bodies.push(parsed.value);
  }
  if (new Set(bodies.map((body) => body.id)).size !== bodies.length) {
    return { ok: false, error: "Reference body ids must be unique." };
  }
  const normalized: ReferenceCatalog = {
    schemaVersion: REFERENCE_CATALOG_SCHEMA_VERSION,
    id: value.id,
    version: value.version,
    builtIn: value.builtIn,
    bodies
  };
  if (new TextEncoder().encode(JSON.stringify(normalized)).byteLength > MAX_REFERENCE_CATALOG_BYTES) {
    return { ok: false, error: `Reference catalog exceeds ${MAX_REFERENCE_CATALOG_BYTES} bytes.` };
  }
  return { ok: true, value: normalized };
}

export function findReferenceBody(catalog: ReferenceCatalog, bodyId: string): ReferenceBodyDefinition | null {
  return catalog.bodies.find((body) => body.id === bodyId) ?? null;
}

export function mergeImportedReferenceCatalog(
  builtInCatalog: ReferenceCatalog,
  importedCatalog: ReferenceCatalog
): { readonly ok: true; readonly value: ReferenceCatalog } | { readonly ok: false; readonly error: string } {
  const base = validateReferenceCatalog(builtInCatalog);
  if (!base.ok) return base;
  const imported = validateReferenceCatalog(importedCatalog);
  if (!imported.ok) return imported;
  if (!base.value.builtIn || imported.value.builtIn || imported.value.bodies.some((body) => body.builtIn)) {
    return { ok: false, error: "Catalog merge requires an immutable built-in base and a non-built-in import." };
  }
  const baseIds = new Set(base.value.bodies.map((body) => body.id));
  const collision = imported.value.bodies.find((body) => baseIds.has(body.id));
  if (collision) return { ok: false, error: `Imported reference body '${collision.id}' cannot replace a built-in.` };
  if (base.value.bodies.length + imported.value.bodies.length > MAX_REFERENCE_CATALOG_BODIES) {
    return { ok: false, error: `Merged reference catalog cannot exceed ${MAX_REFERENCE_CATALOG_BODIES} bodies.` };
  }
  return {
    ok: true,
    value: deepFreeze({
      schemaVersion: REFERENCE_CATALOG_SCHEMA_VERSION,
      id: `${base.value.id}+${imported.value.id}`,
      version: `${base.value.version}+${imported.value.version}`,
      builtIn: false,
      bodies: [...base.value.bodies, ...imported.value.bodies]
    })
  };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128 && /^[a-z0-9][a-z0-9._:+-]*$/u.test(value);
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
