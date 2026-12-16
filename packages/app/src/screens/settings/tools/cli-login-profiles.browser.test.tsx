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
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: {
      exitCode: 0,
      stdout: operation === "credential" ? "账号：test-user，有效期：明天" : "",
      stderr: "",
      error: null,
    },
  }));
  fixture.save.mockImplementation(async (savedProfile) => ({ profile: savedProfile, error: null }));
  fixture.list.mockResolvedValue({
    profiles: [profile],
    configPath: "/host/cli-login-profiles.json",
    configError: null,
    error: null,
  });
});
afterEach(cleanup);
it("opens a blank form without presets and saves manually entered bytedcli commands", async () => {
  const closed = vi.fn();
  mount(<CliLoginProfileEditor serverId="s" onSaved={onSaved} onClose={closed} />);
  expect(screen.queryByText("CLI 预设")).toBeNull();
  expect(screen.queryByRole("button", { name: "bytedcli（内置）" })).toBeNull();
  expect(screen.queryByRole("button", { name: "自定义 CLI" })).toBeNull();
  const fields = {
    id: "bytedcli",
    name: "bytedcli",
    command: "/local/bin/bytedcli",
    statusArgs: "--no-auto-upgrade --json auth status",
    loginArgs: "--no-auto-upgrade --json auth login --begin",
    refreshArgs: "--no-auto-upgrade --json auth status --force-refresh",
    credentialArgs: "--no-auto-upgrade --json auth status",
  };
  for (const [field, value] of Object.entries(fields)) {
    expect((screen.getByTestId(`cli-login-${field}`) as HTMLInputElement).value).toBe("");
    await act(async () => {
      await page.getByTestId(`cli-login-${field}`).fill(value);
    });
  }
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-cli-login-manual-20261217/manual-editor.png",
    fullPage: true,
  });
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() =>
    expect(fixture.save).toHaveBeenCalledWith({
      id: "bytedcli",
      name: "bytedcli",
      command: "/local/bin/bytedcli",
      statusArgs: ["--no-auto-upgrade", "--json", "auth", "status"],
      loginArgs: ["--no-auto-upgrade", "--json", "auth", "login", "--begin"],
      refreshArgs: ["--no-auto-upgrade", "--json", "auth", "status", "--force-refresh"],
      credentialArgs: ["--no-auto-upgrade", "--json", "auth", "status"],
    }),
  );
  expect(closed).toHaveBeenCalledOnce();
});
it("allows editing all arguments of an existing profile and saves those manual commands", async () => {
  mount(
    <CliLoginProfileEditor serverId="s" profile={profile} onSaved={onSaved} onClose={onClose} />,
  );
  for (const field of ["statusArgs", "loginArgs", "refreshArgs", "credentialArgs"]) {
    expect(screen.getByTestId(`cli-login-${field}`).tagName).toBe("INPUT");
    await act(async () => {
      await page.getByTestId(`cli-login-${field}`).fill("custom operation");
    });
  }
  await act(async () => {
    await page.getByTestId("cli-login-command").fill("/local/bin/bytedcli");
  });
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() =>
    expect(fixture.save).toHaveBeenCalledWith({
      id: profile.id,
      name: profile.name,
      command: "/local/bin/bytedcli",
      statusArgs: ["custom", "operation"],
      loginArgs: ["custom", "operation"],
      refreshArgs: ["custom", "operation"],
      credentialArgs: ["custom", "operation"],
    }),
  );
});
it("blocks unchanged legacy execution on an older host but permits saving manual arguments", async () => {
  fixture.supported = false;
  mount(
    <CliLoginProfileEditor serverId="s" profile={profile} onSaved={onSaved} onClose={onClose} />,
  );
  expect(
    screen.getByText("当前 Host 不支持此 CLI 的登录方式，请升级 Host 或修改为手动命令。"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    await page.getByTestId("cli-login-loginArgs").fill("auth login");
  });
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).not.toBe(
    "true",
  );
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() => expect(fixture.save).toHaveBeenCalledOnce());
  expect(fixture.save.mock.calls[0][0]).not.toHaveProperty("adapter");
  cleanup();
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByTestId("cli-login-profile-bytedcli")).toBeTruthy());
  expect(screen.getByRole("button", { name: "登录" }).getAttribute("aria-disabled")).toBe("true");
  expect(fixture.run).not.toHaveBeenCalled();
});
it("shows only login and refresh and automatically displays checked status and credentials", async () => {
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  expect(screen.queryByRole("button", { name: "登录态" })).toBeNull();
  expect(screen.queryByRole("button", { name: "凭证" })).toBeNull();
  expect(screen.getByRole("button", { name: "登录" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "刷新凭证" })).toBeTruthy();
  await waitFor(() => expect(screen.getByText("账号：test-user，有效期：明天")).toBeTruthy());
  expect(fixture.run.mock.calls.map((call) => call[1])).toEqual(["status", "credential"]);
});
it("shows one latest credential summary after successful login and refresh", async () => {
  const summary = "账号：test-user\n登录有效期：2027年1月16日 01:14";
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: { exitCode: 0, stdout: summary, stderr: "", error: null, loginState: "authenticated" },
  }));
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByTestId("cli-login-credential-output")).toBeTruthy());
  for (const label of ["登录", "刷新凭证"]) {
    await act(async () => {
      await page.getByRole("button", { name: label, exact: true }).click();
    });
    await waitFor(() => expect(screen.getAllByText(/账号：test-user/)).toHaveLength(1));
    expect(screen.queryByTestId("cli-login-login-output")).toBeNull();
    expect(screen.queryByTestId("cli-login-refresh-output")).toBeNull();
  }
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-cli-login-presentation-20261217/single-summary.png",
    fullPage: true,
  });
});
it("retains the authorization link when subsequent inspections have no output", async () => {
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: {
      exitCode: 0,
      stdout: operation === "login" ? "https://login.example.com/authorize" : "",
      stderr: "",
      error: null,
      loginState: operation === "login" ? "pending" : "unauthenticated",
    },
  }));
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("未登录")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "登录", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("https://login.example.com/authorize")).toBeTruthy());
});
it("rechecks a manual CLI after login and refresh without reverting its badge on credential output", async () => {
  fixture.list.mockResolvedValue({
    profiles: [{ ...profile, adapter: undefined }],
    configPath: "",
    configError: null,
    error: null,
  });
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  for (const label of ["登录", "刷新凭证"]) {
    await act(async () => {
      await page.getByRole("button", { name: label, exact: true }).click();
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: label }).getAttribute("aria-disabled")).not.toBe(
        "true",
      ),
    );
    expect(screen.getByText("已登录")).toBeTruthy();
    expect(screen.queryByText("未检测")).toBeNull();
  }
  expect(fixture.run.mock.calls.map((call) => call[1])).toEqual([
    "status",
    "credential",
    "login",
    "status",
    "credential",
    "refresh",
    "status",
    "credential",
  ]);
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-cli-login-actions-20261217/cli-login-actions.png",
    fullPage: true,
  });
});
it("preserves native pending authorization and detects completion after refresh", async () => {
  let loginState = "unauthenticated";
  fixture.run.mockImplementation(async (id, operation) => {
    if (operation === "login") loginState = "pending";
    if (operation === "refresh") loginState = "authenticated";
    return {
      id,
      operation,
      error: null,
      result: {
        exitCode: 0,
        stdout: operation === "login" ? "在浏览器中授权" : "",
        stderr: "",
        error: null,
        loginState,
      },
    };
  });
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("未登录")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "登录", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("等待授权")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "刷新凭证", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  expect(fixture.run.mock.calls.map((call) => call[1])).toEqual([
    "status",
    "credential",
    "login",
    "status",
    "credential",
    "refresh",
    "status",
    "credential",
  ]);
});
it("detects status correctly when React replays mount effects", async () => {
  mount(
    <React.StrictMode>
      <CliLoginProfilesSection serverId="s" />
    </React.StrictMode>,
  );
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  await waitFor(() => expect(screen.getByText("账号：test-user，有效期：明天")).toBeTruthy());
  expect(
    fixture.run.mock.calls.every((call) => call[1] === "status" || call[1] === "credential"),
  ).toBe(true);
});
it("checks status and credentials again when refreshing the list", async () => {
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("账号：test-user，有效期：明天")).toBeTruthy());
  await act(async () => {
    await page.getByRole("button", { name: "刷新", exact: true }).click();
  });
  await waitFor(() => expect(fixture.run).toHaveBeenCalledTimes(4));
  expect(screen.getByText("已登录")).toBeTruthy();
  expect(fixture.run.mock.calls.map((call) => call[1])).toEqual([
    "status",
    "credential",
    "status",
    "credential",
  ]);
});
