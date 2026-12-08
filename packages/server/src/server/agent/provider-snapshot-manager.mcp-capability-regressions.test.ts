import { expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

test.each(
  ["claude", "codex", "opencode"].flatMap((provider) =>
    [true, false].map((supportsMcpServers) => ({ provider, supportsMcpServers })),
  ),
)(
  "snapshot manager retains injected $provider MCP capability=$supportsMcpServers",
  async ({ provider, supportsMcpServers }) => {
    const client = createTestAgentClient(provider, { supportsMcpServers });
    const manager = new ProviderSnapshotManager({
      logger: createTestLogger(),
      extraClients: { [provider]: client },
    });
    try {
      const entry = await manager.getProvider({ provider, wait: true });
      expect(entry.status).toBe("ready");
      const published = manager.getAgentManagerProviderState().clients[provider];
      expect(published).toBe(client);
      expect(published?.capabilities.supportsMcpServers).toBe(supportsMcpServers);
      if (!published) throw new Error("Expected injected fake provider");
      const session = await published.createSession({ provider });
      try {
        expect(session.capabilities.supportsMcpServers).toBe(supportsMcpServers);
      } finally {
        await session.close();
      }
    } finally {
      manager.destroy();
    }
  },
);
