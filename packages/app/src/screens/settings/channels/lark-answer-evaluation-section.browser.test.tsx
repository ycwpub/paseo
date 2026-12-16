import React, { useCallback, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, inject, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { LarkAnswerEvaluationRecord } from "@getpaseo/protocol/messages";
import { i18n } from "@/i18n/i18next";
import { larkAnswerEvaluationsQueryKey } from "@/data/lark-channel";
import {
  LarkAnswerEvaluationEntry,
  LarkAnswerEvaluationSection,
} from "./lark-answer-evaluation-section";

declare module "vitest" {
  export interface ProvidedContext {
    larkEvaluationRecords?: LarkAnswerEvaluationRecord[];
  }
}

const runtime = vi.hoisted(() => ({
  supported: true,
  connected: true,
  listLarkAnswerEvaluations:
    vi.fn<() => Promise<{ evaluations: LarkAnswerEvaluationRecord[]; error: string | null }>>(),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => runtime.supported,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: vi.fn(async () => {}),
}));
vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  const { StyleSheet } = await import("react-native");
  return {
    ...actual,
    // The shared theme stub omits the native constant used by the row's press target.
    StyleSheet: { ...actual.StyleSheet, absoluteFill: StyleSheet.absoluteFill },
  };
});

const fixture: LarkAnswerEvaluationRecord = {
  agentId: "evaluation-agent",
  sessionId: "evaluation-session",
  invocationId: "evaluation-invocation",
  turnId: "evaluation-turn",
  source: {
    botId: "evaluation-bot",
    appId: "evaluation-app",
    chatId: "evaluation-chat",
    messageId: "evaluation-message",
  },
  delivery: { messageId: "evaluation-answer", cardId: null, threadId: null },
  carrierId: "evaluation-carrier",
  policySnapshot: {},
  rating: "positive",
  reason: "问题已解决",
  comment: "步骤清楚",
  operatorId: "evaluation-operator",
  revision: 1,
  updatedAt: new Date("2026-12-09T10:00:00+08:00").getTime(),
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let queryClient: QueryClient;

function mount(children: ReactNode) {
  container = document.createElement("div");
  container.style.cssText = "max-width:680px;margin:24px auto;padding:16px";
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() =>
    root?.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
      </QueryClientProvider>,
    ),
  );
}

function NavigationHarness() {
  const [opened, setOpened] = useState(false);
  const open = useCallback(() => setOpened(true), []);
  const back = useCallback(() => setOpened(false), []);
  return opened ? (
    <div data-testid="evaluation-detail">
      <button type="button" onClick={back}>
        返回渠道
      </button>
      <LarkAnswerEvaluationSection serverId="evaluation-host" />
    </div>
  ) : (
    <div data-testid="evaluation-overview">
      <LarkAnswerEvaluationEntry serverId="evaluation-host" onOpen={open} />
    </div>
  );
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
  runtime.supported = true;
  runtime.connected = true;
  runtime.listLarkAnswerEvaluations.mockReset();
  runtime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations: [], error: null });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(() => {
  flushSync(() => root?.unmount());
  queryClient.clear();
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

test("keeps only the count and entry on overview, opens every record and returns", async () => {
  const records =
    inject("larkEvaluationRecords") ??
    Array.from({ length: 11 }, (_, index) => ({
      ...fixture,
      carrierId: `evaluation-${index}`,
      agentId: `evaluation-agent-${index}`,
    }));
  runtime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations: records, error: null });
  await page.viewport(720, 900);
  mount(<NavigationHarness />);
  await expect
    .element(page.getByText(`飞书回答评价（${records.length}）`, { exact: true }))
    .toBeVisible();
  for (const record of records) {
    expect(container?.textContent).not.toContain(`Agent ${record.agentId}`);
  }
  const entryHeight = container?.getBoundingClientRect().height ?? 0;
  expect(entryHeight).toBeLessThan(220);
  await page.getByRole("button", { name: "查看评价", exact: true }).click();
  await expect.element(page.getByTestId("evaluation-detail")).toBeVisible();
  const detail = container?.textContent ?? "";
  for (const record of records) {
    expect(detail).toContain(`会话 ${record.source.chatId}`);
    expect(detail).toContain(`Agent ${record.agentId}`);
    if (record.reason) expect(detail).toContain(record.reason);
    if (record.comment) expect(detail).toContain(record.comment);
  }
  expect(container?.getBoundingClientRect().height).toBeGreaterThan(entryHeight);
  await page.getByRole("button", { name: "返回渠道", exact: true }).click();
  await expect.element(page.getByTestId("evaluation-overview")).toBeVisible();
  await expect.element(page.getByTestId("evaluation-detail")).not.toBeInTheDocument();
  expect(runtime.listLarkAnswerEvaluations).toHaveBeenCalledTimes(1);
});

