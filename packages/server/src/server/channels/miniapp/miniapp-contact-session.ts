import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type pino from "pino";
import type { MiniappContactStore } from "./miniapp-contact-store.js";

type MiniappContactRequest = Extract<
  SessionInboundMessage,
  { type: `channel.miniapp.directory.${string}.request` }
>;
type MiniappContactResponse = Extract<
  SessionOutboundMessage,
  { type: `channel.miniapp.directory.${string}.response` }
>;

export function isMiniappContactRequest(
  message: SessionInboundMessage,
): message is MiniappContactRequest {
  return message.type.startsWith("channel.miniapp.directory.") && message.type.endsWith(".request");
}

const responseTypes = {
  "channel.miniapp.directory.list.request": "channel.miniapp.directory.list.response",
  "channel.miniapp.directory.create.request": "channel.miniapp.directory.create.response",
  "channel.miniapp.directory.update.request": "channel.miniapp.directory.update.response",
  "channel.miniapp.directory.delete.request": "channel.miniapp.directory.delete.response",
} as const;

export class MiniappContactSession {
  constructor(
    private readonly options: {
      store: MiniappContactStore;
      host: { emit(message: SessionOutboundMessage): void };
      logger: pino.Logger;
    },
  ) {}

  async handleRequest(message: MiniappContactRequest): Promise<void> {
    const type = responseTypes[message.type];
    try {
      const directory = await this.execute(message);
      this.emit({ type, payload: { requestId: message.requestId, directory, error: null } });
    } catch (error) {
      this.options.logger.warn(
        { err: error, requestType: message.type },
        "Miniapp contacts RPC failed",
      );
      this.emit({
        type,
        payload: {
          requestId: message.requestId,
          directory: null,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
  }

  private execute(message: MiniappContactRequest) {
    switch (message.type) {
      case "channel.miniapp.directory.list.request":
        return this.options.store.getState();
      case "channel.miniapp.directory.create.request":
        return this.options.store.create(message.input);
      case "channel.miniapp.directory.update.request":
        return this.options.store.update(message.id, message.input);
      case "channel.miniapp.directory.delete.request":
        return this.options.store.deleteMany(message.ids);
    }
  }

  private emit(message: MiniappContactResponse): void {
    this.options.host.emit(message);
  }
}
