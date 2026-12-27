import {
  LABSCRIPT_AST_SCHEMA_VERSION,
  LABSCRIPT_LANGUAGE_VERSION,
  LABSCRIPT_MAX_ARRAY_ITEMS,
  LABSCRIPT_MAX_LITERAL_DEPTH,
  LABSCRIPT_MAX_OBJECT_FIELDS,
  LABSCRIPT_MAX_STATEMENTS,
  type LabScriptDocument,
  type LabScriptLiteral,
  type LabScriptObjectEntry,
  type LabScriptStatement,
  type LabScriptStatementKind,
} from "./ast";
import { tokenizeLabScript } from "./lexer";
import type { LabScriptDiagnostic, LabScriptToken, LabScriptTokenKind, SourceSpan } from "./token";

export type LabScriptParseResult =
  | { readonly ok: true; readonly document: LabScriptDocument }
  | { readonly ok: false; readonly diagnostics: readonly LabScriptDiagnostic[] };

const KEYWORDS = new Map<string, LabScriptStatementKind>([
  ["units", "units"], ["scenario", "scenario"], ["reference", "reference"], ["body", "body"],
  ["engine", "engine"], ["spacecraft", "spacecraft"], ["objective", "objective"], ["constraint", "constraint"],
  ["maneuver", "maneuver"], ["template", "template"],
  ["run", "run"], ["step", "step"], ["checkpoint", "checkpoint"], ["measure", "measurement"],
  ["compare", "comparison"], ["sweep", "sweep"], ["study", "study"], ["assert", "assertion"],
  ["report", "report"], ["reportlayout", "report-layout"], ["book", "book"], ["package", "package"], ["export", "export"],
]);

export function parseLabScript(source: string): LabScriptParseResult {
  const tokenized = tokenizeLabScript(source);
  if (!tokenized.ok) return tokenized;
  const parser = new Parser(tokenized.tokens);
  return parser.parse();
}
class Parser {
  private index = 0;
  public constructor(private readonly tokens: readonly LabScriptToken[]) {}

  public parse(): LabScriptParseResult {
    try {
      const start = this.peek().span.start;
      const header = this.consume("identifier", "Expected 'labscript' language header.");
      if (header.value !== "labscript") this.raise("LS2001", "Script must begin with 'labscript 1;'.", header.span);
      const version = this.consume("number", "Expected LabScript language version.");
      if (version.value !== LABSCRIPT_LANGUAGE_VERSION) this.raise("LS2002", `Only LabScript language version ${LABSCRIPT_LANGUAGE_VERSION} is supported.`, version.span);
      this.consume("semicolon", "Expected ';' after language header.");
      const statements: LabScriptStatement[] = [];
      while (!this.check("eof")) {
        if (statements.length >= LABSCRIPT_MAX_STATEMENTS) this.raise("LS2003", `Script exceeds ${LABSCRIPT_MAX_STATEMENTS} statements.`, this.peek().span);
        statements.push(this.statement());
      }
      const end = this.peek().span.end;
      return {
        ok: true,
        document: { schemaVersion: LABSCRIPT_AST_SCHEMA_VERSION, languageVersion: LABSCRIPT_LANGUAGE_VERSION, statements, span: { start, end } },
      };
    } catch (error) {
      if (error instanceof ParseFailure) return { ok: false, diagnostics: [error.diagnostic] };
      throw error;
    }
  }

  private statement(): LabScriptStatement {
    const keyword = this.consume("identifier", "Expected an allowlisted LabScript statement.");
    const kind = KEYWORDS.get(String(keyword.value));
    if (!kind) this.raise("LS2004", `Unsupported statement '${String(keyword.value)}'.`, keyword.span);
    const payload = this.literal(0);
    if (payload.kind !== "object") this.raise("LS2005", "Statement payload must be an object literal.", payload.span);
    const semicolon = this.consume("semicolon", "Expected ';' after statement payload.");
    return { kind, payload, span: { start: keyword.span.start, end: semicolon.span.end } };
  }

