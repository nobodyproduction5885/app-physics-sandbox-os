import { hashCanonical } from "../simulation/replay";
import { unitContextHash, validateUnitContext, type UnitContext } from "../units";
import {
  LAB_BOOK_SCHEMA_VERSION,
  validateLabBookDocument,
  type LabBookDocument,
  type LabBookReference,
  type LabBookStep,
} from "./labBook";

export interface GuidedLabDefinition {
  readonly id: string;
  readonly title: string;
  readonly scienceModel:
    | "planar-circularization"
    | "planar-hohmann-transfer"
    | "planar-escape"
    | "planar-rendezvous"
    | "seeded-uncertainty";
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly deterministicFixture: {
    readonly id: string;
    readonly version: string;
    readonly hash: string;
  };
  readonly expectedEvidence: readonly string[];
  readonly completionEventType: string | null;
  readonly completionEventMinimum: number | null;
}

interface GuidedTemplateInput {
  readonly id: string;
  readonly title: string;
  readonly model: GuidedLabDefinition["scienceModel"];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly expectedEvidence: readonly string[];
  readonly completionEventType: string | null;
  readonly completionEventMinimum: number | null;
}

const templates: readonly GuidedTemplateInput[] = [
  {
    id: "guided:circularization-v1",
    title: "Circularize a planar orbit",
    model: "planar-circularization",
    assumptions: ["Positive inverse-square gravity", "Planar state", "Dominant primary", "Impulse approximation"],
    limitations: ["Not valid with significant drag, thrust, softening, or a dynamically significant third body."],
    expectedEvidence: ["Maneuver command", "Execution hash", "Periapsis and apoapsis evidence"],
    completionEventType: "periapsis",
    completionEventMinimum: 1,
  },
  {
    id: "guided:hohmann-transfer-v1",
    title: "Execute a qualified Hohmann transfer",
    model: "planar-hohmann-transfer",
    assumptions: ["Coplanar circular endpoints", "Two-body dominant-primary approximation", "Instantaneous burns"],
    limitations: ["The analytical prediction is unavailable outside its declared two-body circular regime."],
    expectedEvidence: ["Transfer prediction", "Two executed impulse events", "Numerical apoapsis-radius evidence", "Prediction/execution hashes"],
    completionEventType: "impulse",
    completionEventMinimum: 2,
  },
  {
    id: "guided:escape-v1",
    title: "Plan and verify planar escape",
    model: "planar-escape",
    assumptions: ["Positive inverse-square gravity", "Two-body approximation", "Finite starting radius"],
    limitations: ["Escape classification is bound to the configured detector and simulation horizon."],
    expectedEvidence: ["Escape-speed prediction", "Propellant ledger", "Escape event", "Replay hash"],
    completionEventType: "escape",
    completionEventMinimum: 1,
  },
  {
    id: "guided:rendezvous-v1",
    title: "Inspect a planar rendezvous attempt",
    model: "planar-rendezvous",
    assumptions: ["Planar states", "Explicit epoch and frame", "Deterministic maneuver schedule"],
    limitations: ["A closest approach is evidence, not proof of docking or operational safety."],
    expectedEvidence: ["Relative-state prediction", "Closest-approach event", "Arrival error", "Execution hash"],
    completionEventType: "closest-approach",
    completionEventMinimum: 1,
  },
  {
    id: "guided:seeded-uncertainty-v1",
    title: "Measure seeded maneuver uncertainty",
    model: "seeded-uncertainty",
    assumptions: ["Bounded declared distributions", "Fixed seed algorithm", "Identical mission and unit hashes"],
    limitations: ["A bounded sample set does not establish every possible outcome or a probability certification."],
    expectedEvidence: ["Uncertainty definition hash", "Ordered sample hashes", "Pool-size invariant result hash"],
    completionEventType: null,
    completionEventMinimum: null,
  },
];

