import type { SourceSpan } from "./token";

export const LABSCRIPT_AST_SCHEMA_VERSION = 1 as const;
export const LABSCRIPT_LANGUAGE_VERSION = 1 as const;
export const LABSCRIPT_MAX_STATEMENTS = 512;
export const LABSCRIPT_MAX_LITERAL_DEPTH = 16;
export const LABSCRIPT_MAX_ARRAY_ITEMS = 256;
export const LABSCRIPT_MAX_OBJECT_FIELDS = 64;

export type LabScriptStatementKind =
  | "units"
  | "scenario"
  | "reference"
  | "body"
  | "engine"
  | "spacecraft"
  | "objective"
  | "constraint"
  | "maneuver"
  | "template"
  | "run"
  | "step"
  | "checkpoint"
  | "measurement"
  | "comparison"
  | "sweep"
  | "study"
  | "assertion"
  | "report"
  | "report-layout"
  | "book"
  | "package"
  | "export";

export type LabScriptLiteral =
  | { readonly kind: "null"; readonly value: null; readonly span: SourceSpan }
  | { readonly kind: "boolean"; readonly value: boolean; readonly span: SourceSpan }
  | { readonly kind: "number"; readonly value: number; readonly span: SourceSpan }
  | { readonly kind: "string"; readonly value: string; readonly span: SourceSpan }
  | { readonly kind: "array"; readonly items: readonly LabScriptLiteral[]; readonly span: SourceSpan }
  | { readonly kind: "object"; readonly entries: readonly LabScriptObjectEntry[]; readonly span: SourceSpan };

export interface LabScriptObjectEntry {
  readonly key: string;
  readonly keySpan: SourceSpan;
  readonly value: LabScriptLiteral;
}

export interface LabScriptStatement {
  readonly kind: LabScriptStatementKind;
  readonly payload: Extract<LabScriptLiteral, { kind: "object" }>;
  readonly span: SourceSpan;
}

export interface LabScriptDocument {
  readonly schemaVersion: typeof LABSCRIPT_AST_SCHEMA_VERSION;
  readonly languageVersion: typeof LABSCRIPT_LANGUAGE_VERSION;
  readonly statements: readonly LabScriptStatement[];
  readonly span: SourceSpan;
}

export type LabScriptValue = null | boolean | number | string | readonly LabScriptValue[] | { readonly [key: string]: LabScriptValue };

export function literalToValue(literal: LabScriptLiteral): LabScriptValue {
  switch (literal.kind) {
    case "null": case "boolean": case "number": case "string": return literal.value;
    case "array": return literal.items.map(literalToValue);
    case "object": {
      const result: Record<string, LabScriptValue> = Object.create(null) as Record<string, LabScriptValue>;
      for (const entry of literal.entries) {
        if (unsafeKey(entry.key)) throw new Error(`Unsafe LabScript object key '${entry.key}'.`);
        if (Object.hasOwn(result, entry.key)) throw new Error(`Duplicate LabScript object key '${entry.key}'.`);
        result[entry.key] = literalToValue(entry.value);
      }
      return result;
    }
  }
}

function unsafeKey(value: string): boolean {
  return value === "__proto__" || value === "prototype" || value === "constructor";
}
