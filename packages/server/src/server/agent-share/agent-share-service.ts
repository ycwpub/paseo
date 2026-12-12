import type { AgentShareDescriptor } from "@getpaseo/protocol/messages";
import type { AgentTimelineRow } from "../agent/agent-timeline-store-types.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import { projectTimelineRows } from "../agent/timeline-projection.js";
import { buildAgentShareMessages } from "./agent-share-renderer.js";
import type { AgentShareStore, AgentShareMessage } from "./agent-share-store.js";

interface ShareableAgent {
  id: string;
  internal?: boolean;
  config: Pick<AgentSessionConfig, "title">;
}

export interface AgentShareRelayConfig {
  enabled: boolean;
  publicEndpoint?: string;
  publicUseTls?: boolean;
  local?: {
    enabled: boolean;
    publicEndpoint?: string;
  };
}

interface AgentShareServiceOptions {
  store: AgentShareStore;
  agentSource: {
    getAgent(agentId: string): ShareableAgent | null;
    getTimelineRows(agentId: string): Promise<AgentTimelineRow[]>;
    ensureAgentLoaded?(agentId: string): Promise<ShareableAgent | null>;
  };
  getBaseUrl(): string | null;
}

export function resolveAgentShareBaseUrl(host: string | null, port: number | null): string | null {
  if (!host || !port) return null;
  let resolvedHost = host;
  if (host === "0.0.0.0") resolvedHost = "127.0.0.1";
  else if (host === "::") resolvedHost = "::1";
  const authority = resolvedHost.includes(":") ? `[${resolvedHost}]` : resolvedHost;
  return `http://${authority}:${port}`;
}

export function resolveAgentShareRelayBaseUrl(
  relay:
    | {
        enabled: boolean;
        publicEndpoint?: string;
        publicUseTls?: boolean;
        local?: { enabled: boolean; publicEndpoint?: string };
      }
    | null
    | undefined,
): string | null {
  if (!relay?.enabled) return null;
  const localEndpoint = relay.local?.enabled ? relay.local.publicEndpoint : undefined;
  return localEndpoint ? `http://${localEndpoint}` : null;
}

export class AgentShareService {
  public constructor(private readonly options: AgentShareServiceOptions) {}

  public async create(
    agentId: string,
    options: {
      includeDetails?: boolean;
      imageBase64?: string;
      title?: string;
      messages?: AgentShareMessage[];
    } = {},
  ): Promise<AgentShareDescriptor> {
    const agent =
      this.options.agentSource.getAgent(agentId) ??
      (await this.options.agentSource.ensureAgentLoaded?.(agentId)) ??
      null;
    if (agent?.internal) throw new Error(`Agent ${agentId} 不存在`);
    if (options.imageBase64) {
      if (!agent || !options.messages)
        throw new Error("自定义图片分享需要有效会话及已选择脱敏的消息");
      validateSharePng(options.imageBase64);
    }
    const baseUrl = this.options.getBaseUrl();
    if (!baseUrl) throw new Error("当前 Host 未监听 TCP 地址，无法生成 HTTP 分享链接");
    const rows = options.messages ? [] : await this.options.agentSource.getTimelineRows(agentId);
    const projected = projectTimelineRows({ rows, mode: "projected" });
    const snapshot = await this.options.store.create({
      agentId,
      title: options.title?.trim() || agent?.config.title?.trim() || "Paseo 会话",
      messages: options.messages ?? buildAgentShareMessages(projected, options),
      imageBase64: options.imageBase64,
    });
    const root = `${baseUrl.replace(/\/+$/u, "")}/share/${encodeURIComponent(snapshot.id)}`;
    return {
      shareId: snapshot.id,
      title: snapshot.title,
      createdAt: snapshot.createdAt,
      url: root,
      imageUrl: `${root}/image.png`,
    };
  }

  public async delete(shareId: string): Promise<boolean> {
    return await this.options.store.delete(shareId);
  }
}

export function validateSharePng(base64: string): void {
  if (base64.length > 12 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64))
    throw new Error("分享图片不是有效 PNG");
  const bytes = Buffer.from(base64, "base64");
  if (
    bytes.length > 8 * 1024 * 1024 ||
    bytes.length < 33 ||
    !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    bytes.toString("ascii", 12, 16) !== "IHDR"
  )
    throw new Error("分享图片不是有效 PNG");
  const width = bytes.readUInt32BE(16),
    height = bytes.readUInt32BE(20);
  if (!width || !height || width > 4096 || height > 16000 || width * height > 20000000)
    throw new Error("分享图片尺寸超出上限");
}
