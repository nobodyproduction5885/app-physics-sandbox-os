import { hashCanonical } from "../simulation/replay";
import {
  byteLength,
  canonicalJson,
  cloneJson,
  parseBoundedJson,
  validateBoundedJsonValue,
  type JsonValue,
} from "./canonicalize";
import {
  LAB_PACK_INTEGRITY_ALGORITHM,
  LAB_PACK_SCHEMA_VERSION,
  validateLabPackManifest,
  type LabPackContainer,
  type LabPackManifest,
  type LabPackValidationResult,
} from "./manifest";

export function hashLabPackDocument(value: unknown): string {
  const validation = validateBoundedJsonValue(value);
  if (!validation.ok) throw new Error(validation.error);
  return hashCanonical({ version: LAB_PACK_INTEGRITY_ALGORITHM, document: validation.value });
}

export function hashLabPackContainer(
  container: Omit<LabPackContainer, "manifest"> & {
    readonly manifest: Omit<LabPackManifest, "packHash"> & { readonly packHash?: string };
  },
): string {
  const { packHash, ...manifest } = container.manifest;
  void packHash;
  return hashCanonical({
    version: LAB_PACK_INTEGRITY_ALGORITHM,
    schemaVersion: container.schemaVersion,
    manifest,
    documents: orderedDocumentRecord(container.documents),
  });
}

export function validateLabPackContainer(value: unknown): LabPackValidationResult<LabPackContainer> {
  if (!isRecord(value) || !exactKeys(value, ["schemaVersion", "manifest", "documents"]) ||
      value.schemaVersion !== LAB_PACK_SCHEMA_VERSION || !isRecord(value.documents)) {
    return failure("Lab Pack container must contain exactly its supported schemaVersion, manifest, and documents.");
  }
  const manifest = validateLabPackManifest(value.manifest);
  if (!manifest.ok) return manifest;
  const documentValidation = validateBoundedJsonValue(value.documents);
  if (!documentValidation.ok || !isRecord(documentValidation.value)) {
    return failure(documentValidation.ok ? "Lab Pack documents must be a path-keyed object." : documentValidation.error);
  }
  const documents = documentValidation.value as Readonly<Record<string, JsonValue>>;
  const paths = Object.keys(documents).sort();
  const manifestPaths = manifest.value.entries.map((entry) => entry.path).sort();
  if (paths.length !== manifestPaths.length || paths.some((path, index) => path !== manifestPaths[index])) {
    return failure("Lab Pack manifest inventory does not exactly match its document paths.");
  }
  for (const entry of manifest.value.entries) {
    const document = documents[entry.path];
    if (document === undefined) return failure(`Lab Pack document '${entry.path}' is missing.`);
    const canonical = canonicalJson(document);
    if (byteLength(canonical) !== entry.byteLength) {
      return failure(`Lab Pack document '${entry.path}' byte length does not match its manifest.`);
    }
    if (hashLabPackDocument(document) !== entry.contentHash) {
      return failure(`Lab Pack document '${entry.path}' integrity hash does not match its manifest.`);
    }
    if (!isRecord(document) || document.schemaVersion !== entry.schemaVersion) {
      return failure(`Lab Pack document '${entry.path}' schemaVersion does not match its inventory entry.`);
    }
    const documentId = typeof document.id === "string" ? document.id : null;
    if (documentId !== entry.documentId) {
      return failure(`Lab Pack document '${entry.path}' id does not match its inventory entry.`);
    }
  }
  const container: LabPackContainer = {
    schemaVersion: LAB_PACK_SCHEMA_VERSION,
    manifest: manifest.value,
    documents: orderedDocumentRecord(documents),
  };
  if (hashLabPackContainer(container) !== manifest.value.packHash) {
    return failure("Lab Pack aggregate integrity hash does not match its manifest and canonical documents.");
  }
  return { ok: true, value: cloneJson(container) };
}

export function parseLabPackText(text: string): LabPackValidationResult<LabPackContainer> {
  const parsed = parseBoundedJson(text);
  return parsed.ok ? validateLabPackContainer(parsed.value) : parsed;
}

export function serializeLabPack(container: LabPackContainer): string {
  const validation = validateLabPackContainer(container);
  if (!validation.ok) throw new Error(validation.error);
  return canonicalJson(validation.value);
}

function orderedDocumentRecord(
  documents: Readonly<Record<string, JsonValue>>,
): Readonly<Record<string, JsonValue>> {
  return Object.fromEntries(Object.keys(documents).sort().map((path) => [path, documents[path]]));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sortedExpected = [...expected].sort();
  return actual.length === sortedExpected.length && actual.every((key, index) => key === sortedExpected[index]);
}

function failure<T>(error: string): LabPackValidationResult<T> {
  return { ok: false, error };
}
