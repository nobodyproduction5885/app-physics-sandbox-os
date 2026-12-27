import { describe, expect, it } from "vitest";
import { DIMENSIONS } from "../units";
import {
  EXTENSION_API_VERSION,
  EXTENSION_DOCUMENT_SCHEMA_VERSION,
  analyzeExtensionExpressionDimensions,
  createExtensionRegistry,
  evaluateExtensionDocument,
  evaluateExtensionExpression,
  evaluateRegisteredExtension,
  extensionDefinitionHash,
  getRegisteredExtension,
  parseExtensionDocumentText,
  serializeExtensionDocument,
  validateExtensionDocument,
  validateExtensionRegistry,
  type ExtensionDependency,
  type ExtensionDocument,
  type ExtensionExpression,
} from "./index";
import { hashCanonical } from "../simulation/replay";

const speedExpression: ExtensionExpression = {
  kind: "binary",
  operator: "divide",
  left: { kind: "input", inputId: "distance" },
  right: { kind: "input", inputId: "duration" },
};

function extension(options: {
  id?: string;
  sourceKind?: "built-in" | "imported";
  dependencies?: readonly ExtensionDependency[];
  expression?: ExtensionExpression;
  availability?: ExtensionExpression | null;
} = {}): ExtensionDocument {
  const unsigned: Omit<ExtensionDocument, "definitionHash"> = {
    schemaVersion: EXTENSION_DOCUMENT_SCHEMA_VERSION,
    id: options.id ?? "custom.speed",
    kind: "measurement",
    version: "1.0.0",
    compatibility: { apiVersion: EXTENSION_API_VERSION, minimumAppMajor: 3, maximumAppMajor: 3 },
    source: {
      kind: options.sourceKind ?? "imported",
      publisher: "Physics Sandbox OS tests",
      title: "Speed measurement",
      sourceVersion: "fixture-1",
      sourceUri: null,
    },
    dependencies: options.dependencies ?? [],
    inputs: [
      { id: "distance", label: "Distance", dimension: DIMENSIONS.length, unitId: "si.meter" },
      { id: "duration", label: "Duration", dimension: DIMENSIONS.time, unitId: "si.second" },
    ],
    output: { id: "speed", label: "Speed", dimension: DIMENSIONS.velocity, unitId: "si.meter-per-second" },
    expression: options.expression ?? speedExpression,
    availability: Object.hasOwn(options, "availability") ? options.availability! : {
      kind: "binary",
      operator: "greater-than",
      left: { kind: "input", inputId: "distance" },
      right: { kind: "constant", value: 0, dimension: DIMENSIONS.length, unitId: "si.meter" },
    },
    assumptions: ["Distance and duration use one explicit unit context."],
    limitations: ["Duration must be nonzero."],
  };
  return { ...unsigned, definitionHash: extensionDefinitionHash(unsigned) };
}

