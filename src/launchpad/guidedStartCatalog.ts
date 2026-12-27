import { createBuiltInScenarioGuidedBookDrafts } from "../curriculum/scenarioGuidedBooks";
import { createGuidedHohmannEvidenceReference } from "../labbooks/guidedHohmannEvidence";
import { createGuidedLabBook } from "../labbooks/guidedLabs";
import { hashLabBookDocument } from "../labbooks/labBook";
import { hashCanonical } from "../simulation/replay";
import { BUILT_IN_SCENARIO_TEMPLATES } from "../scenarios/templates";
import { SI_UNIT_CONTEXT } from "../units";

export const GUIDED_START_SCHEMA_VERSION = 1 as const;

export interface GuidedStartDescriptor {
  readonly schemaVersion: typeof GUIDED_START_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly sourceKind: "scenario-template" | "lab-book";
  readonly sourceId: string;
  readonly sourceVersion: string;
  readonly sourceHash: string;
  readonly commandId: string;
  readonly immutable: true;
  readonly descriptorHash: string;
}

const BUILT_IN_TIMESTAMP = "2026-08-24T18:00:00.000Z";

export function createGuidedStartCatalog(): readonly GuidedStartDescriptor[] {
  const templates = BUILT_IN_SCENARIO_TEMPLATES.map((template) => seal({
    schemaVersion: GUIDED_START_SCHEMA_VERSION,
    id: `guided-start:${template.id.slice("template:".length)}`,
    title: template.title,
    summary: template.summary,
    sourceKind: "scenario-template" as const,
    sourceId: template.id,
    sourceVersion: String(template.version),
    sourceHash: template.definitionHash,
    commandId: "launchpad.clone-qualified-template",
    immutable: true as const,
  }));
  const missionControlBook = createGuidedLabBook({
    guidedLabId: "guided:hohmann-transfer-v1",
    bookId: "book-guided-hohmann",
    unitContext: SI_UNIT_CONTEXT,
    evidenceReference: createGuidedHohmannEvidenceReference(),
    timestamp: "2026-08-16T00:00:00.000Z",
  });
  const books = [missionControlBook, ...createBuiltInScenarioGuidedBookDrafts(BUILT_IN_TIMESTAMP)].map((book) => seal({
    schemaVersion: GUIDED_START_SCHEMA_VERSION,
    id: `guided-start:book:${book.id.replaceAll(":", "-")}`,
    title: book.title,
    summary: "Begin through the real published-book and independent learner-progress engine.",
    sourceKind: "lab-book" as const,
    sourceId: book.id,
    sourceVersion: String(book.revision),
    sourceHash: hashLabBookDocument(book),
    commandId: "launchpad.begin-guided-book",
    immutable: true as const,
  }));
  return [...templates, ...books].sort((left, right) => left.id.localeCompare(right.id));
}

export function resolveGuidedStart(
  catalog: readonly GuidedStartDescriptor[],
  id: string,
  expectedHash: string,
): GuidedStartDescriptor | null {
  const candidate = catalog.find((entry) => entry.id === id && entry.sourceHash === expectedHash);
  return candidate && validateGuidedStart(candidate) ? structuredClone(candidate) : null;
}

export function validateGuidedStart(value: unknown): value is GuidedStartDescriptor {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "summary", "sourceKind", "sourceId", "sourceVersion",
    "sourceHash", "commandId", "immutable", "descriptorHash",
  ]) || value.schemaVersion !== GUIDED_START_SCHEMA_VERSION || value.immutable !== true ||
      !["scenario-template", "lab-book"].includes(String(value.sourceKind))) return false;
  for (const field of ["id", "title", "summary", "sourceId", "sourceVersion", "sourceHash", "commandId", "descriptorHash"] as const) {
    if (typeof value[field] !== "string" || value[field].length === 0 || value[field].length > 2_048) return false;
  }
  return seal(withoutHash(value as unknown as GuidedStartDescriptor)).descriptorHash === value.descriptorHash;
}

function seal(value: Omit<GuidedStartDescriptor, "descriptorHash">): GuidedStartDescriptor {
  return { ...value, descriptorHash: hashCanonical({ version: "physics-sandbox-os.guided-start/1", descriptor: value }) };
}

function withoutHash(value: GuidedStartDescriptor): Omit<GuidedStartDescriptor, "descriptorHash"> {
  const { descriptorHash, ...descriptor } = structuredClone(value);
  void descriptorHash;
  return descriptor;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}
