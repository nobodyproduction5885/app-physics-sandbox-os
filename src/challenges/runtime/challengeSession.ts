import type {
  ChallengeDefinition,
  ChallengeTool
} from "../model/challengeDefinition";

/**
 * The small, immutable part of a challenge that the mounted laboratory needs
 * to enforce. The full definition stays in the catalog/evaluation flow.
 */
export interface ActiveChallengeSession {
  id: string;
  title: string;
  allowedTools: readonly ChallengeTool[];
  lockedControls: readonly string[];
}

export type LaboratoryInteractionId =
  | "select"
  | "create"
  | "velocity"
  | "measure"
  | "pan";

const interactionRequirements: Readonly<
  Record<LaboratoryInteractionId, ChallengeTool | null>
> = {
  select: "select",
  create: "create-body",
  velocity: "edit-body",
  // Measurement and camera navigation never mutate the experiment.
  measure: null,
  pan: null
};

const challengeToolLabels: Readonly<Record<ChallengeTool, string>> = {
  select: "selection",
  "create-body": "body creation",
  "edit-body": "body editing",
  "delete-body": "body deletion",
  "apply-impulse": "instantaneous impulses",
  "continuous-thrust": "continuous thrust",
  "change-integrator": "integrator changes",
  "change-timestep": "timestep changes",
  "change-gravity": "gravity-law changes",
  compare: "comparison"
};

export function createActiveChallengeSession(
  challenge: Pick<ChallengeDefinition, "id" | "title" | "allowedTools" | "lockedControls">
): ActiveChallengeSession {
  return {
    id: challenge.id,
    title: challenge.title,
    allowedTools: [...challenge.allowedTools],
    lockedControls: [...challenge.lockedControls]
  };
}

export function isChallengeToolAllowed(
  session: ActiveChallengeSession | null,
  tool: ChallengeTool
): boolean {
  return session === null || session.allowedTools.includes(tool);
}

export function isLaboratoryInteractionAllowed(
  session: ActiveChallengeSession | null,
  interaction: LaboratoryInteractionId
): boolean {
  const requirement = interactionRequirements[interaction];
  return requirement === null || isChallengeToolAllowed(session, requirement);
}

export function isChallengeControlLocked(
  session: ActiveChallengeSession | null,
  controlId: string
): boolean {
  return session !== null && session.lockedControls.includes(controlId);
}

export function challengeControlRestriction(
  session: ActiveChallengeSession | null,
  controlId: string,
  requiredTool?: ChallengeTool
): string | null {
  if (session === null) return null;
  if (isChallengeControlLocked(session, controlId)) {
    return `${session.title} locks this control for the active mission.`;
  }
  if (requiredTool && !isChallengeToolAllowed(session, requiredTool)) {
    return `${session.title} does not allow ${challengeToolLabels[requiredTool]} for this mission.`;
  }
  return null;
}

export function canUndoChallengeEdits(session: ActiveChallengeSession | null): boolean {
  if (session === null) return true;
  return session.allowedTools.some((tool) =>
    tool === "create-body" ||
    tool === "edit-body" ||
    tool === "delete-body" ||
    tool === "apply-impulse" ||
    tool === "continuous-thrust"
  );
}