  private literal(depth: number): LabScriptLiteral {
    if (depth > LABSCRIPT_MAX_LITERAL_DEPTH) this.raise("LS2006", `Literal nesting exceeds ${LABSCRIPT_MAX_LITERAL_DEPTH}.`, this.peek().span);
    const token = this.peek();
    if (token.kind === "string") { this.index += 1; return { kind: "string", value: token.value as string, span: token.span }; }
    if (token.kind === "number") { this.index += 1; return { kind: "number", value: token.value as number, span: token.span }; }
    if (token.kind === "identifier" && (token.value === "true" || token.value === "false" || token.value === "null")) {
      this.index += 1;
      return token.value === "null"
        ? { kind: "null", value: null, span: token.span }
        : { kind: "boolean", value: token.value === "true", span: token.span };
    }
    if (token.kind === "left-bracket") return this.array(depth);
    if (token.kind === "left-brace") return this.object(depth);
    this.raise("LS2007", "Expected a bounded literal value.", token.span);
  }

  private array(depth: number): Extract<LabScriptLiteral, { kind: "array" }> {
    const start = this.consume("left-bracket", "Expected '['.");
    const items: LabScriptLiteral[] = [];
    while (!this.check("right-bracket")) {
      if (items.length >= LABSCRIPT_MAX_ARRAY_ITEMS) this.raise("LS2008", `Array exceeds ${LABSCRIPT_MAX_ARRAY_ITEMS} items.`, this.peek().span);
      items.push(this.literal(depth + 1));
      if (!this.match("comma")) break;
      if (this.check("right-bracket")) this.raise("LS2009", "Trailing commas are not supported.", this.peek().span);
    }
    const end = this.consume("right-bracket", "Expected ']'.");
    return { kind: "array", items, span: join(start.span, end.span) };
  }

  private object(depth: number): Extract<LabScriptLiteral, { kind: "object" }> {
    const start = this.consume("left-brace", "Expected '{'.");
    const entries: LabScriptObjectEntry[] = [];
    const keys = new Set<string>();
    while (!this.check("right-brace")) {
      if (entries.length >= LABSCRIPT_MAX_OBJECT_FIELDS) this.raise("LS2010", `Object exceeds ${LABSCRIPT_MAX_OBJECT_FIELDS} fields.`, this.peek().span);
      const key = this.peek();
      if (key.kind !== "identifier" && key.kind !== "string") this.raise("LS2011", "Object key must be an identifier or string.", key.span);
      this.index += 1;
      const keyValue = String(key.value);
      if (unsafeKey(keyValue)) this.raise("LS2012", `Unsafe object key '${keyValue}' is prohibited.`, key.span);
      if (keys.has(keyValue)) this.raise("LS2013", `Duplicate object key '${keyValue}'.`, key.span);
      keys.add(keyValue);
      this.consume("colon", "Expected ':' after object key.");
      entries.push({ key: keyValue, keySpan: key.span, value: this.literal(depth + 1) });
      if (!this.match("comma")) break;
      if (this.check("right-brace")) this.raise("LS2009", "Trailing commas are not supported.", this.peek().span);
    }
    const end = this.consume("right-brace", "Expected '}'.");
    return { kind: "object", entries, span: join(start.span, end.span) };
  }

  private peek(): LabScriptToken { return this.tokens[this.index]; }
  private check(kind: LabScriptTokenKind): boolean { return this.peek().kind === kind; }
  private match(kind: LabScriptTokenKind): boolean { if (!this.check(kind)) return false; this.index += 1; return true; }
  private consume(kind: LabScriptTokenKind, message: string): LabScriptToken { const token = this.peek(); if (token.kind !== kind) this.raise("LS2014", message, token.span); this.index += 1; return token; }
  private raise(code: string, message: string, span: SourceSpan): never { throw new ParseFailure({ code, severity: "error", message, span }); }
}

class ParseFailure extends Error {
  public constructor(public readonly diagnostic: LabScriptDiagnostic) { super(diagnostic.message); }
}

function join(first: SourceSpan, second: SourceSpan): SourceSpan { return { start: first.start, end: second.end }; }
function unsafeKey(value: string): boolean { return value === "__proto__" || value === "prototype" || value === "constructor"; }
