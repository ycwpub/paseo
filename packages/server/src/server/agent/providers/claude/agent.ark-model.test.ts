import type { Query, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../../test-utils/test-logger.js";
import { ClaudeAgentClient } from "./agent.js";
import type { ClaudeQueryInput } from "./query.js";

function createQueryMock(events: unknown[]): Query {
  let index = 0;
  return {
    next: vi.fn(async () =>
      index < events.length
        ? { done: false, value: events[index++] }
        : { done: true, value: undefined },
    ),
    return: vi.fn(async () => ({ done: true, value: undefined })),
    interrupt: vi.fn(async () => undefined),
    close: vi.fn(() => undefined),
    setPermissionMode: vi.fn(async () => undefined),
    setModel: vi.fn(async () => undefined),
    supportedModels: vi.fn(async () => [{ value: "opus", displayName: "Opus" }]),
    supportedCommands: vi.fn(async () => []),
    rewindFiles: vi.fn(async () => ({ canRewind: true })),
    [Symbol.asyncIterator]() {
      return this;
    },
  } as Query;
}

test.each(["ep-SECOND", "claude-haiku-5-5"])(
  "Ark Claude SDK maps native %s and rejects transport changes while retaining its alias",
  async (endpoint) => {
    const env = {
      PASEO_ARK_AGENT_MODEL: JSON.stringify({
        modelId: "second",
        requestedModelId: "old-second",
        endpoint,
      }),
    };
    const query = createQueryMock([]);
    const queryFactory = vi.fn((_input: ClaudeQueryInput) => query);
    const client = new ClaudeAgentClient({
      logger: createTestLogger(),
      resolveBinary: async () => "/test/claude",
      queryFactory,
    });
    const session = await client.createSession(
      { provider: "claude", cwd: process.cwd(), model: "old-second" },
      { env },
    );
    try {
      await session.setModel!("old-second");
      expect(queryFactory.mock.calls[0]?.[0].options.model).toBe(endpoint);
      expect(query.setModel).toHaveBeenCalledWith(endpoint);
      expect((await session.getRuntimeInfo()).model).toBe("old-second");
      await (
        session as unknown as { translateMessageToEvents(message: SDKMessage): Promise<unknown> }
      ).translateMessageToEvents({
        type: "system",
        subtype: "init",
        session_id: "native",
        model: endpoint,
        permissionMode: "default",
      } as SDKMessage);
      expect((await session.getRuntimeInfo()).model).toBe("old-second");
      await expect(session.setModel!("third")).rejects.toThrow(/reopen/);
    } finally {
      await session.close();
    }
  },
);
