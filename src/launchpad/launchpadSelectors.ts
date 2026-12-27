import type { LaunchpadDocumentProjection, LaunchpadModel } from "./launchpadModel";

export function launchpadAction(model: LaunchpadModel, id: string) {
  return model.actions.find((action) => action.id === id) ?? null;
}

export function launchpadPrimaryDocuments(model: LaunchpadModel): readonly LaunchpadDocumentProjection[] {
  const values = [...model.pins, ...model.recents];
  const seen = new Set<string>();
  return values.filter((document) => {
    if (seen.has(document.documentKey)) return false;
    seen.add(document.documentKey);
    return true;
  });
}
