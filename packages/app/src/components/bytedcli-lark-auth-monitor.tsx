import { useCallback, useEffect, useMemo, useState } from "react";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { openExternalUrl } from "@/utils/open-external-url";
import { AuthorizationNoticeDialog, type AuthorizationNotice } from "./authorization-notice-dialog";

const DAILY_PERMISSION_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1_000;

interface BytedcliAuthorizationState {
  authorizationUrl: string | null;
  message: string;
}

export function BytedcliLarkAuthMonitor({ serverId }: { serverId: string }) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "bytedcliLarkAuth");
  const [authorization, setAuthorization] = useState<BytedcliAuthorizationState | null>(null);

  const startAuthorization = useCallback(async () => {
    if (!client) throw new Error("Host 尚未连接");
    const started = await client.startBytedcliLarkAuthorization();
    if (started.error || !started.authorizationUrl) {
      throw new Error(started.error ?? "bytedcli 未返回飞书授权链接");
    }
    setAuthorization({
      authorizationUrl: started.authorizationUrl,
      message: started.status?.message ?? "请打开授权链接完成 bytedcli 飞书登录。",
    });
  }, [client]);

  const check = useCallback(async () => {
    if (!client || !connected || !supported) {
      setAuthorization(null);
      return;
    }
    const result = await client.getBytedcliLarkAuthStatus();
    if (result.error) {
      setAuthorization({ authorizationUrl: null, message: result.error });
      return;
    }
    const status = result.status;
    if (!status || status.state === "not_installed" || status.loggedIn) {
      setAuthorization(null);
      return;
    }
    if (status.state === "error") {
      setAuthorization({ authorizationUrl: null, message: status.message });
      return;
    }
    await startAuthorization();
  }, [client, connected, startAuthorization, supported]);

  useEffect(() => {
    const checkAndReport = () =>
      void check().catch((error) => {
        setAuthorization({
          authorizationUrl: null,
          message: error instanceof Error ? error.message : String(error),
        });
      });
    checkAndReport();
    const timer = setInterval(checkAndReport, DAILY_PERMISSION_CHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [check]);

  const verifyAuthorization = useCallback(async () => {
    if (!client) throw new Error("Host 尚未连接");
    const verified = await client.verifyBytedcliLarkAuthorization();
    if (verified.error || !verified.status?.loggedIn) {
      throw new Error(
        verified.error ?? verified.status?.message ?? "bytedcli 飞书授权尚未完成，请稍后重试",
      );
    }
    setAuthorization(null);
  }, [client]);

  const notice = useMemo<AuthorizationNotice | null>(() => {
    if (!authorization) return null;
    const authorizationUrl = authorization.authorizationUrl;
    return {
      key: `bytedcli-lark-auth:${serverId}`,
      title: "bytedcli 飞书授权已失效",
      message: authorization.message,
      actionLabel: authorizationUrl ? "打开授权链接" : "生成授权链接",
      authorizationUrl: authorizationUrl ?? undefined,
      openAuthorization: authorizationUrl
        ? async () => await openExternalUrl(authorizationUrl)
        : startAuthorization,
      setupAuthorization: authorizationUrl ? startAuthorization : undefined,
      setupLabel: authorizationUrl ? "生成新的授权链接" : undefined,
      verifyAuthorization,
    };
  }, [authorization, serverId, startAuthorization, verifyAuthorization]);

  const dismiss = useCallback(() => setAuthorization(null), []);
  return <AuthorizationNoticeDialog notice={notice} onDismiss={dismiss} />;
}
