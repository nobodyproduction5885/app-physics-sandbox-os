import { hashMissionDefinition } from "../missions/model";
import { validateScenarioDocument, type ScenarioDocument } from "../scenarios";
import { hashCanonical } from "../simulation/replay";
import {
  EVIDENCE_REPORT_SCHEMA_VERSION,
  EVIDENCE_REPORT_SCOPE,
  validateEvidenceReportDocument,
  type EvidenceReliability,
  type EvidenceReportCategory,
  type EvidenceReportDocument,
  type EvidenceReportItem,
  type EvidenceReportReferenceKind,
  type EvidenceSourceLocator,
} from "./reportDocument";

export const SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION = 1 as const;
export const MAX_SCENARIO_REPORT_LAYOUT_ROWS = 64;
export const MAX_SCENARIO_REPORT_SOURCES = 64;

export type ScenarioReportSourceKind =
  | "scenario"
  | "mission-plan"
  | "maneuver-timeline"
  | "execution"
  | "replay"
  | "checkpoint"
  | "branch"
  | "comparison"
  | "uncertainty"
  | "optimization"
  | "candidate-promotion"
  | "labscript"
  | "report-layout"
  | "report"
  | "book"
  | "package"
  | "catalog-entry";

export type ScenarioReportSelector =
  | "scientific-definition"
  | "assumptions"
  | "limitations"
  | "body-mass-series"
  | "mission-definition"
  | "maneuver-timeline"
  | "retained-payload"
  | "unavailable";

export interface ScenarioReportLayoutRow {
  readonly id: string;
  readonly order: number;
  readonly category: EvidenceReportCategory;
  readonly label: string;
  readonly sourceId: string;
  readonly expectedSourceKind: ScenarioReportSourceKind;
  readonly selector: ScenarioReportSelector;
  readonly unitId: string | null;
  readonly required: boolean;
}

export interface ScenarioReportLayoutDocument {
  readonly schemaVersion: typeof SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION;
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly rows: readonly ScenarioReportLayoutRow[];
  readonly layoutHash: string;
}

export interface ScenarioReportRetainedSource {
  readonly id: string;
  readonly kind: ScenarioReportSourceKind;
  readonly documentId: string;
  readonly sourceHash: string;
  readonly version: string;
  readonly scenarioId: string;
  readonly scenarioRevision: number;
  readonly scenarioGeneration: number;
  readonly scenarioContentHash: string;
  readonly missionPlanId: string;
  readonly unitContextHash: string;
  readonly reliability: EvidenceReliability;
  readonly locator: EvidenceSourceLocator;
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
  readonly payload: unknown;
  readonly payloadHash: string;
}

export function createDefaultScenarioReportLayout(): ScenarioReportLayoutDocument {
  return createScenarioReportLayout({
    schemaVersion: SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION,
    id: "report-layout:scenario-evidence-v1",
    title: "Scenario retained evidence and reliability",
    version: 1,
    rows: [
      row("row:definition", 0, "state", "Scientific definition", "source:scenario", "scenario", "scientific-definition"),
      row("row:assumptions", 1, "constraint", "Declared assumptions", "source:scenario", "scenario", "assumptions"),
      row("row:limitations", 2, "constraint", "Declared limitations", "source:scenario", "scenario", "limitations"),
      row("row:body-masses", 3, "chart", "Bounded body-mass series", "source:scenario", "scenario", "body-mass-series"),
      row("row:mission-definition", 4, "state", "Mission definition", "source:mission-plan", "mission-plan", "mission-definition"),
      row("row:maneuver-timeline", 5, "maneuver", "Maneuver timeline", "source:maneuver-timeline", "maneuver-timeline", "maneuver-timeline"),
    ],
  });
}

export function createScenarioReportLayout(value: Omit<ScenarioReportLayoutDocument, "layoutHash">): ScenarioReportLayoutDocument {
  const layout = { ...value, rows: value.rows.map((candidate) => ({ ...candidate })), layoutHash: hashCanonical({ version: "scenario-foundry.report-layout/2", layout: value }) };
  validateScenarioReportLayout(layout);
  return layout;
}

