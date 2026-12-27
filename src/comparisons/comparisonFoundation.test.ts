import { describe, expect, it } from "vitest";
import {
  cloneExperimentDocument,
  createExperimentDocument,
  type ExperimentEvent,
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
  setDeclaredComparisonChanges
} from "./model/comparisonDocument";
import { calculateComparisonDivergence } from "./divergence/comparisonDivergence";
import {
  buildComparisonEvidence,
  comparisonResultsToCsv
} from "./evidence/comparisonEvidence";
import {
  COMPARISON_MEASUREMENT_IDS,
  resetSynchronizedComparisonExperiment,
  runComparisonExperiment,
  runSynchronizedComparisonExperiment
} from "./execution/runComparisonExperiment";
import { synchronizeComparisonCommand, synchronizeRuntimeState } from "./synchronization/comparisonSynchronization";
import {
  applySweepValue,
  runParameterSweep,
  runParameterSweepSynchronously,
  sampleSweepValues,
  selectSweepTargetBodyId,
  sweepResultsToCsv,
  type ParameterSweepDefinition
} from "./sweeps/parameterSweep";

function sourceExperiment() {
  const initialUniverse: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: { G: 0.1, gravityExponent: 2, dt: 0.016, softening: 0.1 },
    bodies: [{
      id: "planet",
      position: { x: 0, y: 0 },
      velocity: { x: 0, y: 2 },
      mass: 2_000,
      radius: 12,
      color: "#ffd966"
    }],
    simulationTime: 0,
    stepCount: 0
  };
  return createExperimentDocument({
    id: "comparison-source",
    title: "Comparison source",
    initialUniverse
  }, { now: "2026-07-30T00:00:00.000Z" });
}

function sweepDefinition(): ParameterSweepDefinition {
  return {
    schemaVersion: 1,
    id: "speed-sweep",
    experimentId: "comparison-source",
    parameter: "initial-speed",
    targetBodyId: "planet",
    directionDegrees: 90,
    minimum: 1,
    maximum: 3,
    sampleCount: 3,
    runDuration: 10,
    successMeasurement: "custom",
    stopCondition: { type: "none" }
  };
}

function event(id: string, type: ExperimentEvent["type"], time: number): ExperimentEvent {
  return {
    id,
    type,
    simulationTime: time,
    bodyIds: ["planet"],
    measurements: {},
    explanation: "test event",
    detectorVersion: "test-v1"
  };
}

