import { useMemo, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { page } from "vitest/browser";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { WecomBotApplication } from "@getpaseo/protocol/messages";
import { WecomChannelSection } from "./wecom-channel-section";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";

const state = vi.hoisted(() => ({
  capable: true,
  connected: true,
  config: { botId: "", enabled: false, hasSecret: false } as Record<string, unknown>,
  generation: 1,
  application: null as WecomBotApplication | null,
  client: {
    applyWecomBot: vi.fn(),
    getWecomBotApplication: vi.fn(),
    cancelWecomBotApplication: vi.fn(),
    retryWecomBotApplication: vi.fn(),
    getWecomStatus: vi.fn(),
  },
  configure: vi.fn(),
  projects: [
    {
      viewKey: "p",
      projectName: "隔离项目",
      projectCustomName: null,
      hosts: [{ serverId: "host", projectId: "p", repoRoot: "/tmp/wecom-project", isOnline: true }],
    },
  ],
  hostErrors: [],
  providers: [
    { provider: "codex", label: "Codex", enabled: true, models: [{ id: "m", label: "测试模型" }] },
  ],
}));
vi.mock("react-native-svg", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-native-svg")>()),
  // The shared harness stubs SvgXml. Render the real QRCode-produced XML for browser evidence.
  SvgXml: ({ xml }: { xml: string }) => {
    const html = useMemo(() => ({ __html: xml }), [xml]);
    return <div dangerouslySetInnerHTML={html} />;
  },
}));
vi.mock("@/runtime/host-features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-features")>()),
  useHostFeature: (_id: string, feature: string) =>
    feature === "wecomChannel" || (feature === "wecomBotApplication" && state.capable),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({ subscribeAll: () => () => {}, getSnapshot: () => null }),
  useHosts: () => [],
  isHostRuntimeDirectoryLoading: () => false,
  useHostRuntimeConnectionStatus: () => "online",
  useHostRuntimeLastError: () => null,
  useHostRuntimeClient: () => state.client,
  useHostRuntimeIsConnected: () => state.connected,
  useHostRuntimeSnapshot: () => ({ clientGeneration: state.generation, client: state.client }),
}));
vi.mock("./use-wecom-channel", () => ({
  useWecomChannel: () => ({
    config: state.config,
    isLoading: false,
    isConnected: state.connected,
    isMutating: false,
    error: null,
    mutationError: null,
    configure: state.configure,
    setEnabled: vi.fn(),
  }),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({ projects: state.projects, isLoading: false, hostErrors: state.hostErrors }),
}));
vi.mock("@/hooks/use-providers-snapshot", () => ({
  useProvidersSnapshot: () => ({
    entries: state.providers,
    isLoading: false,
    error: null,
    supportsSnapshot: true,
  }),
}));

let root: Root | null = null;
let container: HTMLDivElement | null = null;
let navigation: LarkChannelDetailNavigation | null = null;
const onNavigation = (next: LarkChannelDetailNavigation | null) => {
  navigation = next;
};
function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={new QueryClient()}>
      <I18nextProvider i18n={i18n}>{children}</I18nextProvider>
    </QueryClientProvider>
  );
}
function mount(children: ReactNode) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root?.render(<Providers>{children}</Providers>));
}
function snapshot(
  status: WecomBotApplication["status"],
  extra: Partial<WecomBotApplication> = {},
): WecomBotApplication {
  return {
    id: "task",
    status,
    qrUrl: null,
    expiresAt: Date.now() + 120_000,
    pairingCode: null,
    botId: null,
    ownerUserId: null,
    saved: false,
    retryable: true,
    message: status,
    error: null,
    ...extra,
  };
}
beforeEach(() => {
  state.capable = true;
  state.connected = true;
  state.generation = 1;
  state.config = { botId: "", enabled: false, hasSecret: false };
  state.application = snapshot("waiting_scan", { qrUrl: "https://work.weixin.qq.com/qr/test" });
  Object.values(state.client).forEach((fn) => fn.mockReset());
  state.client.applyWecomBot.mockImplementation(async () => ({
    application: state.application,
    error: null,
  }));
  state.client.getWecomBotApplication.mockImplementation(async () => ({
    application: state.application,
    error: null,
  }));
  state.client.retryWecomBotApplication.mockImplementation(async () => ({
    application: state.application,
    error: null,
  }));
  state.client.cancelWecomBotApplication.mockResolvedValue({
    application: snapshot("cancelled"),
    error: null,
  });
  state.client.getWecomStatus.mockResolvedValue({
    status: { state: "connecting", botId: "bot", message: "正在连接", error: null },
    error: null,
  });
  state.configure.mockResolvedValue({ botId: "bot", hasSecret: true, enabled: true });
});
afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  navigation = null;
});