export function validateScenarioReportLayout(value: ScenarioReportLayoutDocument): void {
  if (value.schemaVersion !== SCENARIO_REPORT_LAYOUT_SCHEMA_VERSION || !identifier(value.id) || !text(value.title, 240) ||
      !Number.isSafeInteger(value.version) || value.version < 1 || !Array.isArray(value.rows) || value.rows.length === 0 ||
      value.rows.length > MAX_SCENARIO_REPORT_LAYOUT_ROWS || value.rows.some((candidate, index) => !validRow(candidate, index)) ||
      new Set(value.rows.map((candidate) => candidate.id)).size !== value.rows.length) {
    throw new Error("Scenario report layout identity, bounds, ordering, or rows are invalid.");
  }
  const base = { ...value } as { layoutHash?: string };
  delete base.layoutHash;
  if (value.layoutHash !== hashCanonical({ version: "scenario-foundry.report-layout/2", layout: base })) {
    throw new Error("Scenario report layout hash does not match its exact retained-source rows.");
  }
}

export function createScenarioReportRetainedSource(
  value: Omit<ScenarioReportRetainedSource, "payloadHash">,
): ScenarioReportRetainedSource {
  const candidate = { ...value, payloadHash: hashCanonical({ version: "scenario-foundry.report-source-payload/1", payload: value.payload }) };
  validateRetainedSource(candidate);
  return structuredClone(candidate);
}

export function buildScenarioEvidenceReport(
  scenarioValue: ScenarioDocument,
  layoutValue: ScenarioReportLayoutDocument,
  input: {
    readonly id: string;
    readonly title: string;
    readonly createdAt: string;
    readonly expectedScenarioContentHash?: string;
    readonly sources?: readonly ScenarioReportRetainedSource[];
  },
): EvidenceReportDocument {
  const parsed = validateScenarioDocument(scenarioValue);
  if (!parsed.ok) throw new Error(parsed.error);
  const scenario = parsed.value;
  if (input.expectedScenarioContentHash !== undefined && input.expectedScenarioContentHash !== scenario.contentHash) {
    throw new Error("Scenario report layout refuses stale or incompatible Scenario source authority.");
  }
  validateScenarioReportLayout(layoutValue);
  const sources = [scenarioSource(scenario), missionSource(scenario), maneuverSource(scenario), ...(input.sources ?? [])];
  if (sources.length > MAX_SCENARIO_REPORT_SOURCES || new Set(sources.map((source) => source.id)).size !== sources.length) {
    throw new Error("Scenario report retained source identities are duplicate or exceed their bound.");
  }
  for (const source of sources) {
    validateRetainedSource(source);
    assertCompatibleSource(scenario, source);
  }
  const byId = new Map(sources.map((source) => [source.id, source]));
  const selected = layoutValue.rows.map((layoutRow) => {
    const source = byId.get(layoutRow.sourceId);
    if (!source) {
      if (layoutRow.required) throw new Error(`Scenario report required retained source '${layoutRow.sourceId}' is unavailable.`);
      return unavailableItem(layoutRow, scenario);
    }
    if (source.kind !== layoutRow.expectedSourceKind) {
      throw new Error(`Scenario report source '${source.id}' has mismatched kind or authority.`);
    }
    return evidenceItem(layoutRow, source, scenario);
  });
  const selectedIds = new Set(["source:scenario", ...layoutValue.rows.map((layoutRow) => layoutRow.sourceId)]);
  const references = sources.filter((source) => selectedIds.has(source.id)).map((source) => ({
    id: source.id,
    kind: reportReferenceKind(source.kind),
    documentId: source.documentId,
    hash: source.sourceHash,
    version: source.version,
  }));
  const candidate: EvidenceReportDocument = {
    schemaVersion: EVIDENCE_REPORT_SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    createdAt: input.createdAt,
    unitContext: scenario.missionPlan.unitContext,
    unitContextHash: scenario.missionPlan.unitContextHash,
    scope: EVIDENCE_REPORT_SCOPE,
    methods: [`Applied exact retained-source layout '${layoutValue.id}' (${layoutValue.layoutHash}).`],
    assumptions: [...scenario.assumptions],
    limitations: [...scenario.limitations, "No operational or certification claim is made."],
    references,
    evidence: selected,
  };
  const validated = validateEvidenceReportDocument(candidate);
  if (!validated.ok) throw new Error(validated.error);
  return validated.value;
}

function scenarioSource(scenario: ScenarioDocument): ScenarioReportRetainedSource {
  return createScenarioReportRetainedSource({
    ...sourceAuthority(scenario), id: "source:scenario", kind: "scenario", documentId: scenario.id,
    sourceHash: scenario.contentHash, version: `scenario/${scenario.schemaVersion}`, reliability: "exact-discrete-state",
    locator: locator(scenario), assumptions: scenario.assumptions, limitations: scenario.limitations, payload: scenario,
  });
}

