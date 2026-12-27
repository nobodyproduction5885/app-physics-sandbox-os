import { describe, expect, it } from "vitest";
import { createExperimentDocument, type ExperimentUniverseSnapshot } from "../model/experimentDocument";
import { migrateExperimentDocument } from "../migrations/experimentMigrations";
import { stableEventId } from "../../simulation/events/detect";
import {
  escapeCsvCell,
  experimentMeasurementsToCsv,
  parseExperimentDocument,
  parseExperimentDocumentText,
  safeExperimentFileName,
  serializeExperimentDocument
} from "./experimentSerialization";

function makeDocument() {
  const initialUniverse: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: { G: 0.1, gravityExponent: 2, dt: 0.016, softening: 0.1 },
    bodies: [{
      id: "planet",
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 0 },
      mass: 2_000,
      radius: 12,
      color: "#ffd966"
    }],
    simulationTime: 0,
    stepCount: 0
  };
  return createExperimentDocument({
    id: "serialization-test",
    title: "Serialization test",
    tags: ["safe"],
    initialUniverse,
    measurements: [{
      id: "measurement-1",
      definitionId: "speed-planet",
      time: 0,
      value: 0,
      unit: "LU/TU",
      status: "available"
    }]
  }, { now: "2026-07-30T00:00:00.000Z" });
}

