import { useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { PluginRpcProvider } from "@getpaseo/plugin/client/host";
import type { PluginOpenScreenInput, PluginScreenProps } from "@getpaseo/plugin/client";
import { WorkbenchScreen } from "../../../../plugins/agent-dock-workbench/index.client";
import { LarkAgentDockSettingsSchema } from "../../../../plugins/agent-dock-workbench/shared/channels";
import { darkTheme, lightTheme } from "@/styles/theme";

// The plugin host supplies these SDK exports when loading its client bundle.
// Keep the actual React Native ScrollView and all workbench panels under test.
vi.mock("@getpaseo/plugin/client/ui", async () => {
  const native = await import("react-native");
  return { ScrollView: native.ScrollView, AgentChat: () => null, SidebarRow: () => null };
});

const invoke = vi.fn(async (method: string) => {
  if (method !== "channels.state") throw new Error(`Unexpected RPC ${method}`);
  return {
    available: true,
    error: null,
    bots: [
      {
        id: "layout-bot",
        name: "布局验证机器人",
        connectionStatus: "connected",
        error: null,
        agentDock: LarkAgentDockSettingsSchema.parse({}),
      },
    ],
    activeBotId: "layout-bot",
    preferences: { pattern: "P[0123]", flags: "i", text: "P1 群消息" },
    diagnostics: [],
  };
});
const subscribe = () => {
  throw new Error("This layout test must not start subscriptions");
};
let root: Root | undefined;
let container: HTMLDivElement | undefined;
const headerStyle = { flexShrink: 0, padding: 16, borderBottom: "1px solid #888" };
const bodyStyle = { display: "flex", flex: 1, minHeight: 0 };

function Modal({ width, height, dark }: { width: number; height: number; dark: boolean }) {
  const [params, setParams] = useState({ section: "channels" });
  const theme = dark ? darkTheme : lightTheme;
  const openScreen = (input: PluginOpenScreenInput) =>
    setParams({ section: input.params?.section ?? "companion" });
  const props: PluginScreenProps = {
    host: { id: "layout-host", label: "Layout host" },
    layout: { compact: width < 600, platform: "web" },
    theme: { colors: theme.colors },
    params,
    openScreen,
  };
  const modalStyle = useMemo(
    () => ({
      display: "flex",
      flexDirection: "column" as const,
      width,
      height,
      overflow: "hidden",
      borderRadius: 12,
      background: theme.colors.surface0,
      color: theme.colors.foreground,
    }),
    [height, theme, width],
  );
  return (
    <PluginRpcProvider invoke={invoke} subscribe={subscribe}>
      <div data-testid="workbench-modal" style={modalStyle}>
        <div style={headerStyle}>协作工作台</div>
        <div data-testid="workbench-body" style={bodyStyle}>
          <WorkbenchScreen {...props} />
        </div>
      </div>
    </PluginRpcProvider>
  );
}

async function mount(width: number, height: number, dark = false, largeText = false) {
  await page.viewport(width + 32, height + 32);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  flushSync(() => root!.render(<Modal width={width} height={height} dark={dark} />));
  await expect.element(page.getByText("Bot: layout-bot", { exact: true })).toBeVisible();
  if (largeText) {
    const style = document.createElement("style");
    style.textContent =
      '[role="tab"] div { font-size: 24px !important; line-height: 36px !important; }';
    container.appendChild(style);
  }
}

function tabStrip() {
  const tab = page.getByRole("tab", { name: "飞书渠道", exact: true }).element();
  return tab.parentElement!.parentElement!;
}

function assertTabsNotClipped() {
  const strip = tabStrip().getBoundingClientRect();
  const body = page.getByTestId("workbench-body").element().getBoundingClientRect();
  const tabs = container!.querySelectorAll('[role="tab"]');
  expect(tabs).toHaveLength(8);
  for (const tab of tabs) {
    const bounds = tab.getBoundingClientRect();
    expect(bounds.height).toBeGreaterThan(30);
    expect(bounds.top).toBeGreaterThanOrEqual(strip.top);
    expect(bounds.bottom).toBeLessThanOrEqual(strip.bottom);
    const label = tab.firstElementChild!.getBoundingClientRect();
    expect(label.top).toBeGreaterThanOrEqual(bounds.top);
    expect(label.bottom).toBeLessThanOrEqual(bounds.bottom);
  }
  expect(strip.top).toBeGreaterThanOrEqual(body.top);
  expect(strip.bottom).toBeLessThan(body.bottom);
}

afterEach(() => {
  flushSync(() => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
  invoke.mockClear();
});

test.each([
  { name: "wide-light", width: 1000, height: 700, dark: false, largeText: false },
  { name: "wide-dark", width: 1000, height: 700, dark: true, largeText: false },
  { name: "short-light", width: 720, height: 360, dark: false, largeText: false },
  { name: "narrow-light", width: 360, height: 640, dark: false, largeText: false },
  { name: "narrow-dark", width: 360, height: 640, dark: true, largeText: false },
  { name: "large-text", width: 720, height: 500, dark: false, largeText: true },
])(
  "keeps all tab labels inside the strip: $name",
  async ({ name, width, height, dark, largeText }) => {
    await mount(width, height, dark, largeText);
    await page.getByTestId("workbench-modal").screenshot({
      path: `/private/tmp/paseo-workbench-tabs-${name}.png`,
    });
    assertTabsNotClipped();
  },
);

test("scrolls long channel settings independently while tabs stay in place", async () => {
  await mount(720, 450);
  assertTabsNotClipped();
  const initial = tabStrip().getBoundingClientRect();
  const scroller = Array.from(container!.querySelectorAll<HTMLElement>("div")).find(
    (element) =>
      getComputedStyle(element).overflowY === "auto" &&
      element.scrollHeight > element.clientHeight + 50,
  );
  expect(scroller).toBeDefined();
  // RN attaches its own scrollTo({ x, y }) to the node; use the browser's native method.
  HTMLElement.prototype.scrollTo.call(scroller!, 0, scroller!.scrollHeight);
  await vi.waitFor(() => expect(scroller!.scrollTop).toBeGreaterThan(0));
  expect(tabStrip().getBoundingClientRect().top).toBe(initial.top);
  expect(tabStrip().getBoundingClientRect().bottom).toBe(initial.bottom);
  assertTabsNotClipped();
  await page.getByTestId("workbench-modal").screenshot({
    path: "/private/tmp/paseo-workbench-tabs-scrolled.png",
  });
  expect(invoke.mock.calls.every(([method]) => method === "channels.state")).toBe(true);
});

test("reaches and switches tabs horizontally in a narrow modal", async () => {
  await mount(360, 640);
  const strip = tabStrip();
  expect(strip.scrollWidth).toBeGreaterThan(strip.clientWidth);
  await page.getByRole("tab", { name: "运行工具", exact: true }).click();
  await expect
    .element(page.getByRole("tab", { name: "运行工具", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  assertTabsNotClipped();
  await page.getByRole("tab", { name: "主会话与督办", exact: true }).click();
  await expect
    .element(page.getByRole("tab", { name: "主会话与督办", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  assertTabsNotClipped();
});
