import { hashCanonical } from "../simulation/replay";

export const LAUNCH_ACTION_SCHEMA_VERSION = 1 as const;
export const MAX_LAUNCH_ACTIONS = 32;

export type LaunchActionId =
  | "launchpad.new-scenario"
  | "launchpad.clone-qualified-template"
  | "launchpad.begin-guided-book"
  | "launchpad.import-lab-pack"
  | "launchpad.restore-backup"
  | "launchpad.open-recent"
  | "launchpad.open-pinned"
  | "launchpad.recover-document"
  | "launchpad.inspect-install-update";

export interface LaunchpadAuthorityGuard {
  readonly profileId: string;
  readonly storageId: string;
  readonly repositoryId: string;
  readonly workspaceId: string;
  readonly sessionGeneration: number;
}

export interface LaunchActionDescriptor {
  readonly schemaVersion: typeof LAUNCH_ACTION_SCHEMA_VERSION;
  readonly id: LaunchActionId;
  readonly title: string;
  readonly description: string;
  readonly category: "create" | "learn" | "open" | "recover" | "operate";
  readonly requiredCapability: string;
  readonly commandId: string;
  readonly keyboardHint: string | null;
  readonly targetKind: "scenario" | "scenario-template" | "lab-book" | "lab-pack" | "backup" | "document" | "pwa";
  readonly targetId: string | null;
  readonly expectedHash: string | null;
  readonly available: boolean;
  readonly unavailableReason: string | null;
  readonly actionHash: string;
}

export type LaunchActionExecutionResult =
  | { readonly status: "completed"; readonly announcement: string; readonly publishedGuard?: LaunchpadAuthorityGuard }
  | { readonly status: "cancelled"; readonly announcement: string };

export type LaunchActionHandler = (
  action: LaunchActionDescriptor,
  guard: LaunchpadAuthorityGuard,
) => LaunchActionExecutionResult | Promise<LaunchActionExecutionResult>;

export interface CreateDefaultLaunchActionsInput {
  readonly template: { readonly id: string; readonly hash: string } | null;
  readonly book: { readonly id: string; readonly hash: string } | null;
  readonly recent: { readonly id: string; readonly hash: string } | null;
  readonly pinned: { readonly id: string; readonly hash: string } | null;
  readonly recoverable: { readonly id: string; readonly hash: string } | null;
  readonly importAvailable: boolean;
  readonly restore: {
    readonly profileId: string;
    readonly capabilityHash: string;
    readonly canCommit: boolean;
    readonly unavailableReason: string | null;
  };
}

