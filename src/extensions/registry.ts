import { hashCanonical } from "../simulation/replay";
import { evaluateExtensionDocument, validateExtensionDocument, type ExtensionDocument, type ExtensionDocumentEvaluation } from "./extensionDocument";
import type { ExtensionInputValue } from "./evaluation";

export const EXTENSION_REGISTRY_SCHEMA_VERSION = 1 as const;
export const MAX_EXTENSION_REGISTRY_ENTRIES = 256;

export interface DisabledExtension {
  readonly id: string;
  readonly reason: string;
}

export interface ExtensionRegistry {
  readonly schemaVersion: typeof EXTENSION_REGISTRY_SCHEMA_VERSION;
  readonly entries: readonly ExtensionDocument[];
  readonly disabled: readonly DisabledExtension[];
  readonly registryHash: string;
}

export type ExtensionRegistryValidationResult =
  | { readonly ok: true; readonly value: ExtensionRegistry }
  | { readonly ok: false; readonly error: string };

export function createExtensionRegistry(
  builtIns: readonly unknown[],
  imported: readonly unknown[],
): ExtensionRegistry {
  if (builtIns.length + imported.length > MAX_EXTENSION_REGISTRY_ENTRIES) throw new Error(`Extension registry exceeds ${MAX_EXTENSION_REGISTRY_ENTRIES} candidates.`);
  const enabled = new Map<string, ExtensionDocument>();
  const disabled: DisabledExtension[] = [];
  for (const candidate of builtIns) {
    const result = validateExtensionDocument(candidate);
    if (!result.ok || result.value.source.kind !== "built-in" || !result.value.id.startsWith("builtin.")) {
      throw new Error(result.ok ? "Built-in extension must use immutable builtin.* namespace and source kind." : result.error);
    }
    if (enabled.has(result.value.id)) throw new Error(`Duplicate built-in extension '${result.value.id}'.`);
    enabled.set(result.value.id, result.value);
  }
  const parsedImports: ExtensionDocument[] = [];
  for (const candidate of imported) {
    const result = validateExtensionDocument(candidate);
    const id = safeCandidateId(candidate);
    if (!result.ok) { disabled.push({ id, reason: result.error }); continue; }
    if (result.value.source.kind !== "imported" || result.value.id.startsWith("builtin.")) {
      disabled.push({ id: result.value.id, reason: "Imported extension cannot enter or replace the immutable built-in namespace." }); continue;
    }
    parsedImports.push(result.value);
  }
  const importedCounts = new Map<string, number>();
  for (const document of parsedImports) importedCounts.set(document.id, (importedCounts.get(document.id) ?? 0) + 1);
  for (const document of parsedImports.sort((left, right) =>
    left.id.localeCompare(right.id) || left.definitionHash.localeCompare(right.definitionHash))) {
    if ((importedCounts.get(document.id) ?? 0) > 1) {
      if (!disabled.some((entry) => entry.id === document.id)) {
        disabled.push({ id: document.id, reason: "Colliding imported extension ids require explicit hash selection; every candidate was disabled." });
      }
      continue;
    }
    if (enabled.has(document.id)) { disabled.push({ id: document.id, reason: "Extension id collides with an existing registry entry." }); continue; }
    enabled.set(document.id, document);
  }

  // Detect dependency cycles by stable document identity before resolving pinned
  // hashes. This keeps cycle rejection reachable even though a cyclic graph
  // cannot, in general, construct self-consistent content-addressed hashes.
  const cyclic = cycleMembers(enabled);
  for (const id of cyclic) {
    enabled.delete(id);
    disabled.push({ id, reason: "Extension dependency cycle is prohibited." });
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, document] of [...enabled]) {
      const invalid = document.dependencies.find((dependency) => {
        const target = enabled.get(dependency.id);
        return !target || target.definitionHash !== dependency.definitionHash;
      });
      if (invalid) {
        enabled.delete(id);
        disabled.push({ id, reason: `Dependency '${invalid.id}' is unavailable or has a mismatched hash.` });
        changed = true;
      }
    }
  }

  // Removing a cycle can invalidate dependants; disable those deterministically too.
  changed = true;
  while (changed) {
    changed = false;
    for (const [id, document] of [...enabled]) {
      if (document.dependencies.some((dependency) => !enabled.has(dependency.id))) {
        enabled.delete(id); disabled.push({ id, reason: "Extension dependency was disabled." }); changed = true;
      }
    }
  }
  const entries = [...enabled.values()].sort((left, right) => left.id.localeCompare(right.id)).map(deepClone);
  const orderedDisabled = [...new Map(disabled.map((entry) => [`${entry.id}\u0000${entry.reason}`, entry])).values()]
    .sort((left, right) => left.id.localeCompare(right.id) || left.reason.localeCompare(right.reason));
  const base = { schemaVersion: EXTENSION_REGISTRY_SCHEMA_VERSION, entries, disabled: orderedDisabled } as const;
  const registry = { ...base, registryHash: hashCanonical(base) };
  deepFreeze(registry);
  return registry;
}

