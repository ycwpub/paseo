import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import * as QRCode from "qrcode";
import type { WecomChannelConfig, WecomChannelStatus } from "@getpaseo/protocol/messages";
import type { DaemonClient } from "@getpaseo/client";
import {
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
} from "@/runtime/host-runtime";
import { useProjects } from "@/hooks/use-projects";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { openWecomOnboarding, wecomOnboardingTitle } from "./wecom-onboarding-model";
import type { WecomOnboardingClient } from "./wecom-onboarding-model";
import type { LarkChannelDetailNavigation } from "./lark-channel-section";

function labeledEntries(entries: { id: string; label: string }[] = []) {
  return entries.map((entry) => ({ id: entry.id, label: entry.label }));
}

export function useWecomOnboarding({
  serverId,
  client,
  config,
  onBack,
  onContinue,
  onDetailNavigationChange,
  applicationClient,
}: {
  serverId: string;
  client: DaemonClient;
  config: WecomChannelConfig | null;
  onBack: () => void;
  onContinue: (applicationId: string) => void;
  onDetailNavigationChange?: (navigation: LarkChannelDetailNavigation | null) => void;
  applicationClient?: WecomOnboardingClient;
}) {
  const [model] = useState(() =>
    openWecomOnboarding({ client: applicationClient ?? client, config }),
  );
  const state = useSyncExternalStore(model.subscribe, model.getState, model.getState);
  const runtimeClient = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const snapshot = useHostRuntimeSnapshot(serverId);
  const { projects, isLoading, hostErrors } = useProjects();
  const selectedProject = projects
    .flatMap((project) => project.hosts)
    .find((host) => host.serverId === serverId && host.projectId === state.projectId);
  const providers = useProvidersSnapshot(serverId, {
    cwd: selectedProject?.repoRoot ?? config?.cwd,
  });
  useEffect(() => {
    model.applyCatalog({
      ready:
        !isLoading &&
        !providers.isLoading &&
        !providers.error &&
        providers.entries !== undefined &&
        !hostErrors.some((error) => error.serverId === serverId),
      projects: projects.flatMap((project) =>
        project.hosts.flatMap((host) =>
          host.serverId === serverId && host.isOnline
            ? [
                {
                  id: host.projectId,
                  label: project.projectCustomName ?? project.projectName,
                  cwd: host.repoRoot ?? "",
                },
              ]
            : [],
        ),
      ),
      providers: (providers.entries ?? [])
        .filter((entry) => entry.enabled !== false)
        .map((entry) => ({
          id: entry.provider,
          label: entry.label ?? entry.provider,
          modes: (entry.modes ?? []).map((mode) => ({ id: mode.id, label: mode.label })),
          models: (entry.models ?? []).map((modelEntry) => ({
            id: modelEntry.id,
            label: modelEntry.label,
            thinkingOptions: labeledEntries(modelEntry.thinkingOptions),
          })),
        })),
    });
  }, [
    hostErrors,
    isLoading,
    model,
    projects,
    providers.entries,
    providers.error,
    providers.isLoading,
    serverId,
  ]);
  useEffect(() => {
    if (!connected || runtimeClient !== client) model.close();
    return () => model.close();
  }, [client, connected, model, runtimeClient, snapshot?.clientGeneration]);
  const back = useCallback(() => {
    model.close();
    onBack();
  }, [model, onBack]);
  const continueLater = useCallback(() => {
    const id = model.continueLater();
    if (id) onContinue(id);
  }, [model, onContinue]);
  useEffect(() => {
    onDetailNavigationChange?.({ title: wecomOnboardingTitle(config), onBack: back });
    return () => onDetailNavigationChange?.(null);
  }, [back, config, onDetailNavigationChange]);
  const [qr, setQr] = useState<{ url: string; svg: string } | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const url = state.application?.status === "waiting_scan" ? state.application.qrUrl : null;
  useEffect(() => {
    let active = true;
    setQr(null);
    setQrError(null);
    if (url)
      void QRCode.toString(url, { type: "svg", width: 224, margin: 2 })
        .then((svg) => {
          if (active) setQr({ url, svg });
          return undefined;
        })
        .catch(() => {
          if (active) setQrError("二维码生成失败，请打开授权链接");
        });
    return () => {
      active = false;
    };
  }, [url]);
  return { model, state, back, continueLater, qrSvg: qr?.url === url ? qr.svg : null, qrError };
}

const liveLabels: Record<WecomChannelStatus["state"], string> = {
  disabled: "已停用",
  unconfigured: "尚未配置",
  needs_pairing: "等待身份配对",
  connecting: "正在连接",
  connected: "已连接",
  reconnecting: "正在重连",
  failed: "连接失败",
};
export function useWecomLiveStatus(
  serverId: string,
  enabled: boolean,
  expectedBotId?: string | null,
  managed = false,
): { status: WecomChannelStatus | null; error: string | null; message: string } {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const snapshot = useHostRuntimeSnapshot(serverId);
  const [result, setResult] = useState<{
    client: DaemonClient;
    generation: number | undefined;
    botId: string | null | undefined;
    status: WecomChannelStatus | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !client || !connected) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const response = managed
          ? await client.manageWecomChannel({ action: "list" }).then((directory) => ({
              status:
                directory.bots.find((bot) => bot.config.botId === expectedBotId)?.status ?? null,
              error: directory.error,
            }))
          : await client.getWecomStatus();
        if (active)
          setResult({
            client,
            generation: snapshot?.clientGeneration,
            botId: expectedBotId,
            status: response.status,
            error: response.error,
          });
      } catch (reason) {
        if (active)
          setResult({
            client,
            generation: snapshot?.clientGeneration,
            botId: expectedBotId,
            status: null,
            error: reason instanceof Error ? reason.message : String(reason),
          });
      }
      if (active) timer = setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [client, connected, enabled, expectedBotId, managed, snapshot?.clientGeneration]);
  if (!connected) return { status: null, error: "主机已断开连接", message: "主机已断开连接" };
  if (
    !enabled ||
    result?.client !== client ||
    result?.generation !== snapshot?.clientGeneration ||
    result?.botId !== expectedBotId
  ) {
    return { status: null, error: null, message: "正在读取" };
  }
  if (expectedBotId && result.status && expectedBotId !== result.status.botId) {
    return { status: null, error: null, message: "机器人身份已变化" };
  }
  return {
    status: result.status,
    error: result.error ?? result.status?.error ?? null,
    message: result.status ? liveLabels[result.status.state] : "读取失败",
  };
}
