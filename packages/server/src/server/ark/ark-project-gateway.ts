import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isDeepStrictEqual } from "node:util";
import { ArkAgentSchema, type ArkAgent, type ArkConnection } from "@getpaseo/protocol/ark-models";
import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { ProjectCallAuthorizer } from "../project-call-permissions/project-call-authorizer.js";
import { projectFetch } from "../project-call-permissions/project-http-client.js";
import { createProjectPinnedFetch } from "../project-call-permissions/project-egress-proxy-server.js";
import { resolveArkCredential } from "./ark-credentials.js";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER, arkLaunchCommand } from "./ark-launch-command.js";
import { ARK_PROJECT_ENV, ARK_PROJECT_PATH } from "./ark-managed-transport.js";
import { createArkProxyHandler } from "./ark-proxy.js";
import { ARK_AGENT_MODEL_ENV } from "./ark-agent-model.js";
import {
  ARK_SELECTED_MODEL_ENV,
  extractArkModelArguments,
  resolveArkModel,
} from "./ark-model-resolver.js";

const MAX_LEASES = 128;
const LEASE_LIFETIME_MS = 60 * 60 * 1000;
interface ActiveLease {
  workspaceId: string;
  port: number;
  agent: ArkAgent;
  connection: ArkConnection;
  modelId: string;
  expiresAt: number;
  timer: NodeJS.Timeout;
  handler: ReturnType<typeof createArkProxyHandler>;
}
export class ArkProjectGateway {
  private readonly leases = new Map<string, ActiveLease>();
  private readonly secureFetch: typeof fetch;
  constructor(
    private readonly options: {
      enabled(): boolean;
      authorize: ProjectCallAuthorizer["authorize"];
      fetchImplementation?: typeof fetch;
      credential?: typeof resolveArkCredential;
    },
  ) {
    this.secureFetch =
      options.fetchImplementation ??
      createProjectPinnedFetch({ isEnforcementEnabled: options.enabled });
  }

  issue(input: {
    connection: ArkConnection;
    modelId?: string;
    agent: ArkAgent;
    workspaceId: string;
    agentId?: string;
    port: number;
    apiKey: string;
  }) {
    if (
      !this.options.enabled() ||
      !input.workspaceId ||
      !input.apiKey ||
      !input.connection.agents.includes(input.agent) ||
      !Number.isSafeInteger(input.port) ||
      input.port < 1 ||
      input.port > 65535
    )
      throw new Error("Managed Ark Project transport is unavailable");
    if (this.leases.size >= MAX_LEASES) throw new Error("Managed Ark Project lease limit reached");
    const selection = resolveArkModel({
      connections: { [input.connection.id]: input.connection },
      connectionId: input.connection.id,
      agent: input.agent,
      modelId: input.modelId,
    });
    const id = randomBytes(16).toString("hex");
    const handler = createArkProxyHandler({
      baseUrl: input.connection.base_url,
      endpoint: selection.connection.endpoint,
      wireApi: input.connection.wire_api,
      apiKey: input.apiKey,
      fetchImplementation: async (url, init) => {
        if (!this.options.enabled() || !this.leases.has(id))
          throw new Error("Ark Project lease was revoked");
        return projectFetch(String(url), {
          ...init,
          workspaceId: input.workspaceId,
          agentId: input.agentId,
          source: "ark_model",
          authorize: this.options.authorize,
          fetchImplementation: this.secureFetch,
          // Model bodies are not tool-call audit payloads. Never capture the upstream credential.
          recordRequest: false,
          auditDeniedOriginOnly: true,
          redirect: "error",
        });
      },
    });
    const timer = setTimeout(() => this.revoke(id), LEASE_LIFETIME_MS);
    timer.unref();
    this.leases.set(id, {
      workspaceId: input.workspaceId,
      port: input.port,
      agent: input.agent,
      connection: structuredClone(selection.connection),
      modelId: selection.modelId,
      expiresAt: Date.now() + LEASE_LIFETIME_MS,
      timer,
      handler,
    });
    return {
      baseUrl: `http://127.0.0.1:${input.port}${ARK_PROJECT_PATH}${id}/v1`,
      token: handler.token,
      env: {
        [ARK_PROJECT_ENV.port]: String(input.port),
        [ARK_PROJECT_ENV.lease]: id,
        [ARK_PROJECT_ENV.token]: handler.token,
      },
      revoke: () => this.revoke(id),
    };
  }

