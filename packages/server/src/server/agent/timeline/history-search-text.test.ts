import { expect, it } from "vitest";
import type { AgentTimelineItem } from "../agent-sdk-types.js";
import { nextTestDatabasePath } from "../../test-utils/test-database-path.js";
import { AgentTimeline, type TimelineEntry } from "./index.js";
import { MemoryTimelineBackend } from "./internal/memory-backend.js";
import { SqliteTimelineBackend } from "./internal/sqlite-backend.js";
import { openTestTimelineDatabase } from "./testing.js";

const scope = { agentId: "agent" };
const entry = (item: AgentTimelineItem): TimelineEntry => ({
  item,
  timestamp: "2026-12-11T00:00:00Z",
});

it("reads saved conversation text across stream chunks without restoring an agent", async () => {
  const file = nextTestDatabasePath();
  const timeline = new AgentTimeline(new SqliteTimelineBackend(openTestTimelineDatabase(file)));
  await timeline.create(scope);
  for (const item of [
    { type: "user_message", text: "最初的问题" },
    { type: "assistant_message", text: "当前宿主环境无独立子 " },
    { type: "assistant_message", text: "Agent 创建接口" },
    { type: "user_message", text: "请核对第二笔订单" },
    {
      type: "tool_call",
      callId: "shell",
      name: "shell",
      status: "completed",
      error: null,
      detail: { type: "plain_text", label: "工具内的隐藏信息" },
    },
  ] satisfies AgentTimelineItem[]) {
    await timeline.append(scope, [entry(item)]);
  }
  await timeline.create(
    { agentId: "other" },
    {
      entries: [entry({ type: "assistant_message", text: "其他会话的内容" })],
    },
  );
  await timeline.create(
    { agentId: "agent", subagentId: "child" },
    {
      entries: [entry({ type: "assistant_message", text: "子 Agent 的内容" })],
    },
  );
  const stored = new AgentTimeline(new SqliteTimelineBackend(openTestTimelineDatabase(file)));
  expect(await stored.readSearchTexts(scope)).toEqual([
    "最初的问题",
    "当前宿主环境无独立子 Agent 创建接口",
    "请核对第二笔订单",
  ]);
  expect(await stored.readSearchTexts({ agentId: "missing" })).toEqual([]);
});

it.each(["memory", "sqlite"])("excludes retired messages from %s search text", async (kind) => {
  const backend =
    kind === "memory"
      ? new MemoryTimelineBackend()
      : new SqliteTimelineBackend(openTestTimelineDatabase());
  backend.create(scope, {
    entries: [
      entry({ type: "user_message", text: "保留的问题" }),
      entry({ type: "assistant_message", text: "保留的回答" }),
      entry({ type: "user_message", text: "已撤回的问题" }),
      entry({ type: "assistant_message", text: "已撤回的回答" }),
    ],
  });
  backend.retire(scope, { retireFromSeq: 3, selectChildren: () => [] });
  expect(await new AgentTimeline(backend).readSearchTexts(scope)).toEqual([
    "保留的问题",
    "保留的回答",
  ]);
});
