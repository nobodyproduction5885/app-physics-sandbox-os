import {
  advanceSimulation,
  createSimulationSnapshot,
  type SimulationDefinition,
  type SimulationSnapshot,
} from "./core";
import {
  RK4_DEFINITION,
  VELOCITY_VERLET_DEFINITION,
  type IntegratorKind,
} from "./integrators";

/**
 * Scenario E intentionally stays small enough to be run synchronously from
 * the analysis tray. The menu values divide every supported duration exactly,
 * so all four branches finish at the same simulated time.
 */
export const PRECISION_STUDY_DURATION_OPTIONS = [1, 2, 4] as const;
export const PRECISION_STUDY_COARSE_TIMESTEP_OPTIONS = [0.04, 0.02, 0.01] as const;
export const PRECISION_STUDY_FINE_FACTOR = 4;
export const MAX_PRECISION_STUDY_BODIES = 64;
export const MAX_PRECISION_STUDY_LOGICAL_STEPS = 4_000;

export type PrecisionStudyResolution = "coarse" | "fine";
export type PrecisionStudyAssessmentStatus =
  | "converging"
  | "inconclusive"
  | "non-conservative"
  | "topology-changed"
  | "unstable";

export interface PrecisionStudyConfiguration {
  /** Simulated time shared by every branch. */
  readonly duration: number;
  /** The fine branch always uses one quarter of this timestep. */
  readonly coarseTimestep: number;
}

export interface PrecisionStudyBranch {
  readonly id: string;
  readonly integrator: IntegratorKind;
  readonly integratorLabel: string;
  readonly resolution: PrecisionStudyResolution;
  readonly timestep: number;
  readonly logicalSteps: number;
  readonly completedDuration: number;
  /** Relative change from this branch's captured initial state. */
  readonly energyDrift: number;
  /** Whether energy conservation is a valid interpretation for this branch. */
  readonly conservationExpected: boolean;
  /** A final-state comparison against the fine RK4 branch, never an analytic truth. */
  readonly finalPositionRmsSeparation: number | null;
  readonly emittedEventCount: number;
  readonly unstable: boolean;
  readonly snapshot: SimulationSnapshot;
}

export interface PrecisionStudyAssessment {
  readonly status: PrecisionStudyAssessmentStatus;
  readonly message: string;
}

export interface PrecisionStudyResult {
  readonly requestedDuration: number;
  readonly coarseTimestep: number;
  readonly fineTimestep: number;
  readonly bodyCount: number;
  readonly referenceBranchId: string;
  readonly conservationExpected: boolean;
  readonly branches: readonly PrecisionStudyBranch[];
  readonly assessment: PrecisionStudyAssessment;
}

type UncomparedPrecisionStudyBranch = Omit<
  PrecisionStudyBranch,
  "finalPositionRmsSeparation"
>;

/**
 * Runs a deterministic, read-only numerical comparison from an already
 * captured definition. No live state is mutated, and the only numerical
 * comparison labelled as an error is a final-position RMS difference from the
 * fine RK4 reference branch.
 */
