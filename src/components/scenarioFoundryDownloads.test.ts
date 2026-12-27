import { describe, expect, it } from "vitest";
import { createCompleteScenarioALabPack } from "../labpacks/scenarioCompleteLabPack";
import { sealScenarioFoundryArtifact } from "../orchestration/scenario/scenarioFoundryStorage";
import { renderEvidenceReportJson } from "../reports/exporters";
import { latestExactArtifact, retainedLabPackDownload, retainedReportDownload } from "./scenarioFoundryDownloads";

const time = "2026-08-24T21:00:00.000Z";

function example() {
  const data = createCompleteScenarioALabPack(time);
  const scenario = data.retainedBundle.scenario;
  const fields = { scenarioId: scenario.id, scenarioRevision: scenario.revision,
    scenarioGeneration: scenario.generation, scenarioContentHash: scenario.contentHash, createdAt: time };
  const report = sealScenarioFoundryArtifact({ ...fields, kind: "report",
    id: data.retainedBundle.report.id,
    payload: { report: data.retainedBundle.report, reportHash: data.reportHash } });
  const pack = sealScenarioFoundryArtifact({ ...fields, kind: "package",
    id: data.pack.container.manifest.id,
    payload: { pack: data.pack, scenarioContentHash: scenario.contentHash } });
  return { data, scenario, report, pack };
}

describe("Scenario Foundry verified downloads", () => {
  it("uses bounded exact retained report content", () => {
    const { data, scenario, report } = example();
    const source = { activeScenario: scenario, artifacts: [report] };
    const rendered = renderEvidenceReportJson(data.retainedBundle.report);
    expect(retainedReportDownload(source)).toEqual({
      filename: rendered.filename, content: rendered.content, mimeType: rendered.mimeType,
    });
    expect(retainedLabPackDownload(source)).toBeNull();
  });

  it("returns the originally serialized complete Lab Pack without regenerating it", () => {
    const { data, scenario, report, pack } = example();
    expect(retainedLabPackDownload({ activeScenario: scenario, artifacts: [report, pack] }))
      .toEqual({ filename: data.pack.filename, content: data.pack.text, mimeType: "application/json" });
  });

  it("refuses unavailable, stale, modified report or altered Lab Pack bytes", () => {
    const { scenario, report, pack } = example();
    const source = { activeScenario: scenario, artifacts: [report, pack] };
    expect(latestExactArtifact({ ...source, activeScenario: null }, "report")).toBeNull();
    expect(latestExactArtifact({ ...source, activeScenario: {
      ...scenario, contentHash: "fnv1a32:00000000" } }, "package")).toBeNull();
    expect(() => retainedReportDownload({ ...source, artifacts: [{ ...report,
      payload: { ...(report.payload as Record<string, unknown>), reportHash: "fnv1a32:00000000" } }]
    })).toThrow(/content hash/);
    const full = (pack.payload as { pack: { text: string } }).pack;
    expect(() => retainedLabPackDownload({ ...source, artifacts: [{ ...pack,
      payload: { ...(pack.payload as Record<string, unknown>),
        pack: { ...(pack.payload as { pack: Record<string, unknown> }).pack, text: full.text + " " } }
    }] })).toThrow(/canonical manifest/);
  });
});
