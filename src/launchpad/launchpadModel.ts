import { hashCanonical } from "../simulation/replay";
import type { LaunchActionDescriptor, LaunchpadAuthorityGuard } from "./launchpadActions";
import type { OnboardingDocument } from "./onboardingDocument";

export const LAUNCHPAD_MODEL_SCHEMA_VERSION = 1 as const;
export const MAX_LAUNCHPAD_DOCUMENTS = 10_000;
export const MAX_LAUNCHPAD_SHORTCUTS = 128;

export interface LaunchpadDocumentProjection {
  readonly documentKey: string;
  readonly title: string;
  readonly kind: string;
  readonly revision: number;
  readonly generation: number;
  readonly contentHash: string;
  readonly availability: "active" | "recoverable" | "unavailable" | "incompatible";
  readonly mutability: "mutable" | "immutable-content-addressed";
  readonly builtIn: boolean;
  readonly userOwned: boolean;
  readonly sourceLabel: string;
}

export interface LaunchpadExactShortcut {
  readonly documentKey: string;
  readonly expectedContentHash: string;
}

export interface LaunchpadOperatorProjection {
  readonly installState: string;
  readonly activeGraph: string | null;
  readonly waitingGraph: string | null;
  readonly offlineState: string;
  readonly storageMode: "durable" | "volatile" | "unavailable";
  readonly recoveryRequired: boolean;
}

export interface LaunchpadModel {
  readonly schemaVersion: typeof LAUNCHPAD_MODEL_SCHEMA_VERSION;
  readonly guard: LaunchpadAuthorityGuard;
  readonly mode: "blank" | "returning" | "recovery";
  readonly preferredEntry: "launchpad" | "last-exact-document";
  readonly activeUserDocumentCount: number;
  readonly recoverableUserDocumentCount: number;
  readonly recents: readonly LaunchpadDocumentProjection[];
  readonly pins: readonly LaunchpadDocumentProjection[];
  readonly staleShortcutCount: number;
  readonly actions: readonly LaunchActionDescriptor[];
  readonly operator: LaunchpadOperatorProjection;
  readonly modelHash: string;
}

export interface DeriveLaunchpadModelInput {
  readonly guard: LaunchpadAuthorityGuard;
  readonly documents: readonly LaunchpadDocumentProjection[];
  readonly recentShortcuts: readonly LaunchpadExactShortcut[];
  readonly pinnedShortcuts: readonly LaunchpadExactShortcut[];
  readonly onboarding: OnboardingDocument;
  readonly actions: readonly LaunchActionDescriptor[];
  readonly operator: LaunchpadOperatorProjection;
}

export function deriveLaunchpadModel(input: DeriveLaunchpadModelInput): LaunchpadModel {
  validateInputBounds(input);
  if (input.onboarding.profileId !== input.guard.profileId) {
    throw new Error("Launchpad onboarding authority belongs to another profile.");
  }
  const exactDocuments = new Map(input.documents.map((document) => [document.documentKey, document]));
  const recentResolution = resolveShortcuts(input.recentShortcuts, exactDocuments);
  const pinResolution = resolveShortcuts(input.pinnedShortcuts, exactDocuments);
  const activeUserDocumentCount = input.documents.filter((document) => document.userOwned && document.availability === "active").length;
  const recoverableUserDocumentCount = input.documents.filter((document) => document.userOwned && document.availability === "recoverable").length;
  const mode = recoverableUserDocumentCount > 0 && activeUserDocumentCount === 0
    ? "recovery" as const
    : activeUserDocumentCount > 0
      ? "returning" as const
      : "blank" as const;
  const preferredEntry = input.onboarding.preferences.reopenPolicy === "last-exact-document" && recentResolution.values.length > 0
    ? "last-exact-document" as const
    : "launchpad" as const;
  const base = {
    schemaVersion: LAUNCHPAD_MODEL_SCHEMA_VERSION,
    guard: structuredClone(input.guard),
    mode,
    preferredEntry,
    activeUserDocumentCount,
    recoverableUserDocumentCount,
    recents: recentResolution.values,
    pins: pinResolution.values,
    staleShortcutCount: recentResolution.stale + pinResolution.stale,
    actions: input.actions.map((action) => structuredClone(action)),
    operator: structuredClone(input.operator),
  };
  return { ...base, modelHash: hashCanonical({ version: "physics-sandbox-os.launchpad-model/1", model: base }) };
}

function resolveShortcuts(
  shortcuts: readonly LaunchpadExactShortcut[],
  documents: ReadonlyMap<string, LaunchpadDocumentProjection>,
): { readonly values: readonly LaunchpadDocumentProjection[]; readonly stale: number } {
  const values: LaunchpadDocumentProjection[] = [];
  let stale = 0;
  const seen = new Set<string>();
  for (const shortcut of shortcuts) {
    if (seen.has(shortcut.documentKey)) continue;
    seen.add(shortcut.documentKey);
    const document = documents.get(shortcut.documentKey);
    if (!document || document.contentHash !== shortcut.expectedContentHash || document.availability !== "active") {
      stale += 1;
      continue;
    }
    values.push(structuredClone(document));
  }
  return { values, stale };
}

function validateInputBounds(input: DeriveLaunchpadModelInput): void {
  if (input.documents.length > MAX_LAUNCHPAD_DOCUMENTS || input.recentShortcuts.length > MAX_LAUNCHPAD_SHORTCUTS ||
      input.pinnedShortcuts.length > MAX_LAUNCHPAD_SHORTCUTS || input.actions.length > 32) {
    throw new Error("Launchpad authority projection exceeds its count bound.");
  }
  if (new Set(input.documents.map((document) => document.documentKey)).size !== input.documents.length) {
    throw new Error("Launchpad authority projection contains duplicate document keys.");
  }
  for (const document of input.documents) {
    if (!document.documentKey || !document.title || document.title.length > 240 || document.sourceLabel.length > 1_024 ||
        !Number.isSafeInteger(document.revision) || document.revision < 0 ||
        !Number.isSafeInteger(document.generation) || document.generation < 0) {
      throw new Error("Launchpad document projection is invalid or unbounded.");
    }
  }
}
