import type { PaseoMemoryDetail, PaseoMemoryScope } from "@getpaseo/protocol/messages";
import {
  areMemoryScopesVisible,
  effectiveMemoryStatus,
  memoryFeedbackWeight,
  memoryFreshnessWeight,
  memoryScopeKey,
} from "./memory-model.js";

const STOP_WORDS = new Set([
  "and",
  "are",
  "for",
  "from",
  "the",
  "this",
  "that",
  "then",
  "with",
  "you",
  "your",
]);

interface MemoryDocument {
  detail: PaseoMemoryDetail;
  termCounts: ReadonlyMap<string, number>;
  tokenCount: number;
  tokenSet: ReadonlySet<string>;
  titleTokens: ReadonlySet<string>;
  keywordTokens: ReadonlySet<string>;
  contentTokens: ReadonlySet<string>;
}

export interface MemoryRetrievalMatch {
  detail: PaseoMemoryDetail;
  score: number;
  reasons: string[];
}

export interface MemoryRetrievalOptions {
  limit: number;
  maxCandidates?: number;
  scopes?: readonly PaseoMemoryScope[];
  now?: number;
  includeBaseline?: boolean;
}

function tokenize(value: string): string[] {
  const normalized = value.toLowerCase();
  const tokens = normalized
    .split(/[^\p{L}\p{N}]+/gu)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !STOP_WORDS.has(token));
  const chineseRuns = normalized.match(/[\u3400-\u9fff]+/gu) ?? [];
  for (const run of chineseRuns) {
    tokens.push(run);
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.push(run.slice(index, index + 2));
    }
  }
  return tokens;
}

function createDocument(detail: PaseoMemoryDetail): MemoryDocument {
  const titleTokens = new Set(tokenize(detail.title));
  const keywordTokens = new Set(tokenize(detail.keywords.join(" ")));
  const contentTokens = tokenize(detail.content);
  const tokens = [...titleTokens, ...keywordTokens, ...contentTokens];
  const termCounts = new Map<string, number>();
  for (const token of tokens) {
    termCounts.set(token, (termCounts.get(token) ?? 0) + 1);
  }
  return {
    detail,
    titleTokens,
    keywordTokens,
    termCounts,
    tokenCount: tokens.length,
    tokenSet: new Set(termCounts.keys()),
    contentTokens: new Set(contentTokens),
  };
}

function inverseDocumentFrequencies(
  query: ReadonlySet<string>,
  documents: readonly MemoryDocument[],
): ReadonlyMap<string, number> {
  const frequencies = new Map<string, number>();
  for (const document of documents) {
    for (const term of document.tokenSet) {
      frequencies.set(term, (frequencies.get(term) ?? 0) + 1);
    }
  }
  return new Map(
    [...query].map((term) => [
      term,
      Math.log(1 + documents.length / Math.max(1, frequencies.get(term) ?? 0)),
    ]),
  );
}

function lexicalScore(document: MemoryDocument, inverseFrequencies: ReadonlyMap<string, number>) {
  let score = 0;
  for (const [term, inverseDocumentFrequency] of inverseFrequencies) {
    const termFrequency = (document.termCounts.get(term) ?? 0) / Math.max(1, document.tokenCount);
    const fieldBoost =
      (document.titleTokens.has(term) ? 4 : 0) + (document.keywordTokens.has(term) ? 2 : 0);
    score += (termFrequency + fieldBoost) * inverseDocumentFrequency;
  }
  return score;
}

function fuzzyScore(queryBigrams: ReadonlySet<string>, candidate: ReadonlySet<string>): number {
  if (queryBigrams.size === 0) return 0;
  let overlap = 0;
  for (const token of queryBigrams) {
    if (candidate.has(token)) overlap += 1;
  }
  return overlap / queryBigrams.size;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  let overlap = 0;
  for (const token of left) {
    if (right.has(token)) overlap += 1;
  }
  return overlap / Math.max(1, left.size + right.size - overlap);
}

function diversify(
  matches: readonly MemoryRetrievalMatch[],
  limit: number,
  contentTokens: ReadonlyMap<PaseoMemoryDetail, ReadonlySet<string>>,
): MemoryRetrievalMatch[] {
  const selected: MemoryRetrievalMatch[] = [];
  const remaining = [...matches];
  while (selected.length < limit && remaining.length > 0) {
    let bestIndex = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = remaining[index]!;
      const candidateTokens = contentTokens.get(candidate.detail)!;
      const redundancy = selected.reduce(
        (max, existing) =>
          Math.max(max, jaccard(candidateTokens, contentTokens.get(existing.detail)!)),
        0,
      );
      const score = candidate.score * 0.82 - redundancy * 0.18;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    selected.push(remaining.splice(bestIndex, 1)[0]!);
  }
  return selected;
}

