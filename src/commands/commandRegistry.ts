import type { WorkspaceLayoutDocument, WorkspaceTabDocument } from "../workspaces/workspaceDocument";
import {
  COMMAND_INVOCATION_SCHEMA_VERSION,
  validateCommandDefinition,
  validateCommandInvocation,
  type CommandDefinition,
  type CommandInvocation,
  type CommandTargetIdentity
} from "./commandDefinition";

export const MAX_REGISTERED_COMMANDS = 256;
export const MAX_COMMAND_SEARCH_RESULTS = 64;

export interface CommandContext {
  readonly layoutId: string;
  readonly activeTab: WorkspaceTabDocument | null;
  readonly formFieldFocused: boolean;
  readonly trigger: "palette" | "keyboard" | "quick-open";
  readonly capabilities: readonly string[];
}

export interface CommandAvailability {
  readonly enabled: boolean;
  readonly reason: string | null;
}

export interface CommandSearchResult {
  readonly definition: CommandDefinition;
  readonly availability: CommandAvailability;
  readonly score: number;
}

export interface CommandPaletteState {
  readonly open: boolean;
  readonly query: string;
  readonly highlightedIndex: number;
}

export type CommandContextPredicate = (context: CommandContext) => CommandAvailability;
export type CommandExecutionResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };
export type CommandHandler = (invocation: CommandInvocation, context: CommandContext) => CommandExecutionResult | Promise<CommandExecutionResult>;

interface RegisteredCommand {
  readonly definition: CommandDefinition;
  readonly predicate: CommandContextPredicate | null;
  readonly handler: CommandHandler | null;
}

export class CommandRegistry {
  private readonly entries: ReadonlyMap<string, RegisteredCommand>;

  public constructor(
    registrations: readonly {
      readonly definition: CommandDefinition;
      readonly predicate?: CommandContextPredicate;
      readonly handler?: CommandHandler;
    }[]
  ) {
    if (registrations.length > MAX_REGISTERED_COMMANDS) throw new Error(`Command registry cannot exceed ${MAX_REGISTERED_COMMANDS} entries.`);
    const entries = new Map<string, RegisteredCommand>();
    for (const registration of registrations) {
      const parsed = validateCommandDefinition(registration.definition);
      if (!parsed.ok) throw new Error(parsed.error);
      if (entries.has(parsed.value.id)) throw new Error(`Duplicate command id '${parsed.value.id}'.`);
      entries.set(parsed.value.id, {
        definition: parsed.value,
        predicate: registration.predicate ?? null,
        handler: registration.handler ?? null
      });
    }
    this.entries = entries;
  }

  public get(id: string): CommandDefinition | null {
    return this.entries.get(id)?.definition ?? null;
  }

  public availability(id: string, context: CommandContext): CommandAvailability {
    const entry = this.entries.get(id);
    if (!entry) return { enabled: false, reason: `Unknown command '${id}'.` };
    const definition = entry.definition;
    if (context.formFieldFocused && context.trigger === "keyboard" && !definition.allowInFormFields) {
      return { enabled: false, reason: "Keyboard shortcut is suppressed while a form field is focused." };
    }
    const tab = context.activeTab;
    if (definition.workspaceTypes.length > 0 && (!tab || !definition.workspaceTypes.includes(tab.workspaceType))) {
      return { enabled: false, reason: "Command is unavailable in the active workspace type." };
    }
    if (definition.documentKinds.length > 0 && (!tab?.document || !definition.documentKinds.includes(tab.document.kind))) {
      return { enabled: false, reason: "Command requires a compatible authoritative document." };
    }
    const capability = definition.requiredCapabilities.find((item) => !context.capabilities.includes(item));
    if (capability) return { enabled: false, reason: `Command requires capability '${capability}'.` };
    return entry.predicate?.(context) ?? { enabled: true, reason: null };
  }

  public search(query: string, context: CommandContext): readonly CommandSearchResult[] {
    const tokens = tokenize(query);
    return [...this.entries.values()]
      .map(({ definition }) => ({
        definition,
        availability: this.availability(definition.id, context),
        score: commandScore(definition, tokens)
      }))
      .filter((result) => tokens.length === 0 || result.score > 0)
      .sort((left, right) => right.score - left.score || Number(right.availability.enabled) - Number(left.availability.enabled) ||
        left.definition.label.localeCompare(right.definition.label) || left.definition.id.localeCompare(right.definition.id))
      .slice(0, MAX_COMMAND_SEARCH_RESULTS);
  }

