import { byteLength, canonicalJson } from "../labpacks/canonicalize";
import {
  EVIDENCE_REPORT_SCOPE,
  MAX_EVIDENCE_REPORT_BYTES,
  hashEvidenceReportDocument,
  validateEvidenceReportDocument,
  type EvidenceReportDocument,
  type EvidenceReportItem,
  type EvidenceReportValue,
} from "./reportDocument";

export const MAX_RENDERED_EVIDENCE_REPORT_BYTES = 8 * 1024 * 1024;

export interface RenderedEvidenceReport {
  readonly filename: string;
  readonly mimeType: string;
  readonly content: string;
  readonly reportHash: string;
}

export function renderEvidenceReportJson(document: EvidenceReportDocument): RenderedEvidenceReport {
  const report = requireReport(document);
  return rendered(report, "json", "application/json", canonicalJson(report));
}

export function renderEvidenceReportMarkdown(document: EvidenceReportDocument): RenderedEvidenceReport {
  const report = requireReport(document);
  const lines = [
    `# ${escapeMarkdown(report.title)}`,
    "",
    `Report ID: ${escapeMarkdown(report.id)}`,
    `Created: ${escapeMarkdown(report.createdAt)}`,
    `Unit context: ${escapeMarkdown(report.unitContext.id)} (${escapeMarkdown(report.unitContextHash)})`,
    `Report hash: ${escapeMarkdown(hashEvidenceReportDocument(report))}`,
    "",
    `> ${escapeMarkdown(EVIDENCE_REPORT_SCOPE)}`,
    "",
    ...markdownListSection("Methods", report.methods),
    ...markdownListSection("Assumptions", report.assumptions),
    ...markdownListSection("Limitations", report.limitations),
    "## Source references",
    "",
    ...report.references.map((reference) =>
      `- ${escapeMarkdown(reference.id)}: ${escapeMarkdown(reference.kind)} / ${escapeMarkdown(reference.documentId)} / ${escapeMarkdown(reference.hash)} / ${escapeMarkdown(reference.version)}`),
    "",
    "## Evidence",
    "",
    ...report.evidence.flatMap(markdownEvidence),
  ];
  return rendered(report, "md", "text/markdown;charset=utf-8", lines.join("\n"));
}

