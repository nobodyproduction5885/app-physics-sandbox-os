import { stepUniverse } from "../../../physics/engine";
import type { SweepRunnerOutput } from "../parameterSweep";
import type { StudyTaskContext } from "./studyExecutor";

export const MAX_STUDY_STEPS_PER_SAMPLE = 800;

/** Pure scientific sample runner shared by synchronous tests and dedicated Workers. */
export async function runStudyCoreSample(
  context: StudyTaskContext
): Promise<SweepRunnerOutput> {
  let bodies = context.experiment.currentUniverse.bodies.map((body) => ({
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {})
  }));
  const params = { ...context.experiment.currentUniverse.params };
  const steps = Math.min(
    MAX_STUDY_STEPS_PER_SAMPLE,
    Math.ceil(context.definition.runDuration / Math.max(params.dt, 1e-9))
  );
  let diagnosticEnergy = 0;
  let minimumSeparation = Number.POSITIVE_INFINITY;
  let outcome: "stable" | "collision" | "escape" | "numerical-failure" = "stable";
  let completedSteps = 0;
  for (let index = 0; index < steps; index += 1) {
    if (context.signal.aborted) throw new DOMException("Study sample cancelled.", "AbortError");
    if (index > 0 && index % 64 === 0) {
      await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0));
    }
    const result = stepUniverse(bodies, params);
    bodies = result.bodies;
    completedSteps = index + 1;
    diagnosticEnergy = result.diagnostics.totalKineticEnergy + result.diagnostics.totalPotentialEnergy;
    let collided = false;
    for (let left = 0; left < bodies.length; left += 1) {
      for (let right = left + 1; right < bodies.length; right += 1) {
        const separation = Math.hypot(
          bodies[left].position.x - bodies[right].position.x,
          bodies[left].position.y - bodies[right].position.y
        );
        minimumSeparation = Math.min(minimumSeparation, separation);
        collided ||= separation <= bodies[left].radius + bodies[right].radius;
      }
    }
    if (!bodies.every((body) => Number.isFinite(body.position.x) && Number.isFinite(body.position.y))) {
      outcome = "numerical-failure";
      break;
    }
    if (collided) {
      outcome = "collision";
      if (context.definition.stopCondition.type === "first-collision") break;
    }
    if (bodies.some((body) => Math.hypot(body.position.x, body.position.y) > 1_000)) {
      outcome = "escape";
      if (context.definition.stopCondition.type === "escape") break;
    }
  }
  return {
    outcome,
    finalTime: context.experiment.currentUniverse.simulationTime + completedSteps * params.dt,
    successValue: Number.isFinite(minimumSeparation) ? minimumSeparation : null,
    measurements: {
      minimumSeparation: Number.isFinite(minimumSeparation) ? minimumSeparation : null,
      finalEnergy: diagnosticEnergy
    },
    error: outcome === "numerical-failure" ? "Non-finite state" : null
  };
}