function missionSource(scenario: ScenarioDocument): ScenarioReportRetainedSource {
  return createScenarioReportRetainedSource({
    ...sourceAuthority(scenario), id: "source:mission-plan", kind: "mission-plan", documentId: scenario.missionPlan.id,
    sourceHash: hashMissionDefinition(scenario.missionPlan), version: `mission-plan/${scenario.missionPlan.schemaVersion}`,
    reliability: "exact-discrete-state", locator: locator(scenario), assumptions: scenario.assumptions,
    limitations: scenario.limitations, payload: scenario.missionPlan,
  });
}

function maneuverSource(scenario: ScenarioDocument): ScenarioReportRetainedSource {
  return createScenarioReportRetainedSource({
    ...sourceAuthority(scenario), id: "source:maneuver-timeline", kind: "maneuver-timeline",
    documentId: `${scenario.missionPlan.id}:maneuvers`, sourceHash: hashCanonical({ version: "scenario-foundry.maneuver-timeline/1", maneuvers: scenario.missionPlan.maneuvers }),
    version: "scenario-maneuver-timeline/1", reliability: "exact-discrete-state", locator: locator(scenario),
    assumptions: scenario.assumptions, limitations: scenario.limitations, payload: scenario.missionPlan.maneuvers,
  });
}

function evidenceItem(layoutRow: ScenarioReportLayoutRow, source: ScenarioReportRetainedSource, scenario: ScenarioDocument): EvidenceReportItem {
  const bodyMasses = scenario.missionPlan.baseline.snapshot.bodies.map((body) => ({ id: body.id, mass: body.mass }));
  let value: unknown;
  if (layoutRow.selector === "scientific-definition") value = scenario.scientificDefinitionHash;
  else if (layoutRow.selector === "assumptions") value = scenario.assumptions.join("\n");
  else if (layoutRow.selector === "limitations") value = scenario.limitations.join("\n");
  else if (layoutRow.selector === "body-mass-series") value = representative(bodyMasses, "scenario-foundry.report-body-mass-series/1");
  else if (layoutRow.selector === "mission-definition") value = hashMissionDefinition(scenario.missionPlan);
  else if (layoutRow.selector === "maneuver-timeline") value = representative(scenario.missionPlan.maneuvers, "scenario-foundry.report-maneuver-series/1");
  else if (layoutRow.selector === "unavailable") value = "Unavailable by retained-source layout declaration.";
  else value = representativePayload(source.payload);
  return {
    id: layoutRow.id,
    category: layoutRow.category,
    label: layoutRow.label,
    value: { kind: "text", text: typeof value === "string" ? value : JSON.stringify(value) },
    reliability: layoutRow.selector === "unavailable" ? "unavailable" : source.reliability,
    sourceReferenceIds: [source.id],
    locator: structuredClone(source.locator),
    assumptions: [...source.assumptions],
    limitations: [...source.limitations],
  };
}

function unavailableItem(layoutRow: ScenarioReportLayoutRow, scenario: ScenarioDocument): EvidenceReportItem {
  return {
    id: layoutRow.id, category: layoutRow.category, label: layoutRow.label, value: { kind: "none" }, reliability: "unavailable",
    sourceReferenceIds: ["source:scenario"], locator: locator(scenario), assumptions: [...scenario.assumptions],
    limitations: [...scenario.limitations, `Retained source '${layoutRow.sourceId}' is unavailable.`],
  };
}

function sourceAuthority(scenario: ScenarioDocument) {
  return {
    scenarioId: scenario.id, scenarioRevision: scenario.revision, scenarioGeneration: scenario.generation,
    scenarioContentHash: scenario.contentHash, missionPlanId: scenario.missionPlan.id,
    unitContextHash: scenario.missionPlan.unitContextHash,
  };
}

function assertCompatibleSource(scenario: ScenarioDocument, source: ScenarioReportRetainedSource): void {
  if (source.scenarioId !== scenario.id || source.scenarioRevision !== scenario.revision ||
      source.scenarioGeneration !== scenario.generation || source.scenarioContentHash !== scenario.contentHash ||
      source.missionPlanId !== scenario.missionPlan.id || source.unitContextHash !== scenario.missionPlan.unitContextHash) {
    throw new Error(`Scenario report source '${source.id}' is stale, forged, unavailable, or mismatched.`);
  }
}

