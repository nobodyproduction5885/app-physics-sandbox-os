import { describe, expect, it } from "vitest";
import {
  createExperimentFile,
  EXPERIMENT_MODEL_VERSION,
  EXPERIMENT_SCHEMA_VERSION,
  MAX_EXPERIMENT_FILE_BYTES,
  parseExperimentFile,
  parseExperimentText,
  serializeExperimentFile
} from "./experimentFile";

const validExperiment = createExperimentFile(
  {
    params: {
      G: 0.1,
      gravityExponent: 2,
      dt: 0.016,
      softening: 0.1
    },
    bodies: [
      {
        id: "sun",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 2000,
        radius: 12,
        color: "#ffd966"
      },
      {
        id: "planet",
        position: { x: 40, y: 0 },
        velocity: { x: 0, y: 7 },
        mass: 4,
        radius: 4,
        color: "#66d9ff"
      }
    ],
    viewport: { zoom: 4, panX: 10, panY: -20 },
    stepCount: 12,
    simulationTime: 0.192,
    playbackSpeed: 1.5
  },
  "2026-07-12T19:00:00.000Z"
);

describe("experiment files", () => {
  it("round-trips a supported versioned experiment", () => {
    const result = parseExperimentText(serializeExperimentFile(validExperiment));

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).toEqual(validExperiment);
    expect(result.value.schemaVersion).toBe(EXPERIMENT_SCHEMA_VERSION);
    expect(result.value.modelVersion).toBe(EXPERIMENT_MODEL_VERSION);
  });

  it("rejects malformed JSON", () => {
    expect(parseExperimentText("{not-json")).toEqual({
      ok: false,
      error: "The selected file is not valid JSON."
    });
  });

  it("rejects unsupported schema and model versions", () => {
    expect(
      parseExperimentFile({ ...validExperiment, schemaVersion: 3 })
    ).toMatchObject({ ok: false });
    expect(
      parseExperimentFile({ ...validExperiment, modelVersion: "future-model" })
    ).toMatchObject({ ok: false });
  });

  it("rejects oversized, deeply nested, unsafe, and unknown persisted fields before import", () => {
    expect(parseExperimentText(`{"padding":"${"x".repeat(MAX_EXPERIMENT_FILE_BYTES)}"}`))
      .toMatchObject({ ok: false, error: expect.stringMatching(/exceeds.*bytes/i) });

    let deeplyNested: unknown = 0;
    for (let index = 0; index < 50; index += 1) deeplyNested = [deeplyNested];
    expect(parseExperimentFile(deeplyNested))
      .toMatchObject({ ok: false, error: expect.stringMatching(/depth/i) });

    const unsafe = JSON.parse(JSON.stringify(validExperiment).replace(
      /"viewport":\{/,
      '"viewport":{"__proto__":{"polluted":true},'
    )) as unknown;
    expect(parseExperimentFile(unsafe))
      .toMatchObject({ ok: false, error: expect.stringMatching(/unsafe key/i) });

    const corruptions: unknown[] = [
      { ...validExperiment, futureRoot: true },
      { ...validExperiment, params: { ...validExperiment.params, futureParameter: 1 } },
      {
        ...validExperiment,
        bodies: [{ ...validExperiment.bodies[0], futureBodyField: true }]
      },
      {
        ...validExperiment,
        bodies: [{
          ...validExperiment.bodies[0],
          position: { ...validExperiment.bodies[0].position, z: 0 }
        }]
      },
      { ...validExperiment, viewport: { ...validExperiment.viewport, rotation: 0 } }
    ];
    for (const corruption of corruptions) {
      expect(parseExperimentFile(corruption))
        .toMatchObject({ ok: false, error: expect.stringMatching(/not a supported field/i) });
    }
  });

  it("migrates v1 scalar files to an explicit uncalibrated normalized context", () => {
    const legacy = structuredClone(validExperiment) as unknown as Record<string, unknown>;
    legacy.schemaVersion = 1;
    delete legacy.unitContext;
    const result = parseExperimentFile(legacy);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.unitContext).toMatchObject({
      id: "orbital-lab.normalized-context-v1",
      system: { calibration: { kind: "unscaled-normalized" } }
    });
    expect(legacy).not.toHaveProperty("unitContext");
  });

  it("rejects experimental simulation families", () => {
    const result = parseExperimentFile({
      ...validExperiment,
      simulationType: "quantum"
    });

    expect(result).toMatchObject({
      ok: false,
      error: expect.stringMatching(/only supported orbital laboratory/i)
    });
  });

  it("rejects invalid physics parameters", () => {
    expect(
      parseExperimentFile({
        ...validExperiment,
        params: { ...validExperiment.params, dt: 0 }
      })
    ).toMatchObject({ ok: false, error: expect.stringMatching(/params\.dt/i) });

    expect(
      parseExperimentFile({
        ...validExperiment,
        params: { ...validExperiment.params, softening: -1 }
      })
    ).toMatchObject({ ok: false, error: expect.stringMatching(/softening/i) });
  });

  it("rejects unsafe body data", () => {
    const invalidMass = {
      ...validExperiment,
      bodies: validExperiment.bodies.map((body, index) =>
        index === 0 ? { ...body, mass: 0 } : body
      )
    };
    expect(parseExperimentFile(invalidMass)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/mass/i)
    });

    const duplicateId = {
      ...validExperiment,
      bodies: validExperiment.bodies.map((body) => ({ ...body, id: "same" }))
    };
    expect(parseExperimentFile(duplicateId)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/duplicate id/i)
    });

    const nonFinitePosition = {
      ...validExperiment,
      bodies: [
        {
          ...validExperiment.bodies[0],
          position: { x: Number.POSITIVE_INFINITY, y: 0 }
        }
      ]
    };
    expect(parseExperimentFile(nonFinitePosition)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/position\.x/i)
    });
  });

  it("returns detached body and parameter objects", () => {
    const result = parseExperimentFile(validExperiment);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.value.params).not.toBe(validExperiment.params);
    expect(result.value.bodies).not.toBe(validExperiment.bodies);
    expect(result.value.bodies[0]).not.toBe(validExperiment.bodies[0]);
    expect(result.value.bodies[0].position).not.toBe(
      validExperiment.bodies[0].position
    );
  });
});
