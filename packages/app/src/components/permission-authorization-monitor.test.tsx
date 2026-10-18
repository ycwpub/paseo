/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { PermissionAuthorizationMonitor } from "./permission-authorization-monitor";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const runtime = vi.hoisted(() => ({
  getLarkChannelStatus: vi.fn(),
  getLarkUserOAuthStatus: vi.fn(),
  startLarkUserOAuth: vi.fn(),
  completeLarkUserOAuth: vi.fn(),
  verifyLarkUserOAuth: vi.fn(),
  getBytedcliLarkAuthStatus: vi.fn(),
  startBytedcliLarkAuthorization: vi.fn(),
  verifyBytedcliLarkAuthorization: vi.fn(),
}));
const openExternalUrl = vi.hoisted(() => vi.fn());
const theme = vi.hoisted(() => ({
  spacing: { 1: 4, 2: 8, 3: 12, 4: 16, 6: 24 },
  borderRadius: { md: 6, lg: 8 },
  borderWidth: { 1: 1 },
  fontSize: { sm: 13, base: 15 },
  fontWeight: { medium: "500" },
  colors: {
    surface1: "#111",
    border: "#444",
    foreground: "#fff",
    foregroundMuted: "#aaa",
    destructive: "#f00",
    accent: "#0a0",
    accentForeground: "#fff",
  },
}));

vi.mock("react-native-unistyles", () => ({
  StyleSheet: {
    absoluteFillObject: {},
    create: (factory: unknown) => (typeof factory === "function" ? factory(theme) : factory),
  },
}));

vi.mock("@/runtime/host-runtime", () => ({
  useHosts: () => [{ serverId: "server-1" }],
  useHostRuntimeClient: () => runtime,
  useHostRuntimeIsConnected: () => true,
}));

vi.mock("@/stores/session-store", () => ({
  useSessionStore: (selector: (state: { sessions: Record<string, unknown> }) => unknown) =>
    selector({ sessions: {} }),
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => true,
}));

vi.mock("@/utils/open-external-url", () => ({ openExternalUrl }));

