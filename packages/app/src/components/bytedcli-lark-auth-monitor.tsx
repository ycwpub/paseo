import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useHostFeature } from "@/runtime/host-features";
import { useHostAuthorizationConnection } from "@/hooks/use-host-authorization-connection";
import { openExternalUrl } from "@/utils/open-external-url";
import { AuthorizationNoticeDialog, type AuthorizationNotice } from "./authorization-notice-dialog";
import { bytedcliLarkAuthNoticeLabels } from "./bytedcli-lark-auth-notice-model";

const DAILY_PERMISSION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;

interface BytedcliAuthorizationState {
  state: "error" | "needs_authorization" | "needs_refresh";
  authorizationUrl: string | null;
  message: string;
}

export function BytedcliLarkAuthMonitor({ serverId }: { serverId: string }) {
  const { client, connected, isCurrent } = useHostAuthorizationConnection(serverId);
  const supported = useHostFeature(serverId, "bytedcliLarkAuth");
  const [authorization, setAuthorization] = useState<BytedcliAuthorizationState | null>(null);
  const pendingAuthorization = useRef<{
    client: typeof client;
    notice: BytedcliAuthorizationState;
  } | null>(null);

  const startAuthorization = useCallback(async () => {
    if (!client || !isCurrent()) return;
    try {
      const started = await client.startBytedcliLarkAuthorization();
      if (!isCurrent()) return;
      if (!started.error && started.status?.loggedIn) {
        pendingAuthorization.current = null;
        setAuthorization(null);
        return;
      }
      if (started.error || !started.authorizationUrl) {
        throw new Error(started.error ?? "bytedcli 未返回飞书授权链接");
      }
      const notice: BytedcliAuthorizationState = {
        state: "needs_authorization",
        authorizationUrl: started.authorizationUrl,
        message: started.status?.message ?? "请打开授权链接完成 bytedcli 飞书登录。",
      };
      pendingAuthorization.current = { client, notice };
      setAuthorization(notice);
    } catch (error) {
      if (isCurrent()) throw error;
    }
  }, [client, isCurrent]);

  const check = useCallback(async () => {
    if (!client || !connected || !supported) {
      setAuthorization(null);
      return;
    }
    try {
      const result = await client.getBytedcliLarkAuthStatus();
      if (!isCurrent()) return;
      if (result.error) {
        setAuthorization({ state: "error", authorizationUrl: null, message: result.error });
        return;
      }
      const status = result.status;
      if (!status || status.state === "not_installed" || status.loggedIn) {
        pendingAuthorization.current = null;
        setAuthorization(null);
        return;
      }
      if (status.state === "error") {
        setAuthorization({ state: "error", authorizationUrl: null, message: status.message });
        return;
      }
      if (status.state === "needs_refresh") {
        setAuthorization({
          state: "needs_refresh",
          authorizationUrl: null,
          message: status.message,
        });
        return;
      }
      const pending = pendingAuthorization.current;
      if (pending?.client === client) {
        setAuthorization(pending.notice);
        return;
      }
      await startAuthorization();
    } catch (error) {
      if (isCurrent()) throw error;
    }
  }, [client, connected, isCurrent, startAuthorization, supported]);

  useEffect(() => {
    setAuthorization(null);
    const checkAndReport = () =>
      void check().catch((error) => {
        if (!isCurrent()) return;
        setAuthorization({
          state: "error",
          authorizationUrl: null,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    checkAndReport();
    const timer = setInterval(checkAndReport, DAILY_PERMISSION_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [check, isCurrent]);

  const verifyAuthorization = useCallback(async () => {
    if (!client || !isCurrent()) return;
    try {
      const verified = await client.verifyBytedcliLarkAuthorization();
      if (!isCurrent()) return;
      if (verified.error || !verified.status?.loggedIn) {
        throw new Error(
          verified.error ?? verified.status?.message ?? "bytedcli 飞书授权尚未完成，请稍后重试",
        );
      }
      pendingAuthorization.current = null;
      setAuthorization(null);
    } catch (error) {
      if (isCurrent()) throw error;
    }
  }, [client, isCurrent]);

  const notice = useMemo<AuthorizationNotice | null>(() => {
    if (!authorization) return null;
    const authorizationUrl = authorization.authorizationUrl;
    const labels = bytedcliLarkAuthNoticeLabels(authorization.state, authorizationUrl);
    let openAuthorization = startAuthorization;
    if (authorization.state === "error") {
      openAuthorization = check;
    } else if (authorizationUrl) {
      openAuthorization = async () => await openExternalUrl(authorizationUrl);
    }
    return {
      key: `bytedcli-lark-auth:${serverId}`,
      title: labels.title,
      message: authorization.message,
      actionLabel: labels.actionLabel,
      authorizationUrl: authorizationUrl ?? undefined,
      openAuthorization,
      setupAuthorization: authorizationUrl ? startAuthorization : undefined,
      setupLabel: authorizationUrl ? "生成新的授权链接" : undefined,
      verifyAuthorization: labels.canVerify ? verifyAuthorization : undefined,
    };
  }, [authorization, check, serverId, startAuthorization, verifyAuthorization]);

  const dismiss = useCallback(() => setAuthorization(null), []);
  return <AuthorizationNoticeDialog notice={notice} onDismiss={dismiss} />;
}
