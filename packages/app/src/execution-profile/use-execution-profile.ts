import { useCallback, useEffect, useState } from "react";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

/**
 * B18 零额外注入 —— 执行配置保存/恢复数据 hook。
 *
 * 通过 daemon-client 读取/保存 daemon 自身 paseoHome 下的 execution-profile.json，
 * 暴露 loading/error/saving 状态与 reload/save 操作。
 */
export function useExecutionProfile(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "executionProfile");
  const enabled = Boolean(client) && isConnected && supported;

  const [loading, setLoading] = useState(enabled);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zeroInjection, setZeroInjection] = useState(false);

  const reload = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const profile = await client.getExecutionProfile();
      setZeroInjection(profile.zeroInjection);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (!enabled) return;
    void reload();
  }, [enabled, reload]);

  const save = useCallback(
    async (value: boolean) => {
      if (!client) return;
      setSaving(true);
      setError(null);
      try {
        const profile = await client.setExecutionProfile(value);
        setZeroInjection(profile.zeroInjection);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSaving(false);
      }
    },
    [client],
  );

  return {
    supported,
    connected: isConnected,
    loading,
    saving,
    error,
    zeroInjection,
    reload,
    save,
  };
}
