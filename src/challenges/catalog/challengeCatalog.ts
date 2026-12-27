import type { ExperimentBody, ExperimentUniverseSnapshot } from "../../experiments/model/experimentDocument";
import {
  CHALLENGE_SCHEMA_VERSION,
  cloneChallengeDefinition,
  type ChallengeCondition,
  type ChallengeDefinition,
  type ChallengeScoringDimension,
  type ChallengeTool
} from "../model/challengeDefinition";

const ALL_EDITING_TOOLS: ChallengeTool[] = [
  "select",
  "create-body",
  "edit-body",
  "delete-body",
  "apply-impulse",
  "change-integrator",
  "change-timestep",
  "change-gravity",
  "compare"
];

const ORBIT_TOOLS: ChallengeTool[] = [
  "select",
  "edit-body",
  "apply-impulse",
  "change-timestep",
  "compare"
];

export const challengeCatalog: readonly ChallengeDefinition[] = [
  challenge({
    id: "stable-orbit",
    title: "Stable Orbit",
    description: "Place the moon on a durable orbit without allowing it to strike the primary.",
    learningObjective: "Relate orbital speed, central mass, and distance to a stable trajectory.",
    start: startExperiment("Stable Orbit", [
      body("planet", 0, 0, 0, 0, 2_000, 12, "#ffd966", true),
      body("moon", 48, 0, 0, 5.7, 4, 4, "#66d9ff")
    ], 101),
    allowedTools: ORBIT_TOOLS,
    lockedControls: ["gravityExponent", "collisionPolicy"],
    success: [condition("stability-duration", ">=", 30, "Remain bounded for 30 time units."), condition("final-orbit-error", "<=", 8, "Finish near the target orbit.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission."), condition("energy-drift", ">", 0.2, "Excess numerical drift invalidates the result.")],
    duration: 40,
    scoring: [higher("stability-duration", 0.5, 40, 0, "Stability"), lower("final-orbit-error", 0.3, 0, 40, "Orbit accuracy"), lower("fuel-used", 0.2, 0, 30, "Impulse efficiency")],
    hints: ["Circular-orbit speed rises with central mass and falls with distance.", "Try a short tangent impulse rather than a radial one."],
    prompts: ["Double the central mass and predict the speed needed.", "Compare Velocity Verlet and RK4 energy drift."],
    explanation: "A stable orbit continuously falls toward the primary while moving sideways quickly enough to miss it."
  }),
  challenge({
    id: "escape-velocity",
    title: "Escape Velocity",
    description: "Give a probe enough speed to leave the primary without colliding.",
    learningObjective: "Distinguish a bound orbit from an escape trajectory.",
    start: startExperiment("Escape Velocity", [
      body("planet", 0, 0, 0, 0, 2_500, 14, "#ffd966", true),
      body("probe", 36, 0, 0, 7.2, 1, 2, "#feca57")
    ], 102),
    allowedTools: ORBIT_TOOLS,
    lockedControls: ["gravityExponent"],
    success: [condition("escape-achieved", ">=", 1, "Reach a verified escape state."), condition("collision-count", "=", 0, "Avoid collision.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission.")],
    duration: 35,
    scoring: [lower("fuel-used", 0.45, 0, 35, "Impulse efficiency"), lower("completion-time", 0.35, 8, 35, "Completion time"), lower("energy-drift", 0.2, 0, 0.2, "Numerical accuracy")],
    hints: ["Escape velocity is greater than circular-orbit velocity at the same distance.", "A tangent burn can use an existing orbit to build escape speed."],
    prompts: ["Reverse the velocity and compare the outcome.", "Reduce gravity and predict how the threshold changes."],
    explanation: "Escape occurs when specific orbital energy becomes non-negative in the supported Newtonian model."
  }),
  challenge({
    id: "gravity-assist",
    title: "Gravity Assist",
    description: "Use a moving planet to redirect a probe toward its destination.",
    learningObjective: "Observe momentum exchange during a flyby without claiming free energy.",
    start: startExperiment("Gravity Assist", [
      body("sun", 0, 0, 0, 0, 5_000, 18, "#ffd966", true),
      body("planet", 80, 0, 0, 2.6, 60, 7, "#54a0ff"),
      body("probe", -110, -20, 5.8, 1.2, 1, 2, "#feca57")
    ], 103),
    allowedTools: ALL_EDITING_TOOLS,
    lockedControls: ["gravityExponent"],
    success: [condition("capture-achieved", ">=", 1, "Enter the destination corridor."), condition("collision-count", "=", 0, "Avoid impacts.")],
    failure: [condition("collision-count", ">=", 1, "An impact ends the mission."), condition("energy-drift", ">", 0.25, "Drift is too large to evaluate the assist.")],
    duration: 70,
    scoring: [lower("fuel-used", 0.45, 0, 45, "Fuel efficiency"), lower("completion-time", 0.25, 20, 70, "Arrival time"), lower("intervention-count", 0.3, 0, 8, "Interventions")],
    hints: ["Approach behind the planet's direction of motion for a useful slingshot.", "Small changes in flyby distance can produce large trajectory changes."],
    prompts: ["Double the planet mass and compare the turn angle.", "Move the probe's approach line above the planet."],
    explanation: "The probe trades momentum with the moving planet; the system conserves momentum within numerical error."
  }),
  challenge({
    id: "binary-balance",
    title: "Binary Balance",
    description: "Balance two equal masses around their barycenter.",
    learningObjective: "Use symmetry and barycenters to build a binary orbit.",
    start: startExperiment("Binary Balance", [
      body("left", -28, 0, 0, 1.8, 800, 9, "#ff6e6e"),
      body("right", 28, 0, 0, -1.8, 800, 9, "#66d9ff")
    ], 104),
    allowedTools: ORBIT_TOOLS,
    lockedControls: ["gravityExponent", "collisionPolicy"],
    success: [condition("stability-duration", ">=", 35, "Keep the binary stable for 35 time units."), condition("final-orbit-error", "<=", 10, "Keep the barycenter near the origin.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission.")],
    duration: 45,
    scoring: [higher("stability-duration", 0.5, 45, 0, "Stability"), lower("final-orbit-error", 0.3, 0, 50, "Barycenter accuracy"), lower("energy-drift", 0.2, 0, 0.2, "Numerical accuracy")],
    hints: ["Equal masses should have equal and opposite momentum.", "Use the barycenter rather than either body as the reference point."],
    prompts: ["Double one mass and predict the barycenter shift.", "Compare a larger timestep with the same initial state."],
    explanation: "A binary system orbits its common center of mass, not a body fixed at the origin."
  }),
  challenge({
    id: "three-body-survival",
    title: "Three-Body Survival",
    description: "Keep a star and two planets from colliding or escaping during a long run.",
    learningObjective: "Recognize sensitivity and manage a bounded three-body system.",
    start: startExperiment("Three-Body Survival", [
      body("star", 0, 0, 0, 0, 4_000, 16, "#ffd966", true),
      body("inner", 42, 0, 0, 4.2, 8, 4, "#66d9ff"),
      body("outer", -86, 0, 0, -2.8, 12, 5, "#ff6e6e")
    ], 105),
    allowedTools: ALL_EDITING_TOOLS,
    lockedControls: ["gravityExponent"],
    success: [condition("stability-duration", ">=", 55, "Survive for 55 time units."), condition("collision-count", "=", 0, "Avoid every collision.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission."), condition("escape-achieved", ">=", 1, "An escape ends the mission.")],
    duration: 65,
    scoring: [higher("stability-duration", 0.45, 65, 0, "Stability"), lower("intervention-count", 0.25, 0, 12, "Interventions"), lower("energy-drift", 0.3, 0, 0.25, "Numerical accuracy")],
    hints: ["Separate orbital radii and avoid close conjunctions.", "A smaller timestep helps distinguish numerical drift from physical instability."],
    prompts: ["Add a second moon and compare the long run.", "Increase timestep and identify when the answer becomes unreliable."],
    explanation: "Three-body motion can be sensitive to small changes; survival is a model outcome, not a guarantee of real-world stability."
  }),
  challenge({
    id: "controlled-collision",
    title: "Controlled Collision",
    description: "Guide two bodies into a low-speed elastic collision while protecting the central body.",
    learningObjective: "Connect relative velocity, momentum, and collision policy.",
    start: startExperiment("Controlled Collision", [
      body("target", 0, 0, 0, 0, 600, 9, "#ffd966", true),
      body("left", -55, 16, 4.5, -0.4, 4, 4, "#66d9ff"),
      body("right", 55, -16, -4.5, 0.4, 4, 4, "#ff6e6e")
    ], 106, "elastic"),
    allowedTools: ["select", "edit-body", "apply-impulse", "change-timestep"],
    lockedControls: ["gravityExponent", "collisionPolicy"],
    success: [condition("collision-count", "=", 1, "Produce exactly one collision."), condition("protected-body-collisions", "=", 0, "Do not hit the central body."), condition("relative-speed", "<=", 4, "Keep impact speed controlled.")],
    failure: [condition("protected-body-collisions", ">=", 1, "A collision with the protected body fails."), condition("collision-count", ">", 2, "Extra collisions fail the mission.")],
    duration: 30,
    scoring: [lower("relative-speed", 0.45, 0, 12, "Impact control"), lower("fuel-used", 0.3, 0, 25, "Impulse efficiency"), lower("completion-time", 0.25, 5, 30, "Completion time")],
    hints: ["Aim by matching the bodies' approach speeds, not just their positions.", "Elastic collisions conserve momentum while kinetic energy is ideally retained."],
    prompts: ["Switch to inelastic collision in a comparison and inspect energy.", "Reverse one body and predict the impact speed."],
    explanation: "Collision outcomes depend on relative velocity and the selected collision policy; no policy is universally realistic."
  }),
  challenge({
    id: "orbital-rendezvous",
    title: "Orbital Rendezvous",
    description: "Bring a chaser close to a target with low relative speed.",
    learningObjective: "Plan a rendezvous using phase, separation, and velocity matching.",
    start: startExperiment("Orbital Rendezvous", [
      body("planet", 0, 0, 0, 0, 2_700, 14, "#ffd966", true),
      body("target", 62, 0, 0, 4.7, 4, 4, "#66d9ff"),
      body("chaser", 0, -72, 4.4, 0, 2, 3, "#feca57")
    ], 107),
    allowedTools: ORBIT_TOOLS,
    lockedControls: ["gravityExponent", "collisionPolicy"],
    success: [condition("rendezvous-distance", "<=", 8, "Reach the target corridor."), condition("relative-speed", "<=", 1.5, "Match velocity safely.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission."), condition("escape-achieved", ">=", 1, "Escape ends the mission.")],
    duration: 55,
    scoring: [lower("rendezvous-distance", 0.4, 0, 40, "Position match"), lower("relative-speed", 0.35, 0, 10, "Velocity match"), lower("fuel-used", 0.25, 0, 35, "Fuel efficiency")],
    hints: ["A lower orbit generally moves around the planet faster.", "Meet the target by adjusting phase first, then match velocity."],
    prompts: ["Reverse the chaser velocity and explain the new phase evolution.", "Compare one large impulse with two smaller impulses."],
    explanation: "Rendezvous needs both position and velocity agreement; close approach alone is not docking."
  }),
  challenge({
    id: "capture-a-moon",
    title: "Capture a Moon",
    description: "Use a three-body interaction to leave a small moon bound to the planet.",
    learningObjective: "Explore capture conditions and their dependence on energy exchange.",
    start: startExperiment("Capture a Moon", [
      body("planet", 0, 0, 0, 0, 2_200, 13, "#54a0ff", true),
      body("moon", -100, 18, 5.2, -0.1, 2, 3, "#feca57"),
      body("assist", 35, -44, -1.3, 2.4, 80, 6, "#ff6e6e")
    ], 108),
    allowedTools: ALL_EDITING_TOOLS,
    lockedControls: ["gravityExponent"],
    success: [condition("capture-achieved", ">=", 1, "Leave the moon captured."), condition("collision-count", "=", 0, "Avoid impacts.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission."), condition("escape-achieved", ">=", 1, "Moon escape fails the mission.")],
    duration: 65,
    scoring: [lower("fuel-used", 0.4, 0, 40, "Fuel efficiency"), lower("completion-time", 0.2, 15, 65, "Capture time"), lower("energy-drift", 0.4, 0, 0.25, "Numerical accuracy")],
    hints: ["Capture requires an energy transfer; a two-body flyby alone is not enough.", "The assist body can remove energy from the moon's planet-relative motion."],
    prompts: ["Remove the assist body and compare the outcome.", "Increase the planet mass and predict the capture corridor."],
    explanation: "In the ideal two-body model an unpowered permanent capture cannot occur; this mission uses a third body for energy exchange."
  }),
  challenge({
    id: "protect-the-planet",
    title: "Protect the Planet",
    description: "Deflect an incoming object without allowing it to collide with the planet.",
    learningObjective: "Use impulse direction and timing to change a close approach.",
    start: startExperiment("Protect the Planet", [
      body("planet", 0, 0, 0, 0, 3_000, 15, "#54a0ff", true),
      body("object", -130, 18, 5.1, -0.5, 5, 5, "#ff6e6e"),
      body("deflector", -55, -45, 2.6, 2.3, 30, 5, "#feca57")
    ], 109),
    allowedTools: ["select", "apply-impulse", "edit-body", "change-timestep", "compare"],
    lockedControls: ["gravityExponent", "collisionPolicy"],
    success: [condition("protected-body-collisions", "=", 0, "Keep the planet safe."), condition("escape-achieved", ">=", 1, "Send the object beyond the protected region.")],
    failure: [condition("protected-body-collisions", ">=", 1, "Planet impact fails the mission.")],
    duration: 45,
    scoring: [lower("fuel-used", 0.45, 0, 35, "Deflection efficiency"), lower("completion-time", 0.25, 8, 45, "Response time"), lower("intervention-count", 0.3, 0, 6, "Interventions")],
    hints: ["A small early impulse can produce a large later displacement.", "Deflect sideways to increase periapsis rather than simply slowing the object."],
    prompts: ["Delay the same impulse and compare closest approach.", "Double the object mass and predict the required impulse."],
    explanation: "Deflection is most efficient when applied before the close encounter amplifies small timing errors."
  }),
  challenge({
    id: "alternative-gravity-stability",
    title: "Alternative Gravity Stability",
    description: "Find a bounded path after changing the gravity exponent away from inverse square.",
    learningObjective: "See why familiar Keplerian orbital elements are not generally valid under another force law.",
    start: startExperiment("Alternative Gravity Stability", [
      body("core", 0, 0, 0, 0, 2_000, 13, "#ffd966", true),
      body("test", 55, 0, 0, 5.2, 5, 4, "#b197fc")
    ], 110, "pass-through", 2.4),
    allowedTools: ["select", "edit-body", "apply-impulse", "change-gravity", "change-timestep", "compare"],
    lockedControls: [],
    success: [condition("stability-duration", ">=", 25, "Remain bounded for 25 time units."), condition("energy-drift", "<=", 0.2, "Keep numerical drift controlled.")],
    failure: [condition("collision-count", ">=", 1, "A collision ends the mission."), condition("escape-achieved", ">=", 1, "Escape ends the mission.")],
    duration: 35,
    scoring: [higher("stability-duration", 0.45, 35, 0, "Bounded duration"), lower("energy-drift", 0.35, 0, 0.25, "Numerical accuracy"), lower("intervention-count", 0.2, 0, 8, "Interventions")],
    hints: ["An exponent above two strengthens close encounters dramatically.", "Treat conventional orbital elements as unavailable under the modified law."],
    prompts: ["Compare exponent 2.0 and 2.4 from the same initial state.", "Decrease timestep and inspect whether the result converges."],
    explanation: "Modified force laws can produce bounded paths, but Newtonian analytic orbital labels should not be presented as exact."
  })
];

