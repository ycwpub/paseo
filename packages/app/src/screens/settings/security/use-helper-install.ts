import { useCallback, useEffect, useRef, useState } from "react";
import type { HelperInstallState } from "@getpaseo/protocol/security/helper-install-rpc-schemas";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function helperInstallRunning(state: HelperInstallState | null): boolean {
  return (
    state?.task?.phase === "preparing" ||
    state?.task?.phase === "awaiting_authorization" ||
    state?.task?.phase === "installing"
  );
}

export function useHelperInstall(serverId: string) {
  const advertised = useHostFeature(serverId, "linuxHelperInstall");
  const macSeatbelt = useHostFeature(serverId, "macSeatbeltNetworkIsolation");
  const connected = useHostRuntimeIsConnected(serverId);
  const helper = useHostRuntimeClient(serverId)?.helperInstall;
  const [state, setState] = useState<HelperInstallState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(state);
  const generation = useRef(0);
  const polling = useRef<number | null>(null);
  const available = advertised && !macSeatbelt && connected && !!helper;

  const accept = useCallback(
    (response: { state: HelperInstallState | null; error: string | null }) => {
      if (response.error) throw new Error(response.error);
      latest.current = response.state;
      setState(response.state);
      setError(null);
    },
    [],
  );

  const refresh = useCallback(async () => {
    if (!available || !helper || polling.current === generation.current) return;
    const current = generation.current;
    polling.current = current;
    try {
      const response = await helper.status();
      if (generation.current === current) accept(response);
    } catch (failure) {
      if (generation.current === current)
        setError(failure instanceof Error ? failure.message : "无法查询 helper");
    } finally {
      if (polling.current === current) polling.current = null;
    }
  }, [accept, available, helper]);

  const release = useCallback(() => {
    generation.current++;
    const task = latest.current?.task;
    if (helper && helperInstallRunning(latest.current) && task) {
      void helper.cancel(task.id).catch(() => {});
    }
    latest.current = null;
  }, [helper]);

  useEffect(() => {
    generation.current++;
    latest.current = null;
    setState(null);
    setError(null);
    setBusy(false);
    void refresh();
    const timer = setInterval(() => {
      if (helperInstallRunning(latest.current)) void refresh();
    }, 1500);
    return () => {
      clearInterval(timer);
      release();
    };
  }, [refresh, release, serverId]);

  const run = useCallback(
    async (action: "start" | "cancel") => {
      if (!available || !helper) return;
      const current = generation.current;
      setBusy(true);
      setError(null);
      try {
        const id = latest.current?.task?.id;
        if (action === "cancel" && !id) return;
        const response = action === "start" ? await helper.start() : await helper.cancel(id!);
        if (generation.current === current) accept(response);
        else if (
          action === "start" &&
          response.state?.task &&
          helperInstallRunning(response.state)
        ) {
          void helper.cancel(response.state.task.id).catch(() => {});
        }
      } catch (failure) {
        if (generation.current === current)
          setError(failure instanceof Error ? failure.message : "helper 安装失败");
      } finally {
        if (generation.current === current) setBusy(false);
      }
    },
    [accept, available, helper],
  );
  const start = useCallback(() => run("start"), [run]);
  const cancel = useCallback(() => run("cancel"), [run]);

  return {
    state: available ? state : null,
    error,
    busy,
    advertised,
    connected,
    helper,
    // Older Hosts retain their existing capability path and enforce helper readiness at launch.
    canEnableProxy: macSeatbelt || !advertised || state?.ready === true,
    refresh,
    start,
    cancel,
    running: available && helperInstallRunning(state),
  };
}
