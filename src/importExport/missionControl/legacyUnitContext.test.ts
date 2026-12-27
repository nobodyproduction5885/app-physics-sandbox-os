import { describe, expect, it } from "vitest";
import comparisonDocument from "./fixtures/comparison-document-v1.normalized.json";
import experimentDocument from "./fixtures/experiment-document-v3.normalized.json";
import experimentFile from "./fixtures/experiment-file-v1.normalized.json";
import missionDocument from "./fixtures/mission-document-v1.normalized.json";
import studioDocument from "./fixtures/universe-studio-v3.normalized.json";
import { canonicalStringify } from "../../units/canonical";
import { migrateLegacyDocumentUnitContext, type LegacyDocumentKind } from "./legacyUnitContext";

describe("legacy normalized unit-context migration helper", () => {
  it.each([
    ["experiment-file", experimentFile, 2],
    ["experiment-document", experimentDocument, 4],
    ["universe-studio", studioDocument, 4],
    ["comparison-document", comparisonDocument, 2],
    ["mission-document", missionDocument, 2]
  ] as const)("migrates %s without changing any legacy scalar", (kind, fixture, targetSchemaVersion) => {
    const before = structuredClone(fixture) as Record<string, unknown>;
    const result = migrateLegacyDocumentUnitContext(fixture, { kind: kind as LegacyDocumentKind, targetSchemaVersion });
    expect(result).toMatchObject({
      ok: true,
      value: {
        sourceSchemaVersion: fixture.schemaVersion,
        targetSchemaVersion,
        unitContext: {
          system: { id: "orbital-lab.normalized-v1", calibration: { kind: "unscaled-normalized" } }
        }
      }
    });
    expect(fixture).toEqual(before);
    if (!result.ok) return;
    const beforeWithoutVersion = { ...before };
    delete beforeWithoutVersion.schemaVersion;
    const { schemaVersion, unitContext, ...migratedWithoutMetadata } = result.value.document;
    expect(schemaVersion).toBe(targetSchemaVersion);
    expect(unitContext).toBeDefined();
    expect(migratedWithoutMetadata).toEqual(beforeWithoutVersion);
    const repeated = migrateLegacyDocumentUnitContext(fixture, { kind: kind as LegacyDocumentKind, targetSchemaVersion });
    expect(repeated).toMatchObject({ ok: true });
    if (repeated.ok) {
      expect(canonicalStringify(result.value.document)).toBe(canonicalStringify(repeated.value.document));
    }
  });

  it("rejects unsupported versions and existing contexts atomically", () => {
    const invalid = { schemaVersion: 99, scalar: 42 };
    expect(migrateLegacyDocumentUnitContext(invalid, { kind: "experiment-document", targetSchemaVersion: 100 }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/not an accepted/i) });
    const existing = { schemaVersion: 3, scalar: 42, unitContext: { fabricated: true } };
    expect(migrateLegacyDocumentUnitContext(existing, { kind: "experiment-document", targetSchemaVersion: 4 }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/already contains/i) });
    expect(existing).toEqual({ schemaVersion: 3, scalar: 42, unitContext: { fabricated: true } });
  });

  it("rejects nonfinite, unsafe, overly deep, and non-forward data", () => {
    expect(migrateLegacyDocumentUnitContext({ schemaVersion: 3, value: Number.NaN }, {
      kind: "experiment-document", targetSchemaVersion: 4
    })).toMatchObject({ ok: false, error: expect.stringMatching(/non-finite/i) });
    const unsafe = JSON.parse('{"schemaVersion":3,"__proto__":{"polluted":true}}') as unknown;
    expect(migrateLegacyDocumentUnitContext(unsafe, { kind: "experiment-document", targetSchemaVersion: 4 }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/unsafe key/i) });
    let deep: Record<string, unknown> = { schemaVersion: 3 };
    for (let index = 0; index < 50; index += 1) deep = { schemaVersion: 3, child: deep };
    expect(migrateLegacyDocumentUnitContext(deep, { kind: "experiment-document", targetSchemaVersion: 4 }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/depth/i) });
    expect(migrateLegacyDocumentUnitContext(experimentDocument, { kind: "experiment-document", targetSchemaVersion: 3 }))
      .toMatchObject({ ok: false, error: expect.stringMatching(/newer/i) });
  });
});