export function renderEvidenceReportHtml(document: EvidenceReportDocument): RenderedEvidenceReport {
  const report = requireReport(document);
  const list = (values: readonly string[]): string => values.length === 0
    ? "<p>None declared.</p>"
    : `<ul>${values.map((value) => `<li>${escapeHtml(value)}</li>`).join("")}</ul>`;
  const references = report.references.map((reference) =>
    `<li><code>${escapeHtml(reference.id)}</code>: ${escapeHtml(reference.kind)} / ${escapeHtml(reference.documentId)} / <code>${escapeHtml(reference.hash)}</code> / ${escapeHtml(reference.version)}</li>`).join("");
  const evidence = report.evidence.map((item) => htmlEvidence(item)).join("");
  const content = [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(report.title)}</title></head><body>`,
    `<main><h1>${escapeHtml(report.title)}</h1>`,
    `<p>Report ID: <code>${escapeHtml(report.id)}</code></p>`,
    `<p>Created: ${escapeHtml(report.createdAt)}</p>`,
    `<p>Unit context: ${escapeHtml(report.unitContext.id)} (<code>${escapeHtml(report.unitContextHash)}</code>)</p>`,
    `<p>Report hash: <code>${escapeHtml(hashEvidenceReportDocument(report))}</code></p>`,
    `<aside role="note"><strong>Scope:</strong> ${escapeHtml(EVIDENCE_REPORT_SCOPE)}</aside>`,
    `<section><h2>Methods</h2>${list(report.methods)}</section>`,
    `<section><h2>Assumptions</h2>${list(report.assumptions)}</section>`,
    `<section><h2>Limitations</h2>${list(report.limitations)}</section>`,
    `<section><h2>Source references</h2><ul>${references}</ul></section>`,
    `<section><h2>Evidence</h2>${evidence}</section>`,
    "</main></body></html>",
  ].join("");
  return rendered(report, "html", "text/html;charset=utf-8", content);
}

export function renderEvidenceReportCsv(document: EvidenceReportDocument): RenderedEvidenceReport {
  const report = requireReport(document);
  const header = [
    "report_id", "report_hash", "scope", "evidence_id", "category", "label", "value_kind", "value", "dimension",
    "unit_id", "reliability", "source_reference_ids", "source_document_ids", "source_hashes", "simulation_time",
    "simulation_time_unit", "core_step", "execution_id", "event_id", "maneuver_id", "body_ids", "assumptions", "limitations",
  ];
  const referenceMap = new Map(report.references.map((reference) => [reference.id, reference]));
  const reportHash = hashEvidenceReportDocument(report);
  const rows = report.evidence.map((item) => {
    const references = item.sourceReferenceIds.map((id) => referenceMap.get(id)!);
    const flattened = flattenValue(item.value);
    return [
      report.id,
      reportHash,
      EVIDENCE_REPORT_SCOPE,
      item.id,
      item.category,
      item.label,
      flattened.kind,
      flattened.value,
      flattened.dimension,
      flattened.unitId,
      item.reliability,
      item.sourceReferenceIds.join(";"),
      references.map((reference) => reference.documentId).join(";"),
      references.map((reference) => reference.hash).join(";"),
      item.locator.simulationTime?.value ?? "",
      item.locator.simulationTime?.unitId ?? "",
      item.locator.coreStep ?? "",
      item.locator.executionId ?? "",
      item.locator.eventId ?? "",
      item.locator.maneuverId ?? "",
      item.locator.bodyIds.join(";"),
      item.assumptions.join("; "),
      item.limitations.join("; "),
    ];
  });
  const content = [header.map(csvCell).join(","), ...rows.map((row) => row.map(csvCell).join(","))].join("\r\n");
  return rendered(report, "csv", "text/csv;charset=utf-8", content);
}

export function escapeFormulaUnsafeCsvText(value: string): string {
  return /^[\t\r\n ]*[=+\-@]/u.test(value) || /^[\t\r]/u.test(value) ? `'${value}` : value;
}

function markdownEvidence(item: EvidenceReportItem): readonly string[] {
  const locator = [
    item.locator.simulationTime ? `time ${item.locator.simulationTime.value} ${item.locator.simulationTime.unitId}` : null,
    item.locator.coreStep === null ? null : `core step ${item.locator.coreStep}`,
    item.locator.executionId === null ? null : `execution ${item.locator.executionId}`,
    item.locator.eventId === null ? null : `event ${item.locator.eventId}`,
    item.locator.maneuverId === null ? null : `maneuver ${item.locator.maneuverId}`,
  ].filter((value): value is string => value !== null).join(", ");
  return [
    `### ${escapeMarkdown(item.label)}`,
    "",
    `- ID: ${escapeMarkdown(item.id)}`,
    `- Category: ${escapeMarkdown(item.category)}`,
    `- Value: ${escapeMarkdown(displayValue(item.value))}`,
    `- Reliability: ${escapeMarkdown(item.reliability)}`,
    `- Sources: ${escapeMarkdown(item.sourceReferenceIds.join(", "))}`,
    `- Locator: ${escapeMarkdown(locator || "not supplied")}`,
    `- Bodies: ${escapeMarkdown(item.locator.bodyIds.join(", ") || "not supplied")}`,
    `- Item assumptions: ${escapeMarkdown(item.assumptions.join("; ") || "none declared")}`,
    `- Item limitations: ${escapeMarkdown(item.limitations.join("; ") || "none declared")}`,
    "",
  ];
}

