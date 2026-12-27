import {
  LABSCRIPT_MAX_IDENTIFIER_LENGTH,
  LABSCRIPT_MAX_SOURCE_BYTES,
  LABSCRIPT_MAX_STRING_LENGTH,
  LABSCRIPT_MAX_TOKENS,
  type LabScriptDiagnostic,
  type LabScriptToken,
  type LabScriptTokenizationResult,
  type SourcePosition,
} from "./token";

const PUNCTUATION = new Map<string, LabScriptToken["kind"]>([
  ["{", "left-brace"], ["}", "right-brace"], ["[", "left-bracket"], ["]", "right-bracket"],
  [":", "colon"], [",", "comma"], [";", "semicolon"],
]);

export function tokenizeLabScript(source: string): LabScriptTokenizationResult {
  if (new TextEncoder().encode(source).byteLength > LABSCRIPT_MAX_SOURCE_BYTES) {
    return fail("LS1001", `LabScript source exceeds ${LABSCRIPT_MAX_SOURCE_BYTES} bytes.`, position(0, 1, 1));
  }
  const tokens: LabScriptToken[] = [];
  let offset = 0;
  let line = 1;
  let column = 1;
  const current = (): SourcePosition => position(offset, line, column);
  const advance = (): string => {
    const character = source[offset++] ?? "";
    if (character === "\n") { line += 1; column = 1; } else { column += 1; }
    return character;
  };
  const push = (kind: LabScriptToken["kind"], lexeme: string, value: LabScriptToken["value"], start: SourcePosition): LabScriptDiagnostic | null => {
    tokens.push({ kind, lexeme, value, span: { start, end: current() } });
    return tokens.length > LABSCRIPT_MAX_TOKENS
      ? diagnostic("LS1002", `LabScript exceeds ${LABSCRIPT_MAX_TOKENS} tokens.`, start, current())
      : null;
  };

  while (offset < source.length) {
    const character = source[offset];
    if (/\s/u.test(character)) { advance(); continue; }
    if (character === "#") {
      while (offset < source.length && source[offset] !== "\n") advance();
      continue;
    }
    const start = current();
    const punctuation = PUNCTUATION.get(character);
    if (punctuation) {
      const lexeme = advance();
      const overflow = push(punctuation, lexeme, null, start);
      if (overflow) return { ok: false, diagnostics: [overflow] };
      continue;
    }
    if (character === '"') {
      const stringResult = scanString(source, advance, current, start);
      if (!stringResult.ok) return { ok: false, diagnostics: [stringResult.diagnostic] };
      if (stringResult.value.length > LABSCRIPT_MAX_STRING_LENGTH) {
        return fail("LS1003", `String literal exceeds ${LABSCRIPT_MAX_STRING_LENGTH} characters.`, start, current());
      }
      const overflow = push("string", source.slice(start.offset, offset), stringResult.value, start);
      if (overflow) return { ok: false, diagnostics: [overflow] };
      continue;
    }
    if (character === "-" || /[0-9]/u.test(character)) {
      const match = source.slice(offset).match(/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/u);
      if (!match) return fail("LS1004", "Malformed numeric literal.", start, currentAfter(start, 1));
      for (let index = 0; index < match[0].length; index += 1) advance();
      const value = Number(match[0]);
      if (!Number.isFinite(value)) return fail("LS1005", "Numeric literal must be finite.", start, current());
      const overflow = push("number", match[0], Object.is(value, -0) ? 0 : value, start);
      if (overflow) return { ok: false, diagnostics: [overflow] };
      continue;
    }
    if (/[A-Za-z_]/u.test(character)) {
      let lexeme = "";
      while (offset < source.length && /[A-Za-z0-9_-]/u.test(source[offset])) lexeme += advance();
      if (lexeme.length > LABSCRIPT_MAX_IDENTIFIER_LENGTH) {
        return fail("LS1006", `Identifier exceeds ${LABSCRIPT_MAX_IDENTIFIER_LENGTH} characters.`, start, current());
      }
      if (unsafeKey(lexeme)) return fail("LS1007", `Unsafe identifier '${lexeme}' is prohibited.`, start, current());
      const overflow = push("identifier", lexeme, lexeme, start);
      if (overflow) return { ok: false, diagnostics: [overflow] };
      continue;
    }
    return fail("LS1008", `Unexpected character '${character}'.`, start, currentAfter(start, 1));
  }
  const end = current();
  tokens.push({ kind: "eof", lexeme: "", value: null, span: { start: end, end } });
  return { ok: true, tokens };
}
function scanString(
  source: string,
  advance: () => string,
  current: () => SourcePosition,
  start: SourcePosition,
): { ok: true; value: string } | { ok: false; diagnostic: LabScriptDiagnostic } {
  advance();
  let encoded = '"';
  while (current().offset < source.length) {
    const character = advance();
    if (character === '"') {
      encoded += '"';
      try { return { ok: true, value: JSON.parse(encoded) as string }; }
      catch { return { ok: false, diagnostic: diagnostic("LS1009", "String literal contains an invalid escape.", start, current()) }; }
    }
    if (character === "\n" || character === "\r") {
      return { ok: false, diagnostic: diagnostic("LS1010", "String literal cannot contain a raw line break.", start, current()) };
    }
    if (character === "\\") {
      encoded += character;
      const escaped = advance();
      if (!['"', "\\", "/", "b", "f", "n", "r", "t", "u"].includes(escaped)) {
        return { ok: false, diagnostic: diagnostic("LS1009", "String literal contains an invalid escape.", start, current()) };
      }
      encoded += escaped;
      if (escaped === "u") {
        for (let index = 0; index < 4; index += 1) {
          const hex = advance();
          if (!/[0-9A-Fa-f]/u.test(hex)) return { ok: false, diagnostic: diagnostic("LS1009", "Unicode escape requires four hexadecimal digits.", start, current()) };
          encoded += hex;
        }
      }
    } else {
      if (character.charCodeAt(0) < 0x20) return { ok: false, diagnostic: diagnostic("LS1009", "Control characters are prohibited in strings.", start, current()) };
      encoded += character;
    }
  }
  return { ok: false, diagnostic: diagnostic("LS1011", "Unterminated string literal.", start, current()) };
}

function unsafeKey(value: string): boolean {
  return value === "__proto__" || value === "prototype" || value === "constructor";
}

function position(offset: number, line: number, column: number): SourcePosition { return { offset, line, column }; }
function currentAfter(start: SourcePosition, columns: number): SourcePosition { return { offset: start.offset + columns, line: start.line, column: start.column + columns }; }
function diagnostic(code: string, message: string, start: SourcePosition, end: SourcePosition): LabScriptDiagnostic { return { code, severity: "error", message, span: { start, end } }; }
function fail(code: string, message: string, start: SourcePosition, end = start): LabScriptTokenizationResult { return { ok: false, diagnostics: [diagnostic(code, message, start, end)] }; }
