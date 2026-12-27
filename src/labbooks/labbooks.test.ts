import { describe, expect, it } from "vitest";
import { SI_UNIT_CONTEXT, unitContextHash, unitQualifiedScalar } from "../units";
import {
  SUPPORTED_GUIDED_LABS,
  UNSUPPORTED_GUIDED_LABS,
  createGuidedLabBook,
} from "./guidedLabs";
import {
  LAB_BOOK_SCHEMA_VERSION,
  cloneLabBookDocument,
  duplicateLabBook,
  hashLabBookDocument,
  parseLabBookDocumentText,
  serializeLabBookDocument,
  updateAuthoredLabBook,
  validateLabBookDocument,
  type LabBookCompletionCondition,
  type LabBookDocument,
} from "./labBook";
import {
  applyLabBookStepEvaluation,
  createLearnerProgress,
  evaluateLabBookStep,
  parseLearnerProgressText,
  serializeLearnerProgress,
  validateLearnerProgress,
  type LabBookEvidenceResolver,
} from "./learnerProgress";

const timestamp = "2026-08-16T00:00:00.000Z";

describe("author and learner lab books", () => {
  it("strictly validates, hashes, and deterministically serializes an authored book", () => {
    const book = makeBook("authored", null);
    expect(validateLabBookDocument(book)).toEqual({ ok: true, value: book });
    expect(parseLabBookDocumentText(serializeLabBookDocument(book))).toEqual({ ok: true, value: book });
    expect(hashLabBookDocument(book)).toMatch(/^fnv1a32:[0-9a-f]{8}$/u);
    expect(validateLabBookDocument({ ...book, unknown: true })).toMatchObject({ ok: false, error: expect.stringMatching(/exact keys/u) });
  });

  it("keeps built-ins immutable and duplicates them as deep-independent authored books", () => {
    const builtIn = makeBook("built-in", null);
    expect(() => updateAuthoredLabBook(
      builtIn,
      {
        title: builtIn.title,
        summary: builtIn.summary,
        assumptions: builtIn.assumptions,
        limitations: builtIn.limitations,
        references: builtIn.references,
        steps: builtIn.steps,
      },
      0,
      timestamp,
    )).toThrow(/immutable/u);
    const duplicate = duplicateLabBook(builtIn, "book:copy", "Editable copy", timestamp);
    expect(duplicate).toMatchObject({ id: "book:copy", title: "Editable copy", origin: "authored", revision: 0 });
    expect(duplicate).not.toBe(builtIn);
    expect(duplicate.steps).not.toBe(builtIn.steps);
    (duplicate.steps[0].expectedEvidence as string[])[0] = "changed copy";
    expect(builtIn.steps[0].expectedEvidence).toEqual(["Learner acknowledgement"]);
  });

  it("separates progress from immutable lesson content and explains satisfied, unmet, and unavailable evidence", () => {
    const book = makeBook("authored", {
      kind: "artifact-exists",
      referenceId: "evidence",
      expectedHash: "fnv1a32:deadbeef",
    });
    const bookBefore = cloneLabBookDocument(book);
    let progress = createLearnerProgress(book, { id: "progress:a", learnerSessionId: "learner:a", timestamp });
    const acknowledgement = evaluateLabBookStep(book, "step:explain", emptyResolver());
    expect(acknowledgement).toMatchObject({ status: "acknowledgement-only" });
    progress = applyLabBookStepEvaluation(book, progress, "step:explain", acknowledgement, 0, "2026-08-16T00:01:00.000Z");

    const satisfied = evaluateLabBookStep(book, "step:evidence", resolver({ hash: "fnv1a32:deadbeef" }));
    const unmet = evaluateLabBookStep(book, "step:evidence", resolver({ hash: "fnv1a32:badc0ffe" }));
    const unavailable = evaluateLabBookStep(book, "step:evidence", emptyResolver());
    expect(satisfied).toMatchObject({ status: "satisfied", explanation: expect.stringMatching(/exact hash-bound/u) });
    expect(unmet).toMatchObject({ status: "not-satisfied", explanation: expect.stringMatching(/does not match/u) });
    expect(unavailable).toMatchObject({ status: "unavailable", explanation: expect.stringMatching(/unavailable/u) });

    progress = applyLabBookStepEvaluation(book, progress, "step:evidence", unmet, 1, "2026-08-16T00:02:00.000Z");
    expect(progress).toMatchObject({ revision: 2, stepStates: [{ status: "acknowledged" }, { status: "available" }] });
    expect(progress.stepStates[1].explanation).toMatch(/does not match/u);
    expect(book).toEqual(bookBefore);
    expect(validateLearnerProgress(progress, book)).toEqual({ ok: true, value: progress });
    expect(parseLearnerProgressText(serializeLearnerProgress(progress, book), book)).toEqual({ ok: true, value: progress });
  });

  it("evaluates unit-qualified metric and event completion without inventing evidence", () => {
    const metricBook = makeBook("authored", {
      kind: "metric-threshold",
      referenceId: "evidence",
      metric: "constraint-margin",
      dimension: "dimensionless",
      unitId: "unit.dimensionless.one",
      operator: "greater-than-or-equal",
      threshold: unitQualifiedScalar(0.5, "dimensionless", "unit.dimensionless.one"),
    });
    const metricResolver: LabBookEvidenceResolver = {
      ...emptyResolver(),
      metric: (_reference, metric, dimension, unitId) => metric === "constraint-margin" &&
        dimension === "dimensionless" && unitId === "unit.dimensionless.one"
        ? { value: 0.75, reliability: "numerical-estimate", sourceHash: "fnv1a32:12345678" }
        : null,
    };
    expect(evaluateLabBookStep(metricBook, "step:evidence", metricResolver)).toMatchObject({ status: "satisfied" });

    const eventBook = makeBook("authored", {
      kind: "event-count",
      referenceId: "evidence",
      eventType: "periapsis",
      minimum: 2,
    });
    const eventResolver: LabBookEvidenceResolver = {
      ...emptyResolver(),
      eventCount: () => ({ count: 1, sourceHash: "fnv1a32:12345678" }),
    };
    expect(evaluateLabBookStep(eventBook, "step:evidence", eventResolver)).toMatchObject({
      status: "not-satisfied",
      explanation: expect.stringMatching(/Observed 1.*required at least 2/u),
    });
  });

  it("publishes only supported guided regimes and binds each book to exact evidence", () => {
    expect(SUPPORTED_GUIDED_LABS.map((lab) => lab.scienceModel)).toEqual([
      "planar-circularization",
      "planar-hohmann-transfer",
      "planar-escape",
      "planar-rendezvous",
      "seeded-uncertainty",
    ]);
    expect(UNSUPPORTED_GUIDED_LABS["gravity-assist"]).toMatch(/No qualified/u);
    expect(UNSUPPORTED_GUIDED_LABS["lambert-transfer"]).toMatch(/unavailable/u);
    const book = createGuidedLabBook({
      guidedLabId: "guided:hohmann-transfer-v1",
      bookId: "guided-book:a",
      unitContext: SI_UNIT_CONTEXT,
      evidenceReference: {
        kind: "mission-artifact",
        documentId: "artifact:a",
        hash: "fnv1a32:deadbeef",
        version: "mission-execution/1",
      },
      timestamp,
    });
    expect(book.origin).toBe("built-in");
    expect(book.steps[0].completion).toBeNull();
    expect(book.steps[1].completion).toEqual({
      kind: "event-count",
      referenceId: "learner-evidence",
      eventType: "impulse",
      minimum: 2,
    });
    expect(book.references.map((reference) => reference.hash)).toContain("fnv1a32:deadbeef");
    expect(book.limitations.join(" ")).toMatch(/unavailable outside/u);
  });
});

