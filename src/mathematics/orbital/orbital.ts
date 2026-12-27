import {
  add,
  cross,
  dot,
  magnitude,
  normalize,
  rotate,
  scale,
  subtract,
  type Vec2,
  ZERO_VEC2,
} from "../vectors";
import type { UnitLabel } from "../units/units";
import {
  pairwiseForceMagnitude,
  type ForceModelDefinition,
} from "../../simulation/forces/gravity";

export interface OrbitalBody {
  readonly id: string;
  readonly mass: number;
  readonly position: Vec2;
  readonly velocity: Vec2;
  /** Anchored bodies exert gravity but do not advance in the live runtime. */
  readonly fixed?: boolean;
  readonly thrust?: Vec2;
}

export type OrbitalQuantityStatus =
  | "exact-current-state"
  | "analytic-estimate"
  | "numerical-estimate"
  | "unavailable"
  | "outside-reliable-conditions";

export interface OrbitalQuantity {
  readonly status: OrbitalQuantityStatus;
  readonly unit: UnitLabel;
  readonly value?: number;
  readonly explanation: string;
}

export interface LagrangePointSet {
  readonly status: OrbitalQuantityStatus;
  readonly points?: Readonly<Record<"L1" | "L2" | "L3" | "L4" | "L5", Vec2>>;
  readonly explanation: string;
}

export interface OrbitalAnalysis {
  readonly relativePosition: Vec2;
  readonly relativeVelocity: Vec2;
  readonly separation: OrbitalQuantity;
  readonly closingSpeed: OrbitalQuantity;
  readonly gravitationalForce: OrbitalQuantity;
  readonly acceleration: OrbitalQuantity;
  readonly barycenter: Vec2;
  readonly centerOfMass: Vec2;
  readonly specificOrbitalEnergy: OrbitalQuantity;
  readonly eccentricity: OrbitalQuantity;
  readonly semiMajorAxis: OrbitalQuantity;
  readonly periapsis: OrbitalQuantity;
  readonly apoapsis: OrbitalQuantity;
  readonly trueAnomaly: OrbitalQuantity;
  readonly circularOrbitVelocity: OrbitalQuantity;
  readonly escapeVelocity: OrbitalQuantity;
  readonly estimatedOrbitalPeriod: OrbitalQuantity;
  readonly hillSphere: OrbitalQuantity;
  readonly sphereOfInfluence: OrbitalQuantity;
  readonly lagrangePoints: LagrangePointSet;
}

export interface ClosestApproachSample {
  readonly time: number;
  readonly firstPosition: Vec2;
  readonly secondPosition: Vec2;
}

export interface ClosestApproachEstimate {
  readonly status: "numerical-estimate" | "unavailable";
  readonly time?: number;
  readonly separation?: number;
  readonly explanation: string;
}

const ORBITAL_EPSILON = 1e-12;

function exact(value: number, unit: UnitLabel, explanation: string): OrbitalQuantity {
  return { status: "exact-current-state", value, unit, explanation };
}

function analytic(value: number, unit: UnitLabel, explanation: string): OrbitalQuantity {
  return { status: "analytic-estimate", value, unit, explanation };
}

function unavailable(unit: UnitLabel, explanation: string): OrbitalQuantity {
  return { status: "unavailable", unit, explanation };
}

function outside(unit: UnitLabel, explanation: string): OrbitalQuantity {
  return { status: "outside-reliable-conditions", unit, explanation };
}

function hasContinuousThrust(body: OrbitalBody): boolean {
  return Boolean(
    body.thrust &&
      (Math.abs(body.thrust.x) > ORBITAL_EPSILON ||
        Math.abs(body.thrust.y) > ORBITAL_EPSILON),
  );
}

/**
 * A Keplerian pair can be either two freely moving bodies, or a moving
 * secondary in an explicitly anchored central Newtonian field. The latter
 * uses a different gravitational parameter and is handled below.
 */
