import { searchLibraryIndex, type LibraryIndexDocument, type LibrarySearchResult } from "../library";
import type { WorkspaceLayoutDocument, WorkspaceTabDocument } from "../workspaces";

export const MAX_QUICK_OPEN_RESULTS = 64;

export type QuickOpenResult =
  | {
      readonly kind: "open-workspace";
      readonly id: string;
      readonly label: string;
      readonly detail: string;
      readonly score: number;
      readonly tabId: string;
      readonly documentKey: string | null;
    }
  | {
      readonly kind: "library-document";
      readonly id: string;
      readonly label: string;
      readonly detail: string;
      readonly score: number;
      readonly documentKey: string;
      readonly repositoryId: string;
      readonly documentId: string;
    };

export interface QuickOpenState {
  readonly open: boolean;
  readonly query: string;
  readonly highlightedIndex: number;
}

export function searchQuickOpen(
  layout: WorkspaceLayoutDocument,
  index: LibraryIndexDocument,
  query: string,
  limit = MAX_QUICK_OPEN_RESULTS
): readonly QuickOpenResult[] {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_QUICK_OPEN_RESULTS) {
    throw new Error(`Quick-open limit must be between 1 and ${MAX_QUICK_OPEN_RESULTS}.`);
  }
  const tokens = tokenize(query);
  const openResults = layout.tabs.map((tab) => workspaceResult(tab, tokens)).filter((value): value is QuickOpenResult => value !== null);
  const libraryResults = searchLibraryIndex(index, query, {}, "relevance", limit).map(libraryResult);
  return [...openResults, ...libraryResults]
    .sort((left, right) => right.score - left.score || resultKindRank(left.kind) - resultKindRank(right.kind) ||
      left.label.localeCompare(right.label) || left.id.localeCompare(right.id))
    .slice(0, limit);
}

export function moveQuickOpenHighlight(
  state: QuickOpenState,
  direction: 1 | -1,
  resultCount: number
): QuickOpenState {
  if (!Number.isSafeInteger(resultCount) || resultCount < 0) throw new Error("Quick-open result count must be a nonnegative safe integer.");
  if (resultCount === 0) return { ...state, highlightedIndex: 0 };
  return { ...state, highlightedIndex: (state.highlightedIndex + direction + resultCount) % resultCount };
}

function workspaceResult(tab: WorkspaceTabDocument, tokens: readonly string[]): QuickOpenResult | null {
  const fields = [tab.title, tab.workspaceType, tab.document?.kind ?? "", tab.document?.id ?? ""];
  let score = 20;
  for (const token of tokens) {
    const exact = fields.some((field) => normalize(field) === token);
    const prefix = fields.some((field) => normalize(field).startsWith(token));
    const includes = fields.some((field) => normalize(field).includes(token));
    if (!exact && !prefix && !includes) return null;
    score += exact ? 100 : prefix ? 60 : 30;
  }
  return {
    kind: "open-workspace",
    id: `workspace:${tab.id}`,
    label: tab.title,
    detail: `${tab.workspaceType}${tab.document ? ` · ${tab.document.kind}` : ""}`,
    score,
    tabId: tab.id,
    documentKey: tab.document ? `${tab.document.repositoryId}:${tab.document.kind}:${tab.document.id}` : null
  };
}

function libraryResult(result: LibrarySearchResult): QuickOpenResult {
  return {
    kind: "library-document",
    id: `library:${result.entry.documentKey}`,
    label: result.entry.title,
    detail: `${result.entry.documentKind} · ${result.entry.repositoryId}`,
    score: result.score,
    documentKey: result.entry.documentKey,
    repositoryId: result.entry.repositoryId,
    documentId: result.entry.documentId
  };
}

function resultKindRank(kind: QuickOpenResult["kind"]): number {
  return kind === "open-workspace" ? 0 : 1;
}

function tokenize(value: string): readonly string[] {
  return normalize(value).split(/\s+/u).filter(Boolean).slice(0, 32);
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}