export function runPrecisionStudy(
  baseline: SimulationDefinition,
  configuration: PrecisionStudyConfiguration,
): PrecisionStudyResult {
  validateBaseline(baseline);
  const coarseTimestep = configuration.coarseTimestep;
  const fineTimestep = coarseTimestep / PRECISION_STUDY_FINE_FACTOR;
  const coarseSteps = exactStepCount(configuration.duration, coarseTimestep);
  const fineSteps = exactStepCount(configuration.duration, fineTimestep);
  const totalLogicalSteps = 2 * (coarseSteps + fineSteps);
  if (totalLogicalSteps > MAX_PRECISION_STUDY_LOGICAL_STEPS) {
    throw new Error(
      `Precision study exceeds its ${MAX_PRECISION_STUDY_LOGICAL_STEPS.toLocaleString()}-step limit. Increase the timestep or shorten the duration.`,
    );
  }

  const uncompared = [
    runBranch(baseline, VELOCITY_VERLET_DEFINITION.id, "coarse", coarseTimestep, coarseSteps),
    runBranch(baseline, VELOCITY_VERLET_DEFINITION.id, "fine", fineTimestep, fineSteps),
    runBranch(baseline, RK4_DEFINITION.id, "coarse", coarseTimestep, coarseSteps),
    runBranch(baseline, RK4_DEFINITION.id, "fine", fineTimestep, fineSteps),
  ];
  const reference = uncompared.find(
    (branch) => branch.integrator === "rk4" && branch.resolution === "fine",
  );
  if (!reference) throw new Error("Precision study reference branch was not created.");

  const branches = uncompared.map((branch) => ({
    ...branch,
    finalPositionRmsSeparation: finalPositionRmsSeparation(branch.snapshot, reference.snapshot),
  }));
  const conservationExpected = branches.every((branch) => branch.conservationExpected);

  return {
    requestedDuration: configuration.duration,
    coarseTimestep,
    fineTimestep,
    bodyCount: baseline.bodies.length,
    referenceBranchId: reference.id,
    conservationExpected,
    branches,
    assessment: assessStudy(branches, conservationExpected),
  };
}

function validateBaseline(baseline: SimulationDefinition): void {
  if (baseline.bodies.length < 2) {
    throw new Error("Precision study requires at least two live bodies.");
  }
  if (baseline.bodies.length > MAX_PRECISION_STUDY_BODIES) {
    throw new Error(
      `Precision study is limited to ${MAX_PRECISION_STUDY_BODIES} bodies so it remains a bounded local analysis.`,
    );
  }
}

function exactStepCount(duration: number, timestep: number): number {
  if (!Number.isFinite(duration) || duration <= 0 || duration > Math.max(...PRECISION_STUDY_DURATION_OPTIONS)) {
    throw new Error(
      `Precision study duration must be between 0 and ${Math.max(...PRECISION_STUDY_DURATION_OPTIONS)} TU.`,
    );
  }
  if (!Number.isFinite(timestep) || timestep <= 0) {
    throw new Error("Precision study timestep must be a positive finite number.");
  }
  const rawSteps = duration / timestep;
  const steps = Math.round(rawSteps);
  if (Math.abs(rawSteps - steps) > 1e-9 || steps < 1) {
    throw new Error("Precision study duration must divide evenly by both coarse and fine timesteps.");
  }
  return steps;
}

function runBranch(
  baseline: SimulationDefinition,
  integrator: IntegratorKind,
  resolution: PrecisionStudyResolution,
  timestep: number,
  logicalSteps: number,
): UncomparedPrecisionStudyBranch {
  const integratorDefinition = integrator === "rk4" ? RK4_DEFINITION : VELOCITY_VERLET_DEFINITION;
  const definition: SimulationDefinition = {
    ...baseline,
    id: `${baseline.id}:precision:${integrator}:${resolution}`,
    integrator: integratorDefinition,
    runtime: {
      ...baseline.runtime,
      timestep,
      // Substeps would obscure the declared coarse/fine experiment. Each
      // branch therefore has one explicit integration step per displayed dt.
      substeps: 1,
      maxStepsPerFrame: logicalSteps,
    },
    // The study only compares final states, so it retains two trail samples
    // rather than accumulating an unbounded visual history in four branches.
    trails: { capacity: 2, sampleEverySteps: logicalSteps },
  };
  const result = advanceSimulation(createSimulationSnapshot(definition), definition, logicalSteps);
  const snapshot = result.snapshot;
  return {
    id: `${integrator}-${resolution}`,
    integrator,
    integratorLabel: integratorDefinition.label,
    resolution,
    timestep,
    logicalSteps,
    completedDuration: snapshot.time,
    energyDrift: snapshot.metrics.energyDrift,
    conservationExpected: snapshot.metrics.conservationExpected,
    emittedEventCount: result.events.length,
    unstable:
      result.events.some((event) => event.type === "simulation-instability") ||
      !snapshot.bodies.every(isFiniteBodyState),
    snapshot,
  };
}

