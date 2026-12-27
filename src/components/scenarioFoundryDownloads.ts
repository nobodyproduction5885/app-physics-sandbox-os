import { hashLabPackDocument, parseLabPackText, serializeLabPack, type LabPackExportResult } from "../labpacks";
import type { ScenarioFoundryControllerSnapshot } from "../orchestration/scenario/scenarioFoundryController";
import { renderEvidenceReportJson } from "../reports/exporters";
import type { EvidenceReportDocument } from "../reports/reportDocument";

type Source = Pick<ScenarioFoundryControllerSnapshot, "activeScenario" | "artifacts">;
type Artifact = Source["artifacts"][number];

export interface VerifiedDownload {
  readonly filename: string;
  readonly content: string;
  readonly mimeType: string;
}

export function latestExactArtifact(source: Source, kind: "report" | "package"): Artifact | null {
  const scenario = source.activeScenario;
  if (!scenario) return null;
  return [...source.artifacts].reverse().find((artifact) =>
    artifact.kind === kind && artifact.scenarioId === scenario.id &&
    artifact.scenarioRevision === scenario.revision &&
    artifact.scenarioGeneration === scenario.generation &&
    artifact.scenarioContentHash === scenario.contentHash) ?? null;
}

/** No report, simulation, or publication is regenerated for a download. */
export function retainedReportDownload(source: Source): VerifiedDownload | null {
  const scenario = source.activeScenario;
  const artifact = latestExactArtifact(source, "report");
  if (!scenario || !artifact) return null;
  const payload = artifact.payload as { report?: EvidenceReportDocument; reportHash?: string } | null;
  const report = payload?.report;
  if (!report || report.id !== artifact.id || typeof payload?.reportHash !== "string") {
    throw new Error("Retained report identity is unavailable.");
  }
  if (!report.references.some((ref) =>
    ref.kind === "scenario" && ref.documentId === scenario.id && ref.hash === scenario.contentHash)) {
    throw new Error("Report does not reference the mounted exact Scenario.");
  }
  const rendered = renderEvidenceReportJson(report);
  if (rendered.reportHash !== payload.reportHash) {
    throw new Error("Retained report content hash does not match.");
  }
  return { filename: rendered.filename, content: rendered.content, mimeType: rendered.mimeType };
}

/** Only download complete .pslab bytes already retained under the current authority. */
export function retainedLabPackDownload(source: Source): VerifiedDownload | null {
  const scenario = source.activeScenario;
  const artifact = latestExactArtifact(source, "package");
  if (!scenario || !artifact) return null;
  const payload = artifact.payload as { pack?: LabPackExportResult; scenarioContentHash?: string } | null;
  const pack = payload?.pack;
  if (payload?.scenarioContentHash !== scenario.contentHash ||
      !pack || typeof pack.text !== "string" ||
      typeof pack.filename !== "string" || pack.filename.length > 240 ||
      !/^[a-z0-9][a-z0-9._-]*\.pslab$/u.test(pack.filename)) {
    throw new Error("Retained Lab Pack source or filename is incompatible.");
  }
  const parsed = parseLabPackText(pack.text);
  if (!parsed.ok) throw new Error("Retained Lab Pack integrity invalid: " + parsed.error);
  const manifest = parsed.value.manifest;
  if (manifest.id !== artifact.id || manifest.id !== pack.container?.manifest?.id ||
      manifest.packHash !== pack.container.manifest.packHash ||
      pack.text !== serializeLabPack(parsed.value)) {
    throw new Error("Retained Lab Pack canonical manifest does not match.");
  }
  const entries = manifest.entries.filter((entry) =>
    entry.kind === "scenario" && entry.documentId === scenario.id);
  if (entries.length !== 1 || entries[0].contentHash !== hashLabPackDocument(scenario)) {
    throw new Error("Retained Lab Pack contains a different Scenario.");
  }
  return { filename: pack.filename, content: pack.text, mimeType: "application/json" };
}
