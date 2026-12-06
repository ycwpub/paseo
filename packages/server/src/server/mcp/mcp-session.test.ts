import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { McpTransport, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { McpSession } from "./mcp-session.js";
import { McpStore } from "./mcp-store.js";
import {
  HttpMcpFixture,
  isProcessAlive,
} from "../agent/providers/opencode/test-utils/mcp-fixtures.js";

describe("McpSession", () => {
  let tempRoot: string | null = null;

  afterEach(() => {
    if (tempRoot) rmSync(tempRoot, { recursive: true, force: true });
    tempRoot = null;
  });

  async function createHarness(transport: McpTransport) {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-mcp-session-"));
    const logger = createTestLogger();
    const store = new McpStore({ paseoHome: tempRoot, logger });
    const server = await store.create({ name: "test-server", transport });
    const emitted: SessionOutboundMessage[] = [];
    const session = new McpSession({
      host: { emit: (message) => emitted.push(message) },
      store,
      logger,
    });
    const restored = new McpStore({ paseoHome: tempRoot, logger });
    return { store, server, session, emitted, restored };
  }

  test("refreshes shared resources before returning the MCP list", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-mcp-session-"));
    const store = new McpStore({ paseoHome: tempRoot, logger: createTestLogger() });
    const emitted: SessionOutboundMessage[] = [];
    const refreshSharedResources = vi.fn(async () => {
      await store.create({
        name: "new-server",
        transport: { type: "stdio", command: "new-server" },
      });
    });
    const session = new McpSession({
      host: { emit: (message) => emitted.push(message) },
      store,
      refreshSharedResources,
      logger: createTestLogger(),
    });

    await session.handleRequest({
      type: "mcp.list.request",
      requestId: "request-1",
      refresh: true,
    });

    expect(refreshSharedResources).toHaveBeenCalledOnce();
    expect(emitted).toContainEqual({
      type: "mcp.list.response",
      payload: {
        requestId: "request-1",
        servers: [expect.objectContaining({ name: "new-server" })],
        error: null,
      },
    });
  });

  test("initializes a real stdio server and persists its enumerated tools", async () => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), "paseo-mcp-session-"));
    const logger = createTestLogger();
    const store = new McpStore({ paseoHome: tempRoot, logger });
    const server = await store.create({
      name: "stdio-test",
      transport: {
        type: "stdio",
        command: process.execPath,
        args: [
          "--input-type=module",
          "-e",
          `
            import { Server } from "@modelcontextprotocol/sdk/server/index.js";
            import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
            import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
            const server = new Server({ name: "stdio-test", version: "1.0.0" }, { capabilities: { tools: {} } });
            server.setRequestHandler(ListToolsRequestSchema, async () => ({
              tools: [{ name: process.env.MCP_TEST_TOOL, description: "A real stdio tool", inputSchema: { type: "object" } }]
            }));
            await server.connect(new StdioServerTransport());
          `,
        ],
        env: { MCP_TEST_TOOL: "stdio_read" },
      },
    });
    const tools = [
      {
        name: "stdio_read",
        description: "A real stdio tool",
        inputSchema: { type: "object" },
      },
    ];
    const emitted: SessionOutboundMessage[] = [];
    const session = new McpSession({
      host: { emit: (message) => emitted.push(message) },
      store,
      logger,
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "stdio-connection",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: {
        requestId: "stdio-connection",
        status: "connected",
        tools,
        error: null,
      },
    });
    const restored = await new McpStore({ paseoHome: tempRoot, logger }).get(server.id);
    expect(restored).toMatchObject({
      lastTestStatus: "connected",
      tools,
      lastConnected: expect.any(Number),
    });
    expect(emitted).toContainEqual({
      type: "mcp.changed",
      payload: { servers: [restored] },
    });
  });

  test("persists a failed spawn and clears stale tools without changing the last success", async () => {
    const { store, server, session, emitted, restored } = await createHarness({
      type: "stdio",
      command: path.join(os.tmpdir(), "paseo-mcp-does-not-exist", "missing-command"),
    });
    await store.updateTestResult(server.id, {
      lastTestStatus: "connected",
      lastConnected: 123,
      tools: [{ name: "stale-tool" }],
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "spawn-failure",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: {
        requestId: "spawn-failure",
        status: "error",
        error: expect.stringContaining("ENOENT"),
      },
    });
    const persisted = await restored.get(server.id);
    expect(persisted).toMatchObject({
      lastTestStatus: "error",
      tools: [],
      lastConnected: 123,
    });
    expect(emitted).toContainEqual({
      type: "mcp.changed",
      payload: { servers: [persisted] },
    });
  });

  test("recovers from an error through authenticated Streamable HTTP and releases its session", async () => {
    const fixture = await HttpMcpFixture.start({ token: "test-token", marker: "HTTP_MARKER" });
    try {
      const { store, server, session, emitted, restored } = await createHarness({
        type: "http",
        url: fixture.url,
        headers: { Authorization: "Bearer test-token" },
      });
      await store.updateTestResult(server.id, {
        lastTestStatus: "error",
        lastConnected: 123,
        tools: [],
      });

      await session.handleRequest({
        type: "mcp.test_connection.request",
        requestId: "http-connection",
        id: server.id,
      });

      const persisted = await restored.get(server.id);
      expect(persisted).toMatchObject({
        lastTestStatus: "connected",
        tools: [
          expect.objectContaining({
            name: "marker",
            description: "Return HTTP_MARKER",
            inputSchema: expect.objectContaining({ type: "object" }),
          }),
        ],
      });
      expect(persisted!.lastConnected).toBeGreaterThan(123);
      expect(emitted).toContainEqual({
        type: "mcp.test_connection.response",
        payload: {
          requestId: "http-connection",
          status: "connected",
          tools: persisted!.tools,
          error: null,
        },
      });
      expect(fixture.initializedSessions).toBe(1);
      expect(fixture.openSessions).toBe(0);
    } finally {
      await fixture.close();
    }
  });

  test("persists HTTP authentication failure without recording a successful connection", async () => {
    const fixture = await HttpMcpFixture.start({ token: "test-token", marker: "HTTP_MARKER" });
    try {
      const { server, session, emitted, restored } = await createHarness({
        type: "http",
        url: fixture.url,
        headers: { Authorization: "Bearer incorrect-token" },
      });

      await session.handleRequest({
        type: "mcp.test_connection.request",
        requestId: "http-failure",
        id: server.id,
      });

      expect(emitted).toContainEqual({
        type: "mcp.test_connection.response",
        payload: {
          requestId: "http-failure",
          status: "error",
          error: expect.stringMatching(/auth|401/i),
        },
      });
      const persisted = await restored.get(server.id);
      expect(persisted).toMatchObject({ lastTestStatus: "error", tools: [] });
      expect(persisted!.lastConnected).toBeUndefined();
      expect(fixture.initializedSessions).toBe(0);
    } finally {
      await fixture.close();
    }
  });

  test("finishes the probe even when HTTP session termination never responds", async () => {
    const fixture = await HttpMcpFixture.start({
      token: "test-token",
      marker: "HTTP_MARKER",
      holdTermination: true,
    });
    try {
      const { server, session, emitted, restored } = await createHarness({
        type: "http",
        url: fixture.url,
        headers: { Authorization: "Bearer test-token" },
      });

      await session.handleRequest({
        type: "mcp.test_connection.request",
        requestId: "http-close",
        id: server.id,
      });

      expect(fixture.heldTerminations).toBe(1);
      expect(emitted).toContainEqual({
        type: "mcp.test_connection.response",
        payload: {
          requestId: "http-close",
          status: "connected",
          tools: (await restored.get(server.id))!.tools,
          error: null,
        },
      });
    } finally {
      await fixture.close();
    }
  }, 8_000);

  test("persists an HTTP handshake timeout when initialized notification stalls", async () => {
    const fixture = await HttpMcpFixture.start({
      token: "test-token",
      marker: "HTTP_MARKER",
      holdInitialized: true,
    });
    try {
      const { server, session, emitted, restored } = await createHarness({
        type: "http",
        url: fixture.url,
        headers: { Authorization: "Bearer test-token" },
      });

      await session.handleRequest({
        type: "mcp.test_connection.request",
        requestId: "http-timeout",
        id: server.id,
      });

      expect(fixture.initializedSessions).toBe(1);
      expect(emitted).toContainEqual({
        type: "mcp.test_connection.response",
        payload: {
          requestId: "http-timeout",
          status: "error",
          error: "MCP server did not connect within 10 seconds",
        },
      });
      const persisted = await restored.get(server.id);
      expect(persisted).toMatchObject({ lastTestStatus: "error", tools: [] });
      expect(persisted!.lastConnected).toBeUndefined();
    } finally {
      await fixture.close();
    }
  }, 18_000);

  test("times out an unresponsive stdio server and terminates its child", async () => {
    const transport: McpTransport = {
      type: "stdio",
      command: process.execPath,
      args: [
        "-e",
        `
          require("node:fs").writeFileSync(process.env.MCP_PID_FILE, String(process.pid));
          process.stdin.resume();
          setInterval(() => {}, 1000);
        `,
      ],
    };
    const { store, server, session, emitted, restored } = await createHarness(transport);
    const pidFile = path.join(tempRoot!, "unresponsive.pid");
    await store.update({
      id: server.id,
      transport: { ...transport, env: { MCP_PID_FILE: pidFile } },
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "stdio-timeout",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: {
        requestId: "stdio-timeout",
        status: "error",
        error: "MCP server did not connect within 10 seconds",
      },
    });
    expect(isProcessAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
    const persisted = await restored.get(server.id);
    expect(persisted).toMatchObject({ lastTestStatus: "error", tools: [] });
    expect(persisted!.lastConnected).toBeUndefined();
  }, 18_000);

  test("does not report success when tools/list fails after initialization", async () => {
    const { server, session, emitted, restored } = await createHarness({
      type: "stdio",
      command: process.execPath,
      args: [
        "--input-type=module",
        "-e",
        `
          import { Server } from "@modelcontextprotocol/sdk/server/index.js";
          import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
          import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
          const server = new Server({ name: "broken-tools", version: "1.0.0" }, { capabilities: { tools: {} } });
          server.setRequestHandler(ListToolsRequestSchema, async () => { throw new Error("tools/list unavailable"); });
          await server.connect(new StdioServerTransport());
        `,
      ],
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "tools-failure",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: {
        requestId: "tools-failure",
        status: "error",
        error: expect.stringContaining("tools/list unavailable"),
      },
    });
    const persisted = await restored.get(server.id);
    expect(persisted).toMatchObject({ lastTestStatus: "error", tools: [] });
    expect(persisted!.lastConnected).toBeUndefined();
  });

  test("times out when tools/list stalls after a successful initialization", async () => {
    const { server, session, emitted, restored } = await createHarness({
      type: "stdio",
      command: process.execPath,
      args: [
        "--input-type=module",
        "-e",
        `
          import { Server } from "@modelcontextprotocol/sdk/server/index.js";
          import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
          import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
          const server = new Server({ name: "stalled-tools", version: "1.0.0" }, { capabilities: { tools: {} } });
          server.setRequestHandler(ListToolsRequestSchema, () => new Promise(() => {}));
          await server.connect(new StdioServerTransport());
        `,
      ],
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "tools-timeout",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: {
        requestId: "tools-timeout",
        status: "error",
        error: "MCP server did not connect within 10 seconds",
      },
    });
    const persisted = await restored.get(server.id);
    expect(persisted).toMatchObject({ lastTestStatus: "error", tools: [] });
    expect(persisted!.lastConnected).toBeUndefined();
  }, 18_000);

  test("accepts an empty tool catalog only after the real handshake completes", async () => {
    const { server, session, emitted, restored } = await createHarness({
      type: "stdio",
      command: process.execPath,
      args: [
        "--input-type=module",
        "-e",
        `
          import { Server } from "@modelcontextprotocol/sdk/server/index.js";
          import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
          import { ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
          const server = new Server({ name: "empty-tools", version: "1.0.0" }, { capabilities: { tools: {} } });
          server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
          await server.connect(new StdioServerTransport());
        `,
      ],
    });

    await session.handleRequest({
      type: "mcp.test_connection.request",
      requestId: "empty-tools",
      id: server.id,
    });

    expect(emitted).toContainEqual({
      type: "mcp.test_connection.response",
      payload: { requestId: "empty-tools", status: "connected", tools: [], error: null },
    });
    expect(await restored.get(server.id)).toMatchObject({
      lastTestStatus: "connected",
      tools: [],
      lastConnected: expect.any(Number),
    });
  });

  test("initializes authenticated SSE and closes its event stream after listing tools", async () => {
    const transports = new Map<string, SSEServerTransport>();
    const methods: string[] = [];
    const readTool = async () => ({
      content: [{ type: "text" as const, text: "SSE_MARKER" }],
    });
    let closed!: () => void;
    const streamClosed = new Promise<void>((resolve) => {
      closed = resolve;
    });
    const http = createServer(async (request, response) => {
      if (request.headers.authorization !== "Bearer sse-token") {
        response.writeHead(401).end();
        return;
      }
      if (request.method === "GET") {
        methods.push("GET");
        const transport = new SSEServerTransport("/messages", response);
        const mcp = new McpServer({ name: "sse-test", version: "1.0.0" });
        mcp.registerTool("sse_read", { description: "Read over SSE" }, readTool);
        transports.set(transport.sessionId, transport);
        response.once("close", closed);
        await mcp.connect(transport);
        return;
      }
      const id = new URL(request.url!, "http://localhost").searchParams.get("sessionId");
      const transport = transports.get(id!);
      if (!transport) {
        response.writeHead(404).end();
        return;
      }
      methods.push("POST");
      await transport.handlePostMessage(request, response);
    });
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    try {
      const port = (http.address() as AddressInfo).port;
      const { server, session, emitted, restored } = await createHarness({
        type: "sse",
        url: `http://127.0.0.1:${port}/sse`,
        headers: { Authorization: "Bearer sse-token" },
      });

      await session.handleRequest({
        type: "mcp.test_connection.request",
        requestId: "sse-connection",
        id: server.id,
      });

      const persisted = await restored.get(server.id);
      expect(persisted).toMatchObject({
        lastTestStatus: "connected",
        tools: [expect.objectContaining({ name: "sse_read", description: "Read over SSE" })],
      });
      expect(emitted).toContainEqual({
        type: "mcp.test_connection.response",
        payload: {
          requestId: "sse-connection",
          status: "connected",
          tools: persisted!.tools,
          error: null,
        },
      });
      expect(methods).toEqual(["GET", "POST", "POST", "POST"]);
      await streamClosed;
    } finally {
      await Promise.all([...transports.values()].map((transport) => transport.close()));
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
    }
  });
});