function isClassicalNewtonian(
  primary: OrbitalBody,
  secondary: OrbitalBody,
  forceModel: ForceModelDefinition,
): boolean {
  return (
    forceModel.gravity.strength > 0 &&
    forceModel.gravity.exponent === 2 &&
    forceModel.gravity.softening === 0 &&
    (!forceModel.drag || forceModel.drag.coefficient === 0) &&
    primary.mass > 0 &&
    secondary.mass > 0 &&
    !secondary.fixed &&
    !(primary.fixed && secondary.fixed) &&
    !hasContinuousThrust(primary) &&
    !hasContinuousThrust(secondary)
  );
}

function isFreeClassicalNewtonian(
  primary: OrbitalBody,
  secondary: OrbitalBody,
  forceModel: ForceModelDefinition,
): boolean {
  return !primary.fixed && !secondary.fixed && isClassicalNewtonian(primary, secondary, forceModel);
}

function orbitalUnavailableReason(
  primary: OrbitalBody,
  secondary: OrbitalBody,
  forceModel: ForceModelDefinition,
): string {
  if (!(forceModel.gravity.strength > 0)) {
    return "Keplerian orbital elements require an attractive gravity strength greater than zero.";
  }
  if (forceModel.gravity.exponent !== 2) {
    return "Keplerian orbital elements are unavailable because the gravity exponent is not inverse-square.";
  }
  if (forceModel.gravity.softening !== 0) {
    return "Keplerian orbital elements are outside reliable conditions while gravity softening is active.";
  }
  if (forceModel.drag && forceModel.drag.coefficient > 0) {
    return "Keplerian orbital elements are outside reliable conditions while drag dissipates energy.";
  }
  if (!(primary.mass > 0) || !(secondary.mass > 0)) {
    return "Keplerian orbital elements require two bodies with positive mass.";
  }
  if (secondary.fixed) {
    return "Keplerian orbital elements require a moving secondary; select the moving companion as the target.";
  }
  if (primary.fixed && secondary.fixed) {
    return "Keplerian orbital elements require at least one moving body.";
  }
  return "Keplerian orbital elements are outside reliable conditions while continuous thrust is active.";
}

function orbitalElements(
  relativePosition: Vec2,
  relativeVelocity: Vec2,
  gravitationalParameter: number,
): {
  readonly specificEnergy: number;
  readonly eccentricity: number;
  readonly eccentricityVector: Vec2;
  readonly semiMajorAxis?: number;
  readonly trueAnomaly?: number;
} {
  const radius = magnitude(relativePosition);
  const speedSquared = dot(relativeVelocity, relativeVelocity);
  const specificEnergy = speedSquared / 2 - gravitationalParameter / radius;
  const angularMomentum = cross(relativePosition, relativeVelocity);
  const radialUnit = scale(relativePosition, 1 / radius);
  const velocityCrossAngularMomentum = {
    x: relativeVelocity.y * angularMomentum,
    y: -relativeVelocity.x * angularMomentum,
  };
  const eccentricityVector = subtract(
    scale(velocityCrossAngularMomentum, 1 / gravitationalParameter),
    radialUnit,
  );
  const eccentricity = magnitude(eccentricityVector);
  const semiMajorAxis =
    Math.abs(specificEnergy) > ORBITAL_EPSILON
      ? -gravitationalParameter / (2 * specificEnergy)
      : undefined;
  let trueAnomaly: number | undefined;
  if (eccentricity > ORBITAL_EPSILON) {
    const cosine = Math.max(
      -1,
      Math.min(1, dot(eccentricityVector, relativePosition) / (eccentricity * radius)),
    );
    trueAnomaly = Math.acos(cosine);
    if (cross(eccentricityVector, relativePosition) < 0) trueAnomaly = -trueAnomaly;
  }
  return {
    specificEnergy,
    eccentricity,
    eccentricityVector,
    ...(semiMajorAxis === undefined ? {} : { semiMajorAxis }),
    ...(trueAnomaly === undefined ? {} : { trueAnomaly }),
  };
}

