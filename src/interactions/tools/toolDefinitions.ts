export const LAB_TOOL_IDS = [
  "select",
  "create",
  "impulse",
  "measure",
  "pan"
] as const;

export type LabToolId = (typeof LAB_TOOL_IDS)[number];

export interface LabToolDefinition {
  id: LabToolId;
  label: string;
  shortcut: string;
  description: string;
  cursor: CSSStyleDeclaration["cursor"];
}

export const LAB_TOOLS: Readonly<Record<LabToolId, LabToolDefinition>> = {
  select: {
    id: "select",
    label: "Select",
    shortcut: "V",
    description: "Select bodies, drag a paused selection, or draw a selection rectangle.",
    cursor: "default"
  },
  create: {
    id: "create",
    label: "Create",
    shortcut: "C",
    description: "Drag from empty space to create a body with an initial velocity.",
    cursor: "crosshair"
  },
  impulse: {
    id: "impulse",
    label: "Impulse",
    shortcut: "I",
    description: "Drag from a body to apply one instantaneous impulse.",
    cursor: "crosshair"
  },
  measure: {
    id: "measure",
    label: "Measure",
    shortcut: "M",
    description: "Drag between world points to show a persistent distance ruler.",
    cursor: "crosshair"
  },
  pan: {
    id: "pan",
    label: "Pan",
    shortcut: "H",
    description: "Drag the camera without changing the simulation.",
    cursor: "grab"
  }
};

const TOOL_BY_CODE: Readonly<Record<string, LabToolId | undefined>> = {
  KeyV: "select",
  KeyC: "create",
  KeyI: "impulse",
  KeyM: "measure",
  KeyH: "pan"
};

export function toolFromKeyboardEvent(event: Pick<KeyboardEvent, "code" | "ctrlKey" | "metaKey" | "altKey">): LabToolId | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  return TOOL_BY_CODE[event.code] ?? null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}
