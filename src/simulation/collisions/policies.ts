import {
  add,
  distance,
  dot,
  magnitude,
  scale,
  stableUnitFromIds,
  subtract,
  type Vec2,
} from "../../mathematics/vectors";
import type { SimulationBody } from "../core/contracts";

export type CollisionPolicy =
  | { readonly type: "pass-through" }
  | { readonly type: "merge"; readonly survivor: "lowest-id" | "heaviest" }
  | { readonly type: "elastic"; readonly restitution?: number }
  | { readonly type: "inelastic" }
  | { readonly type: "absorb" };

export const DEFAULT_COLLISION_POLICY: CollisionPolicy = Object.freeze({
  type: "merge",
  survivor: "lowest-id",
});

export interface CollisionRecord {
  readonly bodyIds: readonly [string, string];
  readonly policy: CollisionPolicy["type"];
  readonly action: "passed-through" | "bounced" | "merged" | "absorbed" | "ignored";
  readonly survivorId?: string;
  readonly relativeSpeed: number;
  readonly separation: number;
}

export interface CollisionResolutionResult {
  readonly bodies: readonly SimulationBody[];
  readonly selectedBodyIds: readonly string[];
  readonly collisions: readonly CollisionRecord[];
  /** Removed IDs point at their deterministic survivor, when one exists. */
  readonly bodyIdMap: Readonly<Record<string, string>>;
}

const COLLISION_EPSILON = 1e-12;

function compareBodiesById(left: SimulationBody, right: SimulationBody): number {
  return left.id.localeCompare(right.id);
}

function pairKey(left: SimulationBody, right: SimulationBody): string {
  return `${left.id}\u0000${right.id}`;
}

function cloneBody(body: SimulationBody): SimulationBody {
  return {
    ...body,
    position: { ...body.position },
    velocity: { ...body.velocity },
    ...(body.thrust ? { thrust: { ...body.thrust } } : {}),
  };
}

function collisionNormal(left: SimulationBody, right: SimulationBody): Vec2 {
  const displacement = subtract(right.position, left.position);
  const separation = magnitude(displacement);
  return separation > COLLISION_EPSILON
    ? scale(displacement, 1 / separation)
    : stableUnitFromIds(left.id, right.id);
}

function collisionRecord(
  left: SimulationBody,
  right: SimulationBody,
  policy: CollisionPolicy,
  action: CollisionRecord["action"],
  survivorId?: string,
): CollisionRecord {
  return {
    bodyIds: [left.id, right.id],
    policy: policy.type,
    action,
    ...(survivorId ? { survivorId } : {}),
    relativeSpeed: magnitude(subtract(right.velocity, left.velocity)),
    separation: distance(left.position, right.position),
  };
}

function chooseSurvivor(
  left: SimulationBody,
  right: SimulationBody,
  policy: Extract<CollisionPolicy, { type: "merge" }>,
): [SimulationBody, SimulationBody] {
  if (policy.survivor === "lowest-id") {
    return left.id <= right.id ? [left, right] : [right, left];
  }
  if (left.mass === right.mass) return left.id <= right.id ? [left, right] : [right, left];
  return left.mass > right.mass ? [left, right] : [right, left];
}

function chooseAbsorber(
  left: SimulationBody,
  right: SimulationBody,
): [SimulationBody, SimulationBody] | null {
  if (left.absorber && !right.absorber) return [left, right];
  if (right.absorber && !left.absorber) return [right, left];
  if (!left.absorber || !right.absorber) return null;
  if (left.mass === right.mass) return left.id <= right.id ? [left, right] : [right, left];
  return left.mass > right.mass ? [left, right] : [right, left];
}

function mergeBodies(survivor: SimulationBody, removed: SimulationBody): SimulationBody {
  const mass = survivor.mass + removed.mass;
  const centerOfMass = scale(
    add(scale(survivor.position, survivor.mass), scale(removed.position, removed.mass)),
    1 / mass,
  );
  const velocity = scale(
    add(scale(survivor.velocity, survivor.mass), scale(removed.velocity, removed.mass)),
    1 / mass,
  );
  const radius = Math.sqrt(survivor.radius * survivor.radius + removed.radius * removed.radius);

  return {
    ...survivor,
    mass,
    radius,
    density: mass / (Math.PI * radius * radius),
    position: survivor.fixed ? survivor.position : centerOfMass,
    velocity: survivor.fixed ? survivor.velocity : velocity,
  };
}

