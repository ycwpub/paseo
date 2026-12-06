import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import {
  AgentShareService,
  resolveAgentShareBaseUrl,
  resolveAgentShareRelayBaseUrl,
} from "./agent-share-service.js";
import { AgentShareSession } from "./agent-share-session.js";
import { AgentShareStore } from "./agent-share-store.js";

function createFixture(options?: { ensureAgentLoaded?: (agentId: string) => Promise<unknown> }) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-agent-share-session-"));
  const store = new AgentShareStore({
    directory,
    idFactory: () => "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
    now: () => new Date("2026-10-17T00:00:00.000Z"),
  });
  const service = new AgentShareService({
    store,
    agentSource: {
      getAgent: (agentId) =>
        agentId === "agent-1"
          ? {
              id: agentId,
              internal: false,
              config: { title: "排查会话" },
            }
          : null,
      ensureAgentLoaded: options?.ensureAgentLoaded as
        | ((agentId: string) => Promise<{
            id: string;
            internal?: boolean;
            config: { title?: string | null };
          } | null>)
        | undefined,
      getTimelineRows: async () => [
        {
          seq: 1,
          timestamp: "2026-10-16T23:59:00.000Z",
          item: { type: "user_message" as const, text: "问题" },
        },
        {
          seq: 2,
          timestamp: "2026-10-17T00:00:00.000Z",
          item: { type: "assistant_message" as const, text: "答案" },
        },
      ],
    },
    getBaseUrl: () => "http://127.0.0.1:6767",
  });
  const messages: SessionOutboundMessage[] = [];
  return {
    store,
    messages,
    session: new AgentShareSession({
      service,
      emit: (message) => messages.push(message),
    }),
  };
}

describe("AgentShareSession", () => {
  it("uses a loopback URL for wildcard daemon listeners", () => {
    expect(resolveAgentShareBaseUrl("0.0.0.0", 6767)).toBe("http://127.0.0.1:6767");
    expect(resolveAgentShareBaseUrl("::", 6767)).toBe("http://[::1]:6767");
    expect(resolveAgentShareBaseUrl(null, null)).toBeNull();
  });

  it("prefers the LAN Relay public endpoint for share URLs", () => {
    expect(
      resolveAgentShareRelayBaseUrl({
        enabled: true,
        publicEndpoint: "relay.example.test:8787",
        publicUseTls: true,
        local: { enabled: true, publicEndpoint: "192.168.1.20:8787" },
      }),
    ).toBe("http://192.168.1.20:8787");
    expect(
      resolveAgentShareRelayBaseUrl({
        enabled: true,
        publicEndpoint: "relay.example.test:443",
        publicUseTls: true,
      }),
    ).toBeNull();
  });

  it("creates a snapshot and returns static page and image URLs", async () => {
    const { messages, session, store } = createFixture();
    await session.handleCreate({
      type: "agent.share.create.request",
      requestId: "create-1",
      agentId: "agent-1",
    });

    expect(messages).toEqual([
      {
        type: "agent.share.create.response",
        payload: {
          requestId: "create-1",
          share: {
            shareId: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
            title: "排查会话",
            createdAt: "2026-10-17T00:00:00.000Z",
            url: "http://127.0.0.1:6767/share/shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
            imageUrl:
              "http://127.0.0.1:6767/share/shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890/image.png",
          },
          error: null,
        },
      },
    ]);
    expect(
      (await store.get("shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890"))?.messages,
    ).toHaveLength(2);
  });

  it("creates a share from persisted timeline rows when the live Agent is gone", async () => {
    const { messages, session } = createFixture();
    await session.handleCreate({
      type: "agent.share.create.request",
      requestId: "create-missing",
      agentId: "missing",
    });
    expect(messages[0]).toMatchObject({
      type: "agent.share.create.response",
      payload: {
        requestId: "create-missing",
        share: {
          title: "Paseo 会话",
        },
        error: null,
      },
    });
  });

  it("loads a stored Agent before creating a share when it is not live", async () => {
    const { messages, session } = createFixture({
      ensureAgentLoaded: async (agentId) => ({
        id: agentId,
        internal: false,
        config: { title: "已恢复会话" },
      }),
    });
    await session.handleCreate({
      type: "agent.share.create.request",
      requestId: "create-loads-agent",
      agentId: "missing",
    });
    expect(messages[0]).toMatchObject({
      type: "agent.share.create.response",
      payload: {
        requestId: "create-loads-agent",
        share: { title: "已恢复会话" },
        error: null,
      },
    });
  });

  it("revokes the capability URL", async () => {
    const { messages, session } = createFixture();
    await session.handleCreate({
      type: "agent.share.create.request",
      requestId: "create-1",
      agentId: "agent-1",
    });
    await session.handleDelete({
      type: "agent.share.delete.request",
      requestId: "delete-1",
      shareId: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
    });
    expect(messages.at(-1)).toEqual({
      type: "agent.share.delete.response",
      payload: {
        requestId: "delete-1",
        shareId: "shr_abcdefghijklmnopqrstuvwxyzABCDEFG1234567890",
        deleted: true,
        error: null,
      },
    });
  });
});
