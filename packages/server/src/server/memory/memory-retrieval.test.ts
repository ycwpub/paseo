import { describe, expect, test } from "vitest";
import type { PaseoMemoryDetail } from "@getpaseo/protocol/messages";
import {
  retrieveRelevantMemoryDetails,
  retrieveRelevantMemoryMatches,
  type MemoryRetrievalMatch,
  type MemoryRetrievalOptions,
} from "./memory-retrieval.js";
import {
  areMemoryScopesVisible,
  effectiveMemoryStatus,
  memoryFeedbackWeight,
  memoryFreshnessWeight,
  memoryScopeKey,
} from "./memory-model.js";

function detail(id: string, title: string, content: string, keywords: string[]): PaseoMemoryDetail {
  return {
    id,
    title,
    category: "other",
    keywords,
    path: `/tmp/${id}.md`,
    charCount: content.length,
    content,
    confidence: 1,
    sourceAgentIds: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    lastAccessedAt: null,
  };
}

// Keep the pre-optimization algorithm as an exact score/order oracle.
function referenceTokens(value: string): string[] {
  const stopWords = new Set([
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
  const normalized = value.toLowerCase();
  const tokens = normalized
    .split(/[^\p{L}\p{N}]+/gu)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2 && !stopWords.has(token));
  for (const run of normalized.match(/[\u3400-\u9fff]+/gu) ?? []) {
    tokens.push(run);
    for (let index = 0; index < run.length - 1; index += 1) {
      tokens.push(run.slice(index, index + 2));
    }
  }
  return tokens;
}

function referenceMatches(
  prompt: string,
  details: readonly PaseoMemoryDetail[],
  options: MemoryRetrievalOptions,
): MemoryRetrievalMatch[] {
  if (options.limit <= 0) return [];
  const now = options.now ?? Date.now();
  const query = new Set(referenceTokens(prompt));
  const visible = details.filter(
    (entry) =>
      effectiveMemoryStatus(entry, now) === "active" &&
      (!options.scopes || areMemoryScopesVisible(entry, options.scopes)),
  );
  const compare = (left: MemoryRetrievalMatch, right: MemoryRetrievalMatch) =>
    right.score - left.score || right.detail.updatedAt.localeCompare(left.detail.updatedAt);
  const baseline = options.includeBaseline
    ? visible
        .filter(
          (entry) =>
            (entry.scopes ?? [entry.scope]).some((scope) => scope?.type === "global") &&
            entry.category === "preference" &&
            (entry.origin === "explicit" || (entry.importance ?? 0.5) >= 0.8),
        )
        .map((entry) => ({
          detail: entry,
          score:
            0.25 +
            (entry.origin === "explicit" ? 0.15 : 0) +
            (entry.importance ?? 0.5) * 0.1 +
            memoryFeedbackWeight(entry) * 0.05,
          reasons: ["baseline"],
        }))
        .toSorted(compare)
    : [];
  if (query.size === 0) return baseline.slice(0, options.limit);
  const documents = visible.map((entry) => {
    const title = new Set(referenceTokens(entry.title));
    const keywords = new Set(referenceTokens(entry.keywords.join(" ")));
    const tokens = [...title, ...keywords, ...referenceTokens(entry.content)];
    return { detail: entry, title, keywords, tokens, tokenSet: new Set(tokens) };
  });
  const topical = documents
    .map((document) => {
      let lexical = 0;
      for (const term of query) {
        const df = documents.reduce(
          (count, candidate) => count + (candidate.tokenSet.has(term) ? 1 : 0),
          0,
        );
        const tf =
          document.tokens.filter((token) => token === term).length /
          Math.max(1, document.tokens.length);
        const boost = (document.title.has(term) ? 4 : 0) + (document.keywords.has(term) ? 2 : 0);
        lexical += (tf + boost) * Math.log(1 + documents.length / Math.max(1, df));
      }
      const bigrams = new Set(referenceTokens(prompt).filter((token) => token.length === 2));
      const candidate = new Set(
        referenceTokens(
          `${document.detail.title} ${document.detail.keywords.join(" ")} ${document.detail.content}`,
        ),
      );
      const fuzzy = bigrams.size
        ? [...bigrams].filter((token) => candidate.has(token)).length / bigrams.size
        : 0;
      const entry = document.detail;
      const explicit = entry.origin === "explicit" ? 0.18 : 0;
      const scope = (entry.scopes ?? [entry.scope]).some(
        (value) => memoryScopeKey(value) !== "global",
      )
        ? 0.12
        : 0;
      const score =
        lexical * 0.58 +
        fuzzy * 0.12 +
        entry.confidence * 0.08 +
        (entry.importance ?? 0.5) * 0.08 +
        memoryFreshnessWeight(entry, now) * 0.07 +
        memoryFeedbackWeight(entry) * 0.07 +
        explicit +
        scope;
      const reasons = [
        lexical > 0 ? "keyword" : null,
        fuzzy > 0 ? "semantic" : null,
        explicit > 0 ? "explicit" : null,
        scope > 0 ? "scope" : null,
      ].filter((value): value is string => value !== null);
      return { detail: entry, score, reasons, hasTopicalMatch: lexical > 0 || fuzzy > 0 };
    })
    .filter((entry) => entry.hasTopicalMatch && entry.score > 0.1)
    .toSorted(compare)
    .slice(0, options.maxCandidates ?? Math.max(options.limit * 6, 12))
    .map(({ hasTopicalMatch: _hasTopicalMatch, ...entry }) => entry);
  const ids = new Set(topical.map((match) => match.detail.id));
  const remaining = [...topical, ...baseline.filter((match) => !ids.has(match.detail.id))];
  const selected: MemoryRetrievalMatch[] = [];
  while (selected.length < options.limit && remaining.length > 0) {
    let bestIndex = 0;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < remaining.length; index += 1) {
      const candidate = remaining[index]!;
      const tokens = new Set(referenceTokens(candidate.detail.content));
      const redundancy = selected.reduce((max, existing) => {
        const other = new Set(referenceTokens(existing.detail.content));
        const overlap = [...tokens].filter((token) => other.has(token)).length;
        return Math.max(max, overlap / Math.max(1, tokens.size + other.size - overlap));
      }, 0);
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

const NOW = new Date("2026-01-02T00:00:00.000Z").getTime();

function parityDetails(): PaseoMemoryDetail[] {
  return [
    detail("repeat", "Build BUILD workflow", "build build build restart 中文中文", [
      "build",
      "BUILD",
      "restart",
      "中文",
    ]),
    detail("duplicate", "Build BUILD workflow", "build build build restart 中文中文", [
      "build",
      "BUILD",
      "restart",
      "中文",
    ]),
    {
      ...detail("newer", "Build BUILD workflow", "build build build restart 中文中文", [
        "build",
        "BUILD",
        "restart",
        "中文",
      ]),
      updatedAt: "2026-01-02T00:00:00.000Z",
    },
    detail("diverse", "Build workflow", "build unrelated deployment route", ["build"]),
    detail("chinese", "中文简洁回答", "中文回答，用户希望中文简洁回答。", ["中文", "回答"]),
    detail("bigrams", "Go CI", "go ci on go ci", ["go", "ci"]),
    detail("empty", "", "", []),
    {
      ...detail("explicit", "Response language", "Always answer in Chinese.", ["Chinese"]),
      category: "preference",
      origin: "explicit",
      importance: 1,
      scope: { type: "global" },
      helpfulCount: 4,
      unhelpfulCount: 1,
    },
    {
      ...detail("baseline", "Response style", "Use short sentences.", []),
      category: "preference",
      importance: 0.8,
      scopes: [{ type: "global" }, { type: "project", id: "a" }],
    },
    {
      ...detail("project-a", "Build command", "build:a build:a", ["build"]),
      scope: { type: "project", id: "a" },
      confidence: 0.6,
      importance: 0,
      updatedAt: "invalid-date",
    },
    {
      ...detail("assistant", "Build command", "build in assistant", ["build"]),
      scopes: [
        { type: "project", id: "b" },
        { type: "assistant", id: "a" },
      ],
      origin: "automatic",
      helpfulCount: 0,
      unhelpfulCount: 9,
    },
    {
      ...detail("hidden", "Build command", "build hidden", ["build"]),
      scope: { type: "project", id: "b" },
    },
    ...(["expired", "disputed", "superseded"] as const).map((status) =>
      Object.assign(detail(status, "Build command", "build invalid", ["build"]), { status }),
    ),
    {
      ...detail("expired-at-now", "Build command", "build expired", ["build"]),
      validUntil: "2026-01-02T00:00:00.000Z",
    },
  ];
}

describe("retrieveRelevantMemoryDetails", () => {
  test("ranks English and Chinese topic details by lexical relevance", () => {
    const details = [
      detail("build", "Build workflow", "Compile and restart Paseo before testing.", [
        "build",
        "restart",
      ]),
      detail("language", "回答偏好", "用户希望使用中文回答，并保持简洁。", ["中文", "简洁"]),
      detail("travel", "Travel", "The user likes window seats.", ["flight"]),
    ];

    expect(
      retrieveRelevantMemoryDetails("请用中文简洁回答", details, { limit: 2 }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["language"]);
    expect(
      retrieveRelevantMemoryDetails("build and restart the Paseo app", details, { limit: 2 }).map(
        (entry) => entry.id,
      ),
    ).toEqual(["build"]);
  });

  test("isolates scoped memories and excludes expired or disputed entries", () => {
    const details: PaseoMemoryDetail[] = [
      {
        ...detail("project-a", "Build command", "Run npm run build:a.", ["build"]),
        scope: { type: "project", id: "a" },
      },
      {
        ...detail("project-b", "Build command", "Run npm run build:b.", ["build"]),
        scope: { type: "project", id: "b" },
      },
      {
        ...detail("expired", "Build command", "Never use this.", ["build"]),
        status: "expired",
      },
      {
        ...detail("disputed", "Build command", "This is incorrect.", ["build"]),
        status: "disputed",
      },
    ];

    expect(
      retrieveRelevantMemoryDetails("build command", details, {
        limit: 10,
        scopes: [{ type: "global" }, { type: "project", id: "a" }],
      }).map((entry) => entry.id),
    ).toEqual(["project-a"]);
  });

  test("uses explicit origin and feedback to break otherwise similar rankings", () => {
    const automatic = detail("automatic", "Answer format", "Use concise bullets.", ["concise"]);
    const explicit: PaseoMemoryDetail = {
      ...detail("explicit", "Answer format", "Use concise numbered bullets.", ["concise"]),
      origin: "explicit",
      helpfulCount: 4,
      unhelpfulCount: 0,
    };

    const matches = retrieveRelevantMemoryMatches(
      "answer with concise bullets",
      [automatic, explicit],
      {
        limit: 2,
        now: new Date("2026-01-02T00:00:00.000Z").getTime(),
      },
    );

    expect(matches.map((match) => match.detail.id)).toEqual(["explicit", "automatic"]);
    expect(matches[0]?.reasons).toContain("explicit");
  });

  test("includes explicit global preferences as baseline context", () => {
    const preference: PaseoMemoryDetail = {
      ...detail("language", "Response language", "Always answer in Chinese.", ["Chinese"]),
      category: "preference",
      origin: "explicit",
      importance: 1,
      scope: { type: "global" },
    };

    expect(
      retrieveRelevantMemoryMatches("unrelated question", [preference], {
        limit: 3,
        includeBaseline: true,
      }),
    ).toEqual([
      expect.objectContaining({
        detail: expect.objectContaining({ id: "language" }),
        reasons: ["baseline"],
      }),
    ]);
  });

  test.each([
    ["English repetition", "BUILD build and restart"],
    ["Chinese runs", "请用中文简洁回答"],
    ["two-character words", "go CI on"],
    ["absent terms", "missingterm build missingterm"],
    ["baseline-only matches", "unrelated question"],
    ["empty token query", "the and your a !"],
    [
      "long query with trailing matches",
      `${Array.from({ length: 512 }, (_, index) => `padding${index}`).join(" ")} build 中文`,
    ],
  ])("preserves exact scores, reasons and ordering: %s", (_name, prompt) => {
    const details = parityDetails();
    const optionSets: MemoryRetrievalOptions[] = [
      { limit: 8, now: NOW },
      {
        limit: 5,
        maxCandidates: 2,
        includeBaseline: true,
        now: NOW,
        scopes: [{ type: "global" }, { type: "project", id: "a" }, { type: "assistant", id: "a" }],
      },
      { limit: 3, maxCandidates: 0, includeBaseline: true, scopes: [], now: NOW },
      { limit: 4, maxCandidates: 1, includeBaseline: true, now: NOW },
      { limit: 0, includeBaseline: true, now: NOW },
      { limit: 20, maxCandidates: -1, includeBaseline: true, now: NOW },
    ];
    for (const options of optionSets) {
      expect(retrieveRelevantMemoryMatches(prompt, details, options)).toEqual(
        referenceMatches(prompt, details, options),
      );
    }
  });

  test("does not let hidden or inactive documents affect visible scores", () => {
    const details = parityDetails();
    const visible = details.filter((entry) =>
      ["repeat", "duplicate", "newer", "diverse"].includes(entry.id),
    );
    const excluded = details.filter((entry) =>
      ["hidden", "expired", "disputed", "superseded", "expired-at-now"].includes(entry.id),
    );
    const options = { limit: 4, now: NOW, scopes: [{ type: "global" as const }] };
    const expected = referenceMatches("build", visible, options);
    expect(retrieveRelevantMemoryMatches("build", [...visible, ...excluded], options)).toEqual(
      expected,
    );
  });

  test("reads each visible document field once across scoring and diversification", () => {
    const reads = { title: 0, keywords: 0, content: 0 };
    const details = Array.from({ length: 16 }, (_, index) => {
      const entry = detail(`bounded-${index}`, `Build ${index}`, `build content ${index}`, [
        "build",
      ]);
      return {
        ...entry,
        get title() {
          reads.title += 1;
          return entry.title;
        },
        get keywords() {
          reads.keywords += 1;
          return entry.keywords;
        },
        get content() {
          reads.content += 1;
          return entry.content;
        },
      };
    });
    const matches = retrieveRelevantMemoryMatches("build", details, {
      limit: 8,
      maxCandidates: 16,
      now: NOW,
    });
    expect(matches).toHaveLength(8);
    console.info("retrieval document field reads", reads);
    expect(reads).toEqual({ title: 16, keywords: 16, content: 16 });
  });

  test("never reads the document fields of hidden or inactive memories", () => {
    const excluded = parityDetails()
      .filter((entry) =>
        ["hidden", "expired", "disputed", "superseded", "expired-at-now"].includes(entry.id),
      )
      .map((entry) => {
        for (const field of ["title", "keywords", "content"]) {
          Object.defineProperty(entry, field, {
            get() {
              throw new Error(`read excluded ${field}: ${entry.id}`);
            },
          });
        }
        return entry;
      });
    expect(
      retrieveRelevantMemoryMatches("build", excluded, {
        limit: 3,
        includeBaseline: true,
        now: NOW,
        scopes: [{ type: "global" }],
      }),
    ).toEqual([]);
  });
});
