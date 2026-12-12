import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { AgentShareService } from "./agent-share-service.js";

type CreateRequest = Extract<SessionInboundMessage, { type: "agent.share.create.request" }>;
type DeleteRequest = Extract<SessionInboundMessage, { type: "agent.share.delete.request" }>;

interface AgentShareSessionOptions {
  service: AgentShareService;
  emit(message: SessionOutboundMessage): void;
}

export class AgentShareSession {
  public constructor(private readonly options: AgentShareSessionOptions) {}

  public async handleCreate(request: CreateRequest): Promise<void> {
    try {
      const share = await this.options.service.create(request.agentId, {
        includeDetails: request.includeDetails === true,
        imageBase64: request.imageBase64,
        title: request.title,
        messages: request.messages,
      });
      this.options.emit({
        type: "agent.share.create.response",
        payload: { requestId: request.requestId, share, error: null },
      });
    } catch (error) {
      this.options.emit({
        type: "agent.share.create.response",
        payload: {
          requestId: request.requestId,
          share: null,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  public async handleDelete(request: DeleteRequest): Promise<void> {
    try {
      const deleted = await this.options.service.delete(request.shareId);
      this.options.emit({
        type: "agent.share.delete.response",
        payload: {
          requestId: request.requestId,
          shareId: request.shareId,
          deleted,
          error: deleted ? null : "分享不存在或已撤销",
        },
      });
    } catch (error) {
      this.options.emit({
        type: "agent.share.delete.response",
        payload: {
          requestId: request.requestId,
          shareId: request.shareId,
          deleted: false,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }
}