function validateRetainedSource(value: ScenarioReportRetainedSource): void {
  const checks: Readonly<Record<string, boolean>> = {
    id: identifier(value.id), kind: SOURCE_KINDS.includes(value.kind), documentId: identifier(value.documentId),
    sourceHash: hash(value.sourceHash), version: text(value.version, 160), scenarioId: identifier(value.scenarioId),
    scenarioRevision: Number.isSafeInteger(value.scenarioRevision), scenarioGeneration: Number.isSafeInteger(value.scenarioGeneration),
    scenarioContentHash: hash(value.scenarioContentHash), missionPlanId: identifier(value.missionPlanId),
    unitContextHash: identifier(value.unitContextHash), reliability: RELIABILITIES.includes(value.reliability),
    payloadHash: hash(value.payloadHash) && value.payloadHash === hashCanonical({ version: "scenario-foundry.report-source-payload/1", payload: value.payload }),
    assumptions: Array.isArray(value.assumptions), limitations: Array.isArray(value.limitations),
  };
  const invalid = Object.entries(checks).filter(([, valid]) => !valid).map(([name]) => name);
  if (invalid.length > 0) throw new Error(`Scenario report retained source is malformed, forged, or unbounded (${invalid.join(", ")}).`);
}

function validRow(value: ScenarioReportLayoutRow, index: number): boolean {
  return identifier(value.id) && value.order === index && CATEGORIES.includes(value.category) && text(value.label, 240) &&
    identifier(value.sourceId) && SOURCE_KINDS.includes(value.expectedSourceKind) && SELECTORS.includes(value.selector) &&
    (value.unitId === null || identifier(value.unitId)) && typeof value.required === "boolean";
}

function row(id: string, order: number, category: EvidenceReportCategory, label: string, sourceId: string,
  expectedSourceKind: ScenarioReportSourceKind, selector: ScenarioReportSelector): ScenarioReportLayoutRow {
  return { id, order, category, label, sourceId, expectedSourceKind, selector, unitId: null, required: true };
}

function locator(scenario: ScenarioDocument): EvidenceSourceLocator {
  return { simulationTime: null, coreStep: null, executionId: null, eventId: null, maneuverId: null,
    bodyIds: scenario.missionPlan.baseline.snapshot.bodies.map((body) => body.id).slice(0, 32) };
}

function representative<T>(rows: readonly T[], version: string) {
  return { fullSourceHash: hashCanonical({ version, rows }), totalRows: rows.length,
    representativeRows: rows.length <= 16 ? rows : [...rows.slice(0, 8), ...rows.slice(-8)] };
}

function representativePayload(payload: unknown): unknown {
  if (Array.isArray(payload)) return representative(payload, "scenario-foundry.report-retained-payload/1");
  const serialized = JSON.stringify(payload);
  if (serialized.length > 12_000) {
    return {
      fullSourceHash: hashCanonical({ version: "scenario-foundry.report-retained-payload/1", payload }),
      byteLength: new TextEncoder().encode(serialized).byteLength,
      representativePrefix: serialized.slice(0, 8_000),
      projection: "bounded-prefix-only",
    };
  }
  return payload;
}

function reportReferenceKind(kind: ScenarioReportSourceKind): EvidenceReportReferenceKind {
  const mapping: Record<ScenarioReportSourceKind, EvidenceReportReferenceKind> = {
    scenario: "scenario", "mission-plan": "mission-plan", "maneuver-timeline": "timeline", execution: "scenario-execution",
    replay: "replay", checkpoint: "checkpoint", branch: "branch", comparison: "comparison", uncertainty: "uncertainty",
    optimization: "optimization", "candidate-promotion": "promotion", labscript: "labscript", "report-layout": "report-layout",
    report: "evidence-report", book: "lab-book", package: "lab-pack", "catalog-entry": "catalog-entry",
  };
  return mapping[kind];
}

function identifier(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+/-]{0,239}$/u.test(value); }
function hash(value: unknown): value is string { return typeof value === "string" && /^fnv1a32:[0-9a-f]{8}$/u.test(value); }
function text(value: unknown, maximum: number): value is string { return typeof value === "string" && value.trim().length > 0 && value.length <= maximum; }

const SOURCE_KINDS: readonly ScenarioReportSourceKind[] = ["scenario", "mission-plan", "maneuver-timeline", "execution", "replay", "checkpoint", "branch", "comparison", "uncertainty", "optimization", "candidate-promotion", "labscript", "report-layout", "report", "book", "package", "catalog-entry"];
const SELECTORS: readonly ScenarioReportSelector[] = ["scientific-definition", "assumptions", "limitations", "body-mass-series", "mission-definition", "maneuver-timeline", "retained-payload", "unavailable"];
const CATEGORIES: readonly EvidenceReportCategory[] = ["state", "maneuver", "prediction", "execution", "constraint", "event", "chart"];
const RELIABILITIES: readonly EvidenceReliability[] = ["exact-discrete-state", "numerical-estimate", "analytical-estimate", "outside-reliable-conditions", "unavailable"];
