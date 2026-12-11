import { describe, expect, it } from "vitest";
import {
  type AgentHistorySearchCandidate,
  describeAgentHistoryMatches,
  matchesAgentHistoryQuery,
  rankAgentHistoryCandidates,
  scoreAgentHistoryCandidate,
} from "./agent-history-search.js";

function candidate(input: {
  title?: string | null;
  workspaceName?: string | null;
  branch?: string | null;
  projectName?: string;
  updatedAt?: string;
}): AgentHistorySearchCandidate & { agent: { id: string; updatedAt: string } } {
  const branch = input.branch ?? null;
  return {
    agent: {
      id: input.title ?? "agent",
      title: input.title ?? null,
      updatedAt: input.updatedAt ?? "2026-08-07T00:00:00.000Z",
    },
    project: {
      projectKey: "key",
      projectName: input.projectName ?? "getpaseo/paseo",
      workspaceName: input.workspaceName ?? null,
      checkout: {
        cwd: "/tmp/repo",
        isGit: branch !== null,
        currentBranch: branch,
        remoteUrl: null,
        worktreeRoot: "/tmp/repo",
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    },
    // The module only reads the four names; the rest of the payload is the
    // session's business.
  } as unknown as AgentHistorySearchCandidate & { agent: { id: string; updatedAt: string } };
}

describe("matchesAgentHistoryQuery", () => {
  it("rejects scattered letters across words while keeping within-word subsequences", () => {
    expect(
      matchesAgentHistoryQuery(
        "terminal",
        candidate({
          title: "Let me diagnose this problem in a diagnose this problem and",
        }),
      ),
    ).toBe(false);
    expect(matchesAgentHistoryQuery("trmnl", candidate({ title: "Fix terminal resizing" }))).toBe(
      true,
    );
  });

  it("matches the workspace name", () => {
    expect(
      matchesAgentHistoryQuery("stripe", candidate({ workspaceName: "Add Stripe billing" })),
    ).toBe(true);
  });

  it("matches the agent title", () => {
    expect(
      matchesAgentHistoryQuery("entitlements", candidate({ title: "Reshape entitlements" })),
    ).toBe(true);
  });

  it("matches the branch name", () => {
    expect(matchesAgentHistoryQuery("billing", candidate({ branch: "add-stripe-billing" }))).toBe(
      true,
    );
  });

  it("matches the project name", () => {
    expect(matchesAgentHistoryQuery("paseo", candidate({ projectName: "getpaseo/paseo" }))).toBe(
      true,
    );
  });

  it("requires every token to match somewhere", () => {
    const entry = candidate({ workspaceName: "Add Stripe billing", branch: "main" });
    expect(matchesAgentHistoryQuery("stripe main", entry)).toBe(true);
    expect(matchesAgentHistoryQuery("stripe rosetta", entry)).toBe(false);
  });

  it("tolerates a typo", () => {
    expect(
      matchesAgentHistoryQuery("bulling", candidate({ workspaceName: "Add Stripe billing" })),
    ).toBe(true);
  });

  it("tolerates a transposed branch name", () => {
    expect(matchesAgentHistoryQuery("mian", candidate({ branch: "main" }))).toBe(true);
    expect(matchesAgentHistoryQuery("rain", candidate({ branch: "main" }))).toBe(false);
  });

  it("keeps candidates for a blank query", () => {
    expect(matchesAgentHistoryQuery("   ", candidate({ title: "anything" }))).toBe(true);
  });
});

const byUpdatedAtDesc = (
  left: { agent: { updatedAt: string } },
  right: { agent: { updatedAt: string } },
) => right.agent.updatedAt.localeCompare(left.agent.updatedAt);

describe("scoreAgentHistoryCandidate", () => {
  it("finds answer text and later prompts even when none of the names match", () => {
    const entry = {
      ...candidate({ title: "排查 3 条异常数据告警" }),
      content: ["当前宿主环境无独立子 Agent 创建接口", "请核对第二笔订单"],
    };
    expect(scoreAgentHistoryCandidate("当前宿主环境无独立子 Agent 创建接口", entry)).not.toBeNull();
    expect(matchesAgentHistoryQuery("第二笔订单", entry)).toBe(true);
    expect(scoreAgentHistoryCandidate("告警 第二笔订单", entry)).not.toBeNull();
  });

  it("does not assemble scattered body characters into a match", () => {
    const entry = { ...candidate({ title: "Review" }), content: ["diagnose this problem and"] };
    expect(scoreAgentHistoryCandidate("terminal", entry)).toBeNull();
  });

  it.each([
    ["stripe", { workspaceName: "Add Stripe billing" }],
    ["entitlements", { title: "Reshape entitlements" }],
    ["billing", { branch: "add-stripe-billing" }],
    ["paseo", { projectName: "getpaseo/paseo" }],
    ["bulling", { workspaceName: "Add Stripe billing" }],
    ["mian", { branch: "main" }],
  ])("scores %s in its matching field", (query, input) => {
    expect(scoreAgentHistoryCandidate(query, candidate(input))).not.toBeNull();
  });

  it("requires every token while keeping the empty query out of ranking", () => {
    const entry = candidate({ workspaceName: "Add Stripe billing", branch: "main" });
    expect(scoreAgentHistoryCandidate("stripe main", entry)).not.toBeNull();
    expect(scoreAgentHistoryCandidate("stripe rosetta", entry)).toBeNull();
    expect(scoreAgentHistoryCandidate("rain", candidate({ branch: "main" }))).toBeNull();
    expect(scoreAgentHistoryCandidate("   ", entry)).toBeNull();
  });
});

describe("rankAgentHistoryCandidates", () => {
  it("drops nonmatches", () => {
    expect(
      rankAgentHistoryCandidates(
        "stripe",
        [candidate({ title: "Add Stripe billing" }), candidate({ title: "Fix terminal resize" })],
        byUpdatedAtDesc,
      ).map(({ candidate: entry }) => entry.agent.title),
    ).toEqual(["Add Stripe billing"]);
  });

  it("ranks whole words above substrings", () => {
    expect(
      rankAgentHistoryCandidates(
        "bill",
        [candidate({ title: "unbilled usage report" }), candidate({ title: "bill the customer" })],
        byUpdatedAtDesc,
      ).map(({ candidate: entry }) => entry.agent.title),
    ).toEqual(["bill the customer", "unbilled usage report"]);
  });

  it("ranks workspace names above shared project names", () => {
    const ranked = rankAgentHistoryCandidates(
      "paseo",
      [
        candidate({ title: "unrelated work", projectName: "getpaseo/paseo" }),
        candidate({ workspaceName: "paseo", projectName: "getpaseo/paseo" }),
      ],
      byUpdatedAtDesc,
    );
    expect(ranked[0].candidate.project.workspaceName).toBe("paseo");
  });

  it("ranks exact hits above typo hits", () => {
    expect(
      rankAgentHistoryCandidates(
        "billing",
        [
          candidate({ title: "bulling the customer" }),
          candidate({ title: "prorated billing edge cases" }),
        ],
        byUpdatedAtDesc,
      ).map(({ candidate: entry }) => entry.agent.title),
    ).toEqual(["prorated billing edge cases", "bulling the customer"]);
  });

  it("uses the caller's ordering to break ties", () => {
    expect(
      rankAgentHistoryCandidates(
        "stripe",
        [
          candidate({ title: "stripe one", updatedAt: "2026-08-01T00:00:00.000Z" }),
          candidate({ title: "stripe two", updatedAt: "2026-08-06T00:00:00.000Z" }),
        ],
        byUpdatedAtDesc,
      ).map(({ candidate: entry }) => entry.agent.title),
    ).toEqual(["stripe two", "stripe one"]);
  });
});

describe("describeAgentHistoryMatches", () => {
  it("describes the matching field and range", () => {
    expect(
      describeAgentHistoryMatches("stripe", candidate({ workspaceName: "Add Stripe billing" })),
    ).toEqual([{ field: "workspace", ranges: [{ start: 4, length: 6 }] }]);
  });

  it("describes tokens spread across fields", () => {
    expect(
      describeAgentHistoryMatches(
        "stripe main",
        candidate({
          workspaceName: "Add Stripe billing",
          branch: "main",
        }),
      ),
    ).toEqual([
      { field: "workspace", ranges: [{ start: 4, length: 6 }] },
      { field: "branch", ranges: [{ start: 0, length: 4 }] },
    ]);
  });

  it("merges overlapping token ranges", () => {
    expect(
      describeAgentHistoryMatches("bill billing", candidate({ title: "prorated billing" })),
    ).toEqual([{ field: "title", ranges: [{ start: 9, length: 7 }] }]);
  });

  it("highlights the complete word behind a typo", () => {
    expect(
      describeAgentHistoryMatches("bulling", candidate({ title: "customer billing" })),
    ).toEqual([{ field: "title", ranges: [{ start: 9, length: 7 }] }]);
  });

  it("returns no ranges for nonmatches", () => {
    expect(
      describeAgentHistoryMatches("rosetta", candidate({ title: "customer billing" })),
    ).toEqual([]);
  });
});