async function openAndSelect() {
  await page.getByRole("button", { name: "一键申请机器人", exact: true }).click();
  expect(state.client.applyWecomBot).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Project (选择 Project)", exact: true }).click();
  await page.getByRole("button", { name: "隔离项目", exact: true }).click();
  await page.getByRole("button", { name: "Agent / Provider (选择 Agent)", exact: true }).click();
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await page.getByRole("button", { name: "模型 (选择模型)", exact: true }).click();
  await page.getByRole("button", { name: "测试模型", exact: true }).click();
}

test("one-click page validates choices without spawning a task on opening", async () => {
  mount(<WecomChannelSection serverId="host" onDetailNavigationChange={onNavigation} />);
  await openAndSelect();
  await page.getByRole("textbox", { name: "本地备注", exact: true }).fill("本人机器人");
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
  await expect.poll(() => document.querySelector('[data-testid="wecom-qr"] svg')).toBeTruthy();
  await page.screenshot({ path: "/tmp/paseo-wecom-qr-wide.png" });
  expect(state.client.applyWecomBot).toHaveBeenCalledWith(
    {
      name: "本人机器人",
      projectId: "p",
      provider: "codex",
      model: "m",
      cwd: "/tmp/wecom-project",
    },
    expect.any(Function),
  );
  expect(navigation?.title).toBe("一键申请机器人");
  await expect.poll(() => document.querySelector('[data-testid="wecom-qr"] svg')).toBeTruthy();
});

test.each([320, 375])(
  "renders QR, private pairing, saved and connected states at %ipx without overflow",
  async (width) => {
    await page.viewport(width, 900);
    mount(<WecomChannelSection serverId="host" />);
    await openAndSelect();
    await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
    await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
    await expect.poll(() => document.querySelector('[data-testid="wecom-qr"] svg')).toBeTruthy();
    await page.screenshot({ path: `/tmp/paseo-wecom-qr-${width}.png` });
    state.application = snapshot("needs_pairing", {
      botId: "bot",
      pairingCode: "complete-private-code",
    });
    await expect.element(page.getByText("complete-private-code", { exact: true })).toBeVisible();
    await expect.element(page.getByText(/私聊发送完整配对码/u)).toBeVisible();
    await expect.element(page.getByText(/此人可操作机器人并处理会话审批/u)).toBeVisible();
    await page.screenshot({ path: `/tmp/paseo-wecom-pairing-${width}.png` });
    state.application = snapshot("connecting", { botId: "bot", ownerUserId: "本人", saved: true });
    await expect.element(page.getByText("配置已保存", { exact: true })).toBeVisible();
    await expect.element(page.getByText("正在连接", { exact: true })).toBeVisible();
    await page.screenshot({ path: `/tmp/paseo-wecom-connecting-${width}.png` });
    state.application = snapshot("completed", {
      botId: "bot",
      ownerUserId: "本人",
      saved: true,
      retryable: false,
    });
    state.client.getWecomStatus.mockResolvedValue({
      status: { state: "connected", botId: "bot", message: "已连接", error: null },
      error: null,
    });
    await expect.element(page.getByText("申请已完成（历史记录）", { exact: true })).toBeVisible();
    await expect.element(page.getByText("实时状态：已连接", { exact: true })).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width);
    await page.screenshot({ path: `/tmp/paseo-wecom-completed-${width}.png` });
  },
);

