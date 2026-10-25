import React, { useCallback, useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityRequestTypeSummary } from "@getpaseo/protocol/messages";
import { applyIgnoredChildNodes, buildSecurityRequestTypeTree } from "./security-request-type-tree";
import { SecurityRequestTypeTreeList } from "./security-request-type-tree-list";

beforeEach(() => vi.stubGlobal("React", React));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const olderCommand = "wc -l old.txt && sed -n '1,10p' old.txt";
const latestCommand = "wc -l sample.txt && sed -n '1,120p' sample.txt";

function summary(parameters: string, latestTimestamp: string): SecurityRequestTypeSummary {
  return {
    requestType: { kind: "tool", provider: "traecli", toolName: "Bash", parameters },
    count: 1,
    latestTimestamp,
    latestProjectId: null,
    latestProjectName: null,
    latestAllowed: true,
  };
}

function ignoreRuleAction() {}
function projectLabel() {
  return null;
}

function TreeHarness({ summaries }: { summaries: SecurityRequestTypeSummary[] }) {
  const [ignoredNodeIds, setIgnoredNodeIds] = useState<Set<string>>(new Set());
  const setIgnoreChildren = useCallback((nodeId: string, ignored: boolean) => {
    setIgnoredNodeIds((current) => {
      const next = new Set(current);
      if (ignored) next.add(nodeId);
      else next.delete(nodeId);
      return next;
    });
  }, []);
  return (
    <SecurityRequestTypeTreeList
      tree={applyIgnoredChildNodes(buildSecurityRequestTypeTree(summaries), ignoredNodeIds)}
      actionDisabled={false}
      ignoredNodeIds={ignoredNodeIds}
      ignoreChildrenDisabled={false}
      projectLabel={projectLabel}
      onAddRule={ignoreRuleAction}
      onSetIgnoreChildren={setIgnoreChildren}
    />
  );
}

describe("security request type tree list", () => {
  it("shows one full latest instruction below an ignored node, even when it was collapsed", async () => {
    await page.viewport(1280, 720);
    render(
      <TreeHarness
        summaries={[
          summary(latestCommand, "2026-10-22T12:05:24.000Z"),
          summary(olderCommand, "2026-10-22T12:04:24.000Z"),
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "展开 wc" })).toBeTruthy();
    expect(screen.queryByText(latestCommand)).toBeNull();
    expect(screen.queryByText("原始指令（最近一次）")).toBeNull();

    await page.getByRole("button", { name: "删除并忽略子节点" }).click();
    expect(screen.getByText("原始指令（最近一次）").textContent).toBe("原始指令（最近一次）");
    expect(screen.getAllByText(latestCommand)).toHaveLength(1);
    expect(
      screen.getByText("wc").compareDocumentPosition(screen.getByText(latestCommand)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.queryByText(olderCommand)).toBeNull();
    expect(screen.queryByText("wc &&")).toBeNull();
    expect(screen.getByRole("button", { name: "恢复子节点" }).textContent).toBe("恢复子节点");
    expect(screen.getByText(latestCommand).getBoundingClientRect().top).toBeGreaterThan(
      screen.getByText("wc").getBoundingClientRect().bottom,
    );
    await page.screenshot({
      path: "../../../../.vitest-screenshots/security-original-command.png",
    });

    await page.getByRole("button", { name: "恢复子节点" }).click();
    expect(screen.queryByText("原始指令（最近一次）")).toBeNull();
    await page.getByRole("button", { name: "展开 wc", exact: true }).click();
    expect(screen.getByText("wc &&").textContent).toBe("wc &&");
    await page.getByRole("button", { name: "展开 wc &&", exact: true }).click();
    await page.getByRole("button", { name: "展开 wc && sed", exact: true }).click();
    expect(screen.getByText(latestCommand).textContent).toBe(latestCommand);
    expect(screen.getByText(olderCommand).textContent).toBe(olderCommand);
  });

  it("keeps the original tool parameters below a nested ignored tool and updates them on refresh", async () => {
    await page.viewport(390, 844);
    const toolSummary: SecurityRequestTypeSummary = {
      ...summary('{"plan":[{"step":"读取样本","status":"completed"}]}', "2026-10-22T12:05:24.000Z"),
      requestType: {
        kind: "tool",
        provider: "traecli",
        toolName: "update_plan",
        parameters: '{"plan":[{"step":"读取样本","status":"completed"}]}',
      },
    };
    const { rerender } = render(<TreeHarness summaries={[toolSummary]} />);
    await page.getByRole("button", { name: "展开 traecli", exact: true }).click();
    await page.getByRole("button", { name: "删除并忽略子节点" }).nth(1).click();
    expect(screen.getAllByText("原始指令（最近一次）")).toHaveLength(1);
    const original = screen.getByText(/traecli \/ update_plan/);
    expect(original.textContent).toBe(
      'traecli / update_plan\n参数：{"plan":[{"step":"读取样本","status":"completed"}]}',
    );
    expect(
      screen.getByText("traecli update_plan").compareDocumentPosition(original) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    const updatedParameters = JSON.stringify({
      plan: [
        { step: "汇总结论\n保留完整参数" + "long_parameter".repeat(100), status: "completed" },
      ],
    });
    const updatedSummary: SecurityRequestTypeSummary = {
      ...toolSummary,
      latestTimestamp: "2026-10-22T12:06:24.000Z",
      requestType: {
        kind: "tool",
        provider: "traecli",
        toolName: "update_plan",
        parameters: updatedParameters,
      },
    };
    rerender(<TreeHarness summaries={[toolSummary, updatedSummary]} />);
    expect(screen.getAllByText("原始指令（最近一次）")).toHaveLength(1);
    expect(screen.getByText(/traecli \/ update_plan/).textContent).toBe(
      `traecli / update_plan\n参数：${updatedParameters}`,
    );
    const updatedOriginal = screen.getByText(/traecli \/ update_plan/);
    expect(updatedOriginal.scrollWidth).toBeLessThanOrEqual(updatedOriginal.clientWidth);
    expect(getComputedStyle(updatedOriginal).userSelect).toBe("text");
    expect(screen.getByRole("button", { name: "恢复子节点" }).textContent).toBe("恢复子节点");
    await page.screenshot({
      path: "../../../../.vitest-screenshots/security-original-command-narrow.png",
    });
  });
});
