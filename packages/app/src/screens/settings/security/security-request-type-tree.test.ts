import { describe, expect, it } from "vitest";
import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import { buildSecurityRequestTypeTree } from "./security-request-type-tree";

function toolSummary(
  parameters: string,
  count: number,
  latestTimestamp: string,
): SecurityRequestTypeSummary {
  return {
    requestType: {
      kind: "tool",
      provider: "traecli",
      toolName: "Bash",
      parameters,
    },
    count,
    latestTimestamp,
    latestProjectId: "project-1",
    latestProjectName: "结算",
    latestAllowed: true,
  };
}

describe("security request type tree", () => {
  it("groups commands into executable and progressive subcommand levels", () => {
    const tree = buildSecurityRequestTypeTree([
      toolSummary(
        "bytedcli --no-auto-upgrade --json api-test gen-request --psm life.settle.ledger_center --function-name MGetLedgerByLedgerId",
        2,
        "2026-10-22T11:53:47.000Z",
      ),
      toolSummary(
        "bytedcli --no-auto-upgrade --json api-test gen-request --psm life.settle.ledger_center --function-name MGetTriggerByTriggerId",
        1,
        "2026-10-22T11:53:45.000Z",
      ),
      toolSummary(
        "bytedcli --no-auto-upgrade --json codebase search code --query LedgerTrigger --limit 30",
        3,
        "2026-10-22T11:53:48.000Z",
      ),
    ]);

    expect(tree.flatSummaries).toEqual([]);
    expect(tree.commandNodes).toHaveLength(1);
    const root = tree.commandNodes[0]!;
    expect(root.label).toBe("bytedcli");
    expect(root.count).toBe(6);
    expect(root.children.map((node) => node.label)).toEqual([
      "bytedcli api-test",
      "bytedcli codebase",
    ]);

    const apiTest = root.children[0]!;
    expect(apiTest.count).toBe(3);
    expect(apiTest.children[0]?.label).toBe("bytedcli api-test gen-request");
    expect(apiTest.children[0]?.summaries).toHaveLength(2);
    expect(apiTest.requestType).toMatchObject({
      provider: "traecli",
      toolName: "Bash",
      parameters: "bytedcli api-test",
    });
  });

  it("keeps non-command request types in the flat section", () => {
    const summary: SecurityRequestTypeSummary = {
      requestType: {
        kind: "tool",
        provider: "claude",
        toolName: "Read",
      },
      count: 1,
      latestTimestamp: "2026-10-22T11:53:47.000Z",
      latestProjectId: null,
      latestProjectName: null,
      latestAllowed: true,
    };

    expect(buildSecurityRequestTypeTree([summary])).toEqual({
      commandNodes: [],
      flatSummaries: [summary],
    });
  });
});
