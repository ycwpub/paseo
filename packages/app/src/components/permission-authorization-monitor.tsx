import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_LARK_USER_OAUTH_REDIRECT_URI } from "@getpaseo/protocol/messages";
import { useHosts } from "@/runtime/host-runtime";
import { useHostAuthorizationConnection } from "@/hooks/use-host-authorization-connection";
import { useSessionStore } from "@/stores/session-store";
import { openExternalUrl } from "@/utils/open-external-url";
import { isLarkUserOAuthTemporaryError } from "@/screens/settings/channels/lark-permission-error";
import { AuthorizationNoticeDialog, type AuthorizationNotice } from "./authorization-notice-dialog";
import { BytedcliLarkAuthMonitor } from "./bytedcli-lark-auth-monitor";

const DAILY_PERMISSION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const OAUTH_CALLBACK_POLL_INTERVAL_MS = 1_000;
const OAUTH_CALLBACK_POLL_ATTEMPTS = 15 * 60;
const OAUTH_CALLBACK_RESULT_URL = "http://127.0.0.1:6767/oauth/lark/result";

function hasAuthorizedGrant(status: { authorized: boolean } | null | undefined) {
  return Boolean(status?.authorized);
}

function assertAuthorizedGrant(
  result: { error: string | null; status: { authorized: boolean } | null },
  errorMessage: string,
) {
  if (result.error || !hasAuthorizedGrant(result.status)) {
    throw new Error(result.error ?? errorMessage);
  }
}

function LarkUserOAuthMonitor({ serverId }: { serverId: string }) {
  const { client, isCurrent } = useHostAuthorizationConnection(serverId);
  const [notice, setNotice] = useState<AuthorizationNotice | null>(null);
  const authorizationFlow = useRef(0);
  const pendingAuthorization = useRef<{
    appId: string;
    state: string;
    flow: number;
    expiresAt: number;
    callback: { code?: string | null; error?: string | null } | null;
  } | null>(null);

  const readAuthorizationCallback = useCallback(async (state: string, flow: number) => {
    const pending = pendingAuthorization.current;
    if (!pending || pending.flow !== flow) return null;
    if (pending.callback) return pending.callback;
    const response = await fetch(
      `${OAUTH_CALLBACK_RESULT_URL}?state=${encodeURIComponent(state)}`,
      { cache: "no-store" },
    );
    if (!response.ok) return null;
    const payload = (await response.json()) as {
      callback?: { code?: string | null; error?: string | null } | null;
    };
    if (pendingAuthorization.current !== pending) return null;
    // The loopback endpoint consumes the code. Retain it even if the Host upgraded
    // while this fetch was pending, so the new connection can finish this flow.
    pending.callback = payload.callback ?? null;
    return pending.callback;
  }, []);

  const finishAuthorization = useCallback(
    async (appId: string, state: string, flow: number) => {
      const isFlowActive = () =>
        authorizationFlow.current === flow &&
        Date.now() < (pendingAuthorization.current?.expiresAt ?? 0);
      const isFlowCurrent = () => isFlowActive() && isCurrent();
      for (let attempt = 0; attempt < OAUTH_CALLBACK_POLL_ATTEMPTS; attempt += 1) {
        if (!isFlowCurrent()) return;
        await new Promise((resolve) => setTimeout(resolve, OAUTH_CALLBACK_POLL_INTERVAL_MS));
        if (!isFlowCurrent()) return;
        try {
          const status = await client?.getLarkUserOAuthStatus({ appId });
          if (!isFlowCurrent()) return;
          if (status?.status?.authorized && !status.status.needsAuthorization) {
            pendingAuthorization.current = null;
            setNotice(null);
            return;
          }
          const callback = await readAuthorizationCallback(state, flow);
          if (!isFlowCurrent()) return;
          if (!callback) continue;
          if (callback.error) throw new Error(callback.error);
          if (!callback.code || !client) continue;
          const completed = await client.completeLarkUserOAuth({
            appId,
            codeOrCallbackUrl: callback.code,
            state,
          });
          if (!isFlowCurrent()) return;
          assertAuthorizedGrant(completed, "飞书授权未完成");
          pendingAuthorization.current = null;
          setNotice(null);
          return;
        } catch {
          // Keep polling so a transient local callback or Host reconnect can recover.
        }
      }
    },
    [client, isCurrent, readAuthorizationCallback],
  );

  const verifyAuthorization = useCallback(
    async (appId: string, errorMessage: string) => {
      if (!client || !isCurrent()) return;
      try {
        const verified = await client.verifyLarkUserOAuth({ appId });
        if (!isCurrent()) return;
        assertAuthorizedGrant(verified, errorMessage);
        pendingAuthorization.current = null;
        authorizationFlow.current += 1;
        setNotice(null);
      } catch (error) {
        if (isCurrent()) throw error;
      }
    },
    [client, isCurrent],
  );

  const showTemporaryFailure = useCallback(
    (appId: string, error: string | null) => {
      if (!error || !isLarkUserOAuthTemporaryError(error)) return false;
      setNotice({
        key: `lark-user-oauth-temporary:${serverId}:${appId}`,
        title: "飞书授权校验暂时失败",
        message: `${error}\n\n本地授权凭证已保留，网络恢复后可重新校验。`,
        actionLabel: "重新校验",
        openAuthorization: () => verifyAuthorization(appId, "飞书用户授权仍未校验通过"),
      });
      return true;
    },
    [serverId, verifyAuthorization],
  );

  const check = useCallback(async () => {
    if (!client || !isCurrent()) return;
    const channel = await client.getLarkChannelStatus();
    if (!isCurrent()) return;
    if (channel.error) return;
    for (const bot of channel.status?.bots ?? []) {
      const appId = bot.appId?.trim();
      if (!appId) continue;
      const oauth = await client.getLarkUserOAuthStatus({ appId });
      if (!isCurrent()) return;
      if (showTemporaryFailure(appId, oauth.error)) return;
      let requiresAuthorization =
        Boolean(oauth.error) || !oauth.status || oauth.status.needsAuthorization;
      if (!requiresAuthorization) {
        const verified = await client.verifyLarkUserOAuth({ appId });
        if (!isCurrent()) return;
        if (showTemporaryFailure(appId, verified.error)) return;
        requiresAuthorization = Boolean(verified.error) || !hasAuthorizedGrant(verified.status);
      }
      if (!requiresAuthorization) continue;
      setNotice({
        key: `lark-user-oauth:${serverId}:${appId}`,
        title: "飞书用户授权已失效",
        message: `机器人“${bot.name ?? appId}”需要重新授权，群消息扫描、替身和相关任务将在授权前无法继续。\n\n请先在飞书开发者后台打开应用“${appId}”，在“开发配置 → 安全设置 → 重定向 URL”中添加并保存以下地址；完成发布后，再点击“生成新的授权链接”。`,
        actionLabel: "生成新的授权链接",
        setupLabel: "打开开发者后台",
        setupRedirectUri: DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
        setupAuthorization: async () => await openExternalUrl("https://open.feishu.cn/app"),
        openAuthorization: async () => {
          if (!isCurrent()) return;
          try {
            const started = await client.startLarkUserOAuth({
              appId,
              redirectUri: DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
            });
            if (!isCurrent()) return;
            if (started.error || !started.authorizationUrl) {
              throw new Error(started.error ?? "无法生成飞书授权链接");
            }
            await openExternalUrl(started.authorizationUrl);
            if (!isCurrent()) return;
            if (started.state) {
              const flow = authorizationFlow.current + 1;
              authorizationFlow.current = flow;
              pendingAuthorization.current = {
                appId,
                state: started.state,
                flow,
                expiresAt:
                  Date.now() + OAUTH_CALLBACK_POLL_ATTEMPTS * OAUTH_CALLBACK_POLL_INTERVAL_MS,
                callback: null,
              };
              void finishAuthorization(appId, started.state, flow);
            }
          } catch (error) {
            if (isCurrent()) throw error;
          }
        },
        verifyAuthorization: () => verifyAuthorization(appId, "飞书授权校验未通过，请重新授权"),
      });
      return;
    }
    setNotice(null);
  }, [client, finishAuthorization, isCurrent, serverId, showTemporaryFailure, verifyAuthorization]);

  useEffect(() => {
    setNotice(null);
    void check().catch(() => undefined);
    const pending = pendingAuthorization.current;
    if (pending && isCurrent()) {
      void finishAuthorization(pending.appId, pending.state, pending.flow);
    }
    const timer = setInterval(
      () => void check().catch(() => undefined),
      DAILY_PERMISSION_CHECK_INTERVAL_MS,
    );
    return () => clearInterval(timer);
  }, [check, finishAuthorization, isCurrent]);

  const dismiss = useCallback(() => {
    authorizationFlow.current += 1;
    pendingAuthorization.current = null;
    setNotice(null);
  }, []);
  return <AuthorizationNoticeDialog notice={notice} onDismiss={dismiss} />;
}