test("retains ratings, reasons, comments and refreshes through replica invalidation", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations: [fixture], error: null });
  mount(<NavigationHarness />);
  await page.getByRole("button", { name: "查看评价", exact: true }).click();
  await expect.element(page.getByText("好评", { exact: true }).last()).toBeVisible();
  await expect.element(page.getByText("原因： 问题已解决", { exact: true })).toBeVisible();
  await expect.element(page.getByText("补充： 步骤清楚", { exact: true })).toBeVisible();
  const query = queryClient.getQueryCache().find({
    queryKey: larkAnswerEvaluationsQueryKey("evaluation-host"),
  });
  expect(query?.meta?.serverDataPolicy).toEqual({
    class: "replica",
    pushEvent: "channel.lark.evaluation.changed",
  });
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [{ ...fixture, rating: "negative", comment: "还需要补充", revision: 2 }],
    error: null,
  });
  await queryClient.invalidateQueries({
    queryKey: larkAnswerEvaluationsQueryKey("evaluation-host"),
  });
  await expect
    .element(
      page.getByTestId("evaluation-record-evaluation-carrier").getByText("差评", { exact: true }),
    )
    .toBeVisible();
  await expect.element(page.getByText("补充： 还需要补充", { exact: true })).toBeVisible();
  await expect
    .element(
      page.getByTestId("evaluation-record-evaluation-carrier").getByText("好评", { exact: true }),
    )
    .not.toBeInTheDocument();
});

test("refreshes feedback while the detail page stays open without a push event", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({ evaluations: [fixture], error: null });
  mount(<LarkAnswerEvaluationSection serverId="evaluation-host" />);
  await expect
    .element(
      page.getByTestId("evaluation-record-evaluation-carrier").getByText("好评", { exact: true }),
    )
    .toBeVisible();
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [{ ...fixture, rating: "negative", comment: "自动刷新后的反馈" }],
    error: null,
  });
  await vi.waitFor(
    () => {
      expect(runtime.listLarkAnswerEvaluations).toHaveBeenCalledTimes(2);
    },
    { timeout: 20_000, interval: 100 },
  );
  await expect.element(page.getByText("补充： 自动刷新后的反馈", { exact: true })).toBeVisible();
}, 25_000);

test("explains the card flow and distinguishes delivery facts from unrated legacy answers", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [
      { ...fixture, carrierId: "legacy", rating: null, reason: null, comment: null },
      {
        ...fixture,
        carrierId: "rejected",
        rating: null,
        updatedAt: fixture.updatedAt + 2,
        policySnapshot: {
          larkAnswerPreview: "新版卡片投递验证",
          larkEvaluationCard: { status: "failed", errorCode: 99991679 },
        },
      },
      {
        ...fixture,
        carrierId: "sent",
        rating: null,
        updatedAt: fixture.updatedAt + 1,
        policySnapshot: {
          larkEvaluationCard: { status: "sent", expiresAt: Date.now() + 600000 },
        },
      },
      {
        ...fixture,
        carrierId: "expired",
        rating: null,
        policySnapshot: { larkEvaluationCard: { status: "sent", expiresAt: 1 } },
      },
    ],
    error: null,
  });
  mount(<LarkAnswerEvaluationSection serverId="evaluation-host" />);
  await expect.element(page.getByText("如何评价", { exact: true })).toBeVisible();
  await expect.element(page.getByText("卡片发送失败", { exact: true })).toBeVisible();
  await expect.element(page.getByText("卡片已发送，等待评价", { exact: true })).toBeVisible();
  await expect.element(page.getByText("卡片已过期", { exact: true })).toBeVisible();
  await expect.element(page.getByText("卡片发送状态未确认", { exact: true })).toBeVisible();
  await expect.element(page.getByText("新版卡片投递验证", { exact: true })).toBeVisible();
  expect(container?.textContent).toContain("99991679");
  expect(container?.textContent).toContain("只有发起人");
  const rows = container?.querySelectorAll('[data-testid^="evaluation-record-"]');
  expect(rows?.[0]?.getAttribute("data-testid")).toBe("evaluation-record-rejected");
  await page.screenshot({ path: "/tmp/paseo-answer-feedback-desktop.png", fullPage: true });
  await page.viewport(390, 844);
  await expect.element(page.getByText("如何评价", { exact: true })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "/tmp/paseo-answer-feedback-mobile.png", fullPage: true });
});