function approachingExperiment() {
  return createExperimentDocument({
    id: "approaching-bodies",
    title: "Approaching bodies",
    initialUniverse: {
      simulationType: "nbody",
      params: {
        G: 0,
        gravityExponent: 2,
        dt: 1,
        softening: 0.1,
        collisionPolicy: "pass-through"
      },
      bodies: [
        {
          id: "alpha",
          position: { x: -3, y: 0 },
          velocity: { x: 1, y: 0 },
          mass: 1,
          radius: 0.1,
          color: "#ffffff"
        },
        {
          id: "beta",
          position: { x: 3, y: 0 },
          velocity: { x: -1, y: 0 },
          mass: 1,
          radius: 0.1,
          color: "#d8ecff"
        }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now: "2026-07-30T00:00:00.000Z" });
}

function conservativeBinaryExperiment() {
  return createExperimentDocument({
    id: "conservative-binary",
    title: "Conservative binary",
    initialUniverse: {
      simulationType: "nbody",
      params: {
        G: 1_000,
        gravityExponent: 2,
        dt: 1,
        softening: 0,
        collisionPolicy: "pass-through",
        integrator: "velocity-verlet",
        substeps: 1
      },
      bodies: [
        {
          id: "left",
          position: { x: -60, y: 0 },
          velocity: { x: 0, y: -2 },
          mass: 1,
          radius: 1,
          color: "#ffffff"
        },
        {
          id: "right",
          position: { x: 60, y: 0 },
          velocity: { x: 0, y: 2 },
          mass: 1,
          radius: 1,
          color: "#d8ecff"
        }
      ],
      simulationTime: 0,
      stepCount: 0
    }
  }, { now: "2026-08-16T00:00:00.000Z" });
}

describe("comparison model and deterministic sweeps", () => {
  it("clones control and variant experiments without shared bodies", () => {
    const source = sourceExperiment();
    const comparison = createComparisonDocument(source, {
      id: "comparison-test",
      now: "2026-07-30T00:00:00.000Z"
    });
    comparison.variant.experiment.initialUniverse.bodies[0].mass = 5;

    expect(source.initialUniverse.bodies[0].mass).toBe(2_000);
    expect(comparison.control.experiment.initialUniverse.bodies[0].mass).toBe(2_000);
    expect(comparison.variant.experiment.initialUniverse.bodies[0].mass).toBe(5);
  });

  it("identifies declared and uncontrolled physical differences", () => {
    const source = sourceExperiment();
    const changed = sourceExperiment();
    changed.initialUniverse.params.G = 0.2;
    const comparison = replaceComparisonVariant(
      createComparisonDocument(source),
      changed,
      "2026-07-30T00:00:01.000Z"
    );
    const gravityDifference = findExperimentDifferences(source, changed)
      .find((difference) => difference.path === "initialUniverse.params.G");
    expect(gravityDifference).toBeDefined();
    expect(getUncontrolledDifferences(comparison).map((difference) => difference.path))
      .toContain("initialUniverse.params.G");

    const declared = setDeclaredComparisonChanges(
      comparison,
      gravityDifference ? [gravityDifference] : [],
      "2026-07-30T00:00:02.000Z"
    );
    expect(getUncontrolledDifferences(declared)).toEqual([]);

    const undeclared = setDeclaredComparisonChanges(declared, [], "2026-07-30T00:00:03.000Z");
    expect(getUncontrolledDifferences(undeclared).map((difference) => difference.path)).toContain("initialUniverse.params.G");
  });

  it("synchronizes independent comparison runtime state", () => {
    const state = {
      playing: false,
      playbackSpeed: 1,
      simulationTime: 3,
      stepCount: 4,
      camera: null
    };
    const settings = { synchronizedPlayback: true, synchronizedCamera: true, playbackSpeed: 1 };
    const played = synchronizeComparisonCommand(state, { ...state, simulationTime: 5 }, settings, { type: "play" });
    expect(played.control.playing).toBe(true);
    expect(played.variant.playing).toBe(true);
    const stepped = synchronizeComparisonCommand(played.control, played.variant, settings, { type: "step", count: 2 });
    expect(stepped.control.stepCount).toBe(6);
    expect(stepped.variant.stepCount).toBe(6);
    expect(synchronizeComparisonCommand(state, state, settings, { type: "step", count: 0 }).ignored).toBe(true);
    expect(synchronizeRuntimeState(state, { ...state, playbackSpeed: 4 }, settings).variant.playbackSpeed).toBe(1);
  });

  it("calculates body, event, and numerical divergence", () => {
    const base = sourceExperiment().initialUniverse.bodies;
    const variantBodies = base.map((body) => ({
      ...body,
      position: { x: body.position.x + 3, y: body.position.y + 4 },
      velocity: { x: body.velocity.x + 1, y: body.velocity.y }
    }));
    const divergence = calculateComparisonDivergence(
      { bodies: base, events: [event("escape-a", "escape", 2)], metrics: { closestApproach: 4, energyDrift: 0.01 } },
      { bodies: variantBodies, events: [event("escape-b", "escape", 3)], metrics: { closestApproach: 7, energyDrift: 0.03 } },
      "planet"
    );
    expect(divergence.selectedBody).toMatchObject({ positional: 5, velocity: 1 });
    expect(divergence.eventTimeDifferences[0].difference).toBe(1);
    expect(divergence.closestApproachDifference).toBe(3);
    expect(divergence.energyDriftDifference).toBeCloseTo(0.02);
    expect(divergence.controlClassification).toBe("escape");
  });

  it("retains emitted arm events and measured comparison evidence from a single persistent run", () => {
    const source = approachingExperiment();
    const controlRun = runComparisonExperiment(source, 4, "2026-07-30T00:00:01.000Z");
    const variantSource = cloneExperimentDocument(source);
    variantSource.initialUniverse.bodies.find((body) => body.id === "beta")!.velocity.x = -0.25;
    variantSource.currentUniverse.bodies.find((body) => body.id === "beta")!.velocity.x = -0.25;
    const variantRun = runComparisonExperiment(variantSource, 4, "2026-07-30T00:00:01.000Z");

    expect(controlRun.completedSteps).toBe(4);
    expect(controlRun.emittedEvents.some((emitted) => emitted.type === "closest-approach")).toBe(true);
    expect(controlRun.document.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "closest-approach" })
    ]));
    expect(controlRun.document.measurements).toEqual(expect.arrayContaining([
      expect.objectContaining({ definitionId: COMPARISON_MEASUREMENT_IDS.closestApproach, value: 0 }),
      expect.objectContaining({ definitionId: COMPARISON_MEASUREMENT_IDS.energyDrift, status: "available" })
    ]));

    const comparison = createComparisonDocument(source, {
      id: "run-evidence-comparison",
      now: "2026-07-30T00:00:00.000Z"
    });
    comparison.control.experiment = controlRun.document;
    comparison.variant.experiment = variantRun.document;
    comparison.changedVariables = [{
      path: comparisonBodyPath("beta", "velocity.x"),
      label: "=2+2",
      controlValue: -1,
      variantValue: -0.25
    }];
    const evidence = buildComparisonEvidence(controlRun.document, variantRun.document);
    const divergence = calculateComparisonDivergence(
      {
        bodies: controlRun.document.currentUniverse.bodies,
        events: controlRun.document.events,
        metrics: {
          closestApproach: evidence.closestApproach.control.value,
          energyDrift: evidence.energyDrift.control.value
        }
      },
      {
        bodies: variantRun.document.currentUniverse.bodies,
        events: variantRun.document.events,
        metrics: {
          closestApproach: evidence.closestApproach.variant.value,
          energyDrift: evidence.energyDrift.variant.value
        }
      },
      "beta"
    );

    expect(evidence.closestApproach.control.value).toBe(0);
    expect(evidence.closestApproach.variant.value).toBeGreaterThan(0);
    expect(divergence.closestApproachDifference).toBeGreaterThan(0);
    expect(evidence.measurements.find((measurement) => measurement.definitionId === COMPARISON_MEASUREMENT_IDS.energyDrift)?.comparable).toBe(true);
    expect(divergence.eventTimeDifferences.length).toBeGreaterThan(0);

    const csv = comparisonResultsToCsv(comparison, divergence, evidence);
    expect(csv).toContain("event time");
    expect(csv).toContain("closest-approach difference");
    expect(csv).toContain("'=2+2");
  });

  it("withholds energy-drift deltas when reliable arms use different numerical semantics", () => {
    const source = approachingExperiment();
    const controlRun = runComparisonExperiment(source, 4, "2026-07-30T00:00:01.000Z");
    const variantSource = cloneExperimentDocument(source);
    variantSource.simulation.integrator = "rk4";
    variantSource.initialUniverse.params.integrator = "rk4";
    variantSource.currentUniverse.params.integrator = "rk4";
    const variantRun = runComparisonExperiment(variantSource, 4, "2026-07-30T00:00:01.000Z");

    const evidence = buildComparisonEvidence(controlRun.document, variantRun.document);
    const energyDrift = evidence.measurements.find(
      (measurement) => measurement.definitionId === COMPARISON_MEASUREMENT_IDS.energyDrift
    );

    expect(energyDrift).toMatchObject({
      comparable: false,
      difference: null,
      comparisonStatus: "measurement-semantics-differ"
    });
    expect(evidence.energyDrift).toMatchObject({
      comparable: false,
      difference: null,
      comparisonStatus: "measurement-semantics-differ"
    });

    const comparison = createComparisonDocument(source);
    comparison.control.experiment = controlRun.document;
    comparison.variant.experiment = variantRun.document;
    const divergence = calculateComparisonDivergence(
      { bodies: controlRun.document.currentUniverse.bodies, events: controlRun.document.events },
      { bodies: variantRun.document.currentUniverse.bodies, events: variantRun.document.events }
    );
    expect(comparisonResultsToCsv(comparison, divergence, evidence)).toContain("measurement semantics differ");
  });

  it("withholds energy-drift deltas when either arm is outside reliable conditions", () => {
    const source = approachingExperiment();
    const controlRun = runComparisonExperiment(source, 4, "2026-07-30T00:00:01.000Z");
    const dragSource = cloneExperimentDocument(source);
    dragSource.initialUniverse.params.airDensity = 0.1;
    dragSource.currentUniverse.params.airDensity = 0.1;
    const dragRun = runComparisonExperiment(dragSource, 4, "2026-07-30T00:00:01.000Z");
    const evidence = buildComparisonEvidence(controlRun.document, dragRun.document);

    expect(evidence.energyDrift).toMatchObject({
      comparable: false,
      difference: null,
      comparisonStatus: "outside-reliable-conditions",
      variant: { status: "outside-reliable-conditions" }
    });

    const comparison = createComparisonDocument(source);
    comparison.control.experiment = controlRun.document;
    comparison.variant.experiment = dragRun.document;
    const divergence = calculateComparisonDivergence(
      { bodies: controlRun.document.currentUniverse.bodies, events: controlRun.document.events },
      { bodies: dragRun.document.currentUniverse.bodies, events: dragRun.document.events }
    );
    expect(comparisonResultsToCsv(comparison, divergence, evidence)).toContain(
      "outside reliable conditions"
    );
  });

  it("uses resolved runtime defaults when deciding energy-drift semantic equivalence", () => {
    const fallbackSource = approachingExperiment();
    fallbackSource.simulation.integrator = "rk4";
    delete fallbackSource.initialUniverse.params.integrator;
    delete fallbackSource.currentUniverse.params.integrator;
    const explicitRk4Source = cloneExperimentDocument(fallbackSource);
    explicitRk4Source.initialUniverse.params.integrator = "rk4";
    explicitRk4Source.currentUniverse.params.integrator = "rk4";

    const fallbackRun = runComparisonExperiment(fallbackSource, 4, "2026-07-30T00:00:01.000Z");
    const explicitRk4Run = runComparisonExperiment(explicitRk4Source, 4, "2026-07-30T00:00:01.000Z");
    expect(buildComparisonEvidence(fallbackRun.document, explicitRk4Run.document).energyDrift)
      .toMatchObject({ comparable: false, comparisonStatus: "measurement-semantics-differ" });

    const implicitSubsteps = approachingExperiment();
    delete implicitSubsteps.initialUniverse.params.substeps;
    delete implicitSubsteps.currentUniverse.params.substeps;
    const explicitDefaultSubsteps = cloneExperimentDocument(implicitSubsteps);
    explicitDefaultSubsteps.initialUniverse.params.substeps = 1;
    explicitDefaultSubsteps.currentUniverse.params.substeps = 1;
    const implicitRun = runComparisonExperiment(implicitSubsteps, 4, "2026-07-30T00:00:02.000Z");
    const explicitRun = runComparisonExperiment(explicitDefaultSubsteps, 4, "2026-07-30T00:00:02.000Z");

    expect(buildComparisonEvidence(implicitRun.document, explicitRun.document).energyDrift)
      .toMatchObject({ comparable: true, comparisonStatus: "like-for-like" });
  });

  it("advances comparison arms atomically and resets each declared baseline", () => {
    const source = approachingExperiment();
    const variant = cloneExperimentDocument(source);
    variant.initialUniverse.bodies.find((body) => body.id === "beta")!.velocity.x = -0.25;
    variant.currentUniverse = {
      ...variant.initialUniverse,
      params: { ...variant.initialUniverse.params },
      bodies: variant.initialUniverse.bodies.map((body) => ({
        ...body,
        position: { ...body.position },
        velocity: { ...body.velocity }
      }))
    };
    const comparison = replaceComparisonVariant(
      createComparisonDocument(source, {
        id: "transport-comparison",
        now: "2026-07-30T00:00:00.000Z"
      }),
      variant,
      "2026-07-30T00:00:01.000Z"
    );

    const run = runSynchronizedComparisonExperiment(
      comparison,
      4,
      "2026-07-30T00:00:02.000Z"
    );

    expect(run.completedSteps).toBe(4);
    expect(run.control.completedSteps).toBe(4);
    expect(run.variant.completedSteps).toBe(4);
    expect(run.comparison.control.experiment.currentUniverse.stepCount).toBe(4);
    expect(run.comparison.variant.experiment.currentUniverse.stepCount).toBe(4);
    expect(run.comparison.control.experiment.measurements).toEqual(expect.arrayContaining([
      expect.objectContaining({ definitionId: COMPARISON_MEASUREMENT_IDS.closestApproach })
    ]));
    expect(run.comparison.variant.experiment.measurements).toEqual(expect.arrayContaining([
      expect.objectContaining({ definitionId: COMPARISON_MEASUREMENT_IDS.closestApproach })
    ]));
    expect(comparison.control.experiment.currentUniverse.stepCount).toBe(0);
    expect(comparison.variant.experiment.currentUniverse.stepCount).toBe(0);

    const reset = resetSynchronizedComparisonExperiment(
      run.comparison,
      "2026-07-30T00:00:03.000Z"
    );
    expect(reset.control.experiment.currentUniverse).toEqual(reset.control.experiment.initialUniverse);
    expect(reset.variant.experiment.currentUniverse).toEqual(reset.variant.experiment.initialUniverse);
    expect(reset.variant.experiment.initialUniverse.bodies.find((body) => body.id === "beta")?.velocity.x).toBe(-0.25);
    expect(reset.control.experiment.events).toEqual([]);
    expect(reset.variant.experiment.measurements).toEqual([]);
  });

  it("preserves each arm's original conservation baseline across persisted playback batches", () => {
    const source = conservativeBinaryExperiment();
    const variant = cloneExperimentDocument(source);
    for (const universe of [variant.initialUniverse, variant.currentUniverse]) {
      universe.bodies.find((body) => body.id === "left")!.velocity.y = -1.9;
      universe.bodies.find((body) => body.id === "right")!.velocity.y = 1.9;
    }
    const comparison = replaceComparisonVariant(
      createComparisonDocument(source, {
        id: "conservation-batch-comparison",
        now: "2026-08-16T00:00:00.000Z"
      }),
      variant,
      "2026-08-16T00:00:00.500Z"
    );

    const singleBatch = runSynchronizedComparisonExperiment(
      comparison,
      8,
      "2026-08-16T00:00:02.000Z"
    );
    const firstHalf = runSynchronizedComparisonExperiment(
      comparison,
      4,
      "2026-08-16T00:00:01.000Z"
    );
    const reloaded = parseComparisonDocumentText(
      serializeComparisonDocument(firstHalf.comparison)
    );
    if (!reloaded.ok) throw new Error(reloaded.error);
    const splitBatch = runSynchronizedComparisonExperiment(
      reloaded.value,
      4,
      "2026-08-16T00:00:02.000Z"
    );

    expect(splitBatch.comparison.control.experiment.currentUniverse).toEqual(
      singleBatch.comparison.control.experiment.currentUniverse
    );
    expect(splitBatch.comparison.variant.experiment.currentUniverse).toEqual(
      singleBatch.comparison.variant.experiment.currentUniverse
    );

    const singleEvidence = buildComparisonEvidence(
      singleBatch.comparison.control.experiment,
      singleBatch.comparison.variant.experiment
    );
    const splitEvidence = buildComparisonEvidence(
      splitBatch.comparison.control.experiment,
      splitBatch.comparison.variant.experiment
    );
    expect(singleEvidence.energyDrift.control.value).not.toBe(0);
    expect(singleEvidence.energyDrift.variant.value).not.toBe(0);
    expect(splitEvidence.energyDrift).toEqual(singleEvidence.energyDrift);
  });

  it("resumes comparison time while keeping logical and core steps distinct", () => {
    const source = approachingExperiment();
    source.currentUniverse.simulationTime = 125;
    source.currentUniverse.stepCount = 500;
    source.currentUniverse.params.substeps = 4;
    source.events = [{
      id: "event:v2:2500:closest-approach:5-alpha-4-beta",
      type: "closest-approach",
      simulationTime: 124,
      bodyIds: ["alpha", "beta"],
      measurements: { distance: 1 },
      explanation: "Retained comparison evidence before resume.",
      detectorVersion: "orbital-lab.events/1"
    }];

    const run = runComparisonExperiment(source, 4, "2026-08-01T00:00:00.000Z");
    const eventTimes = run.document.events.map((entry) => entry.simulationTime);

    expect(run.completedSteps).toBe(4);
    expect(run.document.currentUniverse.simulationTime).toBe(129);
    expect(run.document.currentUniverse.stepCount).toBe(504);
    expect(run.emittedEvents.every((entry) => entry.simulationTime >= 125)).toBe(true);
    expect(eventTimes).toEqual([...eventTimes].sort((left, right) => left - right));
    expect(new Set(run.document.events.map((entry) => entry.id)).size).toBe(
      run.document.events.length
    );
    expect(
      run.document.measurements.every((measurement) => measurement.time === 129)
    ).toBe(true);
    expect(
      run.document.measurements.every((measurement) => /-2516$/.test(measurement.id))
    ).toBe(true);
  });

  it("runs bounded deterministic sweeps synchronously and asynchronously", async () => {
    const source = sourceExperiment();
    const definition = sweepDefinition();
    expect(sampleSweepValues(definition)).toEqual([1, 2, 3]);
    const modified = applySweepValue(source, definition, 3);
    expect(modified.initialUniverse.bodies[0].velocity.x).toBeCloseTo(0);
    expect(modified.initialUniverse.bodies[0].velocity.y).toBe(3);
    expect(source.initialUniverse.bodies[0].velocity.y).toBe(2);

    const synchronous = runParameterSweepSynchronously(source, definition, ({ parameterValue }) => ({
      outcome: parameterValue === 2 ? "stable" : "collision",
      finalTime: 10,
      successValue: parameterValue,
      measurements: { custom: parameterValue },
      error: null
    }));
    expect(synchronous.results.map((result) => result.parameterValue)).toEqual([1, 2, 3]);
    expect(synchronous.bestCandidate?.parameterValue).toBe(2);
    expect(sweepResultsToCsv(synchronous.results)).toContain("parameterValue");

    const asynchronous = await runParameterSweep(source, definition, async ({ parameterValue }) => ({
      outcome: "stable",
      finalTime: 1,
      successValue: parameterValue,
      measurements: {},
      error: null
    }), { concurrency: 2 });
    expect(asynchronous.results.map((result) => result.sampleIndex)).toEqual([0, 1, 2]);
  });

  it("targets the heaviest body for central-mass sweeps and exposes swept restitution to runners", () => {
    const source = createExperimentDocument({
      id: "central-mass-source",
      title: "Central mass source",
      initialUniverse: {
        simulationType: "nbody",
        params: {
          G: 0.1,
          gravityExponent: 2,
          dt: 0.016,
          softening: 0.1,
          collisionPolicy: "elastic",
          restitution: 0.2
        },
        bodies: [
          {
            id: "planet",
            position: { x: 20, y: 0 },
            velocity: { x: 0, y: 2 },
            mass: 5,
            radius: 1,
            color: "#d8ecff"
          },
          {
            id: "star",
            position: { x: 0, y: 0 },
            velocity: { x: 0, y: 0 },
            mass: 2_000,
            radius: 10,
            color: "#ffd966",
            fixed: true
          }
        ],
        simulationTime: 0,
        stepCount: 0
      }
    }, { now: "2026-07-30T00:00:00.000Z" });
    const centralDefinition: ParameterSweepDefinition = {
      ...sweepDefinition(),
      id: "central-mass-sweep",
      experimentId: source.id,
      parameter: "central-mass",
      targetBodyId: selectSweepTargetBodyId(source.initialUniverse.bodies, "central-mass")
    };
    const restitutionDefinition: ParameterSweepDefinition = {
      ...sweepDefinition(),
      id: "restitution-sweep",
      experimentId: source.id,
      parameter: "restitution",
      targetBodyId: null,
      minimum: 0.35,
      maximum: 0.35,
      sampleCount: 1
    };

    expect(centralDefinition.targetBodyId).toBe("star");
    expect(selectSweepTargetBodyId(source.initialUniverse.bodies, "initial-speed")).toBe("planet");
    const centralMassSample = applySweepValue(source, centralDefinition, 2_500);
    expect(centralMassSample.currentUniverse.bodies.find((body) => body.id === "star")?.mass).toBe(2_500);
    expect(centralMassSample.currentUniverse.bodies.find((body) => body.id === "planet")?.mass).toBe(5);

    const restitutionSweep = runParameterSweepSynchronously(source, restitutionDefinition, ({ experiment }) => ({
      outcome: "stable",
      finalTime: 0,
      successValue: null,
      measurements: { runtimeRestitution: experiment.currentUniverse.params.restitution ?? null },
      error: null
    }));
    expect(restitutionSweep.results[0].measurements.runtimeRestitution).toBeCloseTo(0.35);
    expect(restitutionSweep.results[0].parameterValue).toBeCloseTo(0.35);
  });
});
