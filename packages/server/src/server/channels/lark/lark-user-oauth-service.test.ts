import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LarkChannelStore } from "./lark-channel-store.js";
import { DEFAULT_LARK_USER_OAUTH_REDIRECT_URI } from "@getpaseo/protocol/messages";
import {
  LarkUserAuthorizationRequiredError,
  LarkUserOAuthService,
  type LarkUserOAuthGateway,
} from "./lark-user-oauth-service.js";
import { PASEO_LARK_USER_SCOPES } from "./lark-bot-capability-requirements.js";
import { LarkUserOAuthStore } from "./lark-user-oauth-store.js";

const roots: string[] = [];
const completeScopeGrant = PASEO_LARK_USER_SCOPES.join(" ");

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

async function createHarness(gatewayOverrides: Partial<LarkUserOAuthGateway> = {}) {
  const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-lark-oauth-service-"));
  roots.push(paseoHome);
  const store = await LarkUserOAuthStore.open({ paseoHome });
  const gateway: LarkUserOAuthGateway = {
    exchangeAuthorizationCode: vi.fn(async () => ({
      accessToken: "u-token",
      refreshToken: "r-token",
      expiresIn: 7200,
      refreshTokenExpiresIn: 2_592_000,
      scope: completeScopeGrant,
    })),
    refreshAccessToken: vi.fn(async () => ({
      accessToken: "u-token-refreshed",
      refreshToken: "r-token-refreshed",
      expiresIn: 7200,
      refreshTokenExpiresIn: 2_592_000,
    })),
    getUserInfo: vi.fn(async () => ({
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
    })),
    ...gatewayOverrides,
  };
  const channelStore = {
    getBots: () => [
      {
        config: {
          enabled: true,
          appId: "cli_test",
          appSecret: "secret",
          domain: "feishu",
        },
      },
    ],
  } as unknown as Pick<LarkChannelStore, "getBots">;
  return {
    gateway,
    service: new LarkUserOAuthService(channelStore, store, gateway),
    store,
  };
}

