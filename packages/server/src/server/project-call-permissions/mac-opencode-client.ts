import { AsyncLocalStorage } from "node:async_hooks";
import { OpenCodeAgentClient } from "../agent/providers/opencode-agent.js";
import {
  OpenCodeServerManager,
  type OpenCodeServerManagerLike,
} from "../agent/providers/opencode/server-manager.js";
import { spawnProcess } from "../../utils/spawn.js";
import type {
  AgentLaunchContext,
  AgentPersistenceHandle,
  AgentSession,
  AgentSessionConfig,
} from "../agent/agent-sdk-types.js";

type ClientArguments = ConstructorParameters<typeof OpenCodeAgentClient>;

// Keep per-resume context separate even when several sessions start concurrently.
export class MacProjectOpenCodeAgentClient extends OpenCodeAgentClient {
  private readonly isolationScope: AsyncLocalStorage<boolean>;

  constructor(...[logger, runtimeSettings, dependencies = {}]: ClientArguments) {
    const scope = new AsyncLocalStorage<boolean>();
    const manager =
      dependencies.serverManager ??
      new OpenCodeServerManager({
        logger,
        runtimeSettings,
        managedProcesses: dependencies.managedProcesses,
        resolveHomeDir: dependencies.resolveHomeDir,
        decorateServerEnv: dependencies.bridge
          ? (env) => dependencies.bridge?.decorateServerEnv(env) ?? env
          : undefined,
        spawnServerProcess: (command, args, options) => {
          const portIndex = args.lastIndexOf("--port");
          const port = args[portIndex + 1];
          return spawnProcess(command, args, {
            ...options,
            envOverlay: {
              ...options.envOverlay,
              ...(options.envOverlay?.PASEO_PROJECT_NETWORK_ISOLATION === "1"
                ? { PASEO_PROJECT_NETWORK_SERVICE_PORT: port }
                : {}),
            },
          });
        },
      });
    const boundary: OpenCodeServerManagerLike = {
      acquireCurrent: (signal) => manager.acquireCurrent(signal),
      acquireNew: (signal) => manager.acquireNew(signal),
      acquireDedicated: (env) => manager.acquireDedicated(env),
      acquireExisting: (url) => (scope.getStore() ? null : manager.acquireExisting(url)),
      shutdown: () => manager.shutdown(),
    };
    super(logger, runtimeSettings, { ...dependencies, serverManager: boundary });
    this.isolationScope = scope;
  }

  override resumeSession(
    handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return this.isolationScope.run(
      launchContext?.env?.PASEO_PROJECT_NETWORK_ISOLATION === "1" ||
        Boolean(launchContext?.env?.HTTP_PROXY),
      () => super.resumeSession(handle, overrides, launchContext),
    );
  }
}
