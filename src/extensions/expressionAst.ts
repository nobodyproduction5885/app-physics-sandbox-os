import {
  DIMENSIONS,
  dimensionsEqual,
  getUnitDefinition,
  validateDimensionVector,
  type DimensionVector,
} from "../units";

export const EXTENSION_EXPRESSION_SCHEMA_VERSION = 1 as const;
export const MAX_EXTENSION_EXPRESSION_NODES = 512;
export const MAX_EXTENSION_EXPRESSION_DEPTH = 32;
export const MAX_EXTENSION_POWER_ABSOLUTE = 16;

export type ExtensionUnaryOperator = "negate" | "absolute" | "sqrt" | "log" | "exp" | "sin" | "cos";
export type ExtensionBinaryOperator =
  | "add" | "subtract" | "multiply" | "divide" | "power" | "minimum" | "maximum"
  | "less-than" | "less-than-or-equal" | "greater-than" | "greater-than-or-equal" | "equal" | "not-equal";

export type ExtensionExpression =
  | { readonly kind: "constant"; readonly value: number; readonly dimension: DimensionVector; readonly unitId: string }
  | { readonly kind: "input"; readonly inputId: string }
  | { readonly kind: "unary"; readonly operator: ExtensionUnaryOperator; readonly operand: ExtensionExpression }
  | { readonly kind: "binary"; readonly operator: ExtensionBinaryOperator; readonly left: ExtensionExpression; readonly right: ExtensionExpression }
  | { readonly kind: "conditional"; readonly condition: ExtensionExpression; readonly whenTrue: ExtensionExpression; readonly whenFalse: ExtensionExpression };

export type ExpressionValidationResult =
  | { readonly ok: true; readonly value: ExtensionExpression; readonly nodeCount: number; readonly maximumDepth: number }
  | { readonly ok: false; readonly error: string };

export function validateExtensionExpression(value: unknown): ExpressionValidationResult {
  if (!record(value)) return failure("Extension expression root must be an object.");
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 1 }];
  const visited = new WeakSet<object>();
  let nodeCount = 0;
  let maximumDepth = 0;
  while (stack.length > 0) {
    const item = stack.pop()!;
    if (!record(item.value)) return failure("Every extension expression node must be an object.");
    if (visited.has(item.value)) return failure("Extension expression cannot contain cycles or shared recursive objects.");
    visited.add(item.value);
    nodeCount += 1;
    maximumDepth = Math.max(maximumDepth, item.depth);
    if (nodeCount > MAX_EXTENSION_EXPRESSION_NODES) return failure(`Extension expression exceeds ${MAX_EXTENSION_EXPRESSION_NODES} nodes.`);
    if (item.depth > MAX_EXTENSION_EXPRESSION_DEPTH) return failure(`Extension expression exceeds depth ${MAX_EXTENSION_EXPRESSION_DEPTH}.`);
    switch (item.value.kind) {
      case "constant": {
        const unit = typeof item.value.unitId === "string" ? getUnitDefinition(item.value.unitId) : null;
        if (!exactKeys(item.value, ["kind", "value", "dimension", "unitId"]) || !Number.isFinite(item.value.value) ||
          !validateDimensionVector(item.value.dimension).ok || !unit || unit.conversion.kind !== "fixed-si-scale" ||
          !dimensionsEqual(DIMENSIONS[unit.dimension], item.value.dimension as DimensionVector)) {
          return failure("Constant expression node is malformed or non-finite.");
        }
        break;
      }
      case "input": {
        if (!exactKeys(item.value, ["kind", "inputId"]) || !identifier(item.value.inputId)) return failure("Input expression node is malformed.");
        break;
      }
      case "unary": {
        if (!exactKeys(item.value, ["kind", "operator", "operand"]) || !unaryOperator(item.value.operator)) return failure("Unary expression node or operator is unsupported.");
        stack.push({ value: item.value.operand, depth: item.depth + 1 });
        break;
      }
      case "binary": {
        if (!exactKeys(item.value, ["kind", "operator", "left", "right"]) || !binaryOperator(item.value.operator)) return failure("Binary expression node or operator is unsupported.");
        stack.push({ value: item.value.right, depth: item.depth + 1 }, { value: item.value.left, depth: item.depth + 1 });
        break;
      }
      case "conditional": {
        if (!exactKeys(item.value, ["kind", "condition", "whenTrue", "whenFalse"])) return failure("Conditional expression node is malformed.");
        stack.push(
          { value: item.value.whenFalse, depth: item.depth + 1 },
          { value: item.value.whenTrue, depth: item.depth + 1 },
          { value: item.value.condition, depth: item.depth + 1 },
        );
        break;
      }
      default: return failure("Extension expression node kind is unsupported.");
    }
  }
  return { ok: true, value: deepClone(value as ExtensionExpression), nodeCount, maximumDepth };
}

function unaryOperator(value: unknown): value is ExtensionUnaryOperator { return ["negate", "absolute", "sqrt", "log", "exp", "sin", "cos"].includes(String(value)); }
function binaryOperator(value: unknown): value is ExtensionBinaryOperator { return ["add", "subtract", "multiply", "divide", "power", "minimum", "maximum", "less-than", "less-than-or-equal", "greater-than", "greater-than-or-equal", "equal", "not-equal"].includes(String(value)); }
function record(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean { const actual = Object.keys(value).sort(); const expected = [...keys].sort(); return actual.length === expected.length && actual.every((key, index) => key === expected[index]); }
function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) && !["__proto__", "prototype", "constructor"].includes(value); }
function failure(error: string): { ok: false; error: string } { return { ok: false, error }; }
function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