  public async execute(
    invocation: CommandInvocation,
    context: CommandContext,
    layout: WorkspaceLayoutDocument
  ): Promise<CommandExecutionResult> {
    const parsed = validateCommandInvocation(invocation);
    if (!parsed.ok) return parsed;
    const entry = this.entries.get(parsed.value.commandId);
    if (!entry) return { ok: false, error: `Unknown command '${parsed.value.commandId}'.` };
    if (context.layoutId !== layout.id || (parsed.value.target !== null && context.activeTab?.id !== parsed.value.target.tabId)) {
      return { ok: false, error: "Command execution context does not match its captured workspace target." };
    }
    if (!commandInvocationMatchesWorkspace(parsed.value, layout)) {
      return { ok: false, error: "Command invocation target is stale or belongs to another workspace session." };
    }
    const availability = this.availability(parsed.value.commandId, context);
    if (!availability.enabled) return { ok: false, error: availability.reason ?? "Command is unavailable." };
    const confirmationRequired = entry.definition.confirmationPolicy === "always" ||
      (entry.definition.confirmationPolicy === "when-dirty" && context.activeTab?.dirtyState === "dirty");
    if (confirmationRequired && !parsed.value.confirmed) {
      return { ok: false, error: "Command requires explicit confirmation." };
    }
    if (!entry.handler) return { ok: false, error: "Command has no registered execution handler." };
    try {
      return await entry.handler(parsed.value, context);
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function createCommandInvocation(
  registry: CommandRegistry,
  commandId: string,
  context: CommandContext,
  input: { readonly id: string; readonly confirmed: boolean; readonly requestedAt: string }
): { readonly ok: true; readonly value: CommandInvocation } | { readonly ok: false; readonly error: string } {
  const definition = registry.get(commandId);
  if (!definition) return { ok: false, error: `Unknown command '${commandId}'.` };
  const availability = registry.availability(commandId, context);
  if (!availability.enabled) return { ok: false, error: availability.reason ?? "Command is unavailable." };
  const tab = context.activeTab;
  const confirmationRequired = definition.confirmationPolicy === "always" ||
    (definition.confirmationPolicy === "when-dirty" && tab?.dirtyState === "dirty");
  if (confirmationRequired && !input.confirmed) return { ok: false, error: "Command requires explicit confirmation." };
  const invocation: CommandInvocation = {
    schemaVersion: COMMAND_INVOCATION_SCHEMA_VERSION,
    id: input.id,
    commandId,
    target: tab ? targetIdentity(context.layoutId, tab) : null,
    confirmed: input.confirmed,
    requestedAt: input.requestedAt
  };
  const validated = validateCommandInvocation(invocation);
  return validated.ok ? {
    ok: true,
    value: validated.value
  } : validated;
}

export function commandInvocationMatchesWorkspace(
  invocation: CommandInvocation,
  layout: WorkspaceLayoutDocument
): boolean {
  if (!invocation.target) return true;
  const target = invocation.target;
  if (target.layoutId !== layout.id) return false;
  const tab = layout.tabs.find((candidate) => candidate.id === target.tabId);
  return Boolean(tab && tab.workspaceType === target.workspaceType && (tab.document?.kind ?? null) === target.documentKind &&
    (tab.document?.id ?? null) === target.documentId && (tab.document?.repositoryId ?? null) === target.repositoryId &&
    tab.sessionGeneration === target.sessionGeneration && tab.mutationRevision === target.mutationRevision);
}

export function moveCommandPaletteHighlight(
  state: CommandPaletteState,
  direction: 1 | -1,
  resultCount: number
): CommandPaletteState {
  if (!Number.isSafeInteger(resultCount) || resultCount < 0) throw new Error("Command result count must be a nonnegative safe integer.");
  if (resultCount === 0) return { ...state, highlightedIndex: 0 };
  const next = (state.highlightedIndex + direction + resultCount) % resultCount;
  return { ...state, highlightedIndex: next };
}

function targetIdentity(layoutId: string, tab: WorkspaceTabDocument): CommandTargetIdentity {
  return {
    layoutId,
    tabId: tab.id,
    workspaceType: tab.workspaceType,
    documentKind: tab.document?.kind ?? null,
    documentId: tab.document?.id ?? null,
    repositoryId: tab.document?.repositoryId ?? null,
    sessionGeneration: tab.sessionGeneration,
    mutationRevision: tab.mutationRevision
  };
}

function commandScore(definition: CommandDefinition, tokens: readonly string[]): number {
  if (tokens.length === 0) return 0;
  const label = normalize(definition.label);
  const id = normalize(definition.id);
  const category = normalize(definition.category);
  const keywords = definition.keywords.map(normalize);
  let score = 0;
  for (const token of tokens) {
    if (label === token) score += 100;
    else if (label.startsWith(token)) score += 50;
    else if (label.includes(token)) score += 25;
    else if (id.includes(token)) score += 15;
    else if (keywords.some((keyword) => keyword.includes(token))) score += 10;
    else if (category.includes(token)) score += 5;
    else return 0;
  }
  return score;
}

function tokenize(value: string): readonly string[] {
  return normalize(value).split(/\s+/u).filter(Boolean).slice(0, 16);
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}
