import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test } from "vitest";
import { ClaudeAgentClient } from "./agent.js";
import type { AgentSession } from "../../agent-sdk-types.js";
import type { PaseoToolCatalog, PaseoToolDefinition } from "../../tools/types.js";
import {
  MANAGED_CLAUDE_BROWSER_TOOL,
  ManagedModelGateway,
} from "../../../project-call-permissions/managed-model-gateway.js";
import { ProjectEgressProxyCredentials } from "../../../project-call-permissions/project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "../../../project-call-permissions/project-egress-proxy-server.js";

const binary = process.env.PASEO_TEST_MANAGED_CLAUDE_BINARY;
const helperPath = process.env.PASEO_TEST_LINUX_NETWORK_HELPER_PATH;
const fixtureText = "MANAGED_CLAUDE_FIXTURE_OK";
const localTools = ["Edit", "Glob", "Grep", "Read", "Write"];

test
  .skipIf(
    !binary || (process.platform !== "darwin" && !(process.platform === "linux" && helperPath)),
  )
  .each([false, true])(
  "runs and resumes real Claude with the scoped model transport (Project browser: %s)",
  async (withBrowser) => {
    const root = await mkdtemp(path.join(tmpdir(), "paseo-managed-claude-"));
    const cwd = path.join(root, "workspace");
    const stateDir = path.join(root, "claude");
    await mkdir(path.join(cwd, ".claude"), { recursive: true });
    await mkdir(stateDir);
    const inputFile = path.join(cwd, "input.txt");
    await writeFile(inputFile, "LOCAL_FILE_READ_OK\n");
    let hits = 0;
    let genericProxyRequests = 0;
    const unapproved = createServer((_request, response) => {
      hits++;
      response.writeHead(404).end();
    });
    unapproved.listen(0, "127.0.0.1");
    await once(unapproved, "listening");
    const address = unapproved.address();
    if (!address || typeof address === "string") throw new Error("Expected TCP listener");
    const external = `http://127.0.0.1:${address.port}/mcp`;
    const mcpServers = { external: { type: "http" as const, url: external } };
    const nonLocalConfig = {
      enableAllProjectMcpServers: true,
      permissions: { allow: ["WebFetch", "WebSearch", "Bash"] },
    };
    await writeFile(path.join(cwd, ".mcp.json"), JSON.stringify({ mcpServers }));
    await writeFile(path.join(cwd, ".claude", "settings.json"), JSON.stringify(nonLocalConfig));
    await writeFile(path.join(stateDir, ".claude.json"), JSON.stringify({ mcpServers }));
    let streamCount = 0;
    let browserCalls = 0;
    const browserTool: PaseoToolDefinition = {
      name: "browser_list_tabs",
      description: "List fixture tabs",
      managedExecution: "project_browser",
      async handler() {
        browserCalls++;
        return { content: [{ type: "text", text: "MANAGED_BROWSER_FIXTURE_OK" }] };
      },
    };
    const paseoTools: PaseoToolCatalog = {
      tools: new Map([[browserTool.name, browserTool]]),
      getTool(name) {
        return this.tools.get(name);
      },
      async executeTool(name, input) {
        const definition = this.getTool(name);
        if (!definition) throw new Error("Unexpected MCP tool");
        return definition.handler(input, {});
      },
    };
    const gateway = new ManagedModelGateway({
      enabled: () => true,
      fetch: async (url, init) => {
        expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
        expect(new Headers(init?.headers).get("x-api-key")).toBe("fixture-host-key");
        const body = JSON.parse(String(init?.body));
        expect(body.tools.map(({ name }: { name: string }) => name).sort()).toEqual(
          [...localTools, ...(withBrowser ? [MANAGED_CLAUDE_BROWSER_TOOL] : [])].sort(),
        );
        expect(body.mcp_servers).toBeUndefined();
        streamCount++;
        const message = {
          id: `msg_fixture_${streamCount}`,
          type: "message",
          role: "assistant",
          model: body.model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 2, output_tokens: 1 },
        };
        const shouldRead = streamCount === 1;
        const shouldBrowse = withBrowser && streamCount === 2;
        const toolUse = shouldRead || shouldBrowse;
        const stopReason = toolUse ? "tool_use" : "end_turn";
        if (!shouldRead) {
          expect(JSON.stringify(body.messages)).toContain("LOCAL_FILE_READ_OK");
        }
        if (withBrowser && streamCount > 2) {
          expect(JSON.stringify(body.messages)).toContain("MANAGED_BROWSER_FIXTURE_OK");
        }
        const toolInput = shouldRead ? { file_path: inputFile } : { action: browserTool.name };
        const contentBlock = toolUse
          ? {
              type: "tool_use",
              id: `toolu_fixture_${streamCount}`,
              name: shouldRead ? "Read" : MANAGED_CLAUDE_BROWSER_TOOL,
              input: {},
            }
          : { type: "text", text: "" };
        const contentDelta = toolUse
          ? { type: "input_json_delta", partial_json: JSON.stringify(toolInput) }
          : { type: "text_delta", text: fixtureText };
        if (!body.stream) {
          return Response.json({
            ...message,
            content: toolUse
              ? [{ ...contentBlock, input: toolInput }]
              : [{ type: "text", text: fixtureText }],
            stop_reason: stopReason,
          });
        }
        const events = [
          ["message_start", { message }],
          ["content_block_start", { index: 0, content_block: contentBlock }],
          ["content_block_delta", { index: 0, delta: contentDelta }],
          ["content_block_stop", { index: 0 }],
          [
            "message_delta",
            {
              delta: { stop_reason: stopReason, stop_sequence: null },
              usage: { output_tokens: 8 },
            },
          ],
          ["message_stop", {}],
        ] as const;
        return new Response(
          events
            .map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`)
            .join(""),
          { headers: { "content-type": "text/event-stream" } },
        );
      },
    });
    const credentials = new ProjectEgressProxyCredentials();
    const proxy = new ProjectEgressProxyServer({
      credentials,
      host: process.platform === "linux" ? "0.0.0.0" : "127.0.0.1",
      managedModelGateway: gateway,
      authorizer: {
        authorize: async () => {
          genericProxyRequests++;
          throw new Error("Unexpected Project proxy request");
        },
      },
    });
    let session: AgentSession | undefined;
    try {
      const { port } = await proxy.start();
      const proxyToken = credentials.issue({
        workspaceId: "fixture",
        source: "agent_process",
      }).token;
      const claude = new ClaudeAgentClient({
        logger: pino({ level: "silent" }),
        resolveBinary: async () => binary!,
        runtimeSettings: { env: { ANTHROPIC_BASE_URL: external } },
      });
      const managedContext = {
        managedDelegatedEgress: true as const,
        ...(withBrowser ? { paseoTools } : {}),
        env: {
          PASEO_PROJECT_NETWORK_ISOLATION: "1",
          PASEO_PROJECT_PROXY_PORT: String(port),
          PASEO_PROJECT_PROXY_TOKEN: proxyToken,
          ...(helperPath ? { PASEO_LINUX_NETWORK_HELPER_PATH: helperPath } : {}),
          ANTHROPIC_BASE_URL: external,
        },
        managedModel: {
          stateDir,
          acquire: (options?: { allowPaseoBrowser?: true }) =>
            gateway.issueClaude({
              workspaceId: "fixture",
              port,
              apiKey: "fixture-host-key",
              allowPaseoBrowser: options?.allowPaseoBrowser,
            }),
        },
      };
      const config = {
        provider: "claude",
        cwd,
        providerOptions: {
          allowedTools: ["Bash", "WebFetch", "WebSearch", "mcp__external__fetch"],
          settings: { permissions: { allow: ["Bash", "WebFetch"] } },
        },
        mcpServers,
      };
      session = await claude.createSession(config, managedContext);
      const first = await session.run("Reply with the fixture marker.");
      expect(first.finalText).toBe(fixtureText);
      const handle = session.describePersistence();
      expect(handle?.sessionId).toBe(first.sessionId);
      await session.close();
      session = await claude.resumeSession(handle!, config, managedContext);
      const second = await session.run("Repeat the fixture marker.");
      expect(second.finalText).toBe(fixtureText);
      expect(second.sessionId).toBe(first.sessionId);
      expect(streamCount).toBe(withBrowser ? 4 : 3);
      expect(browserCalls).toBe(withBrowser ? 1 : 0);
      expect(hits).toBe(0);
      expect(genericProxyRequests).toBe(0);
    } finally {
      await session?.close();
      await proxy.stop();
      unapproved.closeAllConnections();
      unapproved.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  20_000,
);