describe("LarkUserOAuthService", () => {
  it("does not assume requested scopes were granted when the exchange omits scope", async () => {
    const { service, store } = await createHarness({
      exchangeAuthorizationCode: vi.fn(async () => ({
        accessToken: "u-token",
        refreshToken: "r-token",
        expiresIn: 7200,
      })),
    });
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    await expect(
      service.completeAuthorization("cli_test", "oauth-code", authorization.state),
    ).resolves.toMatchObject({ authorized: false, needsAuthorization: true, scope: null });
    expect(store.get("cli_test")?.scope).toBeNull();
  });

  it("preserves a rotated grant with reduced scopes and requests authorization for the missing operation", async () => {
    const { service, store } = await createHarness({
      refreshAccessToken: vi.fn(async () => ({
        accessToken: "u-token-rotated",
        refreshToken: "r-token-rotated",
        expiresIn: 7200,
        scope: "offline_access im:chat:read",
      })),
    });
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    await service.completeAuthorization("cli_test", "oauth-code", authorization.state);
    await store.set({
      ...store.get("cli_test")!,
      expiresAt: new Date(Date.now() - 1).toISOString(),
    });

    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
    expect(store.get("cli_test")).toMatchObject({
      userAccessToken: "u-token-rotated",
      refreshToken: "r-token-rotated",
      scope: "offline_access im:chat:read",
    });
    await expect(
      service.getValidUserAccessToken("cli_test", ["offline_access", "im:chat:read"]),
    ).resolves.toBe("u-token-rotated");
  });

  it("checks each concurrent caller's scopes after a shared refresh", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { service, store } = await createHarness({
      refreshAccessToken: vi.fn(async () => {
        await pending;
        return {
          accessToken: "u-token-rotated",
          refreshToken: "r-token-rotated",
          expiresIn: 7200,
          scope: "offline_access im:chat:read",
        };
      }),
    });
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    await service.completeAuthorization("cli_test", "oauth-code", authorization.state);
    await store.set({
      ...store.get("cli_test")!,
      expiresAt: new Date(Date.now() - 1).toISOString(),
    });
    const lookup = service.getValidUserAccessToken("cli_test", ["offline_access", "im:chat:read"]);
    const substitute = service.getValidUserAccessToken("cli_test");
    const rejected = expect(substitute).rejects.toBeInstanceOf(LarkUserAuthorizationRequiredError);
    release();
    await expect(lookup).resolves.toBe("u-token-rotated");
    await rejected;
  });

  it("rejects custom-scheme redirects before creating pending authorization", async () => {
    const { service } = await createHarness();

    await expect(service.startAuthorization("cli_test", "paseo://oauth/lark")).rejects.toThrow(
      "必须使用 HTTP 或 HTTPS",
    );
  });

  it("exchanges an authorization code and stores refreshable user credentials", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-29T02:00:00.000Z"));
    const { gateway, service, store } = await createHarness();
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    const url = new URL(authorization.authorizationUrl);
    expect(url.searchParams.get("client_id")).toBe("cli_test");
    expect(url.searchParams.get("response_type")).toBe("code");
    const requestedScopes = url.searchParams.get("scope")?.split(" ") ?? [];
    expect(requestedScopes).toEqual(
      expect.arrayContaining([
        "offline_access",
        "im:chat:create_by_user",
        "im:chat:read",
        "im:chat.members:write_only",
        "im:chat.members:read",
        "im:message.p2p_msg:get_as_user",
        "im:message:readonly",
        "search:message",
        "contact:user:search",
        "wiki:wiki:readonly",
      ]),
    );
    expect(requestedScopes).not.toContain("search:user");
    expect(requestedScopes).not.toContain("im:chat");

    await expect(
      service.completeAuthorization(
        "cli_test",
        `${DEFAULT_LARK_USER_OAUTH_REDIRECT_URI}?code=oauth-code&state=${authorization.state}`,
        authorization.state,
      ),
    ).resolves.toMatchObject({
      authorized: true,
      openId: "ou_test",
      email: "test@example.com",
    });
    expect(gateway.exchangeAuthorizationCode).toHaveBeenCalledWith({
      config: expect.objectContaining({ appId: "cli_test" }),
      code: "oauth-code",
      redirectUri: DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    });
    expect(store.get("cli_test")).toMatchObject({
      userAccessToken: "u-token",
      refreshToken: "r-token",
      displayName: "张三",
    });
  });

  it("refreshes an expiring token once for concurrent callers and rotates the refresh token", async () => {
    let releaseRefresh: (() => void) | null = null;
    const waitForRelease = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const refreshAccessToken = vi.fn(async () => {
      await waitForRelease;
      return {
        accessToken: "u-token-new",
        refreshToken: "r-token-new",
        expiresIn: 7200,
        refreshTokenExpiresIn: 2_592_000,
      };
    });
    const { service, store } = await createHarness({ refreshAccessToken });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: "ou_test",
      email: null,
      displayName: null,
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    const first = service.getValidUserAccessToken("cli_test");
    const second = service.getValidUserAccessToken("cli_test");
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    releaseRefresh?.();

    await expect(Promise.all([first, second])).resolves.toEqual(["u-token-new", "u-token-new"]);
    expect(store.get("cli_test")).toMatchObject({
      userAccessToken: "u-token-new",
      refreshToken: "r-token-new",
    });
  });

  it("keeps the current refresh token when the refresh response does not rotate it", async () => {
    const { service, store } = await createHarness({
      refreshAccessToken: vi.fn(async () => ({
        accessToken: "u-token-new",
        expiresIn: 7200,
      })),
    });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() - 1).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: null,
      email: null,
      displayName: null,
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.getValidUserAccessToken("cli_test")).resolves.toBe("u-token-new");
    expect(store.get("cli_test")?.refreshToken).toBe("r-token-old");
  });

  it("requires reauthorization when a legacy grant lacks private-message search scopes", async () => {
    const { service, store } = await createHarness();
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope:
        "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user",
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
  });

  it("requires reauthorization when the otherwise complete legacy grant lacks member reads", async () => {
    const { service, store } = await createHarness();
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    await service.completeAuthorization("cli_test", "oauth-code", authorization.state);
    await store.set({
      ...store.get("cli_test")!,
      scope: completeScopeGrant
        .split(" ")
        .filter((scope) => scope !== "im:chat.members:read")
        .join(" "),
    });
    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
  });

  it("keeps substitute mode authorized when optional directory and Wiki scopes are absent", async () => {
    const { service, store } = await createHarness();
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-current",
      refreshToken: "r-token-current",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope:
        "offline_access im:chat:create_by_user im:chat.members:read im:chat.members:write_only im:chat:read im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: true,
      needsAuthorization: false,
      openId: "ou_test",
    });
    await expect(service.getValidUserAccessToken("cli_test")).resolves.toBe("u-token-current");
  });

  it("requires reauthorization when a grant lacks user message read permission", async () => {
    const { service, store } = await createHarness();
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope:
        "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user search:message",
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
  });

  it("requires reauthorization when a legacy grant lacks relay-chat creation permission", async () => {
    const { service, store } = await createHarness();
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope:
        "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user im:message.p2p_msg:get_as_user im:message:readonly search:message",
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
  });

  it("refreshes a legacy chat lookup grant without requesting unrelated substitute scopes", async () => {
    const refreshAccessToken = vi.fn(async () => ({
      accessToken: "u-token-refreshed",
      expiresIn: 7200,
    }));
    const { service, store } = await createHarness({ refreshAccessToken });
    const chatLookupScopes = ["offline_access", "im:chat:read"] as const;
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() - 1).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope:
        "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user",
      openId: "ou_test",
      email: null,
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.getValidUserAccessToken("cli_test", chatLookupScopes)).resolves.toBe(
      "u-token-refreshed",
    );
    expect(refreshAccessToken).toHaveBeenCalledWith({
      config: expect.objectContaining({ appId: "cli_test" }),
      refreshToken: "r-token-old",
      scope:
        "offline_access im:chat:read im:chat.members:write_only im:message.group_msg:get_as_user",
    });
    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
  });

  it("verifies an apparently valid grant with the Lark user API", async () => {
    const getUserInfo = vi.fn(async () => ({
      openId: "ou_verified",
      email: "verified@example.com",
      displayName: "已授权用户",
    }));
    const { gateway, service, store } = await createHarness({ getUserInfo });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-current",
      refreshToken: "r-token-current",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.verifyAuthorization("cli_test")).resolves.toMatchObject({
      authorized: true,
      openId: "ou_verified",
      email: "verified@example.com",
    });
    expect(gateway.getUserInfo).toHaveBeenCalledWith({
      config: expect.objectContaining({ appId: "cli_test" }),
      accessToken: "u-token-current",
    });
  });

  it("clears a rejected grant so a real verification failure requests new authorization", async () => {
    const { service, store } = await createHarness({
      getUserInfo: vi.fn(async () => {
        throw new Error("user token rejected");
      }),
    });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-current",
      refreshToken: "r-token-current",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.verifyAuthorization("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
    expect(store.get("cli_test")).toBeNull();
    expect(service.getStatus("cli_test")).toMatchObject({
      authorized: false,
      needsAuthorization: true,
    });
  });

  it("keeps credentials when verification fails because the network is unreachable", async () => {
    const { service, store } = await createHarness({
      getUserInfo: vi.fn(async () => {
        throw Object.assign(new Error("fetch failed"), { code: "ENETUNREACH" });
      }),
    });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-current",
      refreshToken: "r-token-current",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: "ou_test",
      email: "test@example.com",
      displayName: "张三",
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.verifyAuthorization("cli_test")).rejects.toThrow("暂时失败");
    expect(store.get("cli_test")).not.toBeNull();
  });

  it("removes invalid credentials and requires a new authorization when refresh fails", async () => {
    const { service, store } = await createHarness({
      refreshAccessToken: vi.fn(async () => {
        throw new Error("refresh denied");
      }),
    });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() - 1).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: null,
      email: null,
      displayName: null,
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.getValidUserAccessToken("cli_test")).rejects.toBeInstanceOf(
      LarkUserAuthorizationRequiredError,
    );
    expect(store.get("cli_test")).toBeNull();
  });

  it("keeps credentials when refresh fails because the network is unreachable", async () => {
    const { service, store } = await createHarness({
      refreshAccessToken: vi.fn(async () => {
        throw Object.assign(new Error("fetch failed"), { code: "ENETUNREACH" });
      }),
    });
    await store.set({
      appId: "cli_test",
      userAccessToken: "u-token-old",
      refreshToken: "r-token-old",
      expiresAt: new Date(Date.now() - 1).toISOString(),
      refreshTokenExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      scope: completeScopeGrant,
      openId: null,
      email: null,
      displayName: null,
      authorizedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });

    await expect(service.getValidUserAccessToken("cli_test")).rejects.toThrow("暂时失败");
    expect(store.get("cli_test")).not.toBeNull();
  });

  it("rejects a callback with a mismatched state", async () => {
    const { service } = await createHarness();
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    await expect(
      service.completeAuthorization(
        "cli_test",
        `${DEFAULT_LARK_USER_OAUTH_REDIRECT_URI}?code=oauth-code&state=wrong`,
        authorization.state,
      ),
    ).rejects.toThrow("state 不匹配");
  });

  it("completes authorization directly from the HTTP callback state", async () => {
    const { service } = await createHarness();
    const authorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );

    await expect(
      service.completeAuthorizationCallback("oauth-code", authorization.state),
    ).resolves.toMatchObject({
      authorized: true,
      email: "test@example.com",
    });
  });

  it("invalidates an older authorization link when generating a new link for the same app", async () => {
    const { service } = await createHarness();
    const olderAuthorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    const newerAuthorization = await service.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );

    await expect(
      service.completeAuthorizationCallback("oauth-code", olderAuthorization.state),
    ).rejects.toThrow("授权状态无效或已过期");
    await expect(
      service.completeAuthorizationCallback("oauth-code", newerAuthorization.state),
    ).resolves.toMatchObject({ authorized: true });
  });

  it("restores an in-progress authorization after the daemon restarts", async () => {
    const paseoHome = mkdtempSync(path.join(os.tmpdir(), "paseo-lark-oauth-restart-"));
    roots.push(paseoHome);
    const channelStore = {
      getBots: () => [
        {
          config: {
            enabled: true,
            appId: "cli_test",
            appSecret: "secret",
            domain: "feishu",
          },
        },
      ],
    } as unknown as Pick<LarkChannelStore, "getBots">;
    const gateway: LarkUserOAuthGateway = {
      exchangeAuthorizationCode: vi.fn(async () => ({
        accessToken: "u-token",
        refreshToken: "r-token",
        scope: completeScopeGrant,
      })),
      refreshAccessToken: vi.fn(),
      getUserInfo: vi.fn(async () => ({
        openId: "ou_test",
        email: "test@example.com",
        displayName: "张三",
      })),
    };
    const initialService = new LarkUserOAuthService(
      channelStore,
      await LarkUserOAuthStore.open({ paseoHome }),
      gateway,
    );
    const authorization = await initialService.startAuthorization(
      "cli_test",
      DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
    );
    const restartedService = new LarkUserOAuthService(
      channelStore,
      await LarkUserOAuthStore.open({ paseoHome }),
      gateway,
    );

    await expect(
      restartedService.completeAuthorizationCallback("oauth-code", authorization.state),
    ).resolves.toMatchObject({
      authorized: true,
      email: "test@example.com",
    });
  });
});