function htmlEvidence(item: EvidenceReportItem): string {
  const time = item.locator.simulationTime === null
    ? "not supplied"
    : `${item.locator.simulationTime.value} ${item.locator.simulationTime.unitId}`;
  return `<article><h3>${escapeHtml(item.label)}</h3><dl>` +
    `<dt>ID</dt><dd><code>${escapeHtml(item.id)}</code></dd>` +
    `<dt>Category</dt><dd>${escapeHtml(item.category)}</dd>` +
    `<dt>Value</dt><dd>${escapeHtml(displayValue(item.value))}</dd>` +
    `<dt>Reliability</dt><dd>${escapeHtml(item.reliability)}</dd>` +
    `<dt>Sources</dt><dd>${escapeHtml(item.sourceReferenceIds.join(", "))}</dd>` +
    `<dt>Simulation time</dt><dd>${escapeHtml(time)}</dd>` +
    `<dt>Core step</dt><dd>${item.locator.coreStep ?? "not supplied"}</dd>` +
    `<dt>Execution</dt><dd>${escapeHtml(item.locator.executionId ?? "not supplied")}</dd>` +
    `<dt>Event</dt><dd>${escapeHtml(item.locator.eventId ?? "not supplied")}</dd>` +
    `<dt>Maneuver</dt><dd>${escapeHtml(item.locator.maneuverId ?? "not supplied")}</dd>` +
    `<dt>Bodies</dt><dd>${escapeHtml(item.locator.bodyIds.join(", ") || "not supplied")}</dd>` +
    `<dt>Assumptions</dt><dd>${escapeHtml(item.assumptions.join("; ") || "none declared")}</dd>` +
    `<dt>Limitations</dt><dd>${escapeHtml(item.limitations.join("; ") || "none declared")}</dd>` +
    "</dl></article>";
}

function displayValue(value: EvidenceReportValue): string {
  if (value.kind === "quantity") return `${value.quantity.value} ${value.quantity.unitId}`;
  if (value.kind === "text") return value.text;
  if (value.kind === "boolean") return value.value ? "true" : "false";
  return "unavailable";
}

function flattenValue(value: EvidenceReportValue): {
  readonly kind: EvidenceReportValue["kind"];
  readonly value: string | number | boolean;
  readonly dimension: string;
  readonly unitId: string;
} {
  if (value.kind === "quantity") {
    return { kind: value.kind, value: value.quantity.value, dimension: value.quantity.dimension, unitId: value.quantity.unitId };
  }
  if (value.kind === "text") return { kind: value.kind, value: value.text, dimension: "", unitId: "" };
  if (value.kind === "boolean") return { kind: value.kind, value: value.value, dimension: "", unitId: "" };
  return { kind: value.kind, value: "", dimension: "", unitId: "" };
}

function markdownListSection(title: string, values: readonly string[]): readonly string[] {
  return [
    `## ${title}`,
    "",
    ...(values.length === 0 ? ["None declared."] : values.map((value) => `- ${escapeMarkdown(value)}`)),
    "",
  ];
}

function escapeMarkdown(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/([\\`*{}[\]()#+.!_|-])/gu, "\\$1")
    .replace(/[\r\n]+/gu, " ");
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;")
    .replace(/"/gu, "&quot;")
    .replace(/'/gu, "&#39;");
}

function csvCell(value: string | number | boolean): string {
  const safe = typeof value === "string" ? escapeFormulaUnsafeCsvText(value) : String(value);
  return `"${safe.replace(/"/gu, '""')}"`;
}

function rendered(
  report: EvidenceReportDocument,
  extension: "json" | "md" | "html" | "csv",
  mimeType: string,
  content: string,
): RenderedEvidenceReport {
  const size = byteLength(content);
  if (size > MAX_RENDERED_EVIDENCE_REPORT_BYTES || size > MAX_EVIDENCE_REPORT_BYTES * 2) {
    throw new Error(`Rendered evidence report exceeds ${MAX_RENDERED_EVIDENCE_REPORT_BYTES} bytes.`);
  }
  return {
    filename: `${slug(report.id)}-${hashEvidenceReportDocument(report).slice(-8)}.${extension}`,
    mimeType,
    content,
    reportHash: hashEvidenceReportDocument(report),
  };
}

function requireReport(document: EvidenceReportDocument): EvidenceReportDocument {
  const validation = validateEvidenceReportDocument(document);
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 96) || "evidence-report";
}