function bisectRoot(
  evaluator: (value: number) => number,
  lower: number,
  upper: number,
): number | undefined {
  let left = lower;
  let right = upper;
  let leftValue = evaluator(left);
  const rightValue = evaluator(right);
  if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue) || leftValue * rightValue > 0) {
    return undefined;
  }
  for (let iteration = 0; iteration < 100; iteration += 1) {
    const middle = (left + right) / 2;
    const middleValue = evaluator(middle);
    if (!Number.isFinite(middleValue)) return undefined;
    if (Math.abs(middleValue) < 1e-12) return middle;
    if (leftValue * middleValue <= 0) {
      right = middle;
    } else {
      left = middle;
      leftValue = middleValue;
    }
  }
  return (left + right) / 2;
}

function calculateLagrangePoints(
  primary: OrbitalBody,
  secondary: OrbitalBody,
  forceModel: ForceModelDefinition,
  eccentricity: number | undefined,
): LagrangePointSet {
  if (!isFreeClassicalNewtonian(primary, secondary, forceModel)) {
    return {
      status: "outside-reliable-conditions",
      explanation:
        primary.fixed || secondary.fixed
          ? "Lagrange points require two free primary bodies; an anchored body changes the rotating two-body model."
          : orbitalUnavailableReason(primary, secondary, forceModel),
    };
  }
  if (eccentricity !== undefined && eccentricity > 0.1) {
    return {
      status: "outside-reliable-conditions",
      explanation: "Lagrange points use a circular restricted-three-body approximation; this pair is substantially eccentric.",
    };
  }
  const separationVector = subtract(secondary.position, primary.position);
  const separation = magnitude(separationVector);
  if (!(separation > ORBITAL_EPSILON)) {
    return { status: "unavailable", explanation: "Lagrange points require separated primary bodies." };
  }
  const totalMass = primary.mass + secondary.mass;
  const primaryX = (-secondary.mass / totalMass) * separation;
  const secondaryX = (primary.mass / totalMass) * separation;
  const angularRateSquared =
    (forceModel.gravity.strength * totalMass) / Math.pow(separation, 3);
  const equation = (x: number): number => {
    const firstDelta = x - primaryX;
    const secondDelta = x - secondaryX;
    return (
      angularRateSquared * x -
      (forceModel.gravity.strength * primary.mass * firstDelta) / Math.pow(Math.abs(firstDelta), 3) -
      (forceModel.gravity.strength * secondary.mass * secondDelta) / Math.pow(Math.abs(secondDelta), 3)
    );
  };
  const guard = separation * 1e-8;
  const l3 = bisectRoot(equation, -100 * separation, primaryX - guard);
  const l1 = bisectRoot(equation, primaryX + guard, secondaryX - guard);
  const l2 = bisectRoot(equation, secondaryX + guard, 100 * separation);
  if (l1 === undefined || l2 === undefined || l3 === undefined) {
    return { status: "unavailable", explanation: "Could not numerically bracket the collinear Lagrange points." };
  }
  const axis = normalize(separationVector);
  const barycenter = scale(
    add(scale(primary.position, primary.mass), scale(secondary.position, secondary.mass)),
    1 / totalMass,
  );
  return {
    status: "analytic-estimate",
    points: {
      L1: add(barycenter, scale(axis, l1)),
      L2: add(barycenter, scale(axis, l2)),
      L3: add(barycenter, scale(axis, l3)),
      L4: add(primary.position, rotate(separationVector, Math.PI / 3)),
      L5: add(primary.position, rotate(separationVector, -Math.PI / 3)),
    },
    explanation: "Circular restricted-three-body approximation with numerically solved collinear points.",
  };
}

