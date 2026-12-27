import { describe, expect, it } from "vitest";
import {
  cloneExperimentDocument,
  createExperimentDocument,
  type ExperimentUniverseSnapshot
} from "../experiments/model/experimentDocument";
import {
  comparisonBodyPath,
  createComparisonDocument,
  findExperimentDifferences,
  getUncontrolledDifferences,
  parseComparisonDocumentText,
  replaceComparisonVariant,
  serializeComparisonDocument,
  validateComparisonDocument,
  setDeclaredComparisonChanges
} from "./model/comparisonDocument";
import { SI_UNIT_CONTEXT } from "../units";
import {
  buildComparisonEvidence,
  comparisonResultsToCsv
} from "./evidence/comparisonEvidence";
import type { ComparisonDivergence } from "./divergence/comparisonDivergence";

function sourceExperiment() {
  const initialUniverse: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: {
      G: 1,
      gravityExponent: 2,
      dt: 0.01,
      softening: 0
    },
    bodies: [
      {
        id: "primary",
        position: { x: 0, y: 0 },
        velocity: { x: 0, y: 0 },
        mass: 1000,
        radius: 4,
        color: "#ffffff"
      },
      {
        id: "moon-1",
        position: { x: 10, y: 0 },
        velocity: { x: 0, y: 10 },
        mass: 1,
        radius: 1,
        color: "#d8ecff"
      }
    ],
    simulationTime: 0,
    stepCount: 0
  };
  return createExperimentDocument(
    {
      id: "declaration-source",
      title: "Declaration source",
      initialUniverse
    },
    { now: "2026-08-01T00:00:00.000Z" }
  );
}

const emptyDivergence: ComparisonDivergence = {
  selectedBody: null,
  bodies: [],
  rootMeanSquarePosition: null,
  rootMeanSquareVelocity: null,
  eventTimeDifferences: [],
  closestApproachDifference: null,
  energyDriftDifference: null,
  controlClassification: "inconclusive",
  variantClassification: "inconclusive"
};

