import { DIMENSIONS, dimensionsEqual, getUnitDefinition, type DimensionVector } from "../units";
import { analyzeExtensionExpressionDimensions, type ExtensionExpressionInput } from "./dimensionalAnalysis";
import type { ExtensionExpression } from "./expressionAst";

export interface ExtensionInputValue {
  readonly value: number;
  readonly dimension: DimensionVector;
  readonly unitId: string;
}

export interface ExtensionEvaluationInputDefinition extends ExtensionExpressionInput {
  readonly unitId: string;
}

export type ExtensionEvaluationResult =
  | { readonly ok: true; readonly valueKind: "scalar"; readonly value: number; readonly dimension: DimensionVector }
  | { readonly ok: true; readonly valueKind: "boolean"; readonly value: boolean; readonly dimension: DimensionVector }
  | { readonly ok: false; readonly error: string };

type Evaluated = { valueKind: "scalar"; value: number; dimension: DimensionVector } | { valueKind: "boolean"; value: boolean; dimension: DimensionVector };

export function evaluateExtensionExpression(
  expression: unknown,
  inputDefinitions: readonly ExtensionEvaluationInputDefinition[],
  inputValues: Readonly<Record<string, ExtensionInputValue>>,
): ExtensionEvaluationResult {
  const analysis = analyzeExtensionExpressionDimensions(expression, inputDefinitions);
  if (!analysis.ok) return analysis;
  const definitions = new Map(inputDefinitions.map((input) => [input.id, input]));
  const normalizedInputs: Record<string, ExtensionInputValue> = Object.create(null) as Record<string, ExtensionInputValue>;
  for (const [id, definition] of definitions) {
    const input = inputValues[id];
    const expectedUnit = getUnitDefinition(definition.unitId);
    const actualUnit = input ? getUnitDefinition(input.unitId) : null;
    if (!input || !Number.isFinite(input.value) || !dimensionsEqual(input.dimension, definition.dimension) ||
      !expectedUnit || expectedUnit.conversion.kind !== "fixed-si-scale" ||
      !dimensionsEqual(DIMENSIONS[expectedUnit.dimension], definition.dimension) ||
      !actualUnit || actualUnit.conversion.kind !== "fixed-si-scale" ||
      !dimensionsEqual(DIMENSIONS[actualUnit.dimension], definition.dimension)) {
      return failure(`Input '${id}' is missing, non-finite, or unit/dimension incompatible.`);
    }
    const normalizedValue = input.value * actualUnit.conversion.scaleToSi;
    if (!Number.isFinite(normalizedValue)) return failure(`Input '${id}' overflows during fixed SI normalization.`);
    normalizedInputs[id] = { value: normalizedValue, dimension: { ...definition.dimension }, unitId: definition.unitId };
  }
  for (const key of Object.keys(inputValues)) if (!definitions.has(key) || unsafeKey(key)) return failure(`Unexpected expression input '${key}'.`);
  const values = new WeakMap<object, Evaluated>();
  const stack: { node: ExtensionExpression; visited: boolean }[] = [{ node: analysis.value, visited: false }];
  try {
    while (stack.length > 0) {
      const item = stack.pop()!;
      if (!item.visited) {
        stack.push({ node: item.node, visited: true });
        for (const child of children(item.node).reverse()) stack.push({ node: child, visited: false });
        continue;
      }
      const evaluated = evaluateNode(item.node, values, normalizedInputs);
      if (evaluated.valueKind === "scalar" && !Number.isFinite(evaluated.value)) throw new Error("Extension expression produced a non-finite result.");
      values.set(item.node, evaluated);
    }
  } catch (error) {
    return failure(error instanceof Error ? error.message : "Extension evaluation failed.");
  }
  const result = values.get(analysis.value)!;
  return { ok: true, ...result };
}