describe("declarative extension documents", () => {
  it("strictly validates, canonically hashes, serializes, and evaluates dimension-checked data", () => {
    const document = extension();
    expect(validateExtensionDocument(document)).toEqual({ ok: true, value: document });
    expect(parseExtensionDocumentText(serializeExtensionDocument(document))).toEqual({ ok: true, value: document });
    expect(extensionDefinitionHash({ ...document, definitionHash: undefined })).toBe(document.definitionHash);

    const evaluated = evaluateExtensionDocument(document, {
      distance: { value: 10, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    });
    expect(evaluated).toMatchObject({ status: "available", value: 5, dimension: DIMENSIONS.velocity });
  });

  it("makes declared availability explicit rather than returning a fabricated result", () => {
    const evaluated = evaluateExtensionDocument(extension(), {
      distance: { value: 0, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    });
    expect(evaluated.status).toBe("unavailable");
    expect(evaluated.value).toBeNull();
  });

  it("infers compound dimensions and rejects incompatible operators before evaluation", () => {
    const valid = analyzeExtensionExpressionDimensions(speedExpression, [
      { id: "distance", dimension: DIMENSIONS.length },
      { id: "duration", dimension: DIMENSIONS.time },
    ]);
    expect(valid.ok && valid.type).toEqual({ valueKind: "scalar", dimension: DIMENSIONS.velocity });

    const invalid = analyzeExtensionExpressionDimensions({
      kind: "binary",
      operator: "add",
      left: { kind: "input", inputId: "distance" },
      right: { kind: "input", inputId: "duration" },
    }, [
      { id: "distance", dimension: DIMENSIONS.length },
      { id: "duration", dimension: DIMENSIONS.time },
    ]);
    expect(invalid.ok).toBe(false);
  });

  it("builds an immutable deterministic registry with exact pinned dependencies", () => {
    const builtIn = extension({ id: "builtin.speed", sourceKind: "built-in" });
    const dependent = extension({ id: "custom.dependent", dependencies: [{ id: builtIn.id, definitionHash: builtIn.definitionHash }] });
    const registry = createExtensionRegistry([builtIn], [dependent]);
    expect(registry.entries.map((item) => item.id)).toEqual(["builtin.speed", "custom.dependent"]);
    expect(Object.isFrozen(registry)).toBe(true);
    expect(getRegisteredExtension(registry, dependent.id)).toEqual(dependent);
    expect(evaluateRegisteredExtension(registry, dependent.id, {
      distance: { value: 12, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 3, dimension: DIMENSIONS.time, unitId: "si.second" },
    })).toMatchObject({ status: "available", value: 4 });
    expect(createExtensionRegistry([builtIn], [dependent]).registryHash).toBe(registry.registryHash);
  });

  it("disables every colliding imported identity independent of input order", () => {
    const first = extension({ id: "custom.collision" });
    const second = extension({
      id: "custom.collision",
      expression: {
        kind: "binary", operator: "multiply", left: speedExpression,
        right: { kind: "constant", value: 2, dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" },
      },
    });
    const forward = createExtensionRegistry([], [first, second]);
    const reverse = createExtensionRegistry([], [second, first]);
    expect(forward).toEqual(reverse);
    expect(forward.entries).toEqual([]);
    expect(forward.disabled).toEqual([{
      id: "custom.collision",
      reason: "Colliding imported extension ids require explicit hash selection; every candidate was disabled.",
    }]);
  });

  it("authenticates registry namespace and hash before evaluation", () => {
    const hijack = extension({ id: "builtin.hijack", sourceKind: "imported" });
    const base = { schemaVersion: 1 as const, entries: [hijack], disabled: [] };
    const forged = { ...base, registryHash: hashCanonical(base) };
    expect(validateExtensionRegistry(forged)).toMatchObject({ ok: false });
    expect(evaluateRegisteredExtension(forged, "builtin.hijack", {
      distance: { value: 10, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    })).toMatchObject({ status: "invalid", value: null });
  });

  it("discloses that textual assumptions are not programmatically verified", () => {
    const evaluated = evaluateExtensionDocument(extension({ availability: null }), {
      distance: { value: 10, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    });
    expect(evaluated.status).toBe("available");
    expect(evaluated.explanation).toMatch(/not programmatically verified/i);
  });

  it("disables missing or mismatched dependencies and protects the built-in namespace", () => {
    const missing = extension({ id: "custom.missing", dependencies: [{ id: "custom.absent", definitionHash: "hash:absent" }] });
    const hijack = extension({ id: "builtin.hijack", sourceKind: "imported" });
    const registry = createExtensionRegistry([], [missing, hijack]);
    expect(registry.entries).toEqual([]);
    expect(registry.disabled.map((item) => item.id)).toEqual(["builtin.hijack", "custom.missing"]);
  });

  it("detects dependency cycles by identity before content-address resolution", () => {
    const first = extension({ id: "custom.first", dependencies: [{ id: "custom.second", definitionHash: "hash:second" }] });
    const second = extension({ id: "custom.second", dependencies: [{ id: "custom.first", definitionHash: "hash:first" }] });
    const dependent = extension({ id: "custom.third", dependencies: [{ id: "custom.first", definitionHash: "hash:first" }] });
    const registry = createExtensionRegistry([], [dependent, second, first]);
    expect(registry.entries).toEqual([]);
    expect(registry.disabled).toEqual([
      { id: "custom.first", reason: "Extension dependency cycle is prohibited." },
      { id: "custom.second", reason: "Extension dependency cycle is prohibited." },
      { id: "custom.third", reason: "Dependency 'custom.first' is unavailable or has a mismatched hash." },
    ]);
  });

  it("rejects nonfinite evaluation and division by zero without mutating inputs", () => {
    const inputs = {
      distance: { value: 10, dimension: DIMENSIONS.length, unitId: "si.meter" },
      duration: { value: 0, dimension: DIMENSIONS.time, unitId: "si.second" },
    } as const;
    const before = JSON.stringify(inputs);
    const result = evaluateExtensionExpression(speedExpression, [
      { id: "distance", dimension: DIMENSIONS.length, unitId: "si.meter" },
      { id: "duration", dimension: DIMENSIONS.time, unitId: "si.second" },
    ], inputs);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(inputs)).toBe(before);
  });

  it("normalizes compatible input units and rejects incompatible units", () => {
    const converted = evaluateExtensionDocument(extension(), {
      distance: { value: 0.01, dimension: DIMENSIONS.length, unitId: "si.kilometer" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    });
    expect(converted).toMatchObject({ status: "available", value: 5, unitId: "si.meter-per-second" });
    expect(evaluateExtensionDocument(extension(), {
      distance: { value: 10, dimension: DIMENSIONS.length, unitId: "si.kilogram" },
      duration: { value: 2, dimension: DIMENSIONS.time, unitId: "si.second" },
    })).toMatchObject({ status: "unavailable", value: null });
  });
});
