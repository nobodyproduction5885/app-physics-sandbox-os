import { cloneJson, type JsonValue } from "./canonicalize";
import type { LabPackDocumentKind } from "./manifest";

export type AdapterValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string };

export interface LabPackMigrationResult<T> {
  readonly value: T;
  readonly fromSchemaVersion: number;
  readonly toSchemaVersion: number;
  readonly notes: readonly string[];
}

export interface LabPackDocumentAdapter<T = unknown> {
  readonly kind: LabPackDocumentKind;
  readonly currentSchemaVersion: number;
  readonly mutability: "immutable" | "mutable";
  validate(value: unknown): AdapterValidationResult<T>;
  documentId(value: T): string;
  clone(value: T): T;
  cloneWithId?(value: T, id: string): T;
  migrate?(value: unknown, fromSchemaVersion: number): AdapterValidationResult<LabPackMigrationResult<T>>;
}

export class LabPackAdapterRegistry {
  private readonly adapters = new Map<LabPackDocumentKind, LabPackDocumentAdapter>();

  public constructor(adapters: readonly LabPackDocumentAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  public register(adapter: LabPackDocumentAdapter): void {
    if (this.adapters.has(adapter.kind)) throw new Error(`Lab Pack adapter '${adapter.kind}' is already registered.`);
    if (!Number.isSafeInteger(adapter.currentSchemaVersion) || adapter.currentSchemaVersion < 1) {
      throw new Error(`Lab Pack adapter '${adapter.kind}' has an invalid schema version.`);
    }
    this.adapters.set(adapter.kind, adapter);
  }

  public get(kind: LabPackDocumentKind): LabPackDocumentAdapter | null {
    return this.adapters.get(kind) ?? null;
  }

  public list(): readonly LabPackDocumentAdapter[] {
    return [...this.adapters.values()].sort((left, right) => left.kind.localeCompare(right.kind));
  }
}

export function jsonCloneAdapterValue<T>(value: T): T {
  return cloneJson(value as unknown as JsonValue) as unknown as T;
}
