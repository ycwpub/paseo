import type {
  McpTool,
  SessionInboundMessage,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type pino from "pino";
import { connectMcpServer } from "../agent/mcp-client-connection.js";
import { McpStore } from "./mcp-store.js";

export type McpSessionRequest = Extract<
  SessionInboundMessage,
  {
    type:
      | "mcp.list.request"
      | "mcp.create.request"
      | "mcp.update.request"
      | "mcp.delete.request"
      | "mcp.test_connection.request";
  }
>;

export interface McpSessionHost {
  emit(message: SessionOutboundMessage): void;
}

export interface McpSessionOptions {
  host: McpSessionHost;
  store: McpStore;
  refreshSharedResources?: () => Promise<void>;
  logger: pino.Logger;
}

export class McpSession {
  private readonly host: McpSessionHost;
  private readonly store: McpStore;
  private readonly refreshSharedResources: (() => Promise<void>) | null;
  private readonly logger: pino.Logger;

  constructor(options: McpSessionOptions) {
    this.host = options.host;
    this.store = options.store;
    this.refreshSharedResources = options.refreshSharedResources ?? null;
    this.logger = options.logger.child({ module: "mcp-session" });
  }

  async handleRequest(message: McpSessionRequest): Promise<void> {
    try {
      switch (message.type) {
        case "mcp.list.request":
          if (message.refresh) {
            await this.refreshSharedResources?.();
          }
          this.host.emit({
            type: "mcp.list.response",
            payload: {
              requestId: message.requestId,
              servers: await this.store.list(),
              error: null,
            },
          });
          return;
        case "mcp.create.request": {
          const server = await this.store.create(message.server);
          await this.emitChanged();
          this.host.emit({
            type: "mcp.create.response",
            payload: { requestId: message.requestId, server, error: null },
          });
          return;
        }
        case "mcp.update.request": {
          const server = await this.store.update(message.server);
          if (!server) {
            this.host.emit({
              type: "mcp.update.response",
              payload: {
                requestId: message.requestId,
                server: null,
                error: "MCP server not found",
              },
            });
            return;
          }
          await this.emitChanged();
          this.host.emit({
            type: "mcp.update.response",
            payload: { requestId: message.requestId, server, error: null },
          });
          return;
        }
        case "mcp.delete.request": {
          const ok = await this.store.delete(message.id);
          if (ok) await this.emitChanged();
          this.host.emit({
            type: "mcp.delete.response",
            payload: {
              requestId: message.requestId,
              id: message.id,
              ok,
              error: ok ? null : "MCP server not found",
            },
          });
          return;
        }
        case "mcp.test_connection.request": {
          const server = await this.store.get(message.id);
          if (!server) {
            this.host.emit({
              type: "mcp.test_connection.response",
              payload: {
                requestId: message.requestId,
                status: "error",
                error: "MCP server not found",
              },
            });
            return;
          }
          const connection = await connectMcpServer({
            config: server.transport,
            cwd: process.cwd(),
            env: process.env,
            clientName: "paseo-mcp-test",
          }).catch(async (error: unknown) => {
            await this.store.updateTestResult(message.id, {
              lastTestStatus: "error",
              tools: [],
            });
            await this.emitChanged();
            throw error;
          });
          const lastConnected = Date.now();
          await connection.close();
          const tools = connection.tools.map(({ name, description, inputSchema }) => {
            const tool: McpTool = { name, inputSchema };
            if (description !== undefined) tool.description = description;
            return tool;
          });
          await this.store.updateTestResult(message.id, {
            lastTestStatus: "connected",
            tools,
            lastConnected,
          });
          await this.emitChanged();
          this.host.emit({
            type: "mcp.test_connection.response",
            payload: {
              requestId: message.requestId,
              status: "connected",
              tools,
              error: null,
            },
          });
          return;
        }
      }
    } catch (error) {
      this.logger.warn({ err: error, requestType: message.type }, "MCP RPC failed");
      let errorMessage = error instanceof Error ? error.message : String(error);
      if (error instanceof StreamableHTTPError && error.code !== undefined) {
        errorMessage = `HTTP ${error.code}: ${error.message}`;
      }
      await this.emitErrorResponse(message, errorMessage);
    }
  }

  private async emitChanged(): Promise<void> {
    this.host.emit({
      type: "mcp.changed",
      payload: { servers: await this.store.list() },
    });
  }

  private async emitErrorResponse(message: McpSessionRequest, error: string): Promise<void> {
    switch (message.type) {
      case "mcp.list.request":
        this.host.emit({
          type: "mcp.list.response",
          payload: { requestId: message.requestId, servers: [], error },
        });
        return;
      case "mcp.create.request":
        this.host.emit({
          type: "mcp.create.response",
          payload: { requestId: message.requestId, server: null, error },
        });
        return;
      case "mcp.update.request":
        this.host.emit({
          type: "mcp.update.response",
          payload: { requestId: message.requestId, server: null, error },
        });
        return;
      case "mcp.delete.request":
        this.host.emit({
          type: "mcp.delete.response",
          payload: { requestId: message.requestId, id: message.id, ok: false, error },
        });
        return;
      case "mcp.test_connection.request":
        this.host.emit({
          type: "mcp.test_connection.response",
          payload: { requestId: message.requestId, status: "error", error },
        });
        return;
    }
  }
}