export function createDefaultLaunchActions(input: CreateDefaultLaunchActionsInput): readonly LaunchActionDescriptor[] {
  const action = (
    values: Omit<LaunchActionDescriptor, "schemaVersion" | "actionHash" | "keyboardHint"> &
      { readonly keyboardHint?: string | null },
  ) => createLaunchAction({ keyboardHint: null, ...values });
  return [
    action({ id: "launchpad.new-scenario", title: "Create a Scenario", description: "Author a new validated Scenario through Scenario Foundry.", category: "create", requiredCapability: "scenario-authoring", commandId: "launchpad.new-scenario", targetKind: "scenario", targetId: null, expectedHash: null, available: true, unavailableReason: null, keyboardHint: "N" }),
    action({ id: "launchpad.clone-qualified-template", title: "Clone a qualified template", description: "Create independent mutable work from an exact immutable built-in template.", category: "create", requiredCapability: "scenario-template-clone", commandId: "launchpad.clone-qualified-template", targetKind: "scenario-template", targetId: input.template?.id ?? null, expectedHash: input.template?.hash ?? null, available: input.template !== null, unavailableReason: input.template ? null : "No exact compatible immutable template is available." }),
    action({ id: "launchpad.begin-guided-book", title: "Begin a guided example", description: "Open the real guided-book and independent learner-progress engine.", category: "learn", requiredCapability: "guided-book", commandId: "launchpad.begin-guided-book", targetKind: "lab-book", targetId: input.book?.id ?? null, expectedHash: input.book?.hash ?? null, available: input.book !== null, unavailableReason: input.book ? null : "No exact compatible guided book is available." }),
    action({ id: "launchpad.import-lab-pack", title: "Import a .pslab", description: "Validate and stage a portable laboratory before any mutation.", category: "open", requiredCapability: "lab-pack-import", commandId: "launchpad.import-lab-pack", targetKind: "lab-pack", targetId: null, expectedHash: null, available: input.importAvailable, unavailableReason: input.importAvailable ? null : "Portable import storage is unavailable." }),
    action({ id: "launchpad.restore-backup", title: "Restore a backup", description: "Inspect and stage a profile backup before atomic durable restore.", category: "recover", requiredCapability: "profile-restore", commandId: "launchpad.restore-backup", targetKind: "backup", targetId: input.restore.profileId, expectedHash: input.restore.capabilityHash, available: input.restore.canCommit, unavailableReason: input.restore.canCommit ? null : input.restore.unavailableReason ?? "Durable restore prerequisites are unavailable." }),
    action({ id: "launchpad.open-recent", title: "Open recent work", description: "Resolve the most recent exact document through its authoritative repository.", category: "open", requiredCapability: "document-open", commandId: "launchpad.open-recent", targetKind: "document", targetId: input.recent?.id ?? null, expectedHash: input.recent?.hash ?? null, available: input.recent !== null, unavailableReason: input.recent ? null : "No valid recent work is available in this profile." }),
    action({ id: "launchpad.open-pinned", title: "Open pinned work", description: "Resolve pinned work through current profile authority.", category: "open", requiredCapability: "document-open", commandId: "launchpad.open-pinned", targetKind: "document", targetId: input.pinned?.id ?? null, expectedHash: input.pinned?.hash ?? null, available: input.pinned !== null, unavailableReason: input.pinned ? null : "No valid pinned work is available in this profile." }),
    action({ id: "launchpad.recover-document", title: "Recover work", description: "Open recoverable inventory without treating it as active authority.", category: "recover", requiredCapability: "document-recovery", commandId: "launchpad.recover-document", targetKind: "document", targetId: input.recoverable?.id ?? null, expectedHash: input.recoverable?.hash ?? null, available: input.recoverable !== null, unavailableReason: input.recoverable ? null : "No recoverable work is present in this profile." }),
    action({ id: "launchpad.inspect-install-update", title: "Installation and updates", description: "Inspect active and waiting graphs, storage, cache completeness, and offline readiness.", category: "operate", requiredCapability: "pwa-operator", commandId: "launchpad.inspect-install-update", targetKind: "pwa", targetId: null, expectedHash: null, available: true, unavailableReason: null }),
  ];
}

export function createLaunchAction(
  value: Omit<LaunchActionDescriptor, "schemaVersion" | "actionHash">,
): LaunchActionDescriptor {
  const base = { schemaVersion: LAUNCH_ACTION_SCHEMA_VERSION, ...structuredClone(value) };
  const descriptor = {
    ...base,
    actionHash: hashCanonical({ version: "physics-sandbox-os.launch-action/1", action: base }),
  };
  if (!validateLaunchAction(descriptor)) throw new Error("Launch action descriptor is invalid.");
  return descriptor;
}

export function validateLaunchAction(value: unknown): value is LaunchActionDescriptor {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion", "id", "title", "description", "category", "requiredCapability", "commandId",
    "keyboardHint", "targetKind", "targetId", "expectedHash", "available", "unavailableReason", "actionHash",
  ]) || value.schemaVersion !== LAUNCH_ACTION_SCHEMA_VERSION || !LAUNCH_ACTION_IDS.includes(value.id as LaunchActionId) ||
      !["create", "learn", "open", "recover", "operate"].includes(String(value.category)) ||
      !["scenario", "scenario-template", "lab-book", "lab-pack", "backup", "document", "pwa"].includes(String(value.targetKind)) ||
      typeof value.available !== "boolean") return false;
  for (const field of ["title", "description", "requiredCapability", "commandId"] as const) {
    if (typeof value[field] !== "string" || value[field].trim().length === 0 || value[field].length > 2_048) return false;
  }
  for (const field of ["keyboardHint", "targetId", "expectedHash", "unavailableReason"] as const) {
    if (value[field] !== null && (typeof value[field] !== "string" || value[field].length > 2_048)) return false;
  }
  if (value.available !== (value.unavailableReason === null)) return false;
  const candidate = value as unknown as LaunchActionDescriptor;
  return createHash(withoutHash(candidate)) === candidate.actionHash;
}

