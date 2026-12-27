import {
  DIMENSIONS,
  dimensionsEqual,
  divideDimensions,
  multiplyDimensions,
  powDimension,
  type DimensionVector,
} from "../units";
import { MAX_EXTENSION_POWER_ABSOLUTE, validateExtensionExpression, type ExtensionExpression } from "./expressionAst";

export interface ExtensionExpressionInput {
  readonly id: string;
  readonly dimension: DimensionVector;
}
export interface ExtensionExpressionType {
  readonly valueKind: "scalar" | "boolean";
  readonly dimension: DimensionVector;
}

export type ExtensionDimensionalAnalysisResult =
  | { readonly ok: true; readonly value: ExtensionExpression; readonly type: ExtensionExpressionType }
  | { readonly ok: false; readonly error: string };

export function analyzeExtensionExpressionDimensions(
  expressionValue: unknown,
  inputs: readonly ExtensionExpressionInput[],
): ExtensionDimensionalAnalysisResult {
  const validation = validateExtensionExpression(expressionValue);
  if (!validation.ok) return validation;
  const inputDimensions = new Map<string, DimensionVector>();
  for (const input of inputs) {
    if (!identifier(input.id) || inputDimensions.has(input.id)) return failure("Extension expression input ids must be valid and unique.");
    inputDimensions.set(input.id, { ...input.dimension });
  }
  const inferred = new WeakMap<object, ExtensionExpressionType>();
  const stack: { node: ExtensionExpression; visited: boolean }[] = [{ node: validation.value, visited: false }];
  try {
    while (stack.length > 0) {
      const item = stack.pop()!;
      if (!item.visited) {
        stack.push({ node: item.node, visited: true });
        for (const child of children(item.node).reverse()) stack.push({ node: child, visited: false });
        continue;
      }
      inferred.set(item.node, inferNode(item.node, inferred, inputDimensions));
    }
  } catch (error) {
    return failure(error instanceof Error ? error.message : "Dimensional analysis failed.");
  }
  return { ok: true, value: validation.value, type: inferred.get(validation.value)! };
}

function inferNode(
  node: ExtensionExpression,
  inferred: WeakMap<object, ExtensionExpressionType>,
  inputs: ReadonlyMap<string, DimensionVector>,
): ExtensionExpressionType {
  if (node.kind === "constant") return scalar(node.dimension);
  if (node.kind === "input") {
    const dimension = inputs.get(node.inputId);
    if (!dimension) throw new Error(`Expression input '${node.inputId}' is unresolved.`);
    return scalar(dimension);
  }
  if (node.kind === "unary") {
    const operand = inferred.get(node.operand)!;
    requireScalar(operand, node.operator);
    if (node.operator === "negate" || node.operator === "absolute") return operand;
    if (node.operator === "sqrt") return scalar(powDimension(operand.dimension, 0.5));
    if (!dimensionsEqual(operand.dimension, DIMENSIONS.dimensionless)) throw new Error(`Function '${node.operator}' requires a dimensionless input.`);
    return scalar(DIMENSIONS.dimensionless);
  }
  if (node.kind === "conditional") {
    const condition = inferred.get(node.condition)!;
    const whenTrue = inferred.get(node.whenTrue)!;
    const whenFalse = inferred.get(node.whenFalse)!;
    if (condition.valueKind !== "boolean") throw new Error("Conditional expression requires a boolean condition.");
    requireCompatibleScalars(whenTrue, whenFalse, "conditional branches");
    return whenTrue;
  }
  const left = inferred.get(node.left)!;
  const right = inferred.get(node.right)!;
  if (["add", "subtract", "minimum", "maximum"].includes(node.operator)) {
    requireCompatibleScalars(left, right, node.operator);
    return left;
  }
  if (node.operator === "multiply" || node.operator === "divide") {
    requireScalar(left, node.operator); requireScalar(right, node.operator);
    return scalar(node.operator === "multiply" ? multiplyDimensions(left.dimension, right.dimension) : divideDimensions(left.dimension, right.dimension));
  }
  if (node.operator === "power") {
    requireScalar(left, "power"); requireScalar(right, "power");
    if (!dimensionsEqual(right.dimension, DIMENSIONS.dimensionless) || node.right.kind !== "constant") throw new Error("Power exponent must be a dimensionless constant.");
    const exponent = node.right.value;
    if (Math.abs(exponent) > MAX_EXTENSION_POWER_ABSOLUTE) throw new Error(`Power exponent magnitude cannot exceed ${MAX_EXTENSION_POWER_ABSOLUTE}.`);
    if (!dimensionsEqual(left.dimension, DIMENSIONS.dimensionless) && !Number.isInteger(exponent)) throw new Error("A dimensional base requires an integer power; use sqrt for a validated square root.");
    return scalar(powDimension(left.dimension, exponent));
  }
  requireCompatibleScalars(left, right, node.operator);
  return { valueKind: "boolean", dimension: DIMENSIONS.dimensionless };
}

function requireCompatibleScalars(left: ExtensionExpressionType, right: ExtensionExpressionType, label: string): void {
  requireScalar(left, label); requireScalar(right, label);
  if (!dimensionsEqual(left.dimension, right.dimension)) throw new Error(`Operator '${label}' requires compatible dimensions.`);
}

function requireScalar(value: ExtensionExpressionType, label: string): void { if (value.valueKind !== "scalar") throw new Error(`Operator '${label}' requires scalar operands.`); }
function scalar(dimension: DimensionVector): ExtensionExpressionType { return { valueKind: "scalar", dimension: { ...dimension } }; }
function children(node: ExtensionExpression): ExtensionExpression[] { if (node.kind === "unary") return [node.operand]; if (node.kind === "binary") return [node.left, node.right]; if (node.kind === "conditional") return [node.condition, node.whenTrue, node.whenFalse]; return []; }
function identifier(value: string): boolean { return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value); }
function failure(error: string): { ok: false; error: string } { return { ok: false, error }; }
