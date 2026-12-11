import type {
  AgentSearchMatch,
  AgentSnapshotPayload,
  ProjectPlacementPayload,
} from "@getpaseo/protocol/messages";
import {
  compareMatchScores,
  fuzzyPolicyForToken,
  matchRanges,
  scoreMatch,
  tokenizeQuery,
  type MatchRange,
  type MatchScore,
} from "@getpaseo/protocol/search/text-match";

export interface AgentHistorySearchCandidate {
  agent: AgentSnapshotPayload;
  project: ProjectPlacementPayload;
  /** Persisted message text, read only for a search and never included in the response. */
  content?: readonly string[];
}

const SEARCH_FIELDS = ["workspace", "title", "branch", "project"] as const;
type SearchField = (typeof SEARCH_FIELDS)[number];

function searchableFields({ agent, project, content }: AgentHistorySearchCandidate): string[] {
  return [
    project.workspaceName ?? "",
    agent.title ?? "",
    project.checkout.currentBranch ?? "",
    project.projectName,
    ...(content ?? []),
  ];
}

interface FieldMatch {
  score: MatchScore;
  fieldRank: number;
  token: string;
}

function matchAgentHistoryCandidate(
  query: string,
  candidate: AgentHistorySearchCandidate,
): FieldMatch[] | null {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0) return null;
  const fields = searchableFields(candidate);
  const matches: FieldMatch[] = [];
  for (const token of tokens) {
    let best: FieldMatch | null = null;
    const fuzzy = fuzzyPolicyForToken(token);
    for (let fieldRank = 0; fieldRank < fields.length; fieldRank += 1) {
      if (!fields[fieldRank]) continue;
      const score = scoreMatch(
        token,
        fields[fieldRank],
        fieldRank < SEARCH_FIELDS.length ? { fuzzy } : { subsequence: false },
      );
      if (score && (!best || compareMatchScores(score, best.score) < 0)) {
        best = { score, fieldRank, token };
      }
    }
    if (!best) return null;
    matches.push(best);
  }
  return matches;
}

export function scoreAgentHistoryCandidate(
  query: string,
  candidate: AgentHistorySearchCandidate,
): number | null {
  const matches = matchAgentHistoryCandidate(query, candidate);
  return matches
    ? matches.reduce(
        (sum, match) =>
          sum +
          match.score.tier * 1_000 +
          Math.min(match.fieldRank, SEARCH_FIELDS.length) * 100 +
          Math.min(match.score.offset, 99),
        0,
      )
    : null;
}

function mergeRanges(ranges: MatchRange[]): MatchRange[] {
  const merged: MatchRange[] = [];
  for (const range of [...ranges].sort((left, right) => left.start - right.start)) {
    const last = merged.at(-1);
    if (last && range.start <= last.start + last.length) {
      last.length = Math.max(last.length, range.start + range.length - last.start);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export function describeAgentHistoryMatches(
  query: string,
  candidate: AgentHistorySearchCandidate,
): AgentSearchMatch[] {
  const matches = matchAgentHistoryCandidate(query, candidate);
  if (!matches) return [];
  const fields = searchableFields(candidate);
  const rangesByField = new Map<SearchField, MatchRange[]>();
  for (const match of matches) {
    // Keep the wire's established name-field enum compatible with older clients.
    if (match.fieldRank >= SEARCH_FIELDS.length) continue;
    const field = SEARCH_FIELDS[match.fieldRank];
    rangesByField.set(field, [
      ...(rangesByField.get(field) ?? []),
      ...matchRanges(match.token, fields[match.fieldRank], match.score),
    ]);
  }
  return [...rangesByField].map(([field, ranges]) => ({ field, ranges: mergeRanges(ranges) }));
}

export interface RankedAgentHistoryCandidate<T extends AgentHistorySearchCandidate> {
  candidate: T;
  searchScore: number;
}

/** Rank the complete candidate set before the caller selects its response page. */
export function rankAgentHistoryCandidates<T extends AgentHistorySearchCandidate>(
  query: string,
  candidates: readonly T[],
  compareTies: (left: T, right: T) => number,
): RankedAgentHistoryCandidate<T>[] {
  const ranked: RankedAgentHistoryCandidate<T>[] = [];
  for (const candidate of candidates) {
    const searchScore = scoreAgentHistoryCandidate(query, candidate);
    if (searchScore !== null) ranked.push({ candidate, searchScore });
  }
  return ranked.sort(
    (left, right) =>
      left.searchScore - right.searchScore || compareTies(left.candidate, right.candidate),
  );
}

/** Names and the complete persisted conversation, using the same rules as ranked search. */
export function matchesAgentHistoryQuery(
  query: string,
  candidate: AgentHistorySearchCandidate,
): boolean {
  return !query.trim() || scoreAgentHistoryCandidate(query, candidate) !== null;
}