test("再次申请找回失败草稿，显示具体原因并重试同一任务", async () => {
  state.application = snapshot("failed", {
    error: "wecom_project_directory_missing",
    message: "工作目录不存在或不是目录，请检查所选 Project",
  });
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect.element(page.getByText("任务 ID：task", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("工作目录不存在或不是目录，请检查所选 Project", { exact: true }))
    .toBeVisible();
  expect(container?.textContent).not.toContain("wecom_project_directory_missing");
  state.application = snapshot("waiting_scan", { qrUrl: "https://work.weixin.qq.com/ai/qc/auth" });
  await page.getByRole("button", { name: "刷新授权二维码", exact: true }).click();
  await expect.element(page.getByText("等待扫码", { exact: true })).toBeVisible();
  expect(state.client.retryWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
  expect(state.client.applyWecomBot).toHaveBeenCalledOnce();
});

test("saved failure remains resumable after returning to a bound-owner overview", async () => {
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  state.application = snapshot("failed", {
    saved: true,
    botId: "bot",
    ownerUserId: "owner",
    error: "连接失败",
  });
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  state.config = {
    botId: "bot",
    enabled: true,
    hasSecret: true,
    ownerUserId: "owner",
    allowedUsers: ["owner"],
  };
  await page.getByRole("button", { name: "稍后续办", exact: true }).click();
  expect(state.client.cancelWecomBotApplication).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "续办申请", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "续办任务 ID", exact: true }))
    .toHaveValue("task");
  await page.getByRole("button", { name: "续办申请", exact: true }).click();
  await expect.element(page.getByText("申请未完成", { exact: true })).toBeVisible();
  expect(state.client.applyWecomBot).toHaveBeenCalledTimes(1);
  expect(state.client.getWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
  await page.getByRole("button", { name: "重试此机器人", exact: true }).click();
  expect(state.client.retryWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
});

test("permission editor defaults to verified person, rejects wildcard and clears secret on failed save", async () => {
  state.config = { botId: "bot", enabled: true, hasSecret: true, ownerUserId: "owner" };
  mount(<WecomChannelSection serverId="host" />);
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect
    .element(page.getByRole("textbox", { name: "允许操作和审批的账号", exact: true }))
    .toHaveValue("owner");
  await page.getByRole("textbox", { name: "允许操作和审批的账号", exact: true }).fill("*");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  expect(state.configure).not.toHaveBeenCalled();
  await expect.element(page.getByText(/允许账号不能使用/u)).toBeVisible();
  await page
    .getByRole("textbox", { name: "允许操作和审批的账号", exact: true })
    .fill("owner\nperson");
  await page.getByRole("textbox", { name: "本地备注", exact: true }).fill("local");
  const secret = document.querySelector('input[aria-label="Secret"]') as HTMLInputElement;
  secret.value = "private-secret";
  secret.dispatchEvent(new Event("input", { bubbles: true }));
  state.configure.mockRejectedValueOnce(new Error("保存失败"));
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  await expect.element(page.getByText("保存失败", { exact: true })).toBeVisible();
  expect((document.querySelector('input[aria-label="Secret"]') as HTMLInputElement).value).toBe("");
  await page.getByRole("button", { name: "保存修改", exact: true }).click();
  expect(state.configure).toHaveBeenLastCalledWith({
    botId: "bot",
    enabled: true,
    secret: undefined,
    name: "local",
    allowedUsers: ["owner", "person"],
  });
  expect(JSON.stringify(state.configure.mock.lastCall)).not.toContain("ownerUserId");
});

test("actor generation change cancels owned task and late poll cannot restore the old page", async () => {
  let resolve!: (result: unknown) => void;
  state.client.getWecomBotApplication.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect
    .poll(() => state.client.getWecomBotApplication.mock.calls.length, { timeout: 5000 })
    .toBe(1);
  state.generation = 2;
  flushSync(() =>
    root?.render(
      <Providers>
        <WecomChannelSection serverId="host" />
      </Providers>,
    ),
  );
  resolve({ application: snapshot("completed", { saved: true }), error: null });
  await expect.poll(() => state.client.cancelWecomBotApplication.mock.calls.length).toBe(1);
  await expect
    .element(page.getByText("申请已完成（历史记录）", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "一键申请机器人", exact: true }))
    .toBeVisible();
});

