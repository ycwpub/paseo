import { describe, expect, it } from "vitest";
import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import { buildSecurityRequestTypeTree } from "./security-request-type-tree";
import { paginateSecurityRequestTypeTree } from "./security-request-type-pagination";

function commandSummary(parameters: string): SecurityRequestTypeSummary {
  return {
    requestType: {
      kind: "tool",
      provider: "traecli",
      toolName: "Bash",
      parameters,
    },
    count: 1,
    latestTimestamp: "2026-10-22T12:00:00.000Z",
    latestProjectId: null,
    latestProjectName: null,
    latestAllowed: true,
  };
}

describe("security request type top-level pagination", () => {
  it("counts root nodes instead of raw request types", () => {
    const tree = buildSecurityRequestTypeTree([
      commandSummary("bytedcli api-test request-one"),
      commandSummary("bytedcli api-test request-two"),
      commandSummary("node script.js"),
    ]);

    const page = paginateSecurityRequestTypeTree(tree, 1, 10);
    expect(page.totalItems).toBe(2);
    expect(page.totalPages).toBe(1);
    expect(page.tree.commandNodes.map((node) => node.label)).toEqual(["bytedcli", "node"]);
  });

  it("keeps one root node on exactly one page", () => {
    const tree = buildSecurityRequestTypeTree([
      commandSummary("bytedcli api-test request-one"),
      commandSummary("bytedcli api-test request-two"),
      commandSummary("node script.js"),
    ]);

    expect(
      paginateSecurityRequestTypeTree(tree, 1, 1).tree.commandNodes.map((node) => node.label),
    ).toEqual(["bytedcli"]);
    expect(
      paginateSecurityRequestTypeTree(tree, 2, 1).tree.commandNodes.map((node) => node.label),
    ).toEqual(["node"]);
  });
});
