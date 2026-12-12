// @vitest-environment jsdom
import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { PluginScreenProps } from "@getpaseo/plugin/client";
import { CreativePanel } from "../../client/creative.js";
import * as rpc from "../../shared/creative.js";
import { imageEntries } from "./trace.js";

const transport = vi.hoisted(() => ({
  methods: new Map<string, (input: unknown) => Promise<unknown>>(),
  calls: vi.fn(),
  saves: vi.fn(async (_file: unknown) => {}),
}));
vi.mock("@getpaseo/plugin/client/ui", () => ({
  copyImage: undefined,
  Markdown: ({ children }: { children: string }) =>
    createElement("div", { "data-testid": "native-markdown" }, children),
  saveFile: (file: unknown) => transport.saves(file),
}));
vi.mock("@getpaseo/plugin/client", () => ({
  useRpc: (contract: { name: string }) => transport.methods.get(contract.name),
  useSubscription: () => ({ status: "live" }),
}));
const props: PluginScreenProps = {
  host: { id: "creative-ui-fixture", label: "隔离宿主" },
  theme: {
    colors: {
      surface0: "#fff",
      surface1: "#eee",
      surface2: "#ddd",
      border: "#888",
      foreground: "#000",
      foregroundMuted: "#333",
      accent: "#008",
      accentForeground: "#fff",
      statusSuccess: "#080",
      statusWarning: "#880",
      statusDanger: "#800",
    },
  },
  layout: { compact: true, platform: "web" },
  params: {},
  openScreen: vi.fn(),
};
const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
  transport.methods.clear();
  vi.clearAllMocks();
});
function mount() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  transport.methods.set(rpc.modelStateRpc.name, async () => ({
    configured: false,
    apiKeySet: false,
    candidates: [],
    diagnostics: [],
  }));
  transport.methods.set(rpc.themesStateRpc.name, async () => ({
    revision: 0,
    themes: [],
    preferences: { mode: "system" },
  }));
  return render(
    createElement(QueryClientProvider, { client }, createElement(CreativePanel, props)),
  );
}
function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}
function change(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
}

it("switches all three tabs and saves the current endpoint fields, not stale closures", async () => {
  transport.methods.set(rpc.modelSaveRpc.name, async (input) => {
    transport.calls(input);
    return { configured: false, apiKeySet: false, candidates: [], diagnostics: [] };
  });
  mount();
  await screen.findByLabelText("模型名称");
  await act(async () => {});
  click("主题");
  expect(await screen.findByLabelText("主题名称")).toBeTruthy();
  click("文本辅助");
  await screen.findByLabelText("模型名称");
  await act(async () => {});
  click("openai-responses");
  change("模型端点", "https://fixture.test/v1");
  change("模型名称", "new-model");
  change("系统提示词", "latest prompt");
  click("保存模型");
  await waitFor(() =>
    expect(transport.calls).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: expect.objectContaining({
          format: "openai-responses",
          baseUrl: "https://fixture.test/v1",
          model: "new-model",
          systemPrompt: "latest prompt",
        }),
      }),
    ),
  );
  click("轨迹与图片");
  expect(await screen.findByLabelText("会话 Agent ID")).toBeTruthy();
});

it("masks an individual block and renders with current title, appearance, and export options", async () => {
  transport.methods.set(rpc.traceImageRpc.name, async () => ({
    entries: imageEntries(
      [{ seq: 1, item: { type: "assistant_message", text: "Visible\n\nPrivate block" } }],
      {},
    ),
    snapshotMaxSequence: 1,
    warning: "fixture",
  }));
  transport.methods.set(rpc.traceImageRenderRpc.name, async (input) => {
    transport.calls(input);
    return {
      pngBase64: "iVBORw0KGgo=",
      path: "/fixture/trace.png",
      filename: "trace.png",
      width: 640,
      height: 300,
      snapshotMaxSequence: 1,
      warning: "fixture",
    };
  });
  mount();
  click("轨迹与图片");
  change("会话 Agent ID", "agent-latest");
  click("读取图片候选记录");
  fireEvent.click(await screen.findByRole("button", { name: "遮盖 paragraph 1:b1" }));
  expect(screen.getByRole("button", { name: "解除遮盖 1:b1" })).toBeTruthy();
  change("图片标题", "Latest title");
  change("图片宽度（480–1600）", "640");
  click("深色图片");
  click("隐藏发送者");
  click("生成 PNG 并保存到宿主");
  await waitFor(() =>
    expect(transport.calls).toHaveBeenCalledWith(
      expect.objectContaining({
        agentId: "agent-latest",
        options: expect.objectContaining({ maskedBlockKeys: ["1:b1"] }),
        style: expect.objectContaining({
          title: "Latest title",
          width: 640,
          appearance: "dark",
          hideSender: true,
        }),
      }),
    ),
  );
});

