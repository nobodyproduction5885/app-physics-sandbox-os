import { describe, expect, it } from "vitest";
import {
  applyLabBookStepEvaluation,
  createLearnerProgress,
  evaluateLabBookStep,
  updateAuthoredLabBook,
} from "../labbooks";
import {
  compileScenarioExecution,
  executeScenarioSynchronously,
} from "../orchestration/scenario";
import {
  createBoundedEscapeCaptureScenario,
  createCustomOrbitalTransferScenario,
  type ScenarioDocument,
} from "../scenarios";
import {
  createBuiltInScenarioGuidedBookDrafts,
  createScenarioGuidedBook,
  createScenarioGuidedBookHistory,
  publishScenarioGuidedBook,
  reviseScenarioGuidedBook,
} from "./scenarioGuidedBooks";

const CREATED_AT = "2026-08-24T18:00:00.000Z";

describe("Scenario guided-book authoring and publication", () => {
  it("authors both canonical scenarios with exact authority references and independent learner progress", () => {
    const books = createBuiltInScenarioGuidedBookDrafts(CREATED_AT);
    expect(books).toHaveLength(2);
    expect(books.map((book) => book.references.find((reference) => reference.kind === "scenario")?.hash)).toEqual([
      "fnv1a32:3aa0a841",
      "fnv1a32:8d08f5df",
    ]);
    expect(books.every((book) => !book.references.some((reference) => reference.kind === "scenario-execution"))).toBe(true);
    expect(evaluateLabBookStep(books[0], "step:execute", {
      artifact: () => null,
      metric: () => null,
      eventCount: () => null,
    })).toMatchObject({ status: "unavailable", evidence: [] });
    const publications = books.map((book, index) => publishScenarioGuidedBook(
      book,
      `published-book:scenario-${index === 0 ? "a" : "b"}-v1`,
      CREATED_AT,
    ));
    expect(publications.map((publication) => publication.book.origin)).toEqual(["built-in", "built-in"]);
    expect(publications.map((publication) => publication.sourceHash)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^fnv1a32:/u), expect.stringMatching(/^fnv1a32:/u)]),
    );
    const first = createLearnerProgress(books[0], {
      id: "progress:learner-a",
      learnerSessionId: "learner:a",
      timestamp: CREATED_AT,
    });
    const second = createLearnerProgress(books[0], {
      id: "progress:learner-b",
      learnerSessionId: "learner:b",
      timestamp: CREATED_AT,
    });
    expect(first).not.toBe(second);
    expect(first.bookHash).toBe(second.bookHash);
    expect(first.learnerSessionId).not.toBe(second.learnerSessionId);
  });

  it("retains bounded revision history and publishes an immutable hash-bound revision", () => {
    const draft = createBuiltInScenarioGuidedBookDrafts(CREATED_AT)[0];
    const history = createScenarioGuidedBookHistory(draft);
    const revised = reviseScenarioGuidedBook(history, {
      title: draft.title,
      summary: `${draft.summary} Learners compare prediction with execution.`,
      assumptions: draft.assumptions,
      limitations: draft.limitations,
      references: draft.references,
      steps: draft.steps,
    }, 0, "2026-08-24T18:05:00.000Z");
    expect(revised).toMatchObject({ draft: { revision: 1 }, previousRevisions: [{ revision: 0 }] });

    const publication = publishScenarioGuidedBook(
      revised.draft,
      "published-book:custom-orbital-transfer-v1",
      "2026-08-24T18:10:00.000Z",
    );
    expect(publication).toMatchObject({ sourceRevision: 1, book: { origin: "built-in", revision: 1 } });
    expect(publication.publishedHash).toMatch(/^fnv1a32:[0-9a-f]{8}$/u);
    expect(() => updateAuthoredLabBook(
      publication.book,
      {
        title: publication.book.title,
        summary: publication.book.summary,
        assumptions: publication.book.assumptions,
        limitations: publication.book.limitations,
        references: publication.book.references,
        steps: publication.book.steps,
      },
      publication.book.revision,
      "2026-08-24T18:11:00.000Z",
    )).toThrow(/immutable/u);
  });

  it("completes both published scenarios through the same exact learner evidence engine", () => {
    const scenarios = [createCustomOrbitalTransferScenario(), createBoundedEscapeCaptureScenario()];
    for (const [index, scenario] of scenarios.entries()) {
      const draft = bookWithExecution(scenario, index);
      const publication = publishScenarioGuidedBook(draft, `published-book:learner-${index}`, CREATED_AT);
      let progress = createLearnerProgress(publication.book, {
        id: `progress:complete-${index}`,
        learnerSessionId: `learner:complete-${index}`,
        timestamp: CREATED_AT,
      });
      for (const [stepIndex, step] of publication.book.steps.entries()) {
        const evaluation = evaluateLabBookStep(publication.book, step.id, {
          artifact: (reference) => ({ hash: reference.hash }),
          metric: () => null,
          eventCount: () => null,
        });
        progress = applyLabBookStepEvaluation(
          publication.book,
          progress,
          step.id,
          evaluation,
          stepIndex,
          `2026-08-24T18:${String(10 + stepIndex).padStart(2, "0")}:00.000Z`,
        );
      }
      expect(progress.revision).toBe(publication.book.steps.length);
      expect(progress.stepStates.every((state) => state.status === "completed" || state.status === "acknowledged")).toBe(true);
    }
  });

  it("rejects wrong, stale, or Scenario-hash execution evidence", () => {
    const scenario = createCustomOrbitalTransferScenario();
    const authority = compileScenarioExecution(scenario, "execution:guided-regression");
    const result = executeScenarioSynchronously(authority, { now: () => CREATED_AT });
    const exact = {
      reference: { id: "scenario-execution", kind: "scenario-execution" as const, documentId: result.id, hash: result.resultHash, version: "scenario-execution/1" },
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      missionPlanId: scenario.missionPlan.id,
      executionAuthorityHash: authority.authorityHash,
      resultHash: result.resultHash,
    };
    expect(() => createScenarioGuidedBook(scenario, CREATED_AT, {
      execution: { ...exact, reference: { ...exact.reference, hash: scenario.scientificDefinitionHash }, resultHash: scenario.scientificDefinitionHash },
    })).toThrow(/stale, forged, unavailable, or incompatible/u);
    expect(() => createScenarioGuidedBook(scenario, CREATED_AT, {
      execution: { ...exact, scenarioGeneration: scenario.generation + 1 },
    })).toThrow(/stale, forged, unavailable, or incompatible/u);
    expect(() => createScenarioGuidedBook(scenario, CREATED_AT, {
      execution: { ...exact, reference: { ...exact.reference, documentId: "execution:wrong", hash: "fnv1a32:00000000" } },
    })).toThrow(/stale, forged, unavailable, or incompatible/u);
  });
});

function bookWithExecution(scenario: ScenarioDocument, index: number) {
  const authority = compileScenarioExecution(scenario, `execution:guided-${index}`);
  const result = executeScenarioSynchronously(authority, { now: () => CREATED_AT });
  return createScenarioGuidedBook(scenario, CREATED_AT, {
    execution: {
      reference: { id: "scenario-execution", kind: "scenario-execution", documentId: result.id, hash: result.resultHash, version: "scenario-execution/1" },
      scenarioId: scenario.id,
      scenarioRevision: scenario.revision,
      scenarioGeneration: scenario.generation,
      scenarioContentHash: scenario.contentHash,
      missionPlanId: scenario.missionPlan.id,
      executionAuthorityHash: authority.authorityHash,
      resultHash: result.resultHash,
    },
  });
}
