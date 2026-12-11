import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createDaemonTestContext } from "../test-utils/daemon-test-context.js";
import { openTestTimelineDatabase } from "../agent/timeline/testing.js";

test("history content search returns active and archived agents from persisted split answers", async () => {
  const ctx = await createDaemonTestContext();
  const cwd = mkdtempSync(path.join(os.tmpdir(), "paseo-content-search-"));
  try {
    const agent = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      title: "排查 3 条异常数据告警",
      modeId: "full-access",
    });
    const other = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      title: "同一工作区的另一会话",
      modeId: "full-access",
    });
    const manager = ctx.daemon.daemon.agentManager;
    await ctx.client.sendMessage(agent.id, "Respond with exactly: READY");
    expect((await ctx.client.waitForFinish(agent.id, 5_000)).status).toBe("idle");
    await manager.appendTimelineItem(agent.id, {
      type: "assistant_message",
      text: "当前宿主环境无独立子 ",
    });
    await manager.appendTimelineItem(agent.id, {
      type: "assistant_message",
      text: "Agent 创建接口",
    });
    await manager.appendTimelineItem(agent.id, { type: "user_message", text: "请核对第二笔订单" });
    await manager.appendTimelineItem(other.id, {
      type: "assistant_message",
      text: "其他会话的内容",
    });
    await manager.flush();

    const query = "当前宿主环境无独立子 Agent 创建接口";
    const active = await ctx.client.fetchAgentHistory({ search: query });
    expect(active.entries.map((entry) => entry.agent.id)).toEqual([agent.id]);
    expect(active.entries[0].agent.archivedAt).toBeNull();
    expect(active.entries[0]).not.toHaveProperty("content");
    expect(
      (await ctx.client.fetchAgentHistory({ search: "第二笔订单" })).entries.map(
        (entry) => entry.agent.id,
      ),
    ).toEqual([agent.id]);
    expect((await ctx.client.fetchAgentHistory({ search: "不存在的完整短句" })).entries).toEqual(
      [],
    );
    expect(
      (
        await ctx.client.fetchAgentHistory({
          search: query,
          filter: { projectKeys: ["another-project"] },
        })
      ).entries,
    ).toEqual([]);
    const database = openTestTimelineDatabase(path.join(ctx.daemon.paseoHome, "paseo.db"));
    const chunks = database.read((sql) =>
      sql.all<{ text_json: string }>(
        "SELECT t.text_json FROM timeline_text t JOIN timeline_scopes s ON s.id = t.scope_id " +
          "WHERE s.agent_id = ? AND s.subagent_id IS NULL ORDER BY t.seq",
        agent.id,
      ),
    );
    expect(chunks.map((chunk) => JSON.parse(chunk.text_json)).join("")).toContain(query);
    database.close();
    await ctx.client.archiveAgent(agent.id);
    const archived = await ctx.client.fetchAgentHistory({ search: query });
    expect(archived.entries.map((entry) => entry.agent.id)).toEqual([agent.id]);
    expect(archived.entries[0].agent.archivedAt).toBeTypeOf("string");
    console.info(
      JSON.stringify({
        verification: "session-content-search",
        daemonPort: ctx.daemon.port,
        activeAgentId: active.entries[0].agent.id,
        archivedAgentId: archived.entries[0].agent.id,
        physicalTextChunks: chunks.length,
        query,
      }),
    );
  } finally {
    await ctx.cleanup();
    rmSync(cwd, { recursive: true, force: true });
  }
}, 60_000);
