import {
  SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION,
  validateScenarioFoundryRetainedDocument,
  type ScenarioFoundryRetainedDocument,
} from "../orchestration/scenario/scenarioFoundryDocuments";
import type { LabPackDocumentAdapter } from "./adapters";

/**
 * A portable immutable snapshot of one exact retained Scenario authority.
 * The document's own mutability remains explicit inside the validated payload;
 * import never turns the portable snapshot into live mutable authority implicitly.
 */
export const scenarioAuthorityLabPackAdapter: LabPackDocumentAdapter<ScenarioFoundryRetainedDocument> = {
  kind: "scenario-authority",
  currentSchemaVersion: SCENARIO_FOUNDRY_RETAINED_DOCUMENT_SCHEMA_VERSION,
  mutability: "immutable",
  validate: (value) => {
    try {
      return { ok: true, value: validateScenarioFoundryRetainedDocument(value) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : "Scenario retained authority is invalid." };
    }
  },
  documentId: (value) => value.id,
  clone: (value) => validateScenarioFoundryRetainedDocument(value),
};
