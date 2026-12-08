import React, { useCallback } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ExpoRoot, Stack } from "expo-router";
import { afterEach, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SettingsView } from "@/navigation/settings-feature-navigation";
import { returnFromSettings } from "@/navigation/settings-feature-navigation";
import type { ScriptCliToolDefinition } from "@getpaseo/protocol/tools/custom-script-tools";
import HostToolsRoute from "@/app/settings/hosts/[serverId]/tools/index";
import NewScriptToolRoute from "@/app/settings/hosts/[serverId]/tools/new";
import EditScriptToolRoute from "@/app/settings/hosts/[serverId]/tools/edit/[toolId]";
import { ToolCatalogPage } from "./tool-catalog-page";
import { ScriptToolSettingsPage } from "./script-tool-settings-page";
import { toolCatalogQueryKey } from "./tool-catalog-model";

const runtime = vi.hoisted(() => ({
  tool: null as ScriptCliToolDefinition | null,
  version: 0,
  hosts: [] as string[],
  listCliTools: vi.fn(),
  inspectCliTool: vi.fn(),
  saveCliTool: vi.fn(),
  deleteCliTool: vi.fn(),
  runCliTool: vi.fn(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => {
    runtime.hosts.push(serverId);
    return runtime;
  },
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => true }));
vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn(async () => true) }));
vi.mock("@/navigation/settings-navigation", () => ({
  openHostOverview: vi.fn(),
  openProjectSettings: vi.fn(),
  returnFromSettings: vi.fn(),
}));
vi.mock("@/components/host-route-bootstrap-boundary", () => ({
  HostRouteBootstrapBoundary: ({ children }: { children: React.ReactNode }) => children,
}));
// Keep the real route tree, form, query cache and navigation; omit unrelated settings sections.
vi.mock("@/screens/settings-screen", () => ({
  default: function TestSettingsScreen({ view }: { view: SettingsView }) {
    const onDone = useCallback(() => returnFromSettings(view), [view]);
    if (view.kind === "script-tool") {
      return (
        <ScriptToolSettingsPage serverId={view.serverId} toolId={view.toolId} onDone={onDone} />
      );
    }
    if (view.kind === "host") return <ToolCatalogPage serverId={view.serverId} />;
    return null;
  },
}));

const stackOptions = { headerShown: false };
function TestLayout() {
  return (
    <Stack screenOptions={stackOptions}>
      <Stack.Screen name="settings/hosts/[serverId]/tools/index" />
      <Stack.Screen name="settings/hosts/[serverId]/tools/new" />
      <Stack.Screen name="settings/hosts/[serverId]/tools/edit/[toolId]" />
    </Stack>
  );
}
const modules = {
  "./_layout.tsx": { default: TestLayout },
  "./settings/hosts/[serverId]/tools/index.tsx": { default: HostToolsRoute },
  "./settings/hosts/[serverId]/tools/new.tsx": { default: NewScriptToolRoute },
  "./settings/hosts/[serverId]/tools/edit/[toolId].tsx": { default: EditScriptToolRoute },
};
const context = Object.assign((key: string) => modules[key as keyof typeof modules], {
  keys: () => Object.keys(modules),
  resolve: (key: string) => key,
  id: "custom-tool-routes",
});
const initialLocation = new URL("/settings/hosts/host-a/tools", window.location.origin);
afterEach(cleanup);

it("navigates list → create → list → edit → list → delete with a refreshed Host catalog", async () => {
  await i18n.changeLanguage("zh-CN");
  runtime.tool = null;
  runtime.version = 0;
  runtime.hosts = [];
  runtime.listCliTools.mockReset().mockImplementation(async () => ({
    tools: runtime.tool
      ? [
          {
            ...runtime.tool,
            name: runtime.tool.name ?? runtime.tool.id,
            source: "custom",
            command: `paseo tool ${runtime.tool.id}`,
            usage: `paseo tool ${runtime.tool.id}`,
            requirements: [],
          },
        ]
      : [],
    configPath: "/host-a/tools.json",
    configError: null,
    error: null,
  }));
  runtime.inspectCliTool.mockReset().mockImplementation(async () => ({
    tool: runtime.tool,
    version: String(runtime.version),
    error: null,
  }));
  runtime.saveCliTool.mockReset().mockImplementation(async (tool) => {
    runtime.tool = tool;
    runtime.version += 1;
    return { tool, version: String(runtime.version), error: null };
  });
  runtime.deleteCliTool.mockReset().mockImplementation(async (id) => {
    runtime.tool = null;
    return { id, error: null };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(toolCatalogQueryKey("host-b"), { tools: ["other Host"] });
  render(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={client}>
        <ExpoRoot context={context} location={initialLocation} />
      </QueryClientProvider>
    </I18nextProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "添加自定义工具" }));
  const code = await screen.findByTestId("script-tool-code");
  expect(code.tagName).toBe("TEXTAREA");
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.change(screen.getByTestId("script-tool-id"), { target: { value: "new" } });
  fireEvent.change(screen.getByTestId("script-tool-name"), { target: { value: "原工具" } });
  fireEvent.change(screen.getByTestId("script-tool-description"), {
    target: { value: "回显输入" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑 原工具" }));
  await waitFor(() =>
    expect((screen.getByTestId("script-tool-id") as HTMLInputElement).value).toBe("new"),
  );
  expect((screen.getByTestId("script-tool-id") as HTMLInputElement).readOnly).toBe(true);
  fireEvent.change(screen.getByTestId("script-tool-name"), { target: { value: "更新工具" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  fireEvent.click(await screen.findByRole("button", { name: "编辑 更新工具" }));
  fireEvent.click(await screen.findByRole("button", { name: "删除工具" }));
  await screen.findByText("当前 Host 暂无已注册的 CLI 工具。");
  expect(runtime.saveCliTool).toHaveBeenCalledTimes(2);
  expect(runtime.deleteCliTool).toHaveBeenCalledWith("new", "2");
  expect(client.getQueryState(toolCatalogQueryKey("host-b"))?.isInvalidated).toBe(false);
  expect(new Set(runtime.hosts)).toEqual(new Set(["host-a"]));
});
