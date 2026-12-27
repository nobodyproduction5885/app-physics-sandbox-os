import { describe, expect, it } from "vitest";
import { createCustomOrbitalTransferScenario } from "../scenarios/fixtures";
import { createScenarioRepository } from "../scenarios/persistence";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import {
  rebuildScenarioCatalog,
  scenarioCatalogEntryFromLibrary,
  scenarioCatalogEntryFromTemplate,
} from "./scenarioCatalog";
import {
  createScenarioCatalogOrganization,
  organizedScenarioCatalogEntries,
  planScenarioCatalogAuthorityAction,
  reconcileScenarioCatalogOrganization,
  updateScenarioCatalogOrganization,
  validateScenarioCatalogOrganization,
} from "./scenarioCatalogOrganization";

const TIME = "2026-08-24T22:00:00.000Z";

async function fixture() {
  const repository = createScenarioRepository();
  await repository.save(createCustomOrbitalTransferScenario(), null, null);
  return rebuildScenarioCatalog({
    id: "catalog:organized",
    sourceGeneration: 1,
    rebuiltAt: TIME,
    candidates: [
      ...(await repository.descriptors()).map(scenarioCatalogEntryFromLibrary),
      ...BUILT_IN_SCENARIO_TEMPLATES.map(scenarioCatalogEntryFromTemplate),
    ],
  }).catalog;
}

describe("Scenario Catalog organization", () => {
  it("keeps deterministic pins, recents, archive, collections, and stale-revision refusal separate from authority", async () => {
    const catalog = await fixture();
    const scenarioKey = catalog.entries.find((entry) => entry.kind === "scenario")!.key;
    const templateKey = catalog.entries.find((entry) => entry.kind === "scenario-template")!.key;
    let state = createScenarioCatalogOrganization(catalog, { id: "catalog-organization:profile-a", updatedAt: TIME });
    state = updateScenarioCatalogOrganization(catalog, state, { type: "pin", key: scenarioKey }, 0, "2026-08-24T22:01:00.000Z");
    state = updateScenarioCatalogOrganization(catalog, state, { type: "touch-recent", key: templateKey }, 1, "2026-08-24T22:02:00.000Z");
    state = updateScenarioCatalogOrganization(catalog, state, { type: "create-collection", id: "collection:flight", title: "Flight studies" }, 2, "2026-08-24T22:03:00.000Z");
    state = updateScenarioCatalogOrganization(catalog, state, { type: "add-to-collection", id: "collection:flight", key: scenarioKey }, 3, "2026-08-24T22:04:00.000Z");
    state = updateScenarioCatalogOrganization(catalog, state, { type: "archive", key: scenarioKey }, 4, "2026-08-24T22:05:00.000Z");
    expect(organizedScenarioCatalogEntries(catalog, state, { collectionId: "collection:flight" })).toEqual([]);
    expect(organizedScenarioCatalogEntries(catalog, state, { collectionId: "collection:flight", includeArchived: true })).toHaveLength(1);
    expect(organizedScenarioCatalogEntries(catalog, state, { sort: "recent" })[0].key).toBe(templateKey);
    expect(() => updateScenarioCatalogOrganization(catalog, state, { type: "restore", key: scenarioKey }, 0, TIME)).toThrow(/revision conflict/u);
    validateScenarioCatalogOrganization(state, catalog);
  });

  it("plans safe authority actions and reconciles organization after a derived rebuild", async () => {
    const catalog = await fixture();
    const scenario = catalog.entries.find((entry) => entry.kind === "scenario")!;
    const template = catalog.entries.find((entry) => entry.kind === "scenario-template")!;
    expect(planScenarioCatalogAuthorityAction(catalog, scenario.key, "duplicate", "scenario:duplicate")).toMatchObject({ sourceHash: scenario.contentHash, targetDocumentId: "scenario:duplicate" });
    expect(planScenarioCatalogAuthorityAction(catalog, scenario.key, "recoverable-delete", null)).toMatchObject({ action: "recoverable-delete", sourceRevision: scenario.revision });
    expect(() => planScenarioCatalogAuthorityAction(catalog, template.key, "recoverable-delete", null)).toThrow(/immutable/iu);

    let state = createScenarioCatalogOrganization(catalog, { id: "catalog-organization:profile-b", updatedAt: TIME });
    state = updateScenarioCatalogOrganization(catalog, state, { type: "pin", key: scenario.key }, 0, "2026-08-24T22:01:00.000Z");
    const rebuilt = rebuildScenarioCatalog({
      id: catalog.id,
      sourceGeneration: 2,
      rebuiltAt: "2026-08-24T22:02:00.000Z",
      candidates: catalog.entries.filter((entry) => entry.key !== scenario.key),
    }).catalog;
    const reconciled = reconcileScenarioCatalogOrganization(rebuilt, state, "2026-08-24T22:03:00.000Z");
    expect(reconciled.pinnedKeys).toEqual([]);
    expect(reconciled.catalogHash).toBe(rebuilt.catalogHash);
  });
});