function evaluateNode(node: ExtensionExpression, values: WeakMap<object, Evaluated>, inputs: Readonly<Record<string, ExtensionInputValue>>): Evaluated {
  if (node.kind === "constant") {
    const unit = getUnitDefinition(node.unitId);
    if (!unit || unit.conversion.kind !== "fixed-si-scale") throw new Error(`Constant unit '${node.unitId}' is unavailable for fixed SI evaluation.`);
    return { valueKind: "scalar", value: node.value * unit.conversion.scaleToSi, dimension: node.dimension };
  }
  if (node.kind === "input") return { valueKind: "scalar", value: inputs[node.inputId].value, dimension: inputs[node.inputId].dimension };
  if (node.kind === "unary") {
    const operand = scalarValue(values.get(node.operand)!);
    switch (node.operator) {
      case "negate": return { ...operand, value: -operand.value };
      case "absolute": return { ...operand, value: Math.abs(operand.value) };
      case "sqrt": if (operand.value < 0) throw new Error("Square root input cannot be negative."); return { ...operand, value: Math.sqrt(operand.value), dimension: valuesDimension(node, values) };
      case "log": if (operand.value <= 0) throw new Error("Logarithm input must be positive."); return { ...operand, value: Math.log(operand.value), dimension: valuesDimension(node, values) };
      case "exp": return { ...operand, value: Math.exp(operand.value), dimension: valuesDimension(node, values) };
      case "sin": return { ...operand, value: Math.sin(operand.value), dimension: valuesDimension(node, values) };
      case "cos": return { ...operand, value: Math.cos(operand.value), dimension: valuesDimension(node, values) };
    }
  }
  if (node.kind === "conditional") {
    const condition = booleanValue(values.get(node.condition)!);
    return values.get(condition ? node.whenTrue : node.whenFalse)!;
  }
  const left = values.get(node.left)!;
  const right = values.get(node.right)!;
  const outputDimension = valuesDimension(node, values);
  if (["less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal", "equal", "not-equal"].includes(node.operator)) {
    const first = scalarValue(left).value;
    const second = scalarValue(right).value;
    const compared = node.operator === "less-than" ? first < second : node.operator === "less-than-or-equal" ? first <= second :
      node.operator === "greater-than" ? first > second : node.operator === "greater-than-or-equal" ? first >= second :
        node.operator === "equal" ? first === second : first !== second;
    return { valueKind: "boolean", value: compared, dimension: outputDimension };
  }
  const first = scalarValue(left).value;
  const second = scalarValue(right).value;
  let value: number;
  switch (node.operator) {
    case "add": value = first + second; break;
    case "subtract": value = first - second; break;
    case "multiply": value = first * second; break;
    case "divide": if (second === 0) throw new Error("Extension expression division by zero."); value = first / second; break;
    case "power": value = Math.pow(first, second); break;
    case "minimum": value = Math.min(first, second); break;
    case "maximum": value = Math.max(first, second); break;
    default: throw new Error("Unsupported extension operator.");
  }
  return { valueKind: "scalar", value, dimension: outputDimension };
}

function valuesDimension(node: ExtensionExpression, values: WeakMap<object, Evaluated>): DimensionVector {
  // Dimensional analysis has already proven the result. Reconstruct only the small allowlisted rules.
  if (node.kind === "unary") {
    const dimension = values.get(node.operand)!.dimension;
    return node.operator === "sqrt" ? { length: dimension.length / 2, mass: dimension.mass / 2, time: dimension.time / 2 } :
      ["log", "exp", "sin", "cos"].includes(node.operator) ? { length: 0, mass: 0, time: 0 } : dimension;
  }
  if (node.kind === "binary") {
    const left = values.get(node.left)!.dimension;
    const right = values.get(node.right)!.dimension;
    if (node.operator === "multiply") return { length: left.length + right.length, mass: left.mass + right.mass, time: left.time + right.time };
    if (node.operator === "divide") return { length: left.length - right.length, mass: left.mass - right.mass, time: left.time - right.time };
    if (node.operator === "power") { const exponent = scalarValue(values.get(node.right)!).value; return { length: left.length * exponent, mass: left.mass * exponent, time: left.time * exponent }; }
    if (["less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal", "equal", "not-equal"].includes(node.operator)) return { length: 0, mass: 0, time: 0 };
    return left;
  }
  if (node.kind === "conditional") return values.get(node.whenTrue)!.dimension;
  return node.kind === "constant" ? node.dimension : values.get(node)!.dimension;
}

function scalarValue(value: Evaluated): Extract<Evaluated, { valueKind: "scalar" }> { if (value.valueKind !== "scalar") throw new Error("Expected scalar extension value."); return value; }
function booleanValue(value: Evaluated): boolean { if (value.valueKind !== "boolean") throw new Error("Expected boolean extension value."); return value.value; }
function children(node: ExtensionExpression): ExtensionExpression[] { if (node.kind === "unary") return [node.operand]; if (node.kind === "binary") return [node.left, node.right]; if (node.kind === "conditional") return [node.condition, node.whenTrue, node.whenFalse]; return []; }
function unsafeKey(value: string): boolean { return value === "__proto__" || value === "prototype" || value === "constructor"; }
function failure(error: string): { ok: false; error: string } { return { ok: false, error }; }
