import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_LARK_USER_OAUTH_REDIRECT_URI } from "@getpaseo/protocol/messages";
import { useHostRuntimeClient, useHostRuntimeIsConnected, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { openExternalUrl } from "@/utils/open-external-url";
import { isLarkUserOAuthTemporaryError } from "@/screens/settings/channels/lark-permission-error";
import { AuthorizationNoticeDialog, type AuthorizationNotice } from "./authorization-notice-dialog";
import { BytedcliLarkAuthMonitor } from "./bytedcli-lark-auth-monitor";

const DAILY_PERMISSION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;
const OAUTH_CALLBACK_POLL_INTERVAL_MS = 1_000;
const OAUTH_CALLBACK_POLL_ATTEMPTS = 15 * 60;
const OAUTH_CALLBACK_RESULT_URL = "http://127.0.0.1:6767/oauth/lark/result";

function LarkUserOAuthMonitor({ serverId }: { serverId: string }) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const [notice, setNotice] = useState<AuthorizationNotice | null>(null);
  const authorizationFlow = useRef(0);

  const finishAuthorization = useCallback(
    async (appId: string, state: string, flow: number) => {
      for (let attempt = 0; attempt < OAUTH_CALLBACK_POLL_ATTEMPTS; attempt += 1) {
        if (authorizationFlow.current !== flow) return;
        await new Promise((resolve) => setTimeout(resolve, OAUTH_CALLBACK_POLL_INTERVAL_MS));
        if (authorizationFlow.current !== flow) return;
        try {
          const status = await client?.getLarkUserOAuthStatus({ appId });
          if (status?.status?.authorized && !status.status.needsAuthorization) {
            setNotice(null);
            return;
          }
          const response = await fetch(
            `${OAUTH_CALLBACK_RESULT_URL}?state=${encodeURIComponent(state)}`,
            { cache: "no-store" },
          );
          if (!response.ok) continue;
          const payload = (await response.json()) as {
            callback?: { code?: string | null; error?: string | null } | null;
          };
          if (!payload.callback) continue;
          if (payload.callback.error) throw new Error(payload.callback.error);
          if (!payload.callback.code || !client) continue;
          const completed = await client.completeLarkUserOAuth({
            appId,
            codeOrCallbackUrl: payload.callback.code,
            state,
          });
          if (completed.error || !completed.status?.authorized) {
            throw new Error(completed.error ?? "飞书授权未完成");
          }
          setNotice(null);
          return;
        } catch {
          // Keep polling so a transient local callback or Host reconnect can recover.
        }
      }
    },
    [client],
  );

  const check = useCallback(async () => {
    if (!client || !connected) return;
    const channel = await client.getLarkChannelStatus();
    if (channel.error) return;
    for (const bot of channel.status?.bots ?? []) {
      const appId = bot.appId?.trim();
      if (!appId) continue;
      const oauth = await client.getLarkUserOAuthStatus({ appId });
      if (oauth.error && isLarkUserOAuthTemporaryError(oauth.error)) {
        setNotice({
          key: `lark-user-oauth-temporary:${serverId}:${appId}`,
          title: "飞书授权校验暂时失败",
          message: `${oauth.error}\n\n本地授权凭证已保留，网络恢复后可重新校验。`,
          actionLabel: "重新校验",
          openAuthorization: async () => {
            const retry = await client.verifyLarkUserOAuth({ appId });
            if (retry.error) throw new Error(retry.error);
            if (!retry.status?.authorized) {
              throw new Error("飞书用户授权仍未校验通过");
            }
            setNotice(null);
          },
        });
        return;
      }
      let requiresAuthorization =
        Boolean(oauth.error) || !oauth.status || oauth.status.needsAuthorization;
      if (!requiresAuthorization) {
        const verified = await client.verifyLarkUserOAuth({ appId });
        if (verified.error && isLarkUserOAuthTemporaryError(verified.error)) {
          setNotice({
            key: `lark-user-oauth-temporary:${serverId}:${appId}`,
            title: "飞书授权校验暂时失败",
            message: `${verified.error}\n\n本地授权凭证已保留，网络恢复后可重新校验。`,
            actionLabel: "重新校验",
            openAuthorization: async () => {
              const retry = await client.verifyLarkUserOAuth({ appId });
              if (retry.error) throw new Error(retry.error);
              if (!retry.status?.authorized) {
                throw new Error("飞书用户授权仍未校验通过");
              }
              setNotice(null);
            },
          });
          return;
        }
        requiresAuthorization = Boolean(verified.error) || !verified.status?.authorized;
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
          const started = await client.startLarkUserOAuth({
            appId,
            redirectUri: DEFAULT_LARK_USER_OAUTH_REDIRECT_URI,
          });
          if (started.error || !started.authorizationUrl) {
            throw new Error(started.error ?? "无法生成飞书授权链接");
          }
          await openExternalUrl(started.authorizationUrl);
          if (started.state) {
            const flow = authorizationFlow.current + 1;
            authorizationFlow.current = flow;
            void finishAuthorization(appId, started.state, flow);
          }
        },
        verifyAuthorization: async () => {
          const verified = await client.verifyLarkUserOAuth({ appId });
          if (verified.error || !verified.status?.authorized) {
            throw new Error(verified.error ?? "飞书授权校验未通过，请重新授权");
          }
          setNotice(null);
        },
      });
      return;
    }
    setNotice(null);
  }, [client, connected, finishAuthorization, serverId]);

  useEffect(() => {
    void check().catch(() => undefined);
    const timer = setInterval(
      () => void check().catch(() => undefined),
      DAILY_PERMISSION_CHECK_INTERVAL_MS,
    );
    return () => clearInterval(timer);
  }, [check]);

  const dismiss = useCallback(() => {
    authorizationFlow.current += 1;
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
