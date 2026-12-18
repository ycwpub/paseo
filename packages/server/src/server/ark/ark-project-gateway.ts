import type { IncomingMessage, ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import {
  ARK_DEFAULT_OVERLOAD_AUTO_CONTINUE_SECONDS,
  ArkAgentSchema,
  type ArkAgent,
  type ArkConnection,
} from "@getpaseo/protocol/ark-models";
import { resolveArkWireUrl, wireApiRoute } from "@getpaseo/protocol/ark-endpoint";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { ProjectCallAuthorizer } from "../project-call-permissions/project-call-authorizer.js";
import type { resolveArkCredential } from "./ark-credentials.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import { ARK_AGENT_MODEL_ENV } from "./ark-agent-model.js";
import {
  ARK_SELECTED_MODEL_ENV,
  extractArkModelArguments,
  resolveArkModel,
} from "./ark-model-resolver.js";
import { AGENT_WIRE_API, connectionRoute } from "../model-gateway/transport.js";

export class ArkProjectGateway {
  constructor(
    private readonly options: {
      enabled(): boolean;
      authorize: ProjectCallAuthorizer["authorize"];
      fetchImplementation?: typeof fetch;
      credential?: typeof resolveArkCredential;
    },
  ) {}
  releasePreparedProvider(_env: Record<string, string> | undefined): void {}

  async prepareProvider(input: {
    home: string;
    config: MutableDaemonConfig;
    providerId: string;
    modelId?: string | null;
    workspaceId?: string;
    agentId?: string;
    networkEnv: Record<string, string>;
  }): Promise<Record<string, string> | undefined> {
    const provider = input.config.providers[input.providerId];
    const env =
      provider?.env && typeof provider.env === "object"
        ? (provider.env as Record<string, unknown>)
        : undefined;
    const marker = env?.[ARK_CONNECTION_MARKER];
    if (!marker) return undefined;
    const agent = ArkAgentSchema.parse(env?.[ARK_AGENT_MARKER]);
    const expected = arkLaunchCommand(input.home, String(marker), agent);
    const models = (provider as { models?: { id: string; isDefault?: boolean }[] }).models;
    const selection = resolveArkModel({
      connections: input.config.arkConnections,
      connectionId: String(marker),
      providerId: input.providerId,
      agent,
      modelId: input.modelId ?? models?.find((model) => model.isDefault)?.id,
    });
    if (
      provider?.enabled === false ||
      !isDeepStrictEqual(provider?.command, [
        ...expected,
        ...(agent === "traecli" ? ["acp", "serve"] : []),
      ])
    )
      throw new Error("Ark provider binding changed; reload configuration");
    return {
      ...(await this.prepareSelection({ ...input, ...selection, agent })),
      [ARK_AGENT_MODEL_ENV]: JSON.stringify({
        modelId: selection.modelId,
        endpoint: selection.connection.endpoint,
        ...(input.modelId ? { requestedModelId: input.modelId } : {}),
        connectionId: selection.connection.id,
        overloadAutoContinueMs:
          (selection.connection.overloadAutoContinueSeconds ??
            ARK_DEFAULT_OVERLOAD_AUTO_CONTINUE_SECONDS) * 1000,
      }),
    };
  }

  async prepareTerminal(input: {
    home: string;
    config: MutableDaemonConfig;
    workspaceId: string;
    command?: string;
    args?: string[];
    networkEnv: Record<string, string>;
  }): Promise<Record<string, string> | undefined> {
    const requested = [input.command, ...(input.args ?? [])];
    const profile = input.config.terminalProfiles?.find(
      (entry) =>
        entry.arkConnectionId &&
        entry.command === input.command &&
        (entry.args ?? []).every((arg, index) => arg === input.args?.[index]),
    );
    if (typeof profile?.arkConnectionId !== "string") return undefined;
    const connectionId = profile.arkConnectionId;
    const agent = ArkAgentSchema.options.find((candidate) => {
      const expected = arkLaunchCommand(input.home, profile.arkConnectionId as string, candidate);
      return expected.every((arg, index) => arg === requested[index]);
    });
    if (!agent) throw new Error("Ark terminal binding changed; reload configuration");
    const forwarded = extractArkModelArguments(
      (input.args ?? []).slice((input.args ?? []).indexOf("--") + 1),
    );
    const selections = (forwarded.modelIds.length ? forwarded.modelIds : [undefined]).map(
      (modelId) =>
        resolveArkModel({
          connections: input.config.arkConnections,
          connectionId,
          agent,
          modelId,
        }),
    );
    const selection = selections[0]!;
    if (selections.some((entry) => entry.modelId !== selection.modelId))
      throw new Error("Conflicting Ark model arguments");
    return this.prepareSelection({ ...input, ...selection, agent });
  }

  private async prepareSelection(input: Parameters<ArkProjectGateway["prepareConnection"]>[0]) {
    return {
      [ARK_SELECTED_MODEL_ENV]: input.modelId,
      ...(input.networkEnv.PASEO_PROJECT_NETWORK_ISOLATION === "1"
        ? await this.prepareConnection(input)
        : {}),
    };
  }

  private async prepareConnection(input: {
    connection: ArkConnection;
    modelId: string;
    agent: ArkAgent;
    workspaceId?: string;
    agentId?: string;
    networkEnv: Record<string, string>;
  }) {
    const mode = connectionRoute(input.connection, input.agent);
    if (mode === "local")
      throw new Error("严格项目模式不支持本机共享模型代理；网关上游权限须由独立网关管理。");
    const url =
      mode === "external"
        ? input.connection.proxy!.base_url!.replace(/\/+$/, "") +
          "/" +
          wireApiRoute(AGENT_WIRE_API[input.agent])
        : resolveArkWireUrl(input.connection.base_url, AGENT_WIRE_API[input.agent]);
    const decision = await this.options.authorize({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      source: "model_provider",
      request: { kind: "http", url, method: "POST" },
      auditDeniedOriginOnly: true,
    });
    if (!decision.allowed) throw new Error("项目未授权此模型提供方或代理地址。");
    // Native CLI traffic remains subject to the existing OS/network egress enforcement.
    return {};
  }
  revokeWorkspace(_workspaceId: string) {}
  close() {}
  handle(_request: IncomingMessage, _response: ServerResponse): boolean {
    return false;
  }
}
