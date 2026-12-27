import { describe, expect, it } from "vitest";
import { LEGACY_NORMALIZED_UNIT_CONTEXT, SI_UNIT_CONTEXT, UNIT_QUALIFIED_VALUE_SCHEMA_VERSION } from "../units";
import {
  BUILT_IN_REFERENCE_CATALOG,
  ICRF_FRAME,
  REFERENCE_CATALOG_SCHEMA_VERSION,
  REFERENCE_PROVENANCE_SCHEMA_VERSION,
  REFERENCE_STATE_VECTOR_SCHEMA_VERSION,
  SIMULATION_PLANE_FRAME,
  STATE_VECTOR_PROJECTION_SCHEMA_VERSION,
  findReferenceBody,
  mergeImportedReferenceCatalog,
  parseReferenceStateVectorText,
  projectStateVectorToSimulationPlane,
  validateReferenceBody,
  validateReferenceCatalog,
  validateReferenceEpoch,
  validateReferenceStateVector,
  type ReferenceCatalog,
  type ReferenceProvenance,
  type ReferenceStateVectorDocument
} from "./index";

const STATE_VECTOR_PROVENANCE: ReferenceProvenance = {
  schemaVersion: REFERENCE_PROVENANCE_SCHEMA_VERSION,
  id: "source.test-vector",
  kind: "user-import",
  publisher: "Synthetic test fixture",
  title: "Synthetic state vector",
  sourceVersion: "1",
  sourceUri: null,
  publishedAt: "2026-08-16",
  retrievedAt: "2026-08-16T12:00:00Z",
  license: null,
  dataStatus: "source-state-vector",
  limitations: ["Synthetic data; not an ephemeris."]
};

function stateVector(overrides: Partial<ReferenceStateVectorDocument> = {}): ReferenceStateVectorDocument {
  return {
    schemaVersion: REFERENCE_STATE_VECTOR_SCHEMA_VERSION,
    id: "state.test",
    targetBodyId: "body.spacecraft",
    centerBodyId: "body.earth",
    frame: ICRF_FRAME,
    epoch: { schemaVersion: 1, kind: "julian-date", julianDate: 2_451_545, timeScale: "TDB" },
    position: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: 7_000, y: 0, z: 0 },
      dimension: "length",
      unitId: "si.kilometer"
    },
    velocity: {
      schemaVersion: UNIT_QUALIFIED_VALUE_SCHEMA_VERSION,
      value: { x: 0, y: 7.5, z: 0 },
      dimension: "velocity",
      unitId: "si.kilometer-per-second"
    },
    projection: {
      schemaVersion: STATE_VECTOR_PROJECTION_SCHEMA_VERSION,
      kind: "drop-axis",
      droppedAxis: "z",
      outputFrameId: SIMULATION_PLANE_FRAME.id,
      acknowledged: true,
      rationale: "Align the simulation plane with the source x-y plane for this synthetic case."
    },
    provenance: STATE_VECTOR_PROVENANCE,
    ...overrides
  };
}

describe("offline reference catalog", () => {
  it("ships immutable bounded bodies with field-level provenance and no live-state claim", () => {
    const validated = validateReferenceCatalog(BUILT_IN_REFERENCE_CATALOG);
    expect(validated).toMatchObject({ ok: true });
    expect(Object.isFrozen(BUILT_IN_REFERENCE_CATALOG)).toBe(true);
    const earth = findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth");
    expect(earth).toMatchObject({
      name: "Earth",
      builtIn: true,
      frame: { kind: "not-applicable" },
      epoch: { kind: "not-applicable" },
      gravitationalParameter: { status: "nominal-exact", provenanceId: "source.iau-2015-b3" },
      mass: { status: "derived", provenanceId: "source.mission-control-gm-over-g-v1" }
    });
    expect(earth?.provenance.every((source) => source.dataStatus === "static-reference")).toBe(true);
    expect(earth?.limitations.join(" ")).toMatch(/no live position/i);
  });

  it("rejects unknown nested keys and missing value provenance", () => {
    const earth = structuredClone(findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth"));
    expect(earth).not.toBeNull();
    if (!earth) return;
    expect(validateReferenceBody({ ...earth, unexpected: true })).toMatchObject({ ok: false });
    expect(validateReferenceBody({
      ...earth,
      gravitationalParameter: { ...earth.gravitationalParameter, provenanceId: "source.missing" }
    })).toMatchObject({ ok: false, error: expect.stringMatching(/cite provenance/i) });
  });

  it("never lets an imported catalog replace a built-in body id", () => {
    const earth = structuredClone(findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth"));
    expect(earth).not.toBeNull();
    if (!earth) return;
    const imported: ReferenceCatalog = {
      schemaVersion: REFERENCE_CATALOG_SCHEMA_VERSION,
      id: "user.catalog",
      version: "1",
      builtIn: false,
      bodies: [{ ...earth, builtIn: false }]
    };
    expect(mergeImportedReferenceCatalog(BUILT_IN_REFERENCE_CATALOG, imported)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/cannot replace a built-in/i)
    });
  });

  it("preserves built-in identity when safely composing distinct imported bodies", () => {
    const earth = structuredClone(findReferenceBody(BUILT_IN_REFERENCE_CATALOG, "body.earth"));
    expect(earth).not.toBeNull();
    if (!earth) return;
    const imported: ReferenceCatalog = {
      schemaVersion: REFERENCE_CATALOG_SCHEMA_VERSION,
      id: "user.catalog",
      version: "1",
      builtIn: false,
      bodies: [{ ...earth, id: "user.synthetic-earth", name: "Synthetic Earth", naifId: null, classification: "custom", builtIn: false }]
    };
    const merged = mergeImportedReferenceCatalog(BUILT_IN_REFERENCE_CATALOG, imported);
    expect(merged).toMatchObject({ ok: true });
    if (!merged.ok) return;
    expect(findReferenceBody(merged.value, "body.earth")?.builtIn).toBe(true);
    expect(findReferenceBody(merged.value, "user.synthetic-earth")?.builtIn).toBe(false);
    expect(Object.isFrozen(merged.value)).toBe(true);
  });
});