function resolveBounce(
  left: SimulationBody,
  right: SimulationBody,
  restitution: number,
): readonly [SimulationBody, SimulationBody] {
  const normal = collisionNormal(left, right);
  const separation = distance(left.position, right.position);
  const overlap = Math.max(0, left.radius + right.radius - separation);
  const leftInverseMass = left.fixed ? 0 : 1 / left.mass;
  const rightInverseMass = right.fixed ? 0 : 1 / right.mass;
  const inverseMassSum = leftInverseMass + rightInverseMass;

  let nextLeft = cloneBody(left);
  let nextRight = cloneBody(right);
  if (inverseMassSum > 0 && overlap > 0) {
    const correction = scale(normal, overlap / inverseMassSum);
    if (!left.fixed) {
      nextLeft = { ...nextLeft, position: subtract(nextLeft.position, scale(correction, leftInverseMass)) };
    }
    if (!right.fixed) {
      nextRight = { ...nextRight, position: add(nextRight.position, scale(correction, rightInverseMass)) };
    }
  }

  const relativeVelocity = subtract(right.velocity, left.velocity);
  const approachingSpeed = dot(relativeVelocity, normal);
  if (inverseMassSum === 0 || approachingSpeed >= 0) return [nextLeft, nextRight];

  const impulseMagnitude =
    (-(1 + Math.max(0, Math.min(1, restitution))) * approachingSpeed) / inverseMassSum;
  const impulse = scale(normal, impulseMagnitude);
  if (!left.fixed) {
    nextLeft = {
      ...nextLeft,
      velocity: subtract(nextLeft.velocity, scale(impulse, leftInverseMass)),
    };
  }
  if (!right.fixed) {
    nextRight = {
      ...nextRight,
      velocity: add(nextRight.velocity, scale(impulse, rightInverseMass)),
    };
  }
  return [nextLeft, nextRight];
}

function replaceBody(
  bodies: SimulationBody[],
  replacement: SimulationBody,
): void {
  const index = bodies.findIndex((body) => body.id === replacement.id);
  if (index >= 0) bodies[index] = replacement;
}

/**
 * Resolves every overlapping pair in stable ID order.  Each ID pair can only
 * resolve once per integration substep; a newly merged survivor may still
 * encounter a third body, which is the expected deterministic behavior.
 */
export function resolveCollisions(
  sourceBodies: readonly SimulationBody[],
  policy: CollisionPolicy,
  selectedBodyIds: readonly string[] = [],
): CollisionResolutionResult {
  const bodies = sourceBodies.map(cloneBody).sort(compareBodiesById);
  const selected = new Set(selectedBodyIds);
  const collisions: CollisionRecord[] = [];
  const bodyIdMap: Record<string, string> = {};
  const processedPairs = new Set<string>();

  while (true) {
    bodies.sort(compareBodiesById);
    let pair: readonly [SimulationBody, SimulationBody] | undefined;
    for (let leftIndex = 0; leftIndex < bodies.length && !pair; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < bodies.length; rightIndex += 1) {
        const left = bodies[leftIndex];
        const right = bodies[rightIndex];
        const key = pairKey(left, right);
        if (processedPairs.has(key)) continue;
        if (distance(left.position, right.position) <= left.radius + right.radius) {
          pair = [left, right];
          break;
        }
      }
    }
    if (!pair) break;

    const [left, right] = pair;
    processedPairs.add(pairKey(left, right));
    if (policy.type === "pass-through") {
      collisions.push(collisionRecord(left, right, policy, "passed-through"));
      continue;
    }

    if (policy.type === "elastic" || policy.type === "inelastic") {
      const bodyRestitution =
        (left.restitution ?? 1) * 0.5 + (right.restitution ?? 1) * 0.5;
      const restitution =
        policy.type === "elastic" ? policy.restitution ?? bodyRestitution : 0;
      const [nextLeft, nextRight] = resolveBounce(left, right, restitution);
      replaceBody(bodies, nextLeft);
      replaceBody(bodies, nextRight);
      collisions.push(collisionRecord(left, right, policy, "bounced"));
      continue;
    }

    const selection =
      policy.type === "merge"
        ? chooseSurvivor(left, right, policy)
        : chooseAbsorber(left, right);
    if (!selection) {
      collisions.push(collisionRecord(left, right, policy, "ignored"));
      continue;
    }
    const [survivor, removed] = selection;
    const merged = mergeBodies(survivor, removed);
    replaceBody(bodies, merged);
    const removedIndex = bodies.findIndex((body) => body.id === removed.id);
    if (removedIndex >= 0) bodies.splice(removedIndex, 1);
    bodyIdMap[removed.id] = survivor.id;
    if (selected.delete(removed.id) || selected.has(survivor.id)) selected.add(survivor.id);
    collisions.push(
      collisionRecord(
        left,
        right,
        policy,
        policy.type === "merge" ? "merged" : "absorbed",
        survivor.id,
      ),
    );
  }

  const liveBodyIds = new Set(bodies.map((body) => body.id));
  return {
    bodies: bodies.sort(compareBodiesById),
    selectedBodyIds: [...selected].filter((id) => liveBodyIds.has(id)).sort(),
    collisions,
    bodyIdMap,
  };
}