it("selects a native session and turn, requests English export, downloads UTF-8, and clears stale results", async () => {
  const calls: unknown[] = [];
  transport.methods.set(rpc.traceSessionsRpc.name, async (input) => {
    calls.push(input);
    return { sessions: [{ agentId: "native-session", title: "Real title" }] };
  });
  transport.methods.set(rpc.traceTurnsRpc.name, async (input) => {
    calls.push(input);
    return {
      turns: [
        { turnId: "turn-native", prompt: "Actual question", firstSequence: 1, lastSequence: 2 },
      ],
      snapshotMaxSequence: 2,
    };
  });
  transport.methods.set(rpc.traceExportRpc.name, async (input) => {
    calls.push(input);
    return {
      content: "# Session Trace\n轨迹",
      filename: "trace-native.md",
      contentType: "text/markdown",
      snapshotMaxSequence: 2,
      redactionCount: 0,
      countsByRule: {},
      warning: "Review",
      gaps: [],
    };
  });
  mount();
  click("轨迹与图片");
  click("读取会话列表");
  fireEvent.click(await screen.findByRole("button", { name: "会话 Real title" }));
  click("读取轮次列表");
  fireEvent.click(await screen.findByRole("button", { name: "轮次 turn-native: Actual question" }));
  click("English Export");
  click("导出轨迹");
  await screen.findByRole("button", { name: "下载轨迹文件" });
  expect(calls).toEqual([
    {},
    { agentId: "native-session" },
    expect.objectContaining({
      agentId: "native-session",
      scope: "turn",
      turnId: "turn-native",
      lang: "en",
      format: "md",
      raw: false,
      confirmRaw: false,
    }),
  ]);
  expect(screen.getByTestId("native-markdown").textContent).toContain("Session Trace");
  click("下载轨迹文件");
  await waitFor(() =>
    expect(transport.saves).toHaveBeenCalledWith({
      filename: "trace-native.md",
      mimeType: "text/markdown",
      base64: Buffer.from("# Session Trace\n轨迹").toString("base64"),
    }),
  );
  click("JSON");
  expect(screen.queryByRole("button", { name: "下载轨迹文件" })).toBeNull();
  click("导出整个会话");
  click("导出轨迹");
  await waitFor(() =>
    expect(calls.at(-1)).toMatchObject({ scope: "session", lang: "en", format: "json" }),
  );
  expect((calls.at(-1) as { turnId?: string }).turnId).toBeUndefined();
});

it("zooms, fits, and opens a fullscreen PNG preview without changing export bytes", async () => {
  transport.methods.set(rpc.traceImageRenderRpc.name, async () => ({
    pngBase64: "iVBORw0KGgo=",
    path: "/fixture/trace.png",
    filename: "trace.png",
    width: 640,
    height: 300,
    snapshotMaxSequence: 1,
    warning: "fixture",
  }));
  mount();
  click("轨迹与图片");
  change("会话 Agent ID", "preview-agent");
  click("生成 PNG 并保存到宿主");
  await screen.findByRole("button", { name: "放大预览" });
  click("放大预览");
  expect(screen.getByText("125%")).toBeTruthy();
  expect(screen.getByLabelText("轨迹图片预览").style.width).toBe("800px");
  click("缩小预览");
  expect(screen.getByText("100%")).toBeTruthy();
  click("适应预览");
  expect(screen.getByText("适应")).toBeTruthy();
  click("全屏查看图片");
  expect(await screen.findByLabelText("全屏轨迹图片预览")).toBeTruthy();
  click("关闭全屏预览");
  await waitFor(() => expect(screen.queryByLabelText("全屏轨迹图片预览")).toBeNull());
  click("下载 PNG 图片");
  await waitFor(() =>
    expect(transport.saves).toHaveBeenCalledWith({
      filename: "trace.png",
      mimeType: "image/png",
      base64: "iVBORw0KGgo=",
    }),
  );
});

it("discards an in-flight export after the selected session or language changes", async () => {
  let finish: (value: unknown) => void = () => {};
  const exportCall = vi.fn(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  transport.methods.set(rpc.traceExportRpc.name, exportCall);
  mount();
  click("轨迹与图片");
  change("会话 Agent ID", "old-session");
  click("导出轨迹");
  await waitFor(() => expect(exportCall).toHaveBeenCalled());
  change("会话 Agent ID", "new-session");
  click("English Export");
  await act(async () =>
    finish({
      content: "old secret result",
      filename: "old.md",
      contentType: "text/markdown",
      snapshotMaxSequence: 1,
      redactionCount: 0,
      countsByRule: {},
      warning: "fixture",
      gaps: [],
    }),
  );
  expect(screen.queryByRole("button", { name: "下载轨迹文件" })).toBeNull();
  expect(screen.queryByText("old secret result")).toBeNull();
});
