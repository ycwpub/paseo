import { describe, expect, test } from "vitest";

import { createTestAgentClient, createTestAgentClients } from "./fake-agent-client.js";

describe("fake provider MCP capabilities", () => {
  test.each(["claude", "codex", "opencode"])(
    "%s preserves MCP configuration across creation and resume",
    async (provider) => {
      const client = createTestAgentClients()[provider]!;
      const mcpServers = {
        external: { type: "http" as const, url: "http://127.0.0.1/execution" },
      };
      expect(client.capabilities.supportsMcpServers).toBe(true);
      const session = await client.createSession({ provider, mcpServers });
      try {
        expect(session.capabilities.supportsMcpServers).toBe(true);
        const handle = session.describePersistence();
        expect(handle?.metadata?.mcpServers).toEqual(mcpServers);
        if (!handle) throw new Error("Expected fake provider persistence");
        const resumed = await client.resumeSession(handle, { mcpServers });
        try {
          expect(resumed.capabilities.supportsMcpServers).toBe(true);
          expect(resumed.describePersistence()?.metadata?.mcpServers).toEqual(mcpServers);
        } finally {
          await resumed.close();
        }
      } finally {
        await session.close();
      }
    },
  );

  test.each(["claude", "codex", "opencode"])(
    "%s honors explicit unsupported-MCP fixtures",
    async (provider) => {
      const client = createTestAgentClient(provider, { supportsMcpServers: false });
      expect(client.capabilities.supportsMcpServers).toBe(false);
      const session = await client.createSession({ provider });
      try {
        expect(session.capabilities.supportsMcpServers).toBe(false);
      } finally {
        await session.close();
      }
    },
  );

  test("does not invent MCP support for unknown providers", () => {
    expect(createTestAgentClient("custom").capabilities.supportsMcpServers).toBe(false);
    expect(
      createTestAgentClient("custom", { supportsMcpServers: true }).capabilities.supportsMcpServers,
    ).toBe(true);
  });
});
