import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";
import {
  cliLoginStatusBadgeKey,
  type CliLoginCommandResult,
  type CliLoginProfileGateway,
  type CliLoginProfileOperation,
} from "./cli-login-profiles-model";

export interface CliLoginProfileRunRuntime {
  profile: CliLoginProfile;
  gateway: CliLoginProfileGateway | null;
  enabled: boolean;
  refreshKey?: number;
}
type Result = CliLoginCommandResult & { operation: CliLoginProfileOperation };
export interface CliLoginProfileRunState {
  busy: CliLoginProfileOperation | null;
  statusKey: ReturnType<typeof cliLoginStatusBadgeKey>;
  statusResult: Result | null;
  operationResult: Result | null;
  credentialResult: Result | null;
  error: string | null;
  canLogin: boolean;
  canRefresh: boolean;
}
function commandsKey(profile: CliLoginProfile) {
  return JSON.stringify([
    profile.id,
    profile.command,
    profile.adapter,
    profile.customAdapter,
    profile.statusArgs,
    profile.loginArgs,
    profile.refreshArgs,
    profile.credentialArgs,
  ]);
}
export function openCliLoginProfileRunModel(initial: CliLoginProfileRunRuntime) {
  let runtime = initial;
  let generation = 0;
  let started = false;
  let closed = false;
  const listeners = new Set<() => void>();
  const emptyState = (): CliLoginProfileRunState => ({
    busy: null,
    statusKey: "statusUnknown",
    statusResult: null,
    operationResult: null,
    credentialResult: null,
    error: null,
    canLogin: false,
    canRefresh: false,
  });
  let state = emptyState();
  function publish(patch: Partial<CliLoginProfileRunState> = {}) {
    if (closed) return;
    state = { ...state, ...patch };
    const available = runtime.enabled && Boolean(runtime.gateway) && state.busy === null;
    state.canLogin = available;
    state.canRefresh = available && runtime.profile.refreshArgs.length > 0;
    for (const listener of listeners) listener();
  }
  const current = (version: number) => !closed && generation === version;
  async function request(
    snapshot: CliLoginProfileRunRuntime,
    version: number,
    operation: CliLoginProfileOperation,
  ) {
    if (!current(version) || !snapshot.gateway) return null;
    const payload = await snapshot.gateway.runCliLoginProfile(snapshot.profile.id, operation);
    if (!current(version)) return null;
    if (payload.error) throw new Error(payload.error);
    if (!payload.result) throw new Error("Host 未返回 CLI 操作结果。");
    return { ...payload.result, operation };
  }
  function updateStatus(result: Result) {
    const key = cliLoginStatusBadgeKey(result);
    // Credential output is separate; unknown or failed checks cannot erase known status.
    if (key !== "statusUnknown" && !result.error) publish({ statusKey: key });
  }
  function report(error: unknown, version: number) {
    if (current(version))
      publish({ error: error instanceof Error ? error.message : String(error) });
  }
  async function inspect(snapshot: CliLoginProfileRunRuntime, version: number) {
    try {
      const result = await request(snapshot, version, "status");
      if (result) {
        publish({ statusResult: result });
        updateStatus(result);
        if (result.error) report(result.error, version);
      }
    } catch (error) {
      report(error, version);
    }
    if (!current(version) || snapshot.profile.credentialArgs.length === 0) return;
    try {
      const result = await request(snapshot, version, "credential");
      if (result) {
        publish({ credentialResult: result });
        if (result.error) report(result.error, version);
      }
    } catch (error) {
      report(error, version);
    }
  }
  async function check() {
    if (closed || !runtime.enabled || !runtime.gateway || state.busy !== null) return false;
    const snapshot = runtime;
    const version = generation;
    publish({ busy: "status", error: null });
    try {
      await inspect(snapshot, version);
      return current(version);
    } finally {
      if (current(version)) publish({ busy: null });
    }
  }
  publish();
  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: async () => {
      // React may replay mount effects after cleanup; retire old requests before restarting.
      if (closed) {
        closed = false;
        started = false;
        publish(emptyState());
      }
      if (started) return false;
      started = true;
      return check();
    },
    close: () => {
      closed = true;
      generation += 1;
      listeners.clear();
    },
    applyRuntime: (next: CliLoginProfileRunRuntime) => {
      if (closed) return;
      const changed =
        runtime.gateway !== next.gateway ||
        runtime.enabled !== next.enabled ||
        commandsKey(runtime.profile) !== commandsKey(next.profile);
      const refreshRequested = runtime.refreshKey !== next.refreshKey;
      runtime = next;
      if (!changed) {
        if (started && refreshRequested) void check();
        return;
      }
      generation += 1;
      publish(emptyState());
      if (started) void check();
    },
    run: async (operation: "login" | "refresh") => {
      if (closed || !(operation === "login" ? state.canLogin : state.canRefresh)) return false;
      const snapshot = runtime;
      const version = generation;
      publish({ busy: operation, error: null, operationResult: null });
      try {
        const result = await request(snapshot, version, operation);
        if (!result) return false;
        publish({ operationResult: result });
        if (result.loginState) updateStatus(result);
        const failure =
          result.error ??
          (result.exitCode !== 0
            ? `CLI 命令执行失败（退出码 ${result.exitCode ?? "未知"}）。`
            : null);
        if (failure) report(failure, version);
        await inspect(snapshot, version);
        return current(version) && !failure;
      } catch (error) {
        report(error, version);
        return false;
      } finally {
        if (current(version)) publish({ busy: null });
      }
    },
  };
}
