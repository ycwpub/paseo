/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import { afterEach, describe, expect, it, vi } from "vitest";
import { en, zhCN } from "@/i18n/resources/resolved-resources";
import { LarkVoiceSummarySection } from "./lark-voice-summary-section";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const state = vi.hoisted(() => ({
  value: {
    supported: true,
    connected: true,
    jobs: [] as Array<Record<string, unknown>>,
    isLoading: false,
    isMutating: false,
    error: null as Error | null,
    refresh: vi.fn(),
    cancel: vi.fn(),
  },
}));
vi.mock("./use-lark-voice-summaries", () => ({ useLarkVoiceSummaries: () => state.value }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("@/styles/settings", () => ({ settingsStyles: {} }));
vi.mock("@/components/settings/headings/settings-section", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onPress,
    disabled,
  }: {
    children: ReactNode;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button type="button" onClick={onPress} disabled={disabled}>
      {children}
    </button>
  ),
}));
const job = {
  actionId: "action",
  status: "summarizing",
  updatedAt: 1,
  errorCategory: null,
  replyMessageId: null,
  source: {
    agentId: "agent",
    invocationId: "inv",
    turnId: "turn",
    carrierId: "carrier",
    botId: "bot",
    appId: "app",
    chatId: "chat",
    sourceMessageId: "source",
    answerMessageId: "answer",
  },
};
async function show() {
  const i18n = createInstance();
  await i18n.init({
    lng: "zh-CN",
    fallbackLng: false,
    resources: { "zh-CN": { translation: zhCN }, en: { translation: en } },
  });
  return render(
    <I18nextProvider i18n={i18n}>
      <LarkVoiceSummarySection serverId="host" />
    </I18nextProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe("LarkVoiceSummarySection", () => {
  it("renders registered Chinese translations and authoritative answer association with query/cancel actions", async () => {
    Object.assign(state.value, {
      supported: true,
      connected: true,
      jobs: [job],
      isLoading: false,
      isMutating: false,
      error: null,
    });
    state.value.refresh.mockResolvedValue(job);
    state.value.cancel.mockResolvedValue({ ...job, status: "unknown" });
    await show();
    expect(screen.getByText("语音摘要任务")).toBeTruthy();
    expect(screen.getByText("正在整理朗读摘要")).toBeTruthy();
    expect(screen.getByText(/原回答：answer/)).toBeTruthy();
    expect(screen.getByText(/Agent：agent/)).toBeTruthy();
    expect(screen.getByText(/轮次：turn/)).toBeTruthy();
    fireEvent.click(screen.getByText("查询"));
    fireEvent.click(screen.getByText("取消任务"));
    expect(state.value.refresh).toHaveBeenCalledWith("action");
    expect(state.value.cancel).toHaveBeenCalledWith("action");
  });
  it.each([
    ["unsupported", { supported: false }, "当前 Host 不支持语音任务查询与取消"],
    ["disconnected", { connected: false }, "Host 已断开连接"],
    ["loading", { isLoading: true }, "正在读取语音任务"],
    ["empty", {}, "暂无可管理的语音任务"],
    ["error", { error: new Error("processing_failed") }, "语音任务操作失败"],
  ])("shows %s explicitly", async (_name, patch, text) => {
    Object.assign(
      state.value,
      {
        supported: true,
        connected: true,
        jobs: [],
        isLoading: false,
        isMutating: false,
        error: null,
      },
      patch,
    );
    await show();
    expect(screen.getByText(text as string)).toBeTruthy();
  });
  it("disables pending operations and shows unknown rather than cancelled; delivered has a real reply", async () => {
    Object.assign(state.value, {
      supported: true,
      connected: true,
      jobs: [{ ...job, status: "unknown" }],
      isLoading: false,
      isMutating: true,
      error: null,
    });
    const view = await show();
    expect(screen.getByText("交付结果未知，请查询确认")).toBeTruthy();
    expect(screen.queryByText("已取消")).toBeNull();
    expect((screen.getByText("查询") as HTMLButtonElement).disabled).toBe(true);
    view.unmount();
    state.value.jobs = [{ ...job, status: "delivered", replyMessageId: "reply" }];
    state.value.isMutating = false;
    await show();
    expect(screen.getByText("已生成并交付")).toBeTruthy();
    expect(screen.getByText(/语音回复：reply/)).toBeTruthy();
    expect(screen.queryByText("取消任务")).toBeNull();
  });
});
