import type { LibraryDocumentKind } from "./libraryItem";
import type { LibraryIndexDocument, LibraryIndexEntry } from "./libraryIndex";

export const MAX_LIBRARY_SEARCH_QUERY = 512;
export const MAX_LIBRARY_SEARCH_RESULTS = 256;

export interface LibrarySearchFilters {
  readonly documentKinds?: readonly LibraryDocumentKind[];
  readonly tags?: readonly string[];
  readonly collectionIds?: readonly string[];
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly availability?: LibraryIndexEntry["availability"];
}

export type LibrarySort = "relevance" | "title" | "updated-desc" | "recent";

export interface LibrarySearchResult {
  readonly entry: LibraryIndexEntry;
  readonly score: number;
  readonly matchedFields: readonly string[];
}

export function searchLibraryIndex(
  index: LibraryIndexDocument,
  query: string,
  filters: LibrarySearchFilters = {},
  sort: LibrarySort = "relevance",
  limit = MAX_LIBRARY_SEARCH_RESULTS
): readonly LibrarySearchResult[] {
  if (query.length > MAX_LIBRARY_SEARCH_QUERY) throw new Error(`Library query cannot exceed ${MAX_LIBRARY_SEARCH_QUERY} characters.`);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIBRARY_SEARCH_RESULTS) {
    throw new Error(`Library search limit must be between 1 and ${MAX_LIBRARY_SEARCH_RESULTS}.`);
  }
  const tokens = tokenize(query);
  const collectionLabels = new Map(index.collections.map((collection) => [collection.id, collection.label]));
  const results = index.entries.filter((entry) => matchesFilters(entry, filters))
    .map((entry) => scoreEntry(entry, tokens, entry.collectionIds.flatMap((id) => [id, collectionLabels.get(id) ?? id])))
    .filter((result) => tokens.length === 0 || result.score > 0);
  results.sort((left, right) => compareResults(left, right, sort));
  return results.slice(0, limit);
}

function scoreEntry(entry: LibraryIndexEntry, tokens: readonly string[], collectionValues: readonly string[]): LibrarySearchResult {
  if (tokens.length === 0) return { entry, score: 0, matchedFields: [] };
  const fields: readonly [string, readonly string[], number][] = [
    ["title", [entry.title], 100],
    ["type", [entry.documentKind], 50],
    ["tag", entry.tags, 45],
    ["collection", collectionValues, 40],
    ["body", entry.facets.bodies, 35],
    ["spacecraft", entry.facets.spacecraft, 35],
    ["objective", entry.facets.objectives, 30],
    ["script", entry.facets.scripts, 30],
    ["time", entry.facets.times, 25],
    ["summary", [entry.summary], 10]
  ];
  let score = 0;
  const matched = new Set<string>();
  for (const token of tokens) {
    let tokenScore = 0;
    for (const [name, values, weight] of fields) {
      const normalizedValues = values.map(normalize);
      const exact = normalizedValues.some((value) => value === token);
      const prefix = normalizedValues.some((value) => value.startsWith(token));
      const includes = normalizedValues.some((value) => value.includes(token));
      const fieldScore = exact ? weight : prefix ? weight * 0.75 : includes ? weight * 0.5 : 0;
      if (fieldScore > tokenScore) tokenScore = fieldScore;
      if (fieldScore > 0) matched.add(name);
    }
    if (tokenScore === 0) return { entry, score: 0, matchedFields: [] };
    score += tokenScore;
  }
  if (entry.pinned) score += 5;
  return { entry, score, matchedFields: [...matched].sort() };
}

function matchesFilters(entry: LibraryIndexEntry, filters: LibrarySearchFilters): boolean {
  return (!filters.documentKinds || filters.documentKinds.includes(entry.documentKind)) &&
    (!filters.tags || filters.tags.every((tag) => entry.tags.includes(tag))) &&
    (!filters.collectionIds || filters.collectionIds.every((id) => entry.collectionIds.includes(id))) &&
    (filters.pinned === undefined || entry.pinned === filters.pinned) &&
    (filters.archived === undefined || entry.archived === filters.archived) &&
    (filters.availability === undefined || entry.availability === filters.availability);
}

function compareResults(left: LibrarySearchResult, right: LibrarySearchResult, sort: LibrarySort): number {
  if (sort === "title") return left.entry.title.localeCompare(right.entry.title) || left.entry.documentKey.localeCompare(right.entry.documentKey);
  if (sort === "updated-desc") return right.entry.updatedAt.localeCompare(left.entry.updatedAt) || left.entry.documentKey.localeCompare(right.entry.documentKey);
  if (sort === "recent") {
    const leftRank = left.entry.recentRank ?? Number.MAX_SAFE_INTEGER;
    const rightRank = right.entry.recentRank ?? Number.MAX_SAFE_INTEGER;
    return leftRank - rightRank || left.entry.documentKey.localeCompare(right.entry.documentKey);
  }
  return right.score - left.score || Number(right.entry.pinned) - Number(left.entry.pinned) ||
    left.entry.title.localeCompare(right.entry.title) || left.entry.documentKey.localeCompare(right.entry.documentKey);
}

function tokenize(value: string): readonly string[] {
  return normalize(value).split(/\s+/u).filter(Boolean).slice(0, 32);
}

function normalize(value: string): string {
  return value.normalize("NFKC").trim().toLocaleLowerCase("en-US");
}