describe("PermissionAuthorizationMonitor", () => {
  beforeEach(() => {
    runtime.getBytedcliLarkAuthStatus.mockReset().mockResolvedValue({
      status: {
        installed: false,
        loggedIn: false,
        state: "not_installed",
        message: "未安装 bytedcli",
        userName: null,
      },
      error: null,
    });
    runtime.startBytedcliLarkAuthorization.mockReset();
    runtime.verifyBytedcliLarkAuthorization.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("opens a fresh Lark OAuth link when a configured bot needs authorization", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: true },
    });
    runtime.startLarkUserOAuth.mockResolvedValue({
      error: null,
      authorizationUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=test",
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("飞书用户授权已失效")).toBeTruthy();
    expect(screen.getByRole("button", { name: "生成新的授权链接" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成新的授权链接" }));

    await waitFor(() => {
      expect(runtime.startLarkUserOAuth).toHaveBeenCalledWith({
        appId: "cli_test",
        redirectUri: "http://127.0.0.1:6767/oauth/lark",
      });
      expect(openExternalUrl).toHaveBeenCalledWith(
        "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=test",
      );
    });
    expect(screen.getByRole("button", { name: "生成新的授权链接" })).toBeTruthy();
  });

  test("verifies authorization with the daemon after the user returns from OAuth", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: true },
    });
    runtime.startLarkUserOAuth.mockResolvedValue({
      error: null,
      authorizationUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=test",
    });
    runtime.verifyLarkUserOAuth.mockResolvedValue({
      error: null,
      status: { authorized: true },
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("飞书用户授权已失效")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "已授权，校验" }));

    await waitFor(() => {
      expect(runtime.verifyLarkUserOAuth).toHaveBeenCalledWith({ appId: "cli_test" });
    });
  });

  test("dismisses a stale authorization dialog after a newly opened flow becomes valid", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: true },
    });
    runtime.verifyLarkUserOAuth.mockResolvedValue({
      error: null,
      status: { authorized: false },
    });
    runtime.startLarkUserOAuth.mockResolvedValue({
      error: null,
      authorizationUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=fresh",
    });

    render(<PermissionAuthorizationMonitor />);
    expect(await screen.findByText("飞书用户授权已失效")).toBeTruthy();

    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: false },
    });
    runtime.verifyLarkUserOAuth.mockResolvedValue({
      error: null,
      status: { authorized: true },
    });
    fireEvent.click(screen.getByRole("button", { name: "已授权，校验" }));

    await waitFor(() => {
      expect(screen.queryByText("飞书用户授权已失效")).toBeNull();
    });
  });

  test("detects a remotely revoked grant during the scheduled health check", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: false },
    });
    runtime.verifyLarkUserOAuth.mockResolvedValue({
      error: "飞书用户身份未授权或已失效",
      status: { authorized: false },
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("飞书用户授权已失效")).toBeTruthy();
    expect(runtime.verifyLarkUserOAuth).toHaveBeenCalledWith({ appId: "cli_test" });
  });

  test("shows a temporary verification failure without asking for reauthorization", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: "飞书用户授权校验暂时失败：Lark API error: fetch failed (ENETUNREACH)",
      status: null,
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("飞书授权校验暂时失败")).toBeTruthy();
    expect(screen.queryByText("飞书用户授权已失效")).toBeNull();
    expect(screen.queryByRole("button", { name: "生成新的授权链接" })).toBeNull();
    expect(screen.getByRole("button", { name: "重新校验" })).toBeTruthy();
  });

  test("guides the user to configure the required redirect URL before authorizing", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "结算机器人", appId: "cli_test" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { needsAuthorization: true },
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("http://127.0.0.1:6767/oauth/lark")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开开发者后台" }));
    expect(openExternalUrl).toHaveBeenCalledWith("https://open.feishu.cn/app");
  });

  test("forwards a loopback callback to the Host that created the authorization", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({
      error: null,
      status: { bots: [{ id: "bot-1", name: "远端机器人", appId: "cli_remote" }] },
    });
    runtime.getLarkUserOAuthStatus.mockResolvedValue({
      error: null,
      status: { authorized: false, needsAuthorization: true },
    });
    runtime.startLarkUserOAuth.mockResolvedValue({
      error: null,
      authorizationUrl: "https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=remote",
      state: "remote-state",
    });
    runtime.completeLarkUserOAuth.mockResolvedValue({
      error: null,
      status: { authorized: true },
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          callback: { code: "remote-code", error: null },
          error: null,
        }),
      })),
    );

    render(<PermissionAuthorizationMonitor />);
    expect(await screen.findByText("飞书用户授权已失效")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成新的授权链接" }));

    await waitFor(
      () => {
        expect(runtime.completeLarkUserOAuth).toHaveBeenCalledWith({
          appId: "cli_remote",
          codeOrCallbackUrl: "remote-code",
          state: "remote-state",
        });
        expect(screen.queryByText("飞书用户授权已失效")).toBeNull();
      },
      { timeout: 3_000 },
    );
  });

  test("silently skips Hosts where bytedcli is not installed", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({ error: null, status: { bots: [] } });

    render(<PermissionAuthorizationMonitor />);

    await waitFor(() => {
      expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByText("bytedcli 飞书授权已失效")).toBeNull();
    expect(runtime.startBytedcliLarkAuthorization).not.toHaveBeenCalled();
  });

  test("starts bytedcli login automatically and opens its returned authorization link", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({ error: null, status: { bots: [] } });
    runtime.getBytedcliLarkAuthStatus.mockResolvedValue({
      status: {
        installed: true,
        loggedIn: false,
        state: "needs_authorization",
        message: "bytedcli 飞书用户身份未登录",
        userName: null,
      },
      error: null,
    });
    runtime.startBytedcliLarkAuthorization.mockResolvedValue({
      status: {
        installed: true,
        loggedIn: false,
        state: "needs_authorization",
        message: "请打开授权链接",
        userName: null,
      },
      authorizationUrl: "https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH",
      error: null,
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("bytedcli 飞书授权已失效")).toBeTruthy();
    expect(runtime.startBytedcliLarkAuthorization).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText("https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开授权链接" }));
    await waitFor(() => {
      expect(openExternalUrl).toHaveBeenCalledWith(
        "https://accounts.feishu.cn/oauth/v1/device/verify?user_code=ABCD-EFGH",
      );
    });
  });

  test("regenerates a bytedcli link and dismisses the dialog after verification", async () => {
    runtime.getLarkChannelStatus.mockResolvedValue({ error: null, status: { bots: [] } });
    runtime.getBytedcliLarkAuthStatus.mockResolvedValue({
      status: {
        installed: true,
        loggedIn: false,
        state: "needs_authorization",
        message: "需要授权",
        userName: null,
      },
      error: null,
    });
    runtime.startBytedcliLarkAuthorization
      .mockResolvedValueOnce({
        status: null,
        authorizationUrl: "https://accounts.feishu.cn/old",
        error: null,
      })
      .mockResolvedValueOnce({
        status: null,
        authorizationUrl: "https://accounts.feishu.cn/new",
        error: null,
      });
    runtime.verifyBytedcliLarkAuthorization.mockResolvedValue({
      status: {
        installed: true,
        loggedIn: true,
        state: "ready",
        message: "已登录",
        userName: "袁昌旺",
      },
      error: null,
    });

    render(<PermissionAuthorizationMonitor />);

    expect(await screen.findByText("https://accounts.feishu.cn/old")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成新的授权链接" }));
    expect(await screen.findByText("https://accounts.feishu.cn/new")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "已授权，校验" }));

    await waitFor(() => {
      expect(runtime.verifyBytedcliLarkAuthorization).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("bytedcli 飞书授权已失效")).toBeNull();
    });
  });

  test("rechecks bytedcli Lark login every 24 hours", async () => {
    vi.useFakeTimers();
    runtime.getLarkChannelStatus.mockResolvedValue({ error: null, status: { bots: [] } });
    runtime.getBytedcliLarkAuthStatus
      .mockResolvedValueOnce({
        status: {
          installed: false,
          loggedIn: false,
          state: "not_installed",
          message: "未安装 bytedcli",
          userName: null,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        status: {
          installed: true,
          loggedIn: false,
          state: "needs_authorization",
          message: "需要授权",
          userName: null,
        },
        error: null,
      });
    runtime.startBytedcliLarkAuthorization.mockResolvedValue({
      status: null,
      authorizationUrl: "https://accounts.feishu.cn/daily-check",
      error: null,
    });

    render(<PermissionAuthorizationMonitor />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1_000);
    });

    expect(runtime.getBytedcliLarkAuthStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByText("https://accounts.feishu.cn/daily-check")).toBeTruthy();
  });
});