describe("comparison declarations", () => {
  it("round-trips strict unit context and atomically migrates a schema-one comparison", () => {
    const document = createComparisonDocument(sourceExperiment(), {
      id: "comparison:unit-migration",
      now: "2026-08-01T00:00:00.000Z"
    });
    expect(parseComparisonDocumentText(serializeComparisonDocument(document))).toEqual({ ok: true, value: document });

    const legacy = structuredClone(document) as unknown as Record<string, unknown>;
    legacy.schemaVersion = 1;
    delete legacy.unitContext;
    for (const role of ["control", "variant"] as const) {
      const arm = legacy[role] as Record<string, unknown>;
      const experiment = arm.experiment as Record<string, unknown>;
      experiment.schemaVersion = 3;
      delete experiment.unitContext;
    }
    expect(parseComparisonDocumentText(JSON.stringify(legacy))).toEqual({ ok: true, value: document });
    expect(parseComparisonDocumentText(JSON.stringify({ ...document, unknown: true }))).toMatchObject({ ok: false });
    expect(validateComparisonDocument({ ...document, unitContext: SI_UNIT_CONTEXT })).toMatchObject({ ok: false });
  });

  it("rejects a Variant whose unit system is not comparable", () => {
    const source = sourceExperiment();
    const variant = cloneExperimentDocument(source);
    variant.unitContext = structuredClone(SI_UNIT_CONTEXT);
    expect(() => replaceComparisonVariant(createComparisonDocument(source), variant)).toThrow(/unit system/i);
  });

  it("deep-clones nested thrust vectors across source, Control, and Variant", () => {
    const source = sourceExperiment();
    const sourceInitialMoon = source.initialUniverse.bodies.find((body) => body.id === "moon-1")!;
    const sourceCurrentMoon = source.currentUniverse.bodies.find((body) => body.id === "moon-1")!;
    sourceInitialMoon.thrust = { x: 0.1, y: 0.2 };
    sourceCurrentMoon.thrust = { x: 0.1, y: 0.2 };
    const comparison = createComparisonDocument(source);
    const variantInitialMoon = comparison.variant.experiment.initialUniverse.bodies
      .find((body) => body.id === "moon-1")!;
    const variantCurrentMoon = comparison.variant.experiment.currentUniverse.bodies
      .find((body) => body.id === "moon-1")!;

    variantInitialMoon.thrust!.x = 9;
    variantCurrentMoon.thrust!.y = 8;

    expect(sourceInitialMoon.thrust).toEqual({ x: 0.1, y: 0.2 });
    expect(sourceCurrentMoon.thrust).toEqual({ x: 0.1, y: 0.2 });
    expect(
      comparison.control.experiment.initialUniverse.bodies
        .find((body) => body.id === "moon-1")?.thrust
    ).toEqual({ x: 0.1, y: 0.2 });
    expect(
      comparison.control.experiment.currentUniverse.bodies
        .find((body) => body.id === "moon-1")?.thrust
    ).toEqual({ x: 0.1, y: 0.2 });
  });

  it("uses stable body-id paths and ignores body ordering", () => {
    const source = sourceExperiment();
    const reordered = cloneExperimentDocument(source);
    reordered.initialUniverse.bodies.reverse();

    expect(findExperimentDifferences(source, reordered)).toEqual([]);
    expect(comparisonBodyPath("moon-1", "velocity.x")).toBe(
      'initialUniverse.bodies["moon-1"].velocity.x'
    );
  });

  it("keeps stable paths for body IDs containing punctuation", () => {
    const source = sourceExperiment();
    const punctuatedId = 'moon.v2["east"]';
    source.initialUniverse.bodies.find((body) => body.id === "moon-1")!.id = punctuatedId;
    source.currentUniverse.bodies.find((body) => body.id === "moon-1")!.id = punctuatedId;
    const changed = cloneExperimentDocument(source);
    changed.initialUniverse.bodies.find((body) => body.id === punctuatedId)!.velocity.x = 2;

    expect(findExperimentDifferences(source, changed).map((difference) => difference.path))
      .toEqual([comparisonBodyPath(punctuatedId, "velocity.x")]);
  });

  it("does not automatically declare every actual Variant difference", () => {
    const source = sourceExperiment();
    const comparison = createComparisonDocument(source);
    const variant = cloneExperimentDocument(source);
    const moon = variant.initialUniverse.bodies.find((body) => body.id === "moon-1")!;
    moon.velocity.x = 2;

    const replaced = replaceComparisonVariant(comparison, variant);

    expect(replaced.changedVariables).toEqual([]);
    expect(getUncontrolledDifferences(replaced).map((difference) => difference.path)).toEqual([
      comparisonBodyPath("moon-1", "velocity.x")
    ]);
  });

  it("keeps an explicit launch declaration separate from an accidental mass change", () => {
    const source = sourceExperiment();
    const comparison = createComparisonDocument(source);
    const variant = cloneExperimentDocument(source);
    const moon = variant.initialUniverse.bodies.find((body) => body.id === "moon-1")!;
    moon.velocity.x = 2;
    moon.mass = 3;

    const replaced = replaceComparisonVariant(comparison, variant);
    const actual = findExperimentDifferences(
      replaced.control.experiment,
      replaced.variant.experiment
    );
    const velocityPath = comparisonBodyPath("moon-1", "velocity.x");
    const declared = setDeclaredComparisonChanges(
      replaced,
      actual
        .filter((difference) => difference.path === velocityPath)
        .map((difference) => ({ ...difference, label: "moon-1 launch velocity X" }))
    );

    expect(declared.changedVariables.map((change) => change.path)).toEqual([velocityPath]);
    expect(getUncontrolledDifferences(declared).map((difference) => difference.path)).toEqual([
      comparisonBodyPath("moon-1", "mass")
    ]);

    const csv = comparisonResultsToCsv(
      declared,
      emptyDivergence,
      buildComparisonEvidence(
        declared.control.experiment,
        declared.variant.experiment
      )
    );
    expect(csv).toContain("declared difference");
    expect(csv).toContain("uncontrolled difference");
    expect(csv).toContain("comparison interpretation requires review");
  });

  it("detects the runtime parameters actually consumed by comparison execution", () => {
    const source = sourceExperiment();
    const cases = [
      { patch: { dt: 0.02 }, expectedPath: "simulation.timestep" },
      { patch: { integrator: "rk4" as const }, expectedPath: "simulation.integrator" },
      { patch: { substeps: 3 }, expectedPath: "simulation.substeps" },
      { patch: { restitution: 0.5 }, expectedPath: "simulation.collisionPolicy.restitution" },
      { patch: { collisionPolicy: "pass-through" as const }, expectedPath: "simulation.collisionPolicy.type" }
    ];

    for (const { patch, expectedPath } of cases) {
      const variant = cloneExperimentDocument(source);
      Object.assign(variant.initialUniverse.params, patch);
      Object.assign(variant.currentUniverse.params, patch);
      expect(findExperimentDifferences(source, variant).map((difference) => difference.path))
        .toContain(expectedPath);
    }

    const metadataOnly = cloneExperimentDocument(source);
    metadataOnly.simulation.integrator = "rk4";
    expect(findExperimentDifferences(source, metadataOnly)).toEqual([]);
  });

  it("treats body thrust and per-body restitution as uncontrolled physical differences", () => {
    const source = sourceExperiment();
    const variant = cloneExperimentDocument(source);
    const initialMoon = variant.initialUniverse.bodies.find((body) => body.id === "moon-1")!;
    initialMoon.thrust = { x: 0.1, y: -0.2 };
    initialMoon.restitution = 0.4;
    const currentMoon = variant.currentUniverse.bodies.find((body) => body.id === "moon-1")!;
    currentMoon.thrust = { ...initialMoon.thrust };
    currentMoon.restitution = initialMoon.restitution;

    const comparison = replaceComparisonVariant(createComparisonDocument(source), variant);
    expect(getUncontrolledDifferences(comparison).map((difference) => difference.path))
      .toEqual([
        comparisonBodyPath("moon-1", "restitution"),
        comparisonBodyPath("moon-1", "thrust")
      ]);
  });

  it("drops a declaration when the declared difference no longer exists", () => {
    const source = sourceExperiment();
    const comparison = createComparisonDocument(source);
    const changed = cloneExperimentDocument(source);
    changed.initialUniverse.bodies.find((body) => body.id === "moon-1")!.velocity.x = 2;
    const replaced = replaceComparisonVariant(comparison, changed);
    const velocityPath = comparisonBodyPath("moon-1", "velocity.x");
    const declared = setDeclaredComparisonChanges(
      replaced,
      findExperimentDifferences(source, changed)
        .filter((difference) => difference.path === velocityPath)
    );

    const restored = replaceComparisonVariant(declared, source);
    expect(restored.changedVariables).toEqual([]);
    expect(getUncontrolledDifferences(restored)).toEqual([]);
  });
});