export class LaunchActionRegistry {
  private readonly descriptors = new Map<LaunchActionId, LaunchActionDescriptor>();

  public constructor(
    descriptors: readonly LaunchActionDescriptor[],
    private readonly handlers: Readonly<Partial<Record<LaunchActionId, LaunchActionHandler>>>,
    private readonly currentGuard: () => LaunchpadAuthorityGuard,
  ) {
    if (descriptors.length === 0 || descriptors.length > MAX_LAUNCH_ACTIONS) throw new Error("Launch action registry count is invalid.");
    for (const descriptor of descriptors) {
      if (!validateLaunchAction(descriptor) || this.descriptors.has(descriptor.id)) {
        throw new Error("Launch action registry contains an invalid or duplicate descriptor.");
      }
      this.descriptors.set(descriptor.id, structuredClone(descriptor));
    }
  }

  public list(): readonly LaunchActionDescriptor[] {
    return [...this.descriptors.values()].map((entry) => structuredClone(entry));
  }

  public async execute(
    requested: Pick<LaunchActionDescriptor, "id" | "actionHash">,
    expectedGuard: LaunchpadAuthorityGuard,
  ): Promise<LaunchActionExecutionResult> {
    const descriptor = this.descriptors.get(requested.id);
    if (!descriptor || descriptor.actionHash !== requested.actionHash) throw new Error("Launchpad refused a forged or stale action descriptor.");
    if (!descriptor.available) throw new Error(descriptor.unavailableReason ?? "Launch action is unavailable.");
    if (!guardsEqual(this.currentGuard(), expectedGuard)) throw new Error("Launchpad refused stale profile, storage, repository, workspace, or session authority.");
    const handler = this.handlers[descriptor.id];
    if (!handler) throw new Error(`Launch action '${descriptor.id}' has no allowlisted product command handler.`);
    const result = await handler(structuredClone(descriptor), structuredClone(expectedGuard));
    const current = this.currentGuard();
    if (!guardsEqual(current, expectedGuard) &&
        !(result.status === "completed" && result.publishedGuard && guardsEqual(current, result.publishedGuard) &&
          stableAuthorityEqual(expectedGuard, result.publishedGuard))) {
      throw new Error("Launchpad discarded a result published after its authority changed.");
    }
    return result;
  }
}

function stableAuthorityEqual(left: LaunchpadAuthorityGuard, right: LaunchpadAuthorityGuard): boolean {
  return left.profileId === right.profileId && left.storageId === right.storageId &&
    left.repositoryId === right.repositoryId && left.workspaceId === right.workspaceId;
}

function guardsEqual(left: LaunchpadAuthorityGuard, right: LaunchpadAuthorityGuard): boolean {
  return left.profileId === right.profileId && left.storageId === right.storageId &&
    left.repositoryId === right.repositoryId && left.workspaceId === right.workspaceId &&
    left.sessionGeneration === right.sessionGeneration;
}

function createHash(value: Omit<LaunchActionDescriptor, "actionHash">): string {
  return hashCanonical({ version: "physics-sandbox-os.launch-action/1", action: value });
}

function withoutHash(value: LaunchActionDescriptor): Omit<LaunchActionDescriptor, "actionHash"> {
  const { actionHash, ...descriptor } = structuredClone(value);
  void actionHash;
  return descriptor;
}

const LAUNCH_ACTION_IDS: readonly LaunchActionId[] = [
  "launchpad.new-scenario", "launchpad.clone-qualified-template", "launchpad.begin-guided-book",
  "launchpad.import-lab-pack", "launchpad.restore-backup", "launchpad.open-recent",
  "launchpad.open-pinned", "launchpad.recover-document", "launchpad.inspect-install-update",
];

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value).sort();
  const sorted = [...expected].sort();
  return actual.length === sorted.length && actual.every((key, index) => key === sorted[index]);
}