describe("reference frame, epoch, and state-vector import", () => {
  it("preserves time scale instead of reinterpreting an epoch through Date", () => {
    expect(validateReferenceEpoch({ schemaVersion: 1, kind: "julian-date", julianDate: 2_451_545, timeScale: "TDB" }))
      .toEqual({ ok: true, value: { schemaVersion: 1, kind: "julian-date", julianDate: 2_451_545, timeScale: "TDB" } });
    expect(validateReferenceEpoch({ schemaVersion: 1, kind: "julian-date", julianDate: 2_451_545, timeScale: "local" }))
      .toMatchObject({ ok: false });
  });

  it("requires explicit projection for a 3D frame and rejects malformed provenance", () => {
    expect(validateReferenceStateVector(stateVector({ projection: null }), SI_UNIT_CONTEXT)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/explicit acknowledged planar projection/i)
    });
    expect(validateReferenceStateVector(stateVector({
      provenance: { ...STATE_VECTOR_PROVENANCE, dataStatus: "static-reference" }
    }), SI_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/source-state-vector/i) });
    expect(validateReferenceStateVector({ ...stateVector(), extra: true }, SI_UNIT_CONTEXT)).toMatchObject({ ok: false });
  });

  it("converts a projected SI state vector to scalar simulation units with disclosed loss", () => {
    const projected = projectStateVectorToSimulationPlane(stateVector(), SI_UNIT_CONTEXT);
    expect(projected).toMatchObject({
      ok: true,
      value: {
        position: { x: 7_000_000, y: 0 },
        velocity: { x: 0, y: 7_500 },
        projectionLossRatio: 0,
        reliability: "reliable",
        frameId: SIMULATION_PLANE_FRAME.id,
        warnings: [expect.stringMatching(/no inertial-frame rotation/i)]
      }
    });
  });

  it("marks material dropped components outside reliable conditions", () => {
    const projected = projectStateVectorToSimulationPlane(stateVector({
      position: { ...stateVector().position, value: { x: 7_000, y: 0, z: 700 } }
    }), SI_UNIT_CONTEXT);
    expect(projected).toMatchObject({
      ok: true,
      value: { reliability: "outside-reliable-conditions", projectionLossRatio: expect.any(Number) }
    });
  });

  it("accepts native simulation-plane vectors only when z is exactly zero", () => {
    const planar = stateVector({
      frame: SIMULATION_PLANE_FRAME,
      position: { ...stateVector().position, unitId: "simulation.length-unit" },
      velocity: { ...stateVector().velocity, unitId: "simulation.velocity-unit" },
      projection: null
    });
    expect(validateReferenceStateVector(planar, LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({ ok: true });
    expect(projectStateVectorToSimulationPlane(planar, LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({
      ok: true,
      value: { position: { x: 7_000, y: 0 }, velocity: { x: 0, y: 7.5 } }
    });
    expect(validateReferenceStateVector({
      ...planar,
      position: { ...planar.position, value: { ...planar.position.value, z: Number.EPSILON } }
    }, LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/z=0/i) });
  });

  it("fails physical conversion from an explicitly uncalibrated legacy context", () => {
    expect(projectStateVectorToSimulationPlane(stateVector(), LEGACY_NORMALIZED_UNIT_CONTEXT)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/uncalibrated/i)
    });
  });

  it("parses bounded JSON atomically", () => {
    expect(parseReferenceStateVectorText(JSON.stringify(stateVector()), SI_UNIT_CONTEXT)).toMatchObject({ ok: true });
    expect(parseReferenceStateVectorText("{not json", SI_UNIT_CONTEXT)).toEqual({ ok: false, error: "State-vector import is not valid JSON." });
    expect(parseReferenceStateVectorText(" ".repeat(65_537), SI_UNIT_CONTEXT)).toMatchObject({ ok: false, error: expect.stringMatching(/exceeds/i) });
  });
});