function makeBook(origin: LabBookDocument["origin"], completion: LabBookCompletionCondition | null): LabBookDocument {
  const document: LabBookDocument = {
    schemaVersion: LAB_BOOK_SCHEMA_VERSION,
    id: `book:${origin}`,
    title: "Evidence-guided orbit lab",
    revision: 0,
    origin,
    createdAt: timestamp,
    updatedAt: timestamp,
    unitContext: SI_UNIT_CONTEXT,
    unitContextHash: unitContextHash(SI_UNIT_CONTEXT),
    summary: "A bounded lesson with explicit evidence semantics.",
    assumptions: ["Planar inverse-square gravity"],
    limitations: ["Educational evidence is not operational certification."],
    references: [{
      id: "evidence",
      kind: "mission-artifact",
      documentId: "artifact:a",
      hash: "fnv1a32:deadbeef",
      version: "mission-execution/1",
    }],
    steps: [
      {
        id: "step:explain",
        order: 0,
        kind: "explanation",
        title: "Review assumptions",
        instructions: "Read the supported regime and acknowledge its limitations before running the activity.",
        referenceIds: ["evidence"],
        expectedEvidence: ["Learner acknowledgement"],
        completion: null,
      },
      {
        id: "step:evidence",
        order: 1,
        kind: "analysis",
        title: "Inspect exact evidence",
        instructions: "Use the exact hash-bound evidence and record whether the authored completion condition is met.",
        referenceIds: ["evidence"],
        expectedEvidence: ["Hash-bound result"],
        completion,
      },
    ],
  };
  const validation = validateLabBookDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function emptyResolver(): LabBookEvidenceResolver {
  return {
    artifact: () => null,
    metric: () => null,
    eventCount: () => null,
  };
}

function resolver(artifact: { readonly hash: string } | null): LabBookEvidenceResolver {
  return {
    ...emptyResolver(),
    artifact: () => artifact,
  };
}