export function retrieveRelevantMemoryMatches(
  prompt: string,
  details: readonly PaseoMemoryDetail[],
  options: MemoryRetrievalOptions,
): MemoryRetrievalMatch[] {
  if (options.limit <= 0) return [];
  const now = options.now ?? Date.now();
  const query = new Set(tokenize(prompt));
  const visible = details.filter(
    (detail) =>
      effectiveMemoryStatus(detail, now) === "active" &&
      (!options.scopes || areMemoryScopesVisible(detail, options.scopes)),
  );
  const baselineMatches = options.includeBaseline
    ? visible
        .filter(
          (detail) =>
            (detail.scopes ?? [detail.scope]).some((scope) => scope?.type === "global") &&
            detail.category === "preference" &&
            (detail.origin === "explicit" || (detail.importance ?? 0.5) >= 0.8),
        )
        .map((detail) => ({
          detail,
          score:
            0.25 +
            (detail.origin === "explicit" ? 0.15 : 0) +
            (detail.importance ?? 0.5) * 0.1 +
            memoryFeedbackWeight(detail) * 0.05,
          reasons: ["baseline"],
        }))
        .toSorted(
          (left, right) =>
            right.score - left.score || right.detail.updatedAt.localeCompare(left.detail.updatedAt),
        )
    : [];
  if (query.size === 0) return baselineMatches.slice(0, options.limit);
  const documents = visible.map(createDocument);
  const inverseFrequencies = inverseDocumentFrequencies(query, documents);
  const queryBigrams = new Set([...query].filter((token) => token.length === 2));
  const contentTokens = new Map(
    documents.map((document) => [document.detail, document.contentTokens]),
  );
  const topicalMatches = documents
    .map((document) => {
      const lexical = lexicalScore(document, inverseFrequencies);
      const fuzzy = fuzzyScore(queryBigrams, document.tokenSet);
      const confidence = document.detail.confidence;
      const importance = document.detail.importance ?? 0.5;
      const freshness = memoryFreshnessWeight(document.detail, now);
      const feedback = memoryFeedbackWeight(document.detail);
      const explicitBoost = document.detail.origin === "explicit" ? 0.18 : 0;
      const scopeBoost = (document.detail.scopes ?? [document.detail.scope]).some(
        (scope) => memoryScopeKey(scope) !== "global",
      )
        ? 0.12
        : 0;
      const hasTopicalMatch = lexical > 0 || fuzzy > 0;
      const score =
        lexical * 0.58 +
        fuzzy * 0.12 +
        confidence * 0.08 +
        importance * 0.08 +
        freshness * 0.07 +
        feedback * 0.07 +
        explicitBoost +
        scopeBoost;
      const reasons = [
        lexical > 0 ? "keyword" : null,
        fuzzy > 0 ? "semantic" : null,
        explicitBoost > 0 ? "explicit" : null,
        scopeBoost > 0 ? "scope" : null,
      ].filter((value): value is string => value !== null);
      return { detail: document.detail, score, reasons, hasTopicalMatch };
    })
    .filter((entry) => entry.hasTopicalMatch && entry.score > 0.1)
    .toSorted(
      (left, right) =>
        right.score - left.score || right.detail.updatedAt.localeCompare(left.detail.updatedAt),
    )
    .slice(0, options.maxCandidates ?? Math.max(options.limit * 6, 12))
    .map(({ hasTopicalMatch: _hasTopicalMatch, ...entry }) => entry);
  const topicalIds = new Set(topicalMatches.map((match) => match.detail.id));
  return diversify(
    [...topicalMatches, ...baselineMatches.filter((match) => !topicalIds.has(match.detail.id))],
    options.limit,
    contentTokens,
  );
}

export function retrieveRelevantMemoryDetails(
  prompt: string,
  details: readonly PaseoMemoryDetail[],
  options: MemoryRetrievalOptions,
): PaseoMemoryDetail[] {
  return retrieveRelevantMemoryMatches(prompt, details, options).map((match) => match.detail);
}