export function getChallengeDefinition(id: string): ChallengeDefinition | null {
  const challenge = challengeCatalog.find((candidate) => candidate.id === id);
  return challenge ? cloneChallengeDefinition(challenge) : null;
}

export function validateChallengeCatalog(): { ok: true } | { ok: false; error: string } {
  if (challengeCatalog.length !== 10) return { ok: false, error: "Challenge catalog must contain exactly ten challenges." };
  const ids = new Set<string>();
  for (const challengeDefinition of challengeCatalog) {
    if (ids.has(challengeDefinition.id)) return { ok: false, error: `Duplicate challenge id '${challengeDefinition.id}'.` };
    ids.add(challengeDefinition.id);
  }
  return { ok: true };
}

function challenge(input: {
  id: string;
  title: string;
  description: string;
  learningObjective: string;
  start: ReturnType<typeof startExperiment>;
  allowedTools: ChallengeTool[];
  lockedControls: string[];
  success: ChallengeCondition[];
  failure: ChallengeCondition[];
  duration: number;
  scoring: ChallengeScoringDimension[];
  hints: [string, string];
  prompts: [string, string];
  explanation: string;
}): ChallengeDefinition {
  return {
    schemaVersion: CHALLENGE_SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    description: input.description,
    learningObjective: input.learningObjective,
    startingExperiment: input.start,
    allowedTools: [...input.allowedTools],
    lockedControls: [...input.lockedControls],
    successConditions: input.success,
    failureConditions: input.failure,
    evaluationDuration: input.duration,
    scoring: input.scoring,
    hints: [
      { id: `${input.id}-hint-1`, afterAttempt: 0, text: input.hints[0] },
      { id: `${input.id}-hint-2`, afterAttempt: 2, text: input.hints[1] }
    ],
    guidedPrompts: input.prompts,
    postRunExplanation: input.explanation,
    deterministicValidation: { version: "challenge-rules-v1", seed: input.start.seed }
  };
}