test("closing during apply cancels late owned reply and does not reopen or poll", async () => {
  let resolve!: (result: unknown) => void;
  state.client.applyWecomBot.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  mount(<WecomChannelSection serverId="host" onDetailNavigationChange={onNavigation} />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  flushSync(() => navigation?.onBack());
  resolve({ application: state.application, error: null });
  await expect.poll(() => state.client.cancelWecomBotApplication.mock.calls.length).toBe(1);
  expect(state.client.cancelWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
  expect(state.client.getWecomBotApplication).not.toHaveBeenCalled();
  await expect
    .element(page.getByRole("button", { name: "一键申请机器人", exact: true }))
    .toBeVisible();
  await expect.element(page.getByText("等待扫码", { exact: true })).not.toBeInTheDocument();
});

test("retry acquired bot uses same task; bound owner cannot re-pair and old host keeps manual editor", async () => {
  state.config = { botId: "bot", enabled: false, hasSecret: true };
  state.application = snapshot("failed", { botId: "bot", saved: true, error: "连接失败" });
  mount(<WecomChannelSection serverId="host" />);
  await expect
    .element(page.getByRole("button", { name: "一键申请机器人", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "绑定本人身份", exact: true }).click();
  await page.getByRole("button", { name: "Project (选择 Project)", exact: true }).click();
  await page.getByRole("button", { name: "隔离项目", exact: true }).click();
  await page.getByRole("button", { name: "Agent / Provider (选择 Agent)", exact: true }).click();
  await page.getByRole("button", { name: "Codex", exact: true }).click();
  await page.getByRole("button", { name: "开始身份配对", exact: true }).click();
  await page.getByRole("button", { name: "重试此机器人", exact: true }).click();
  expect(state.client.retryWecomBotApplication).toHaveBeenCalledWith({ applicationId: "task" });
  expect(state.client.applyWecomBot).toHaveBeenCalledTimes(1);
  flushSync(() => root?.unmount());
  state.config = { ...state.config, ownerUserId: "owner", allowedUsers: ["owner"] };
  root = createRoot(container!);
  flushSync(() =>
    root?.render(
      <Providers>
        <WecomChannelSection serverId="host" />
      </Providers>,
    ),
  );
  await expect
    .element(page.getByRole("button", { name: "绑定本人身份", exact: true }))
    .not.toBeInTheDocument();
  state.capable = false;
  flushSync(() =>
    root?.render(
      <Providers>
        <WecomChannelSection serverId="old-host" />
      </Providers>,
    ),
  );
  await expect.element(page.getByText("更新主机后可一键申请机器人", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await expect.element(page.getByRole("textbox", { name: "Bot ID", exact: true })).toBeVisible();
});

test("waiting QR supports explicit same-task refresh even with retryable false", async () => {
  state.application = snapshot("waiting_scan", {
    qrUrl: "https://work.weixin.qq.com/qr/original",
    retryable: false,
  });
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await page.getByRole("button", { name: "刷新授权二维码", exact: true }).click();
  expect(state.client.retryWecomBotApplication).toHaveBeenCalledExactlyOnceWith({
    applicationId: "task",
  });
  expect(state.client.applyWecomBot).toHaveBeenCalledTimes(1);
});

test("failed application read offers non-mutating same-task recovery", async () => {
  state.client.getWecomBotApplication.mockRejectedValueOnce(new Error("读取暂时失败"));
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect.element(page.getByText("读取暂时失败", { exact: true })).toBeVisible();
  state.application = snapshot("needs_pairing", { botId: "bot", pairingCode: "recovered-code" });
  await page.getByRole("button", { name: "重新读取此任务", exact: true }).click();
  await expect.element(page.getByText("recovered-code", { exact: true })).toBeVisible();
  expect(state.client.applyWecomBot).toHaveBeenCalledTimes(1);
  expect(state.client.retryWecomBotApplication).not.toHaveBeenCalled();
});

test("completed snapshot shows matched live state and does not claim current connectivity", async () => {
  state.application = snapshot("completed", { botId: "bot", saved: true, retryable: false });
  mount(<WecomChannelSection serverId="host" />);
  await openAndSelect();
  await page.getByRole("button", { name: "获取授权二维码", exact: true }).click();
  await expect.element(page.getByText("申请已完成（历史记录）", { exact: true })).toBeVisible();
  await expect.element(page.getByText("实时状态：正在连接", { exact: true })).toBeVisible();
  state.client.getWecomStatus.mockResolvedValue({
    status: { state: "reconnecting", botId: "bot", message: "reconnecting", error: null },
    error: null,
  });
  await expect.element(page.getByText("实时状态：正在重连", { exact: true })).toBeVisible();
  state.client.getWecomStatus.mockResolvedValue({
    status: { state: "failed", botId: "bot", message: "failed", error: "connection_failed" },
    error: null,
  });
  await expect.element(page.getByText("实时状态：连接失败", { exact: true })).toBeVisible();
  state.client.getWecomStatus.mockResolvedValue({
    status: { state: "connected", botId: "different-bot", message: "connected", error: null },
    error: null,
  });
  await expect.element(page.getByText("实时状态：机器人身份已变化", { exact: true })).toBeVisible();
  await expect.element(page.getByText("实时状态：已连接", { exact: true })).not.toBeInTheDocument();
  expect(state.client.applyWecomBot).toHaveBeenCalledTimes(1);
});
