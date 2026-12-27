import { EARTH_MISSION_UNIT_CONTEXT } from "../missions/ui";
import { unitContextHash } from "../units";
import { createLabScriptEditorDocument, type LabScriptEditorDocument } from "./editorModel";

export const MISSION_CONTROL_BUILT_IN_LABSCRIPT_ID = "mission-control-script-editor";

export const DEFAULT_MISSION_CONTROL_SCRIPT = `# Atomic qualified Mission Control preparation
labscript 1;
units {action: "use", contextId: "${EARTH_MISSION_UNIT_CONTEXT.id}", contextHash: "${unitContextHash(EARTH_MISSION_UNIT_CONTEXT)}"};
body {action: "create", id: "mission-probe", definition: {mass: 1, fixed: false}};
run {duration: 10, seed: 42};
checkpoint {id: "after-run", label: "After deterministic run"};
assert {path: "commandCount", operator: "equals", value: 4};
report {id: "report-1", format: "json"};
`;

export function createQualifiedBuiltInLabScript(): LabScriptEditorDocument {
  return createLabScriptEditorDocument(MISSION_CONTROL_BUILT_IN_LABSCRIPT_ID, DEFAULT_MISSION_CONTROL_SCRIPT);
}