describe("experiment serialization", () => {
  it("round trips a valid document without exposing mutable source data", () => {
    const document = makeDocument();
    const text = serializeExperimentDocument(document);
    const parsed = parseExperimentDocumentText(text);

    expect(parsed).toMatchObject({ ok: true, migratedFrom: null });
    if (!parsed.ok) throw new Error(parsed.error);
    parsed.value.initialUniverse.bodies[0].mass = 4;
    expect(document.initialUniverse.bodies[0].mass).toBe(2_000);
    expect(experimentMeasurementsToCsv(parsed.value.measurements)).toContain("definitionId");
  });

  it("round trips bounded versioned study promotion provenance", () => {
    const document = makeDocument();
    document.studyProvenance = {
      version: 1,
      studyId: "study:orbit",
      definitionHash: "fnv1a32:1234abcd",
      executionId: "execution:orbit",
      executionHash: "fnv1a32:89abcdef",
      sampleId: "sample:0",
      sampleHash: "fnv1a32:00112233"
    };
    const parsed = parseExperimentDocumentText(serializeExperimentDocument(document));
    expect(parsed).toMatchObject({ ok: true, value: { studyProvenance: document.studyProvenance } });

    const malformed = JSON.parse(serializeExperimentDocument(document)) as Record<string, unknown>;
    (malformed.studyProvenance as Record<string, unknown>).sampleHash = "not-a-hash";
    expect(parseExperimentDocument(malformed)).toMatchObject({ ok: false });
  });

  it("round trips explicit live-core runtime and body-force fields", () => {
    const document = makeDocument();
    document.initialUniverse.params = {
      ...document.initialUniverse.params,
      collisionPolicy: "absorb",
      restitution: 0.65,
      integrator: "rk4",
      accuracyMode: "precision",
      substeps: 4
    };
    document.currentUniverse.params = { ...document.initialUniverse.params };
    document.initialUniverse.bodies[0] = {
      ...document.initialUniverse.bodies[0],
      fixed: true,
      absorber: true,
      restitution: 0.65,
      thrust: { x: 1.25, y: -0.5 }
    };
    document.currentUniverse.bodies = document.initialUniverse.bodies.map((body) => ({
      ...body,
      position: { ...body.position },
      velocity: { ...body.velocity },
      thrust: body.thrust ? { ...body.thrust } : undefined
    }));

    const parsed = parseExperimentDocumentText(serializeExperimentDocument(document));
    expect(parsed).toMatchObject({ ok: true, migratedFrom: null });
    if (!parsed.ok) throw new Error(parsed.error);
    expect(parsed.value.initialUniverse.params).toMatchObject({
      collisionPolicy: "absorb",
      integrator: "rk4",
      accuracyMode: "precision",
      substeps: 4
    });
    expect(parsed.value.initialUniverse.bodies[0]).toMatchObject({
      fixed: true,
      absorber: true,
      thrust: { x: 1.25, y: -0.5 }
    });
  });

  it("accepts stable live simulation event identifiers", () => {
    const document = makeDocument();
    document.currentUniverse.simulationTime = 2;
    document.currentUniverse.stepCount = 125;
    document.events = [{
      id: stableEventId("apoapsis", 123, ["planet", "moon"]),
      type: "apoapsis",
      simulationTime: 1.968,
      bodyIds: ["moon", "planet"],
      measurements: { separation: 42 },
      explanation: "The radial velocity changed sign.",
      detectorVersion: "orbital-lab.events/1"
    }];

    expect(parseExperimentDocumentText(serializeExperimentDocument(document))).toMatchObject({
      ok: true,
      migratedFrom: null
    });
  });

  it("rejects future, backward, and duplicate retained chronology atomically", () => {
    const document = makeDocument();
    document.currentUniverse.simulationTime = 125;
    document.currentUniverse.stepCount = 500;
    document.events = [
      {
        id: "event:v2:490:closest-approach:6-planet",
        type: "closest-approach",
        simulationTime: 124,
        bodyIds: ["planet"],
        measurements: { distance: 2 },
        explanation: "Earlier retained evidence.",
        detectorVersion: "orbital-lab.events/1"
      },
      {
        id: "event:v2:500:apoapsis:6-planet",
        type: "apoapsis",
        simulationTime: 125,
        bodyIds: ["planet"],
        measurements: { separation: 3 },
        explanation: "Resume-boundary evidence.",
        detectorVersion: "orbital-lab.events/1"
      }
    ];
    document.checkpoints = [{
      id: "checkpoint-current",
      name: "Current state",
      createdAt: document.updatedAt,
      commandIndex: 0,
      eventId: null,
      snapshot: {
        ...document.currentUniverse,
        params: { ...document.currentUniverse.params },
        bodies: document.currentUniverse.bodies.map((body) => ({
          ...body,
          position: { ...body.position },
          velocity: { ...body.velocity }
        }))
      }
    }];
    const valid = JSON.parse(serializeExperimentDocument(document)) as {
      events: Array<{ id: string; simulationTime: number }>;
      checkpoints: Array<{ snapshot: { simulationTime: number } }>;
    };

    const futureEvent = structuredClone(valid);
    futureEvent.events[1].simulationTime = 126;
    expect(parseExperimentDocument(futureEvent)).toMatchObject({ ok: false });

    const backwardEvent = structuredClone(valid);
    backwardEvent.events[1].simulationTime = 123;
    expect(parseExperimentDocument(backwardEvent)).toMatchObject({ ok: false });

    const duplicateEvent = structuredClone(valid);
    duplicateEvent.events[1].id = duplicateEvent.events[0].id;
    expect(parseExperimentDocument(duplicateEvent)).toMatchObject({ ok: false });

    const futureCheckpoint = structuredClone(valid);
    futureCheckpoint.checkpoints[0].snapshot.simulationTime = 126;
    expect(parseExperimentDocument(futureCheckpoint)).toMatchObject({ ok: false });
  });

  it("rejects oversized, malformed, and unsupported fields atomically", () => {
    expect(parseExperimentDocumentText("{}", { maxBytes: 1 })).toMatchObject({ ok: false });
    expect(parseExperimentDocumentText("not json")).toMatchObject({ ok: false, error: "The selected file is not valid JSON." });

    const invalid = JSON.parse(serializeExperimentDocument(makeDocument())) as Record<string, unknown>;
    (invalid.currentUniverse as Record<string, unknown>).extra = true;
    expect(parseExperimentDocument(invalid)).toMatchObject({ ok: false });
  });

  it("migrates a v1 export only after it passes current validation", () => {
    const legacy = {
      schemaVersion: 1,
      modelVersion: "nbody-toy-v1",
      simulationType: "nbody",
      createdAt: "2026-07-30T00:00:00.000Z",
      params: { G: 0.1, gravityExponent: 2, dt: 0.016, softening: 0.1 },
      bodies: [{
        id: "planet",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 2_000,
        radius: 12,
        color: "#ffd966"
      }],
      viewport: { zoom: 1, panX: 0, panY: 0 },
      stepCount: 0,
      simulationTime: 0,
      playbackSpeed: 1
    };
    expect(migrateExperimentDocument(legacy)).toMatchObject({ ok: true, migratedFrom: 1 });
    const parsed = parseExperimentDocument(legacy);
    expect(parsed).toMatchObject({ ok: true, migratedFrom: 1 });
    expect(migrateExperimentDocument({ schemaVersion: 99 })).toMatchObject({ ok: false });
  });

  it("migrates a v2 document with explicit null provenance", () => {
    const legacy = JSON.parse(serializeExperimentDocument(makeDocument())) as Record<string, unknown>;
    legacy.schemaVersion = 2;
    delete legacy.studyProvenance;
    const parsed = parseExperimentDocument(legacy);
    expect(parsed).toMatchObject({
      ok: true,
      migratedFrom: 2,
      value: { studyProvenance: null }
    });
  });

  it("neutralizes spreadsheet formula cells and unsafe export names", () => {
    expect(escapeCsvCell("=SUM(A1:A2)")).toBe("'=SUM(A1:A2)");
    expect(escapeCsvCell(" -2")).toBe("' -2");
    expect(escapeCsvCell("said \"hello\"")).toBe("\"said \"\"hello\"\"\"");
    expect(safeExperimentFileName("../<danger>  orbit", "csv")).toBe("danger-orbit.csv");
  });
});