function CloudKnowledgePermissionMonitor() {
  const sessions = useSessionStore((state) => state.sessions);
  const notice = useMemo<AuthorizationNotice | null>(() => {
    for (const [serverId, session] of Object.entries(sessions)) {
      for (const pending of session.pendingPermissions.values()) {
        const metadata = pending.request.metadata;
        if (metadata?.permissionType !== "cloud-knowledge-auth") continue;
        const loginUrl = typeof metadata.loginUrl === "string" ? metadata.loginUrl : null;
        if (!loginUrl) continue;
        return {
          key: `cloud-knowledge:${serverId}:${pending.key}`,
          title: "云文档需要重新授权",
          message: pending.request.description ?? "云文档读取需要重新完成授权。",
          actionLabel: "打开授权链接",
          openAuthorization: async () => await openExternalUrl(loginUrl),
        };
      }
    }
    return null;
  }, [sessions]);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const visibleNotice = notice?.key === dismissedKey ? null : notice;
  const dismiss = useCallback(() => setDismissedKey(notice?.key ?? null), [notice?.key]);
  return <AuthorizationNoticeDialog notice={visibleNotice} onDismiss={dismiss} />;
}

export function PermissionAuthorizationMonitor() {
  const hosts = useHosts();
  return (
    <>
      {hosts.map((host) => (
        <Fragment key={host.serverId}>
          <LarkUserOAuthMonitor serverId={host.serverId} />
          <BytedcliLarkAuthMonitor serverId={host.serverId} />
        </Fragment>
      ))}
      <CloudKnowledgePermissionMonitor />
    </>
  );
}
