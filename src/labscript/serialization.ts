import { hashCanonical } from "../simulation/replay";
import { LABSCRIPT_LANGUAGE_VERSION, literalToValue, type LabScriptDocument, type LabScriptStatementKind, type LabScriptValue } from "./ast";
import { parseLabScript } from "./parser";

export const LABSCRIPT_HASH_VERSION = "mission-control.labscript/1" as const;

const KEYWORD_BY_KIND: Readonly<Record<LabScriptStatementKind, string>> = Object.freeze({
  units: "units", scenario: "scenario", reference: "reference", body: "body", engine: "engine",
  spacecraft: "spacecraft", objective: "objective", constraint: "constraint", maneuver: "maneuver", template: "template", run: "run", step: "step",
  checkpoint: "checkpoint", measurement: "measure", comparison: "compare", sweep: "sweep", assertion: "assert",
  study: "study", report: "report", "report-layout": "reportlayout", book: "book", package: "package", export: "export",
});

export function canonicalLabScriptValue(value: LabScriptValue): LabScriptValue {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("LabScript canonical values must be finite.");
    return Object.is(value, -0) ? 0 : value;
  }
  if (Array.isArray(value)) return value.map(canonicalLabScriptValue);
  const record = value as Readonly<Record<string, LabScriptValue>>;
  const output: Record<string, LabScriptValue> = {};
  for (const key of Object.keys(record).sort()) {
    if (unsafeKey(key)) throw new Error(`Unsafe canonical key '${key}'.`);
    output[key] = canonicalLabScriptValue(record[key]);
  }
  return output;
}

export function canonicalLabScriptDocument(document: LabScriptDocument) {
  return {
    version: LABSCRIPT_HASH_VERSION,
    languageVersion: document.languageVersion,
    statements: document.statements.map((statement) => ({
      kind: statement.kind,
      payload: canonicalLabScriptValue(literalToValue(statement.payload)),
    })),
  } as const;
}

export function hashLabScriptDocument(document: LabScriptDocument): string {
  return hashCanonical(canonicalLabScriptDocument(document));
}

export function serializeLabScriptDocument(document: LabScriptDocument): string {
  if (document.languageVersion !== LABSCRIPT_LANGUAGE_VERSION) throw new Error("Unsupported LabScript language version.");
  const lines = [`labscript ${LABSCRIPT_LANGUAGE_VERSION};`];
  for (const statement of document.statements) {
    const payload = canonicalLabScriptValue(literalToValue(statement.payload));
    lines.push(`${KEYWORD_BY_KIND[statement.kind]} ${JSON.stringify(payload)};`);
  }
  return `${lines.join("\n")}\n`;
}

export function parseCanonicalLabScriptDocument(source: string): LabScriptDocument {
  const parsed = parseLabScript(source);
  if (!parsed.ok) throw new Error(parsed.diagnostics.map((item) => item.message).join(" "));
  return parsed.document;
}

function unsafeKey(value: string): boolean { return value === "__proto__" || value === "prototype" || value === "constructor"; }