function isFiniteBodyState(body: SimulationSnapshot["bodies"][number]): boolean {
  return [body.position.x, body.position.y, body.velocity.x, body.velocity.y].every(Number.isFinite);
}

/** Returns null when collisions/deletions make a one-to-one position comparison invalid. */
export function finalPositionRmsSeparation(
  candidate: SimulationSnapshot,
  reference: SimulationSnapshot,
): number | null {
  if (candidate.bodies.length !== reference.bodies.length) return null;
  const referenceById = new Map(reference.bodies.map((body) => [body.id, body]));
  let totalSquaredDistance = 0;
  for (const body of candidate.bodies) {
    const referenceBody = referenceById.get(body.id);
    if (!referenceBody) return null;
    const dx = body.position.x - referenceBody.position.x;
    const dy = body.position.y - referenceBody.position.y;
    if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
    totalSquaredDistance += dx * dx + dy * dy;
  }
  return Math.sqrt(totalSquaredDistance / Math.max(1, candidate.bodies.length));
}

function assessStudy(
  branches: readonly PrecisionStudyBranch[],
  conservationExpected: boolean,
): PrecisionStudyAssessment {
  const unstable = branches.filter((branch) => branch.unstable);
  if (unstable.length > 0) {
    return {
      status: "unstable",
      message: `Numerical instability stopped ${unstable.map((branch) => branch.id).join(", ")}. Do not interpret these branch differences as convergence; reduce Δt or simplify the live scene.`,
    };
  }

  const incomparable = branches.filter((branch) => branch.finalPositionRmsSeparation === null);
  if (incomparable.length > 0) {
    return {
      status: "topology-changed",
      message: "A collision, merge, or deletion changed body topology in at least one branch. Final-position RMS separation is unavailable there, so this run is not valid convergence evidence.",
    };
  }

  const verletCoarse = branches.find((branch) => branch.id === "velocity-verlet-coarse");
  const verletFine = branches.find((branch) => branch.id === "velocity-verlet-fine");
  const rk4Coarse = branches.find((branch) => branch.id === "rk4-coarse");
  if (!verletCoarse || !verletFine || !rk4Coarse) {
    return {
      status: "inconclusive",
      message: "A required branch is missing, so no convergence interpretation is available.",
    };
  }

  const improvedWithFineStep =
    (verletFine.finalPositionRmsSeparation ?? Infinity) <=
    (verletCoarse.finalPositionRmsSeparation ?? -Infinity);
  const rk4ImprovesCoarseRun =
    (rk4Coarse.finalPositionRmsSeparation ?? Infinity) <=
    (verletCoarse.finalPositionRmsSeparation ?? -Infinity);

  if (!conservationExpected) {
    return {
      status: "non-conservative",
      message: `This live model includes an external constraint or non-conservative force, so relative ΔE is a state change rather than energy-conservation error. ${improvedWithFineStep && rk4ImprovesCoarseRun ? "The bounded final-state comparison still moves toward the fine RK4 reference." : "The bounded final-state comparison does not show clear convergence."}`,
    };
  }

  if (improvedWithFineStep && rk4ImprovesCoarseRun) {
    return {
      status: "converging",
      message: "Fine-step Velocity Verlet and coarse RK4 are no farther from the fine RK4 reference than coarse Velocity Verlet. This is bounded convergence evidence, not a guarantee of long-run accuracy.",
    };
  }

  return {
    status: "inconclusive",
    message: "No clear coarse-to-fine convergence appears over this bounded duration. Treat long-run accuracy as uncertain and retry with a smaller Δt or a simpler scene.",
  };
}
