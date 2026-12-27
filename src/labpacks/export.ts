import { byteLength, canonicalJson, cloneJson, type JsonValue } from "./canonicalize";
import type { LabPackDocumentAdapter } from "./adapters";
import { hashLabPackContainer, hashLabPackDocument, serializeLabPack } from "./integrity";
import {
  LAB_PACK_INTEGRITY_ALGORITHM,
  LAB_PACK_INTEGRITY_DISCLAIMER,
  LAB_PACK_MANIFEST_SCHEMA_VERSION,
  LAB_PACK_SCHEMA_VERSION,
  MAX_LAB_PACK_DOCUMENTS,
  deterministicLabPackPath,
  type LabPackContainer,
  type LabPackDocumentKind,
  type LabPackManifestEntry,
} from "./manifest";

export interface LabPackExportDocument<T = unknown> {
  readonly kind: LabPackDocumentKind;
  readonly document: T;
  readonly adapter: LabPackDocumentAdapter<T>;
}

export interface LabPackExportResult {
  readonly filename: string;
  readonly container: LabPackContainer;
  readonly text: string;
}

export function exportLabPack(input: {
  readonly id: string;
  readonly title: string;
  readonly packVersion: string;
  readonly createdAt: string;
  readonly minimumApplicationVersion: string;
  readonly documents: readonly LabPackExportDocument[];
}): LabPackExportResult {
  if (input.documents.length === 0 || input.documents.length > MAX_LAB_PACK_DOCUMENTS) {
    throw new Error(`Lab Pack export requires 1-${MAX_LAB_PACK_DOCUMENTS} documents.`);
  }
  const documents: Record<string, JsonValue> = Object.create(null) as Record<string, JsonValue>;
  const entryDrafts: Array<Omit<LabPackManifestEntry, "id">> = [];
  const identities = new Set<string>();
  for (const source of input.documents) {
    if (source.adapter.kind !== source.kind) throw new Error(`Lab Pack adapter kind does not match '${source.kind}'.`);
    const validation = source.adapter.validate(source.document);
    if (!validation.ok) throw new Error(validation.error);
    const documentId = source.adapter.documentId(validation.value);
    const identity = `${source.kind}:${documentId}`;
    if (identities.has(identity)) throw new Error(`Lab Pack contains duplicate document identity '${identity}'.`);
    identities.add(identity);
    const document = cloneJson(validation.value as unknown as JsonValue);
    const contentHash = hashLabPackDocument(document);
    const path = deterministicLabPackPath(source.kind, documentId, contentHash);
    if (documents[path]) throw new Error(`Lab Pack deterministic path collision at '${path}'.`);
    const canonical = canonicalJson(document);
    documents[path] = document;
    entryDrafts.push({
      kind: source.kind,
      path,
      documentId,
      schemaVersion: source.adapter.currentSchemaVersion,
      mutability: source.adapter.mutability,
      contentHash,
      byteLength: byteLength(canonical),
    });
  }
  entryDrafts.sort((left, right) => left.path.localeCompare(right.path));
  const entries: LabPackManifestEntry[] = entryDrafts.map((entry, index) => ({
    ...entry,
    id: `entry:${index}:${entry.contentHash.slice(-8)}`,
  }));
  const manifestWithoutHash = {
    schemaVersion: LAB_PACK_MANIFEST_SCHEMA_VERSION,
    id: input.id,
    title: input.title,
    packVersion: input.packVersion,
    createdAt: input.createdAt,
    applicationId: "physics-sandbox-os" as const,
    minimumApplicationVersion: input.minimumApplicationVersion,
    integrity: {
      algorithm: LAB_PACK_INTEGRITY_ALGORITHM,
      scope: "manifest-and-canonical-documents" as const,
      disclaimer: LAB_PACK_INTEGRITY_DISCLAIMER,
    },
    entries,
  };
  const provisional = {
    schemaVersion: LAB_PACK_SCHEMA_VERSION,
    manifest: manifestWithoutHash,
    documents,
  };
  const container: LabPackContainer = {
    ...provisional,
    manifest: { ...manifestWithoutHash, packHash: hashLabPackContainer(provisional) },
  };
  const text = serializeLabPack(container);
  return {
    filename: `${filenameSlug(input.title)}-${input.id.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.pslab`,
    container,
    text,
  };
}

function filenameSlug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "physics-lab";
}
