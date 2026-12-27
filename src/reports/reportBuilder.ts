import { unitContextHash, validateUnitContext, type UnitContext } from "../units";
import {
  EVIDENCE_REPORT_SCHEMA_VERSION,
  EVIDENCE_REPORT_SCOPE,
  validateEvidenceReportDocument,
  type EvidenceReportDocument,
  type EvidenceReportItem,
  type EvidenceReportReference,
} from "./reportDocument";

export interface EvidenceExtractionAdapter<T> {
  readonly reference: EvidenceReportReference;
  /**
   * The domain-owned authority seam. The report builder never accepts a
   * caller-declared document id, version, or hash without deriving the same
   * values from the exact source that passed this validator.
   */
  readonly authority: {
    readonly validate: (source: unknown) =>
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly error: string };
    readonly documentId: (source: T) => string;
    readonly version: (source: T) => string;
    readonly hash: (source: T) => string;
  };
  readonly extract: (source: T) => readonly EvidenceReportItem[];
}

export interface BuildEvidenceReportInput {
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly unitContext: UnitContext;
  readonly methods: readonly string[];
  readonly assumptions: readonly string[];
  readonly limitations: readonly string[];
}

/**
 * Adapts an already-validated domain document into report evidence without
 * coupling reports to a store or adding a second scientific interpretation.
 */
export function buildEvidenceReport<T>(
  input: BuildEvidenceReportInput,
  sources: readonly { readonly source: T; readonly adapter: EvidenceExtractionAdapter<T> }[],
): EvidenceReportDocument {
  const units = validateUnitContext(input.unitContext);
  if (!units.ok) throw new Error(units.error);
  const authorized = sources.map(({ source, adapter }, index) => {
    const validated = adapter.authority.validate(source);
    if (!validated.ok) {
      throw new Error(`Evidence source ${index} failed its authoritative validator: ${validated.error}`);
    }
    const authoritativeSource = cloneSource(validated.value);
    const derived = {
      documentId: adapter.authority.documentId(authoritativeSource),
      version: adapter.authority.version(authoritativeSource),
      hash: adapter.authority.hash(authoritativeSource),
    };
    if (adapter.reference.documentId !== derived.documentId ||
        adapter.reference.version !== derived.version || adapter.reference.hash !== derived.hash) {
      throw new Error(`Evidence reference '${adapter.reference.id}' does not match its exact validated source identity, version, and hash.`);
    }
    return {
      reference: { ...adapter.reference },
      evidence: adapter.extract(cloneSource(authoritativeSource)),
    };
  });
  const references = authorized.map(({ reference }) => reference);
  const evidence = authorized.flatMap(({ evidence: items }) => items);
  const validation = validateEvidenceReportDocument({
    schemaVersion: EVIDENCE_REPORT_SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    createdAt: input.createdAt,
    unitContext: units.value,
    unitContextHash: unitContextHash(units.value),
    scope: EVIDENCE_REPORT_SCOPE,
    methods: [...input.methods],
    assumptions: [...input.assumptions],
    limitations: [...input.limitations],
    references,
    evidence,
  });
  if (!validation.ok) throw new Error(validation.error);
  return validation.value;
}

function cloneSource<T>(source: T): T {
  try {
    return structuredClone(source);
  } catch {
    throw new Error("Evidence source must be a structured-cloneable validated document.");
  }
}