function startExperiment(
  title: string,
  bodies: ExperimentBody[],
  seed: number,
  collisionPolicy: "pass-through" | "elastic" = "pass-through",
  gravityExponent = 2
) {
  const universe: ExperimentUniverseSnapshot = {
    simulationType: "nbody",
    params: { G: 0.1, gravityExponent, dt: 0.016, softening: 0.1 },
    bodies,
    simulationTime: 0,
    stepCount: 0
  };
  return {
    title,
    description: `Starting state for the ${title} challenge.`,
    universe,
    integrator: "velocity-verlet" as const,
    timestep: 0.016,
    accuracyMode: "analysis" as const,
    collisionPolicy,
    restitution: collisionPolicy === "elastic" ? 1 : 0.5,
    seed
  };
}

function body(
  id: string,
  x: number,
  y: number,
  vx: number,
  vy: number,
  mass: number,
  radius: number,
  color: string,
  fixed = false
): ExperimentBody {
  return {
    id,
    position: { x, y },
    velocity: { x: vx, y: vy },
    mass,
    radius,
    color,
    ...(fixed ? { fixed: true } : {})
  };
}

function condition(
  metric: ChallengeCondition["metric"],
  comparator: ChallengeCondition["comparator"],
  value: number,
  description: string
): ChallengeCondition {
  return { metric, comparator, value, description };
}

function lower(
  metric: ChallengeScoringDimension["metric"],
  weight: number,
  target: number,
  worst: number,
  label: string
): ChallengeScoringDimension {
  return { metric, weight, direction: "lower-is-better", target, worst, label };
}

function higher(
  metric: ChallengeScoringDimension["metric"],
  weight: number,
  target: number,
  worst: number,
  label: string
): ChallengeScoringDimension {
  return { metric, weight, direction: "higher-is-better", target, worst, label };
}