test("shows frozen rating names and link-only delivery without waiting for feedback", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [
      {
        ...fixture,
        policySnapshot: {
          answerCardActions: [
            { id: "yes", type: "rating", rating: "positive", label: "问题已解决" },
          ],
        },
      },
      {
        ...fixture,
        carrierId: "links-only",
        rating: null,
        policySnapshot: {
          answerCardActions: [
            { id: "docs", type: "link", label: "文档", url: "https://example.com" },
          ],
          larkEvaluationCard: { status: "sent", expiresAt: Date.now() + 600000 },
        },
      },
    ],
    error: null,
  });
  mount(<LarkAnswerEvaluationSection serverId="host" />);
  await expect
    .element(
      page
        .getByTestId(`evaluation-record-${fixture.carrierId}`)
        .getByText("问题已解决", { exact: true }),
    )
    .toBeVisible();
  await expect.element(page.getByText("仅链接按钮，无需评价", { exact: true })).toBeVisible();
});

test("shows loading and empty states on the detail page", async () => {
  const pending = {
    finish: (_value: { evaluations: LarkAnswerEvaluationRecord[]; error: null }): void => {
      throw new Error("Evaluation query has not started");
    },
  };
  runtime.listLarkAnswerEvaluations.mockImplementation(
    () =>
      new Promise((resolve) => {
        pending.finish = resolve;
      }),
  );
  mount(<NavigationHarness />);
  await page.getByRole("button", { name: "查看评价", exact: true }).click();
  await expect.element(page.getByText("正在加载回答评价…", { exact: true })).toBeVisible();
  pending.finish({ evaluations: [], error: null });
  await expect.element(page.getByText("暂无回答评价。", { exact: true })).toBeVisible();
});

test("shows frozen custom ratings and marks link-only cards as not waiting for evaluation", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [
      {
        ...fixture,
        carrierId: "custom",
        policySnapshot: {
          answerCardActions: [{ id: "yes", type: "rating", rating: "positive", label: "已解决" }],
          larkEvaluationCard: { status: "sent", expiresAt: Date.now() + 60_000 },
        },
      },
      {
        ...fixture,
        carrierId: "links",
        rating: null,
        policySnapshot: {
          answerCardActions: [
            { id: "docs", type: "link", label: "文档", url: "https://example.com" },
          ],
          larkEvaluationCard: { status: "sent", expiresAt: Date.now() + 60_000 },
        },
      },
    ],
    error: null,
  });
  mount(<LarkAnswerEvaluationSection serverId="host" />);
  await expect.element(page.getByText("已解决", { exact: true })).toBeVisible();
  await expect.element(page.getByText("仅链接按钮，无需评价", { exact: true })).toBeVisible();
});

test("keeps read failures visible at the entry and on the detail page", async () => {
  runtime.listLarkAnswerEvaluations.mockResolvedValue({
    evaluations: [],
    error: "评价读取失败",
  });
  mount(<NavigationHarness />);
  await expect.element(page.getByText("评价读取失败", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "查看评价", exact: true }).click();
  await expect.element(page.getByText("评价读取失败", { exact: true })).toBeVisible();
});

test("disables the entry when the host does not support evaluations", async () => {
  runtime.supported = false;
  mount(<NavigationHarness />);
  await expect.element(page.getByRole("button", { name: "查看评价", exact: true })).toBeDisabled();
  expect(runtime.listLarkAnswerEvaluations).not.toHaveBeenCalled();
});
