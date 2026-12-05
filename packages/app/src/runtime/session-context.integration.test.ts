import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const context = readFileSync(new URL("../contexts/session-context.tsx", import.meta.url), "utf8");
const runtime = readFileSync(new URL("./host-runtime.ts", import.meta.url), "utf8");

describe("session timeline integration", () => {
  it("routes timeline events through owned subscriptions, including rewinds", () => {
    expect(context).toContain("client.observeTimeline(agentIds, { cursors })");
    expect(context).toContain('message.type === "agent.timeline.rewind"');
    expect(context).not.toContain('client.on("agent_stream"');
    expect(context).not.toContain("owner.enqueueStreamEvent");
  });

  it("seeds a replacement owner's connection and releases closed chats", () => {
    expect(context).toContain(
      'sync.setConnected(client.getConnectionState().status === "connected")',
    );
    expect(context).toContain("observeOpenWorkspaceAgentIds(serverId");
    expect(context).toContain("sync.replaceOpenTabAgentIds(agentIds)");
  });

  it("owns notification feeds while retaining desktop attention handling", () => {
    expect(context).toContain("client.observeEvents(");
    expect(context).toContain("{ notifications: true }");
    expect(context).toContain('onFeed("agent_attention_required"');
    expect(context).toContain("getDesktopAgentAttentionDecision(");
    expect(context).toContain("feeds.release()");
  });

  it("drains queued messages after the owner commits stream liveness", () => {
    expect(runtime).not.toContain("drainQueuedAgentMessage: (agentId)");
    expect(runtime).toContain("directory.applyAgentTurnLiveness(agentId, transitions);");
    expect(runtime).toContain("this.drainQueuedAgentMessage(serverId, agentId);");
  });
});
