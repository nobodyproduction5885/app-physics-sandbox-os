import { describe, expect, it } from "vitest";
import { createCustomOrbitalTransferScenario } from "../scenarios/fixtures";
import { createScenarioRepository } from "../scenarios/persistence";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import {
  rebuildScenarioCatalog,
  scenarioCatalogEntryFromLibrary,
  scenarioCatalogEntryFromTemplate,
  searchScenarioCatalog,
} from "./scenarioCatalog";

describe("Scenario Catalog", () => {
  it("rebuilds deterministically from authoritative repositories and immutable templates", async () => {
    const repository = createScenarioRepository();
    await repository.save(createCustomOrbitalTransferScenario(), null, null);
    const candidates = [
      ...(await repository.descriptors()).map(scenarioCatalogEntryFromLibrary),
      ...BUILT_IN_SCENARIO_TEMPLATES.map(scenarioCatalogEntryFromTemplate),
    ];
    const input = { id: "catalog:default", sourceGeneration: 1, rebuiltAt: "2026-08-24T21:00:00.000Z", candidates };
    const first = rebuildScenarioCatalog(input);
    const second = rebuildScenarioCatalog({ ...input, candidates: [...candidates].reverse() });
    expect(first.catalog).toEqual(second.catalog);
    expect(first.catalog.entries).toHaveLength(6);
    expect(searchScenarioCatalog(first.catalog, { query: "raising", kinds: ["scenario", "scenario-template"] })).toHaveLength(2);
  });

  it("isolates malformed derived entries without changing authoritative candidates", () => {
    const good = scenarioCatalogEntryFromTemplate(BUILT_IN_SCENARIO_TEMPLATES[0]);
    const sourceHash = JSON.stringify(good);
    const result = rebuildScenarioCatalog({
      id: "catalog:recovery",
      sourceGeneration: 2,
      rebuiltAt: "2026-08-24T21:01:00.000Z",
      candidates: [good, { ...good, surprise: true }],
    });
    expect(result.catalog.entries).toHaveLength(1);
    expect(result.issues).toHaveLength(1);
    expect(JSON.stringify(good)).toBe(sourceHash);
  });
});
