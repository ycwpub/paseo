import type {
  ModelGatewayAction,
  ModelGatewayDiagnosticCheck,
  ModelGatewayInstallPaths,
  ModelGatewayInstallation,
  ModelGatewayStatus,
} from "@getpaseo/protocol/model-gateway";

export interface GatewayConnection {
  request: (action: ModelGatewayAction) => Promise<ModelGatewayStatus>;
  canManage: boolean;
  canInstall: boolean;
}
export interface ModelGatewayFormState {
  port: string;
  paths: ModelGatewayInstallPaths;
  status: ModelGatewayStatus | null;
  installation: ModelGatewayInstallation | null;
  checks: ModelGatewayDiagnosticCheck[] | null;
  busy: ModelGatewayAction["type"] | null;
  error: string | null;
  portError: string | null;
  canCheck: boolean;
  canConfirm: boolean;
  disabled: boolean;
}
type GatewayPathKey = keyof ModelGatewayInstallPaths;
function mergeSeededPaths(
  current: ModelGatewayInstallPaths,
  seeded: ModelGatewayInstallPaths,
  touched: Set<GatewayPathKey>,
): ModelGatewayInstallPaths {
  return {
    python: touched.has("python") ? current.python : seeded.python,
    venv: touched.has("venv") ? current.venv : seeded.venv,
    litellm: touched.has("litellm") ? current.litellm : seeded.litellm,
  };
}
function mergeInspectedPaths(
  current: ModelGatewayInstallPaths,
  inspected: ModelGatewayInstallPaths,
  touched: Set<GatewayPathKey>,
): ModelGatewayInstallPaths {
  const keep = (component: GatewayPathKey) => touched.has(component) && current[component].trim();
  return {
    python: keep("python") ? current.python : inspected.python,
    venv: keep("venv") ? current.venv : inspected.venv,
    litellm: keep("litellm") ? current.litellm : inspected.litellm,
  };
}
export function openModelGatewayForm(connection: GatewayConnection) {
  let active = true;
  let revision = 0;
  let portSeeded = false;
  let pathsSeeded = false;
  let pathsResolved = false;
  const touchedPaths = new Set<GatewayPathKey>();
  let confirmed = false;
  const listeners = new Set<() => void>();
  let state: ModelGatewayFormState = {
    port: "4000",
    paths: { python: "", venv: "", litellm: "" },
    status: null,
    installation: null,
    checks: null,
    busy: null,
    error: null,
    portError: null,
    canCheck: connection.canInstall,
    canConfirm: false,
    disabled: false,
  };
  function publish(next: ModelGatewayFormState) {
    if (!active) return;
    const validPort =
      /^\d+$/.test(next.port) && Number(next.port) >= 1024 && Number(next.port) <= 65535;
    const installing =
      next.status &&
      ["python", "litellm", "configuration", "autostart"].includes(next.status.stage);
    const disabled = !connection.canManage || next.busy !== null || !!installing;
    const canCheck =
      connection.canInstall && !disabled && validPort && next.status?.supported !== false;
    const canConfirm =
      canCheck &&
      !confirmed &&
      !!next.installation?.canInstall &&
      !!next.installation.confirmationId;
    state = {
      ...next,
      disabled,
      canCheck,
      canConfirm,
      portError: validPort ? null : "端口必须是 1024–65535 的整数",
    };
    listeners.forEach((listener) => listener());
  }
  function invalidate() {
    revision++;
    confirmed = false;
    publish({ ...state, installation: null, checks: null, busy: null, error: null });
  }
  function mergeStatus(result: ModelGatewayStatus) {
    // Polls report runtime state, never an install authorization.
    return {
      ...result,
      installation: undefined,
      checks: undefined,
      logs: result.logs ?? state.status?.logs,
      profilePath: result.profilePath ?? state.status?.profilePath,
      profilePaths: result.profilePaths ?? state.status?.profilePaths,
    };
  }
  function currentPaths(): Partial<ModelGatewayInstallPaths> {
    const paths: Partial<ModelGatewayInstallPaths> = {};
    for (const component of ["python", "venv", "litellm"] as const) {
      if (!state.paths[component].trim()) continue;
      if (!pathsResolved && !touchedPaths.has(component)) continue;
      paths[component] = state.paths[component];
    }
    return paths;
  }
  async function execute(action: ModelGatewayAction) {
    const current = ++revision;
    publish({ ...state, busy: action.type, error: null });
    try {
      const result = await connection.request(action);
      if (!active || current !== revision) return;
      let installation = state.installation;
      let paths = state.paths;
      let checks = state.checks;
      if (action.type === "inspect") {
        installation = result.installation ?? null;
        checks = null;
        if (installation) {
          paths = mergeInspectedPaths(paths, installation.paths, touchedPaths);
          pathsResolved = true;
          pathsSeeded = true;
        }
      }
      if (action.type === "diagnose") checks = result.checks ?? null;
      if (action.type === "install") {
        installation = result.installation ?? installation;
        checks = null;
      }
      publish({ ...state, status: mergeStatus(result), paths, installation, checks });
    } catch (error) {
      if (active && current === revision)
        publish({
          ...state,
          error: error instanceof Error ? error.message : "操作失败",
        });
    } finally {
      if (active && current === revision) publish({ ...state, busy: null });
    }
  }
  publish(state);
  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    applyConnection(next: GatewayConnection) {
      if (!active) return;
      if (
        connection.request === next.request &&
        connection.canManage === next.canManage &&
        connection.canInstall === next.canInstall
      )
        return;
      connection = next;
      invalidate();
    },
    setPort(port: string) {
      if (!active || (state.busy && state.busy !== "inspect") || state.port === port) return;
      portSeeded = true;
      state = { ...state, port };
      invalidate();
    },
    setPath(component: keyof ModelGatewayInstallPaths, path: string) {
      if (!active || (state.busy && state.busy !== "inspect") || state.paths[component] === path)
        return;
      touchedPaths.add(component);
      state = { ...state, paths: { ...state.paths, [component]: path } };
      invalidate();
    },
    async check() {
      if (!active || !state.canCheck) return;
      portSeeded = true;
      confirmed = false;
      const paths = currentPaths();
      publish({ ...state, installation: null, checks: null });
      const action: ModelGatewayAction = {
        type: "inspect",
        port: Number(state.port),
      };
      if (Object.keys(paths).length) action.paths = paths;
      await execute(action);
    },
    async diagnose() {
      if (!active || state.disabled || !!state.portError) return;
      const paths = currentPaths();
      const action: ModelGatewayAction = {
        type: "diagnose",
        port: Number(state.port),
      };
      if (Object.keys(paths).length) action.paths = paths;
      await execute(action);
    },
    async confirm() {
      if (!active || !state.canConfirm || !state.installation) return;
      confirmed = true;
      await execute({
        type: "install",
        port: Number(state.port),
        paths: state.installation.paths,
        confirmationId: state.installation.confirmationId,
      });
    },
    cancel() {
      if (!active || (state.busy && state.busy !== "inspect")) return;
      invalidate();
    },
    async run(
      action: Extract<ModelGatewayAction, { type: "start" | "stop" | "restart" | "test" | "logs" }>,
    ) {
      if (!active || state.disabled) return;
      await execute(action);
    },
    async poll() {
      if (!active || !connection.canManage || state.busy) return;
      const current = revision;
      try {
        const result = await connection.request({ type: "status" });
        if (!active || current !== revision || state.busy) return;
        let port = state.port;
        if (!portSeeded) {
          portSeeded = true;
          if (result.port) port = String(result.port);
        }
        let paths = state.paths;
        if (!pathsSeeded && result.paths) {
          paths = mergeSeededPaths(paths, result.paths, touchedPaths);
          pathsSeeded = true;
        }
        const installation =
          confirmed && state.installation && result.installation
            ? result.installation
            : state.installation;
        publish({ ...state, port, paths, status: mergeStatus(result), installation });
      } catch (error) {
        if (active && current === revision)
          publish({
            ...state,
            error: state.error ?? (error instanceof Error ? error.message : "读取失败"),
          });
      }
    },
    close() {
      active = false;
      revision++;
      listeners.clear();
    },
  };
}
