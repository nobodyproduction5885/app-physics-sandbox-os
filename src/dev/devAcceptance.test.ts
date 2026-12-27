import { describe, expect, it, vi } from "vitest";
import type { ExperimentDocument } from "../experiments/model/experimentDocument";
import type { ExperimentRepository } from "../experiments/persistence/experimentRepository";
import {
  createDevAcceptanceRepository,
  devComparisonMassInjectionEnabled,
  devStudyWorkerFailureEnabled
} from "./devAcceptance";

function durableDelegate(): ExperimentRepository {
  return {
    storageKind: "indexeddb",
    durable: true,
    list: vi.fn(async () => []),
    get: vi.fn(async () => null),
    save: vi.fn(async (document) => document),
    delete: vi.fn(async () => false),
    duplicate: vi.fn(async () => null),
    rename: vi.fn(async () => null),
    setArchived: vi.fn(async () => null),
    getRecoveryIssues: vi.fn(() => [])
  };
}

describe("development acceptance seams", () => {
  it("keeps normal and production URLs on the default application path", () => {
    expect(createDevAcceptanceRepository("", undefined, true)).toBeUndefined();
    expect(
      createDevAcceptanceRepository(
        "?orbital-acceptance-repository=volatile",
        undefined,
        false
      )
    ).toBeUndefined();
    expect(
      devComparisonMassInjectionEnabled(
        "?orbital-acceptance-comparison=uncontrolled-mass",
        false
      )
    ).toBe(false);
    expect(devStudyWorkerFailureEnabled("?orbital-acceptance-study-worker=fail-next-startup", false)).toBe(false);
  });

  it("labels the explicit memory repository as volatile", () => {
    const repository = createDevAcceptanceRepository(
      "?orbital-acceptance-repository=volatile",
      undefined,
      true
    );

    expect(repository).toMatchObject({ storageKind: "memory", durable: false });
  });

  it("rejects one durable save and delegates the retry", async () => {
    const delegate = durableDelegate();
    const repository = createDevAcceptanceRepository(
      "?orbital-acceptance-repository=fail-once",
      () => delegate,
      true
    );
    const document = { id: "acceptance-document" } as ExperimentDocument;

    expect(repository).toMatchObject({ storageKind: "indexeddb", durable: true });
    await expect(repository?.save(document)).rejects.toThrow(/durable transaction write failed/i);
    await expect(repository?.save(document)).resolves.toBe(document);
    expect(delegate.save).toHaveBeenCalledTimes(1);
  });

  it("enables only the explicit uncontrolled-mass comparison query", () => {
    expect(devComparisonMassInjectionEnabled("", true)).toBe(false);
    expect(
      devComparisonMassInjectionEnabled(
        "?orbital-acceptance-comparison=uncontrolled-mass",
        true
      )
    ).toBe(true);
  });

  it("enables only the development study Worker startup failure query", () => {
    expect(devStudyWorkerFailureEnabled("", true)).toBe(false);
    expect(devStudyWorkerFailureEnabled("?orbital-acceptance-study-worker=fail-next-startup", true)).toBe(true);
  });
});