export function validateExtensionRegistry(value: unknown): ExtensionRegistryValidationResult {
  if (!record(value) || !exactKeys(value, ["schemaVersion", "entries", "disabled", "registryHash"]) ||
    value.schemaVersion !== EXTENSION_REGISTRY_SCHEMA_VERSION || !Array.isArray(value.entries) ||
    !Array.isArray(value.disabled) || value.entries.length + value.disabled.length > MAX_EXTENSION_REGISTRY_ENTRIES ||
    typeof value.registryHash !== "string") {
    return { ok: false, error: "Extension registry is malformed or exceeds its entry bound." };
  }
  const entries: ExtensionDocument[] = [];
  for (const candidate of value.entries) {
    const parsed = validateExtensionDocument(candidate);
    if (!parsed.ok) return parsed;
    if ((parsed.value.source.kind === "built-in") !== parsed.value.id.startsWith("builtin.")) {
      return { ok: false, error: "Extension registry namespace does not match immutable source kind." };
    }
    entries.push(parsed.value);
  }
  if (new Set(entries.map((entry) => entry.id)).size !== entries.length ||
    entries.some((entry, index) => index > 0 && entries[index - 1].id.localeCompare(entry.id) >= 0)) {
    return { ok: false, error: "Extension registry entries must have unique ids in canonical order." };
  }
  const enabled = new Map(entries.map((entry) => [entry.id, entry]));
  if (cycleMembers(enabled).size > 0 || entries.some((entry) => entry.dependencies.some((dependency) =>
    enabled.get(dependency.id)?.definitionHash !== dependency.definitionHash))) {
    return { ok: false, error: "Extension registry dependencies are cyclic, missing, or hash-mismatched." };
  }
  const disabled: DisabledExtension[] = [];
  for (const candidate of value.disabled) {
    if (!record(candidate) || !exactKeys(candidate, ["id", "reason"]) ||
      safeCandidateId(candidate) !== candidate.id || typeof candidate.reason !== "string" ||
      candidate.reason.trim().length === 0 || candidate.reason.length > 2_000) {
      return { ok: false, error: "Disabled extension evidence is malformed." };
    }
    disabled.push({ id: candidate.id, reason: candidate.reason });
  }
  if (new Set(disabled.map((entry) => `${entry.id}\u0000${entry.reason}`)).size !== disabled.length ||
    disabled.some((entry) => enabled.has(entry.id)) || disabled.some((entry, index) => index > 0 &&
      (disabled[index - 1].id.localeCompare(entry.id) > 0 ||
        (disabled[index - 1].id === entry.id && disabled[index - 1].reason.localeCompare(entry.reason) >= 0)))) {
    return { ok: false, error: "Disabled extension evidence must be unique, non-overlapping, and canonically ordered." };
  }
  const base = { schemaVersion: EXTENSION_REGISTRY_SCHEMA_VERSION, entries, disabled } as const;
  if (hashCanonical(base) !== value.registryHash) {
    return { ok: false, error: "Extension registry hash does not match its canonical contents." };
  }
  const registry = { ...base, registryHash: value.registryHash } as ExtensionRegistry;
  deepFreeze(registry);
  return { ok: true, value: registry };
}

export function getRegisteredExtension(registry: ExtensionRegistry, id: string): ExtensionDocument | null {
  const validated = validateExtensionRegistry(registry);
  if (!validated.ok) return null;
  const entry = validated.value.entries.find((candidate) => candidate.id === id);
  return entry ? deepClone(entry) : null;
}

export function evaluateRegisteredExtension(
  registry: ExtensionRegistry,
  id: string,
  inputs: Readonly<Record<string, ExtensionInputValue>>,
): ExtensionDocumentEvaluation {
  const validated = validateExtensionRegistry(registry);
  if (!validated.ok) return {
    status: "invalid", value: null, dimension: { length: 0, mass: 0, time: 0 },
    unitId: null, explanation: validated.error, definitionHash: "invalid",
  };
  const document = validated.value.entries.find((candidate) => candidate.id === id) ?? null;
  if (!document) return { status: "unavailable", value: null, dimension: { length: 0, mass: 0, time: 0 }, unitId: null, explanation: `Extension '${id}' is not enabled.`, definitionHash: "unavailable" };
  return evaluateExtensionDocument(document, inputs);
}

function cycleMembers(entries: ReadonlyMap<string, ExtensionDocument>): Set<string> {
  const cyclic = new Set<string>();
  for (const start of [...entries.keys()].sort()) {
    const visited = new Set<string>();
    const pending = entries.get(start)!.dependencies.map((dependency) => dependency.id).filter((id) => entries.has(id)).sort();
    while (pending.length > 0) {
      const current = pending.shift()!;
      if (current === start) { cyclic.add(start); break; }
      if (visited.has(current)) continue;
      visited.add(current);
      for (const dependency of entries.get(current)!.dependencies) {
        if (entries.has(dependency.id) && !visited.has(dependency.id)) pending.push(dependency.id);
      }
      pending.sort();
    }
  }
  return cyclic;
}

function safeCandidateId(value: unknown): string {
  if (typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>).id === "string") {
    const id = (value as Record<string, unknown>).id as string;
    if (/^[a-z0-9][a-z0-9._:-]{0,127}$/.test(id)) return id;
  }
  return "invalid-import";
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const keys = [...expected].sort();
  return actual.length === keys.length && actual.every((key, index) => key === keys[index]);
}

function deepClone<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function deepFreeze(value: unknown): void {
  if (typeof value !== "object" || value === null) return;
  const stack: object[] = [value];
  const visited = new WeakSet<object>();
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (visited.has(current)) continue;
    visited.add(current);
    for (const child of Object.values(current)) if (typeof child === "object" && child !== null) stack.push(child);
    Object.freeze(current);
  }
}