  releasePreparedProvider(env: Record<string, string> | undefined): void {
    const id = env?.[ARK_PROJECT_ENV.lease];
    if (id && this.leases.get(id)?.handler.token === env?.[ARK_PROJECT_ENV.token]) this.revoke(id);
  }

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
    const credential = await (this.options.credential ?? resolveArkCredential)(
      input.connection.api_key,
    );
    if (!credential.value)
      throw new Error(
        `API Key environment variable ${input.connection.api_key}: ${credential.status}`,
      );
    return this.issue({
      ...input,
      workspaceId: input.workspaceId ?? "",
      port: Number(input.networkEnv.PASEO_PROJECT_PROXY_PORT),
      apiKey: credential.value,
    }).env;
  }

  private revoke(id: string) {
    const lease = this.leases.get(id);
    this.leases.delete(id);
    if (lease) {
      clearTimeout(lease.timer);
      lease.handler.close();
    }
  }
  revokeWorkspace(workspaceId: string) {
    for (const [id, lease] of this.leases) if (lease.workspaceId === workspaceId) this.revoke(id);
  }
  close() {
    for (const id of this.leases.keys()) this.revoke(id);
  }

  private authorizedLease(id: string, url: URL, request: IncomingMessage): ActiveLease | undefined {
    const lease = this.leases.get(id);
    if (
      !lease ||
      url.origin !== `http://127.0.0.1:${request.socket.localPort}` ||
      lease.port !== request.socket.localPort ||
      !this.options.enabled() ||
      lease.expiresAt <= Date.now()
    )
      return undefined;
    const rawToken = request.headers.authorization ?? request.headers["x-api-key"];
    const supplied = Buffer.from(
      typeof rawToken === "string" ? rawToken.replace(/^Bearer /i, "") : "",
    );
    const expected = Buffer.from(lease.handler.token);
    return supplied.length === expected.length && timingSafeEqual(supplied, expected)
      ? lease
      : undefined;
  }

  handle(request: IncomingMessage, response: ServerResponse): boolean {
    const base = `http://127.0.0.1:${request.socket.localPort}`;
    let url: URL;
    try {
      url = new URL(request.url ?? "/", base);
    } catch {
      return false;
    }
    if (!url.pathname.startsWith(ARK_PROJECT_PATH)) return false;
    const match = new RegExp(`^${ARK_PROJECT_PATH}([a-f0-9]{32})(/.*)$`).exec(url.pathname);
    const lease = match ? this.authorizedLease(match[1]!, url, request) : undefined;
    if (!lease || !match) {
      response.writeHead(403).end();
      return true;
    }
    const route = match[2]!;
    if (route === "/config" && !url.search) {
      if (request.method === "GET") {
        response.setHeader("content-type", "application/json");
        response.end(
          JSON.stringify({
            connection: lease.connection,
            modelId: lease.modelId,
            agent: lease.agent,
          }),
        );
      } else if (request.method === "DELETE") {
        this.revoke(match[1]!);
        response.writeHead(204).end();
      } else response.writeHead(404).end();
      return true;
    }
    if (
      !/^\/v1\/(models|responses|chat\/completions|messages)$/.test(route) ||
      (url.search && !(route === "/v1/messages" && url.search === "?beta=true"))
    ) {
      response.writeHead(404).end();
      return true;
    }
    request.url = route + url.search;
    void lease.handler.handle(request, response);
    return true;
  }
}
