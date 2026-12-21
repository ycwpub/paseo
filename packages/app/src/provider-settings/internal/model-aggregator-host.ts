import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, useColorScheme } from "react-native";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { ModelSourceConfig } from "@getpaseo/protocol/model-sources";
import {
  AGGREGATOR_AGENTS,
  type ModelAggregatorAction,
  type ModelAggregatorStatus,
} from "@getpaseo/protocol/model-aggregator";
import {
  AGGREGATOR_AGENT_WIRE_API,
  aggregatorModelsPath,
} from "@getpaseo/protocol/model-aggregator-endpoint";

/** Point Paseo's per-agent model sources at the selected local or remote aggregator. */
export async function syncAggregatorModelSources(
  daemonConfig: {
    config: MutableDaemonConfig | null;
    patchConfig: (patch: MutableDaemonConfigPatch) => Promise<unknown>;
  },
  endpoint: { baseUrl: string; apiKey?: string },
): Promise<boolean> {
  const baseUrl = endpoint.baseUrl.trim().replace(/\/+$/u, "");
  if (!baseUrl) return false;
  const authHeaders = endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : undefined;
  const patchProviders: Record<string, { modelSources: ModelSourceConfig[] }> = {};
  for (const provider of AGGREGATOR_AGENTS) {
    const url = `${baseUrl}${aggregatorModelsPath({
      wireApi: AGGREGATOR_AGENT_WIRE_API[provider],
      agent: provider,
    })}`;
    const existing = daemonConfig.config?.providers?.[provider]?.modelSources ?? [];
    const current = existing.find((item) => item.id === "aggregator");
    if (!current) continue;
    const next: ModelSourceConfig = { ...current, url };
    if (authHeaders) {
      next.headers = { ...current.headers, ...authHeaders };
    } else {
      delete next.headers;
    }
    if (
      current.url === next.url &&
      JSON.stringify(current.headers ?? null) === JSON.stringify(next.headers ?? null)
    ) {
      continue;
    }
    const nextSources = [...existing];
    const index = nextSources.findIndex((item) => item.id === "aggregator");
    if (index >= 0) nextSources[index] = next;
    patchProviders[provider] = { modelSources: nextSources };
  }
  if (Object.keys(patchProviders).length === 0) return false;
  await daemonConfig.patchConfig({ providers: patchProviders });
  return true;
}

export interface AggregatorCallResult {
  ok: boolean;
  status: ModelAggregatorStatus | null;
  error: string | null;
}

export interface ActionFeedback {
  tone: "info" | "error" | "success";
  text: string;
}

export function keepPulledModels(
  previous: ModelAggregatorStatus | null,
  next: ModelAggregatorStatus,
): ModelAggregatorStatus {
  if (!previous) return next;
  const keepModels = next.models === undefined && previous.models !== undefined;
  const keepConflicts = next.modelConflicts === undefined && previous.modelConflicts !== undefined;
  if (!keepModels && !keepConflicts) return next;
  return {
    ...next,
    ...(keepModels && previous.models !== undefined ? { models: previous.models } : {}),
    ...(keepConflicts && previous.modelConflicts !== undefined
      ? { modelConflicts: previous.modelConflicts }
      : {}),
  };
}

export function useAggregatorHost(serverId: string, active = true) {
  const client = useHostRuntimeClient(serverId);
  const [status, setStatus] = useState<ModelAggregatorStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client || !active) return;
    try {
      const payload = await client.requestModelAggregator({ type: "status" });
      if (payload.result) {
        const nextStatus = payload.result;
        setStatus((previous) => keepPulledModels(previous, nextStatus));
        setLoadError(null);
      } else {
        setLoadError(payload.error ?? "读取聚合状态失败。");
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [client, active]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [refresh, active]);

  const act = useCallback(
    async (action: ModelAggregatorAction, key: string): Promise<AggregatorCallResult> => {
      if (!client) return { ok: false, status: null, error: "主机未连接。" };
      setBusyKey(key);
      try {
        const payload = await client.requestModelAggregator(action);
        const result: AggregatorCallResult = {
          ok: !payload.error && !!payload.result,
          status: payload.result,
          error: payload.error ?? null,
        };
        if (result.status) {
          const nextStatus = result.status;
          setStatus((previous) => keepPulledModels(previous, nextStatus));
        }
        return result;
      } catch (error) {
        return {
          ok: false,
          status: null,
          error: error instanceof Error ? error.message : String(error),
        };
      } finally {
        setBusyKey(null);
        void refresh();
      }
    },
    [client, refresh],
  );

  return { status, loadError, busyKey, act, refresh };
}

export type AggregatorHostController = ReturnType<typeof useAggregatorHost>;

export function paletteFor(dark: boolean) {
  return {
    dark,
    text: dark ? "#f2f3f5" : "#1f2329",
    muted: dark ? "#a6aab3" : "#646a73",
    border: dark ? "#3a3f47" : "#dee0e3",
    field: dark ? "#26292f" : "#ffffff",
    danger: "#f54a45",
    ok: "#34c724",
    accent: "#3370ff",
  };
}

export function makeStyles(palette: ReturnType<typeof paletteFor>) {
  return StyleSheet.create({
    hint: { color: palette.muted, fontSize: 12, lineHeight: 18 },
    row: { flexDirection: "row", gap: 8, flexWrap: "wrap", alignItems: "center" },
    field: { marginBottom: 10 },
    label: { color: palette.muted, fontSize: 12, marginBottom: 4 },
    cardTitle: { color: palette.text, fontSize: 14, fontWeight: "600", marginBottom: 8 },
    mono: { fontFamily: "ui-monospace, Menlo, monospace", fontSize: 11, color: palette.text },
    badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999 },
    badgeOk: { backgroundColor: "rgba(52,199,36,0.14)" },
    badgeBad: { backgroundColor: "rgba(245,74,69,0.14)" },
    badgeNeutral: { backgroundColor: "rgba(51,112,255,0.14)" },
    badgeText: { fontSize: 11, fontWeight: "600" },
    badgeTextOk: { color: palette.ok },
    badgeTextBad: { color: palette.danger },
    badgeTextNeutral: { color: palette.accent },
    issue: { color: palette.danger, fontSize: 12, marginTop: 4 },
    feedback: { fontSize: 12, marginTop: 6 },
    feedbackError: { color: palette.danger },
    feedbackOk: { color: palette.ok },
    feedbackInfo: { color: palette.accent },
    logBox: {
      backgroundColor: palette.dark ? "#15171b" : "#f5f6f7",
      borderRadius: 8,
      padding: 8,
      maxHeight: 220,
    },
    block: {
      borderWidth: 1,
      borderColor: palette.border,
      borderRadius: 10,
      padding: 10,
      marginBottom: 10,
    },
    spacer: { height: 8 },
    flex1: { flex: 1, minWidth: 140 },
    flex2: { flex: 2, minWidth: 180 },
    width120: { width: 120 },
    checksWrap: { marginTop: 6 },
    grow: { flex: 1 },
  });
}

export type AggregatorStyles = ReturnType<typeof makeStyles>;

export function useAggregatorStyles(): AggregatorStyles {
  const scheme = useColorScheme();
  const dark = scheme === "dark";
  const palette = useMemo(() => paletteFor(dark), [dark]);
  return useMemo(() => makeStyles(palette), [palette]);
}

export function feedbackStyleFor(
  tone: ActionFeedback["tone"] | undefined,
  styles: AggregatorStyles,
) {
  if (tone === "error") return styles.feedbackError;
  if (tone === "success") return styles.feedbackOk;
  return styles.feedbackInfo;
}
