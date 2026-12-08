import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentLaunchContext,
  AgentMode,
  AgentPersistenceHandle,
  AgentPermissionRequest,
  AgentPermissionResponse,
  AgentPromptInput,
  AgentProvider,
  AgentRunResult,
  AgentRuntimeInfo,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
  AgentTurnStart,
  ImportableProviderSession,
  ProviderCatalog,
} from "../../agent-sdk-types.js";

/**
 * 3 个远端 backend provider（mira/riff/remote-runner）的「未接线」占位能力面：
 * 无远端服务契约，一律显式关闭，不伪造任何工具/usage/question。
 */
const REMOTE_BACKEND_CAPABILITIES: AgentCapabilityFlags = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsSessionListing: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
  supportsRewindConversation: false,
  supportsRewindFiles: false,
  supportsRewindBoth: false,
};

/** 未接线远端端点时的统一错误文案（SPEC 契约）。 */
const NOT_WIRED_ERROR_MESSAGE = "未接线远端端点";

/** 诊断里的远端服务契约说明（SPEC 契约）。 */
const REMOTE_CONTRACT_DIAGNOSTIC = "需远端服务契约";

interface RemoteBackendAgentClientOptions {
  provider: AgentProvider;
}

/**
 * 远端 backend 薄壳 AgentClient：只注册 provider，不接真实端点。
 *
 * isAvailable 恒 false，getDiagnostic 说明缺远端契约，fetchCatalog 空，run 抛
 * 「未接线远端端点」。真实远端接线（端点 + 鉴权）归最终阶段。
 */
export class RemoteBackendAgentClient implements AgentClient {
  readonly provider: AgentProvider;
  readonly capabilities: AgentCapabilityFlags = REMOTE_BACKEND_CAPABILITIES;

  constructor(options: RemoteBackendAgentClientOptions) {
    this.provider = options.provider;
  }

  async createSession(
    config: AgentSessionConfig,
    _launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return new RemoteBackendAgentSession(config.provider);
  }

  async resumeSession(
    _handle: AgentPersistenceHandle,
    overrides?: Partial<AgentSessionConfig>,
    _launchContext?: AgentLaunchContext,
  ): Promise<AgentSession> {
    return new RemoteBackendAgentSession(overrides?.provider ?? this.provider);
  }

  async fetchCatalog(): Promise<ProviderCatalog> {
    return { models: [], modes: [] };
  }

  async listImportableSessions(): Promise<ImportableProviderSession[]> {
    return [];
  }

  async isAvailable(): Promise<boolean> {
    return false;
  }

  async getDiagnostic(): Promise<{ diagnostic: string }> {
    return {
      diagnostic: [
        `${this.provider} (remote backend)`,
        `  Status: ${REMOTE_CONTRACT_DIAGNOSTIC}`,
      ].join("\n"),
    };
  }

  async shutdown(): Promise<void> {
    // 无客户端级资源。
  }
}

/** 远端 backend 薄壳 AgentSession：run/startTurn 抛「未接线远端端点」。 */
class RemoteBackendAgentSession implements AgentSession {
  readonly provider: AgentProvider;
  readonly id: string | null = null;
  readonly capabilities: AgentCapabilityFlags = REMOTE_BACKEND_CAPABILITIES;
  private readonly listeners = new Set<(event: AgentStreamEvent) => void>();

  constructor(provider: AgentProvider) {
    this.provider = provider;
  }

  async run(_prompt: AgentPromptInput): Promise<AgentRunResult> {
    throw new Error(NOT_WIRED_ERROR_MESSAGE);
  }

  async startTurn(_prompt: AgentPromptInput): Promise<AgentTurnStart> {
    throw new Error(NOT_WIRED_ERROR_MESSAGE);
  }

  subscribe(callback: (event: AgentStreamEvent) => void): () => void {
    this.listeners.add(callback);
    return () => {
      this.listeners.delete(callback);
    };
  }

  async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
    // 无历史。
  }

  async getRuntimeInfo(): Promise<AgentRuntimeInfo> {
    return { provider: this.provider, sessionId: null, model: null, modeId: null };
  }

  async getAvailableModes(): Promise<AgentMode[]> {
    return [];
  }

  async getCurrentMode(): Promise<string | null> {
    return null;
  }

  async setMode(): Promise<void> {
    // no-op。
  }

  getPendingPermissions(): AgentPermissionRequest[] {
    return [];
  }

  async respondToPermission(_requestId: string, _response: AgentPermissionResponse): Promise<void> {
    // no-op。
  }

  describePersistence(): AgentPersistenceHandle | null {
    return null;
  }

  async interrupt(): Promise<void> {
    // 无活跃 turn；no-op。
  }

  async close(): Promise<void> {
    this.listeners.clear();
  }
}

/** 3 个远端 backend provider ID 的集合，供 provider-registry 分支判断使用。 */
export const REMOTE_BACKEND_PROVIDER_IDS: ReadonlySet<string> = new Set([
  "mira",
  "riff",
  "remote-runner",
]);

/** 判断 provider id 是否为已知远端 backend provider。 */
export function isRemoteBackendProvider(id: string): boolean {
  return REMOTE_BACKEND_PROVIDER_IDS.has(id);
}
