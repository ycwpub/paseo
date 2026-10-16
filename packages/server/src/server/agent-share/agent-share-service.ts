import type { AgentShareDescriptor } from "@getpaseo/protocol/messages";
import type { AgentTimelineRow } from "../agent/agent-timeline-store-types.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import { projectTimelineRows } from "../agent/timeline-projection.js";
import { buildAgentShareMessages } from "./agent-share-renderer.js";
import type { AgentShareStore } from "./agent-share-store.js";

interface ShareableAgent {
  id: string;
  internal?: boolean;
  config: Pick<AgentSessionConfig, "title">;
}

interface AgentShareServiceOptions {
  store: AgentShareStore;
  agentSource: {
    getAgent(agentId: string): ShareableAgent | null;
    getTimelineRows(agentId: string): Promise<AgentTimelineRow[]>;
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

export class AgentShareService {
  public constructor(private readonly options: AgentShareServiceOptions) {}

  public async create(agentId: string): Promise<AgentShareDescriptor> {
    const agent = this.options.agentSource.getAgent(agentId);
    if (!agent || agent.internal) throw new Error(`Agent ${agentId} 不存在`);
    const baseUrl = this.options.getBaseUrl();
    if (!baseUrl) throw new Error("当前 Host 未监听 TCP 地址，无法生成 HTTP 分享链接");
    const rows = await this.options.agentSource.getTimelineRows(agentId);
    const projected = projectTimelineRows({ rows, mode: "projected" });
    const snapshot = this.options.store.create({
      agentId,
      title: agent.config.title?.trim() || "Paseo 会话",
      messages: buildAgentShareMessages(projected),
    });
    const root = `${baseUrl.replace(/\/+$/u, "")}/share/${encodeURIComponent(snapshot.id)}`;
    return {
      shareId: snapshot.id,
      title: snapshot.title,
      createdAt: snapshot.createdAt,
      url: root,
      imageUrl: `${root}/image.svg`,
    };
  }

  public delete(shareId: string): boolean {
    return this.options.store.delete(shareId);
  }
}