export function analyzeTwoBodyOrbit(
  primary: OrbitalBody,
  secondary: OrbitalBody,
  forceModel: ForceModelDefinition,
): OrbitalAnalysis {
  const relativePosition = subtract(secondary.position, primary.position);
  const anchoredPrimary = primary.fixed === true && secondary.fixed !== true;
  // A fixed body remains at its position in the production integrator, so its
  // stored velocity cannot be treated as the moving-primary velocity here.
  const relativeVelocity = anchoredPrimary
    ? { ...secondary.velocity }
    : subtract(secondary.velocity, primary.velocity);
  const separation = magnitude(relativePosition);
  const radialUnit = separation > ORBITAL_EPSILON ? scale(relativePosition, 1 / separation) : ZERO_VEC2;
  const closingSpeed = -dot(relativeVelocity, radialUnit);
  const totalMass = primary.mass + secondary.mass;
  const barycenter =
    totalMass > 0
      ? scale(
          add(scale(primary.position, primary.mass), scale(secondary.position, secondary.mass)),
          1 / totalMass,
        )
      : ZERO_VEC2;
  const force = pairwiseForceMagnitude(primary, secondary, forceModel.gravity);
  const classical = separation > ORBITAL_EPSILON && isClassicalNewtonian(primary, secondary, forceModel);
  const reason = orbitalUnavailableReason(primary, secondary, forceModel);

  if (!classical) {
    const invalidSeparation = separation <= ORBITAL_EPSILON;
    const unsupported = invalidSeparation
      ? "Orbital elements require two separated bodies."
      : reason;
    return {
      relativePosition,
      relativeVelocity,
      separation: exact(separation, "LU", "Current pair separation."),
      closingSpeed: exact(closingSpeed, "LU/TU", "Positive values mean the bodies are approaching."),
      gravitationalForce: exact(force, "MU·LU/TU²", "Current modeled pairwise gravitational force."),
      acceleration: exact(force / secondary.mass, "LU/TU²", "Current modeled acceleration of the secondary due to the primary."),
      barycenter,
      centerOfMass: barycenter,
      specificOrbitalEnergy: invalidSeparation ? unavailable("LU²/TU²", unsupported) : outside("LU²/TU²", unsupported),
      eccentricity: invalidSeparation ? unavailable("1", unsupported) : outside("1", unsupported),
      semiMajorAxis: invalidSeparation ? unavailable("LU", unsupported) : outside("LU", unsupported),
      periapsis: invalidSeparation ? unavailable("LU", unsupported) : outside("LU", unsupported),
      apoapsis: invalidSeparation ? unavailable("LU", unsupported) : outside("LU", unsupported),
      trueAnomaly: invalidSeparation ? unavailable("1", unsupported) : outside("1", unsupported),
      circularOrbitVelocity: invalidSeparation ? unavailable("LU/TU", unsupported) : outside("LU/TU", unsupported),
      escapeVelocity: invalidSeparation ? unavailable("LU/TU", unsupported) : outside("LU/TU", unsupported),
      estimatedOrbitalPeriod: invalidSeparation ? unavailable("TU", unsupported) : outside("TU", unsupported),
      hillSphere: invalidSeparation ? unavailable("LU", unsupported) : outside("LU", unsupported),
      sphereOfInfluence: invalidSeparation ? unavailable("LU", unsupported) : outside("LU", unsupported),
      lagrangePoints: calculateLagrangePoints(primary, secondary, forceModel, undefined),
    };
  }

  const gravitationalParameter = forceModel.gravity.strength * (anchoredPrimary ? primary.mass : totalMass);
  const elements = orbitalElements(relativePosition, relativeVelocity, gravitationalParameter);
  const circularVelocity = Math.sqrt(gravitationalParameter / separation);
  const escapeVelocity = Math.sqrt((2 * gravitationalParameter) / separation);
  const semiMajorAxis = elements.semiMajorAxis;
  const ellipse = semiMajorAxis !== undefined && semiMajorAxis > 0 && elements.eccentricity < 1;
  const period = ellipse
    ? 2 * Math.PI * Math.sqrt(Math.pow(semiMajorAxis, 3) / gravitationalParameter)
    : undefined;
  const hill = !anchoredPrimary && semiMajorAxis && primary.mass > 0
    ? semiMajorAxis * Math.cbrt(secondary.mass / (3 * primary.mass))
    : undefined;
  const sphereOfInfluence = !anchoredPrimary && semiMajorAxis && primary.mass > 0
    ? semiMajorAxis * Math.pow(secondary.mass / primary.mass, 2 / 5)
    : undefined;
  const periapsis = semiMajorAxis ? semiMajorAxis * (1 - elements.eccentricity) : undefined;
  const apoapsis = ellipse && semiMajorAxis ? semiMajorAxis * (1 + elements.eccentricity) : undefined;

  return {
    relativePosition,
    relativeVelocity,
    separation: exact(separation, "LU", "Current pair separation."),
    closingSpeed: exact(closingSpeed, "LU/TU", "Positive values mean the bodies are approaching."),
    gravitationalForce: exact(force, "MU·LU/TU²", "Current Newtonian pairwise gravitational force."),
    acceleration: exact(force / secondary.mass, "LU/TU²", "Current acceleration of the secondary due to the primary."),
    barycenter,
    centerOfMass: barycenter,
    specificOrbitalEnergy: exact(
      elements.specificEnergy,
      "LU²/TU²",
      anchoredPrimary
        ? "Specific energy of the moving secondary in the anchored primary's Newtonian field."
        : "Relative kinetic energy per reduced mass plus Newtonian potential.",
    ),
    eccentricity: analytic(elements.eccentricity, "1", "Magnitude of the Newtonian eccentricity vector."),
    semiMajorAxis: semiMajorAxis === undefined
      ? unavailable("LU", "A parabolic trajectory has no finite semi-major axis.")
      : analytic(semiMajorAxis, "LU", "Conic semi-major axis derived from specific orbital energy."),
    periapsis: periapsis === undefined
      ? unavailable("LU", "Periapsis requires a finite conic semi-major axis.")
      : analytic(periapsis, "LU", "Predicted nearest separation of the osculating conic."),
    apoapsis: apoapsis === undefined
      ? unavailable("LU", "Unbound or parabolic trajectories have no apoapsis.")
      : analytic(apoapsis, "LU", "Predicted farthest separation of the osculating ellipse."),
    trueAnomaly: elements.trueAnomaly === undefined
      ? unavailable("1", "True anomaly is undefined for an exactly circular osculating orbit.")
      : analytic(elements.trueAnomaly, "1", "Angle from the osculating periapsis direction in the 2D orbital plane."),
    circularOrbitVelocity: analytic(
      circularVelocity,
      "LU/TU",
      anchoredPrimary
        ? "Tangential speed required for a circular orbit in the anchored primary's Newtonian field."
        : "Relative speed required for a circular two-body orbit at this separation.",
    ),
    escapeVelocity: analytic(escapeVelocity, "LU/TU", "Relative speed needed for zero Newtonian specific orbital energy."),
    estimatedOrbitalPeriod: period === undefined
      ? unavailable("TU", "A finite period exists only for a bound elliptical osculating orbit.")
      : analytic(
          period,
          "TU",
          anchoredPrimary
            ? "Keplerian period of the osculating ellipse in the anchored primary's field."
            : "Keplerian period of the osculating ellipse.",
        ),
    hillSphere: hill === undefined
      ? unavailable(
          "LU",
          anchoredPrimary
            ? "Hill radius is not reported for an anchored-primary model."
            : "Hill radius needs a bound orbit around a more massive primary.",
        )
      : analytic(hill, "LU", "Small-secondary Hill-sphere approximation."),
    sphereOfInfluence: sphereOfInfluence === undefined
      ? unavailable(
          "LU",
          anchoredPrimary
            ? "Sphere of influence is not reported for an anchored-primary model."
            : "Sphere of influence needs a bound orbit around a more massive primary.",
        )
      : analytic(sphereOfInfluence, "LU", "Patched-conic sphere-of-influence approximation."),
    lagrangePoints: calculateLagrangePoints(primary, secondary, forceModel, elements.eccentricity),
  };
}

export function estimateClosestApproach(
  samples: readonly ClosestApproachSample[],
): ClosestApproachEstimate {
  if (samples.length === 0) {
    return { status: "unavailable", explanation: "No sampled pair positions are available." };
  }
  let best = samples[0];
  let bestSeparation = magnitude(subtract(best.secondPosition, best.firstPosition));
  for (const sample of samples.slice(1)) {
    const separation = magnitude(subtract(sample.secondPosition, sample.firstPosition));
    if (separation < bestSeparation) {
      best = sample;
      bestSeparation = separation;
    }
  }
  return {
    status: "numerical-estimate",
    time: best.time,
    separation: bestSeparation,
    explanation: "Closest sampled separation; accuracy is limited by the simulation sampling interval.",
  };
}
