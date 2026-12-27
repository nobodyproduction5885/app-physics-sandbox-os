import { describe, expect, it } from "vitest";
import { DIMENSIONS } from "../units";
import {
  MAX_EXTENSION_EXPRESSION_DEPTH,
  MAX_EXTENSION_EXPRESSION_NODES,
  analyzeExtensionExpressionDimensions,
  evaluateExtensionExpression,
  parseExtensionDocumentText,
  validateExtensionExpression,
  type ExtensionExpression,
} from "./index";

const lengthInput = [{ id: "x", dimension: DIMENSIONS.length, unitId: "si.meter" }] as const;

describe("declarative extension security boundary", () => {
  it.each([
    ["executable source", { kind: "code", source: "return 1" }],
    ["dynamic call", { kind: "call", callee: "eval", arguments: [] }],
    ["property access", { kind: "property", object: "window", key: "document" }],
    ["dynamic import", { kind: "import", module: "filesystem" }],
    ["prototype mutation", { kind: "input", inputId: "x", prototype: {} }],
    ["unallowlisted operator", { kind: "binary", operator: "assign", left: { kind: "input", inputId: "x" }, right: { kind: "input", inputId: "x" } }],
  ])("rejects %s nodes rather than executing them", (_label, expression) => {
    expect(validateExtensionExpression(expression).ok).toBe(false);
  });

  it("rejects cycles, shared recursive objects, excessive depth, and node counts iteratively", () => {
    const cyclic: { kind: string; operator: string; operand?: unknown } = { kind: "unary", operator: "absolute" };
    cyclic.operand = cyclic;
    expect(validateExtensionExpression(cyclic).ok).toBe(false);

    const shared: ExtensionExpression = { kind: "input", inputId: "x" };
    expect(validateExtensionExpression({ kind: "binary", operator: "add", left: shared, right: shared }).ok).toBe(false);

    let deep: ExtensionExpression = { kind: "input", inputId: "x" };
    for (let index = 0; index < MAX_EXTENSION_EXPRESSION_DEPTH + 1; index += 1) deep = { kind: "unary", operator: "absolute", operand: deep };
    expect(validateExtensionExpression(deep).ok).toBe(false);

    let wide: ExtensionExpression = { kind: "input", inputId: "x" };
    for (let index = 0; index < MAX_EXTENSION_EXPRESSION_NODES; index += 1) {
      wide = { kind: "binary", operator: "add", left: wide, right: { kind: "constant", value: 1, dimension: DIMENSIONS.length, unitId: "si.meter" } };
    }
    expect(validateExtensionExpression(wide).ok).toBe(false);
  });

  it("enforces dimensional function, power, input, and finite-result rules", () => {
    expect(analyzeExtensionExpressionDimensions({ kind: "unary", operator: "log", operand: { kind: "input", inputId: "x" } }, lengthInput).ok).toBe(false);
    expect(analyzeExtensionExpressionDimensions({
      kind: "binary",
      operator: "power",
      left: { kind: "input", inputId: "x" },
      right: { kind: "constant", value: 0.5, dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" },
    }, lengthInput).ok).toBe(false);
    expect(analyzeExtensionExpressionDimensions({
      kind: "binary",
      operator: "power",
      left: { kind: "constant", value: 2, dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" },
      right: { kind: "constant", value: 17, dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" },
    }, []).ok).toBe(false);

    const expression = { kind: "unary", operator: "exp", operand: { kind: "input", inputId: "x" } } as const;
    expect(evaluateExtensionExpression(expression, [{ id: "x", dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" }], {
      x: { value: 1_000, dimension: DIMENSIONS.dimensionless, unitId: "unit.dimensionless.one" },
    }).ok).toBe(false);
    expect(evaluateExtensionExpression({ kind: "input", inputId: "x" }, lengthInput, {
      x: { value: 1, dimension: DIMENSIONS.time, unitId: "si.second" },
    }).ok).toBe(false);
  });

  it("rejects dimensionful constants that omit an explicit fixed unit", () => {
    expect(validateExtensionExpression({ kind: "constant", value: 1, dimension: DIMENSIONS.length }).ok).toBe(false);
    expect(validateExtensionExpression({ kind: "constant", value: 1, dimension: DIMENSIONS.length, unitId: "simulation.length-unit" }).ok).toBe(false);
  });

  it("rejects unsafe object keys and excessive imported JSON nesting", () => {
    expect(parseExtensionDocumentText('{"__proto__":{"polluted":true}}').ok).toBe(false);
    expect(parseExtensionDocumentText(`{"value":${"[".repeat(60)}0${"]".repeat(60)}}`).ok).toBe(false);
  });

  it("is deterministic for a seeded corpus of untrusted expression-shaped values", () => {
    let state = 0xc0ffee;
    const kinds = ["constant", "input", "unary", "binary", "conditional", "call", "property"];
    for (let index = 0; index < 500; index += 1) {
      state = xorshift(state);
      const candidate = { kind: kinds[state % kinds.length], value: state, inputId: `x${state % 10}`, operator: `op${state % 7}` };
      expect(validateExtensionExpression(candidate)).toEqual(validateExtensionExpression(candidate));
    }
  });
});

function xorshift(value: number): number {
  let next = value >>> 0;
  next ^= next << 13;
  next ^= next >>> 17;
  next ^= next << 5;
  return next >>> 0;
}
