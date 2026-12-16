import React, { act } from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createInstance } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { createBytedcliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import { toolCatalogSettingsResource } from "@/i18n/resources/tool-catalog-settings";
import { CliLoginProfileEditor } from "./cli-login-profile-editor";
import { CliLoginProfilesSection } from "./cli-login-profiles-section";

const fixture = vi.hoisted(() => ({
  supported: true,
  connected: true,
  save: vi.fn(),
  run: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => fixture.supported,
  useHostFeatureAvailability: () => fixture.supported,
  useHostFeatureMap: () => new Map(),
  useHostFeatureAvailabilityMap: () => new Map(),
  hostSupportsFeature: () => fixture.supported,
  selectHostFeature: () => fixture.supported,
}));
vi.mock("@/runtime/host-runtime", () => {
  const client = {
    saveCliLoginProfile: fixture.save,
    runCliLoginProfile: fixture.run,
    listCliLoginProfiles: fixture.list,
    deleteCliLoginProfile: fixture.remove,
  };
  return {
    useHostRuntimeClient: () => client,
    useHostRuntimeIsConnected: () => fixture.connected,
    getHostRuntimeStore: () => null,
    useHostRuntimeConnectionStatus: () => "connected",
    useHostRuntimeConnectionStatuses: () => ({}),
    useHostRuntimeSnapshot: () => null,
    useHostRuntimeLastError: () => null,
    useHostRuntimeHelloRejection: () => null,
    useHostRuntimeIsDirectoryLoading: () => false,
    useHostRegistryStatus: () => "ready",
    useHostRegistryLoaded: () => true,
    useHostConfirmation: () => null,
    useHostMutations: () => ({}),
    useHostRuntimeAgentDirectoryStatus: () => "ready",
    getHostRuntimeConnectionStatusSince: () => null,
    useHosts: () => [],
  };
});
vi.mock("@/plugins/text-assist", () => ({ HostTextAssistControl: () => null }));
vi.mock("@/utils/confirm-dialog", () => ({ confirmDialog: vi.fn() }));
const i18n = createInstance();
await i18n.use(initReactI18next).init({
  lng: "zh-CN",
  resources: { "zh-CN": { translation: toolCatalogSettingsResource("zh-CN") } },
  interpolation: { escapeValue: false },
});
const profile = createBytedcliLoginProfile();
const onSaved = async () => {};
const onClose = () => {};
function mount(element: React.ReactNode) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <I18nextProvider i18n={i18n}>{element}</I18nextProvider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await page.viewport(1000, 1400);
  vi.clearAllMocks();
  fixture.supported = true;
  fixture.connected = true;
  fixture.save.mockImplementation(async (savedProfile) => ({ profile: savedProfile, error: null }));
  fixture.list.mockResolvedValue({
    profiles: [profile],
    configPath: "/host/cli-login-profiles.json",
    configError: null,
    error: null,
  });
});
afterEach(cleanup);
it("selects the built-in preset, shows official read-only args and saves a CLI path", async () => {
  const closed = vi.fn();
  mount(<CliLoginProfileEditor serverId="s" onSaved={onSaved} onClose={closed} />);
  await act(async () => {
    await page.getByRole("button", { name: "bytedcli（内置）" }).click();
  });
  expect(screen.getByTestId("cli-login-loginArgs").textContent).toBe(
    "--no-auto-upgrade --json auth login --begin",
  );
  expect(screen.getByTestId("cli-login-loginArgs").tagName).not.toBe("INPUT");
  await act(async () => {
    await page.getByTestId("cli-login-command").fill("/local/bin/bytedcli");
  });
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() =>
    expect(fixture.save).toHaveBeenCalledWith(createBytedcliLoginProfile("/local/bin/bytedcli")),
  );
  expect(closed).toHaveBeenCalledOnce();
});
it("blocks native save and run on an older host with a visible upgrade message", async () => {
  fixture.supported = false;
  mount(
    <CliLoginProfileEditor serverId="s" profile={profile} onSaved={onSaved} onClose={onClose} />,
  );
  expect(screen.getByText("请升级当前 Host 后使用 bytedcli 内置登录。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).toBe("true");
  cleanup();
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByTestId("cli-login-profile-bytedcli")).toBeTruthy());
  expect(screen.getByRole("button", { name: "登录" }).getAttribute("aria-disabled")).toBe("true");
  expect(fixture.run).not.toHaveBeenCalled();
});
it("updates the badge on login and refresh without another status click", async () => {
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: {
      exitCode: 0,
      stdout: operation === "login" ? "在浏览器中授权" : "授权完成",
      stderr: "",
      error: null,
      loginState: operation === "login" ? "pending" : "authenticated",
    },
  }));
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByTestId("cli-login-profile-bytedcli")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "登录", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("等待授权")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "刷新凭证", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  expect(fixture.run.mock.calls.map((call) => call[1])).toEqual(["login", "refresh"]);
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-bytedcli-native-20261216/cli-login-native.png",
    fullPage: true,
  });
});