export const SUPPORTED_GUIDED_LABS: readonly GuidedLabDefinition[] = Object.freeze(templates.map((template) => {
  const fixture = {
    id: `fixture:${template.model}:v1`,
    version: "1.0.0",
    hash: hashCanonical({ version: "physics-sandbox.guided-fixture/1", model: template.model }),
  };
  return Object.freeze({
    id: template.id,
    title: template.title,
    scienceModel: template.model,
    assumptions: Object.freeze([...template.assumptions]),
    limitations: Object.freeze([...template.limitations]),
    deterministicFixture: Object.freeze(fixture),
    expectedEvidence: Object.freeze([...template.expectedEvidence]),
    completionEventType: template.completionEventType,
    completionEventMinimum: template.completionEventMinimum,
  });
}));

export const UNSUPPORTED_GUIDED_LABS = Object.freeze({
  "gravity-assist": "No qualified patched-conic gravity-assist planner is available in the supported planar 3.0 model.",
  "lambert-transfer": "Lambert guidance remains unavailable until a reviewable solver passes credible reference and singular-case tests.",
});

export function createGuidedLabBook(input: {
  readonly guidedLabId: string;
  readonly bookId: string;
  readonly unitContext: UnitContext;
  readonly evidenceReference: Omit<LabBookReference, "id">;
  readonly timestamp: string;
}): LabBookDocument {
  const guided = SUPPORTED_GUIDED_LABS.find((candidate) => candidate.id === input.guidedLabId);
  if (!guided) throw new Error(`Guided lab '${input.guidedLabId}' is unsupported.`);
  const units = validateUnitContext(input.unitContext);
  if (!units.ok) throw new Error(units.error);
  const fixtureReference: LabBookReference = {
    id: "guided-fixture",
    kind: "deterministic-fixture",
    documentId: guided.deterministicFixture.id,
    hash: guided.deterministicFixture.hash,
    version: guided.deterministicFixture.version,
  };
  const evidenceReference: LabBookReference = { ...input.evidenceReference, id: "learner-evidence" };
  const steps: LabBookStep[] = [
    {
      id: "understand-assumptions",
      order: 0,
      kind: "explanation",
      title: "Review the scientific regime",
      instructions: `Review the declared assumptions and limitations for ${guided.title}.`,
      referenceIds: [fixtureReference.id],
      expectedEvidence: ["Acknowledgement of the stated scientific regime"],
      completion: null,
    },
    {
      id: "produce-evidence",
      order: 1,
      kind: guided.scienceModel === "seeded-uncertainty" ? "analysis" : "execution",
      title: "Produce hash-bound evidence",
      instructions: "Run the supported workflow and retain the exact evidence artifact referenced by this lab.",
      referenceIds: [evidenceReference.id],
      expectedEvidence: guided.expectedEvidence,
      completion: guided.completionEventType === null
        ? { kind: "artifact-exists", referenceId: evidenceReference.id, expectedHash: evidenceReference.hash }
        : {
            kind: "event-count",
            referenceId: evidenceReference.id,
            eventType: guided.completionEventType,
            minimum: guided.completionEventMinimum ?? 1,
          },
    },
    {
      id: "interpret-evidence",
      order: 2,
      kind: "reflection",
      title: "Interpret without overclaiming",
      instructions: "Explain what the evidence supports and which assumptions or limitations prevent a stronger claim.",
      referenceIds: [fixtureReference.id, evidenceReference.id],
      expectedEvidence: ["Learner interpretation tied to exact evidence and limitations"],
      completion: null,
    },
  ];
  const document: LabBookDocument = {
    schemaVersion: LAB_BOOK_SCHEMA_VERSION,
    id: input.bookId,
    title: guided.title,
    revision: 0,
    origin: "built-in",
    createdAt: input.timestamp,
    updatedAt: input.timestamp,
    unitContext: units.value,
    unitContextHash: unitContextHash(units.value),
    summary: `Guided educational lab for ${guided.scienceModel}.`,
    assumptions: guided.assumptions,
    limitations: guided.limitations,
    references: [fixtureReference, evidenceReference],
    steps,
  };
  const validation = validateLabBookDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}
