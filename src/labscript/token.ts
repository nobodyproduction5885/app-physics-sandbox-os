export const LABSCRIPT_MAX_SOURCE_BYTES = 262_144;
export const LABSCRIPT_MAX_TOKENS = 20_000;
export const LABSCRIPT_MAX_IDENTIFIER_LENGTH = 80;
export const LABSCRIPT_MAX_STRING_LENGTH = 4_096;

export interface SourcePosition {
  readonly offset: number;
  readonly line: number;
  readonly column: number;
}
export interface SourceSpan {
  readonly start: SourcePosition;
  readonly end: SourcePosition;
}

export type LabScriptTokenKind =
  | "identifier"
  | "string"
  | "number"
  | "left-brace"
  | "right-brace"
  | "left-bracket"
  | "right-bracket"
  | "colon"
  | "comma"
  | "semicolon"
  | "eof";

export interface LabScriptToken {
  readonly kind: LabScriptTokenKind;
  readonly lexeme: string;
  readonly value: string | number | null;
  readonly span: SourceSpan;
}

export interface LabScriptDiagnostic {
  readonly code: string;
  readonly severity: "error" | "warning" | "information";
  readonly message: string;
  readonly span: SourceSpan;
}

export type LabScriptTokenizationResult =
  | { readonly ok: true; readonly tokens: readonly LabScriptToken[] }
  | { readonly ok: false; readonly diagnostics: readonly LabScriptDiagnostic[] };

export function zeroSpan(): SourceSpan {
  const position = { offset: 0, line: 1, column: 1 };
  return { start: position, end: position };
}
