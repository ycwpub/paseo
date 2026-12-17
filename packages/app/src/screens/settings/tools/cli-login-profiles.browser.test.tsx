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
  customSupported: true,
  connected: true,
  save: vi.fn(),
  run: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) =>
    feature === "cliLoginCustomAdapters" ? fixture.customSupported : fixture.supported,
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
const customProfile = {
  ...profile,
  adapter: undefined,
  customAdapter: { name: "公司解析器", code: "console.log('{}')" },
};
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
  fixture.customSupported = true;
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
it("defaults to generic and saves manually entered bytedcli commands", async () => {
  const closed = vi.fn();
  mount(<CliLoginProfileEditor serverId="s" onSaved={onSaved} onClose={closed} />);
  expect(screen.queryByText("CLI 预设")).toBeNull();
  expect(screen.getByTestId("cli-login-adapter-bytedcli")).toBeTruthy();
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
it("preserves built-in execution when its path changes and edits arguments after selecting generic", async () => {
  mount(
    <CliLoginProfileEditor serverId="s" profile={profile} onSaved={onSaved} onClose={onClose} />,
  );
  expect(screen.getByTestId("cli-login-statusArgs").getAttribute("readonly")).not.toBeNull();
  await act(async () => {
    await page.getByTestId("cli-login-command").fill("/local/bin/bytedcli");
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() =>
    expect(fixture.save).toHaveBeenCalledWith(createBytedcliLoginProfile("/local/bin/bytedcli")),
  );
  await act(async () => {
    await page.getByTestId("cli-login-adapter-generic").click();
  });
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
it("blocks built-in execution on an older host and permits explicitly selecting generic", async () => {
  fixture.supported = false;
  mount(
    <CliLoginProfileEditor serverId="s" profile={profile} onSaved={onSaved} onClose={onClose} />,
  );
  expect(
    screen.getByText("当前 Host 不支持此 CLI 的登录方式，请升级 Host 或修改为手动命令。"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    await page.getByTestId("cli-login-adapter-generic").click();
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
it("selects built-in arguments and restores the generic draft on a narrow screen", async () => {
  await page.viewport(390, 1100);
  mount(<CliLoginProfileEditor serverId="s" onSaved={onSaved} onClose={onClose} />);
  await act(async () => {
    await page.getByTestId("cli-login-statusArgs").fill("my status");
  });
  await act(async () => {
    await page.getByTestId("cli-login-adapter-bytedcli").click();
  });
  expect((screen.getByTestId("cli-login-statusArgs") as HTMLInputElement).value).toBe(
    "--no-auto-upgrade --json auth status",
  );
  expect((screen.getByTestId("cli-login-command") as HTMLInputElement).value).toBe("bytedcli");
  expect(screen.getByTestId("cli-login-statusArgs").getAttribute("readonly")).not.toBeNull();
  await act(async () => {
    await page.getByTestId("cli-login-adapter-custom").click();
  });
  expect((screen.getByTestId("cli-login-statusArgs") as HTMLInputElement).value).toBe("my status");
  expect(screen.getByTestId("cli-login-statusArgs").getAttribute("readonly")).toBeNull();
  expect(screen.getByTestId("cli-login-customAdapterCode").tagName).toBe("TEXTAREA");
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-cli-login-adapters-20261217/narrow-editor.png",
    fullPage: true,
  });
});
it("adds a custom parser, displays save failure, retries, and restores it on edit", async () => {
  const closed = vi.fn();
  fixture.save.mockResolvedValueOnce({ profile: null, error: "配置已变更，请刷新后重试" });
  mount(<CliLoginProfileEditor serverId="s" onSaved={onSaved} onClose={closed} />);
  await act(async () => {
    await page.getByTestId("cli-login-adapter-custom").click();
  });
  const fields = {
    id: "custom",
    name: "公司 CLI",
    command: "company-cli",
    statusArgs: "auth status --json",
    loginArgs: "auth login",
    customAdapterName: "公司解析器",
  };
  for (const [field, value] of Object.entries(fields)) {
    await act(async () => {
      await page.getByTestId(`cli-login-${field}`).fill(value);
    });
  }
  await act(async () => {
    await page.getByRole("button", { name: "使用示例脚本", exact: true }).click();
  });
  const code = (screen.getByTestId("cli-login-customAdapterCode") as HTMLTextAreaElement).value;
  expect(code).toContain("for await");
  expect(code).toContain("loginState");
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("配置已变更，请刷新后重试")).toBeTruthy());
  expect(closed).not.toHaveBeenCalled();
  expect((screen.getByTestId("cli-login-customAdapterCode") as HTMLTextAreaElement).value).toBe(
    code,
  );
  await act(async () => {
    await page.getByRole("button", { name: "保存", exact: true }).click();
  });
  await waitFor(() => expect(closed).toHaveBeenCalledOnce());
  const saved = fixture.save.mock.calls[1][0];
  expect(saved).toMatchObject({ id: "custom", customAdapter: { name: "公司解析器", code } });
  expect(saved).not.toHaveProperty("adapter");
  cleanup();
  mount(<CliLoginProfileEditor serverId="s" profile={saved} onSaved={onSaved} onClose={onClose} />);
  expect((screen.getByTestId("cli-login-customAdapterName") as HTMLInputElement).value).toBe(
    "公司解析器",
  );
  expect((screen.getByTestId("cli-login-customAdapterCode") as HTMLTextAreaElement).value).toBe(
    code,
  );
  await page.screenshot({
    path: "/Users/bytedance/.cache/paseo-cli-login-adapters-20261217/custom-editor.png",
    fullPage: true,
  });
});
it("blocks custom save and run on an old host without blocking its built-in adapter", async () => {
  fixture.customSupported = false;
  mount(
    <CliLoginProfileEditor
      serverId="s"
      profile={customProfile}
      onSaved={onSaved}
      onClose={onClose}
    />,
  );
  expect(
    screen.getByText("当前 Host 不支持自定义 CLI 适配器，请升级 Host 或选择通用模式。"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).toBe("true");
  await act(async () => {
    await page.getByTestId("cli-login-adapter-bytedcli").click();
  });
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("aria-disabled")).not.toBe(
    "true",
  );
  cleanup();
  fixture.list.mockResolvedValue({
    profiles: [customProfile],
    configPath: "",
    configError: null,
    error: null,
  });
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByTestId("cli-login-profile-bytedcli")).toBeTruthy());
  expect(screen.getByRole("button", { name: "登录" }).getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.getByText("当前 Host 不支持自定义 CLI 适配器，请升级 Host 或选择通用模式。"),
  ).toBeTruthy();
  expect(fixture.run).not.toHaveBeenCalled();
});
it("shows the custom summary and retains known state when a later parser fails", async () => {
  fixture.list.mockResolvedValue({
    profiles: [
      { ...profile, adapter: undefined, customAdapter: { name: "公司解析器", code: "parser" } },
    ],
    configPath: "",
    configError: null,
    error: null,
  });
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: {
      exitCode: 0,
      stdout: "账号：公司用户",
      stderr: "",
      error: null,
      loginState: "authenticated",
    },
  }));
  mount(<CliLoginProfilesSection serverId="s" />);
  await waitFor(() => expect(screen.getByText("已登录")).toBeTruthy());
  expect(screen.getAllByText("账号：公司用户")).toHaveLength(1);
  fixture.run.mockImplementation(async (id, operation) => ({
    id,
    operation,
    error: null,
    result: { exitCode: 0, stdout: "", stderr: "", error: "自定义适配器输出不是合法 JSON" },
  }));
  await act(async () => {
    await page.getByRole("button", { name: "刷新凭证", exact: true }).click();
  });
  await waitFor(() => expect(screen.getByText("自定义适配器输出不是合法 JSON")).toBeTruthy());
  expect(screen.getByText("已登录")).toBeTruthy();
  expect(screen.getByRole("button", { name: "刷新凭证" }).getAttribute("aria-disabled")).not.toBe(
    "true",
  );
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
