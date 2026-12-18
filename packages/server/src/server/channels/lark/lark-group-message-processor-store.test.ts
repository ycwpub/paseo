import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { LarkGroupMessageProcessorStore } from "./lark-group-message-processor-store.js";
import { LarkGroupMessageProcessorTaskStore } from "./lark-group-message-processor-task-store.js";

function createHome(): string {
  return mkdtempSync(path.join(os.tmpdir(), "paseo-lark-group-processor-"));
}

const processorInput = {
  name: "研发群自动答疑",
  enabled: true,
  botId: "bot-1",
  replyPrompt: "结合上下文回答问题",
  target: {
    kind: "workspace" as const,
    cwd: "/tmp/project",
    workspaceId: null,
    projectId: null,
  },
};

describe("Lark group message processor stores", () => {
  test("loads old fields into editable trees and persists removal across restart", async () => {
    const home = createHome();
    try {
      const store = await LarkGroupMessageProcessorStore.open(home);
      const created = await store.create(processorInput, "2026-12-12T00:00:00.000Z");
      const file = path.join(home, "channels", "lark-group-processors.json");
      const payload = JSON.parse(readFileSync(file, "utf8"));
      payload.processors[0].listenChats = ["oc-group"];
      payload.processors[0].triggerPrefix = "/work";
      writeFileSync(file, JSON.stringify(payload));
      const loaded = (await LarkGroupMessageProcessorStore.open(home)).get(created.id)!;
      expect(loaded.listenChats).toEqual([]);
      expect(loaded.triggerPrefix).toBe("");
      expect(JSON.stringify(loaded.audienceAllowTree)).toContain("result = value in");
      expect(JSON.stringify(loaded.messageAllowTree)).toContain("startswith");
      expect((await LarkGroupMessageProcessorStore.open(home)).get(created.id)).toEqual(loaded);
      const updated = await store.update(
        created.id,
        { ...loaded, audienceAllowTree: null, messageAllowTree: null },
        "2026-12-12T01:00:00.000Z",
      );
      expect(updated?.audienceAllowTree).toBeNull();
      expect(updated?.messageAllowTree).toBeNull();
      expect((await LarkGroupMessageProcessorStore.open(home)).get(created.id)).toEqual(updated);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  test("keeps each processor in place across toggles, edits and restart", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorStore.open(home);
    const processors = await Promise.all(
      [0, 1, 2].map(
        async (index) =>
          await store.create(
            { ...processorInput, name: `processor-${index}` },
            `2026-12-04T00:00:0${index}.000Z`,
          ),
      ),
    );
    const initial = store.list();
    const target = initial[1]!;
    expect(initial.map((processor) => processor.id)).toEqual(
      processors.toReversed().map((processor) => processor.id),
    );

    for (const [index, enabled] of [false, true, false].entries()) {
      await store.setEnabled(store.list()[1]!.id, enabled, `2026-12-04T01:00:0${index}.000Z`);
      expect(store.list()).toEqual(
        initial.map((processor) =>
          processor.id === target.id
            ? { ...processor, enabled, updatedAt: `2026-12-04T01:00:0${index}.000Z` }
            : processor,
        ),
      );
    }
    const edited = await store.update(
      target.id,
      { ...store.get(target.id)!, name: "edited" },
      "2026-12-04T02:00:00.000Z",
    );
    const expected = initial.map((processor) => (processor.id === target.id ? edited : processor));
    expect(store.list()).toEqual(expected);
    expect((await LarkGroupMessageProcessorStore.open(home)).list()).toEqual(expected);
  });

  test("persists processor defaults and state changes", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorStore.open(home);
    const created = await store.create(processorInput, "2026-10-13T00:00:00.000Z");

    const payload = JSON.parse(
      readFileSync(path.join(home, "channels", "lark-group-processors.json"), "utf8"),
    );
    expect(payload.processors[0]).not.toHaveProperty("source");
    expect(created).toMatchObject({
      name: "研发群自动答疑",
      realtime: { enabled: true, delaySeconds: 60 },
      scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60 },
      context: { previousMessageCount: 10, followingMessageCount: 10 },
    });
    expect((await store.setEnabled(created.id, false, "2026-10-13T00:01:00.000Z"))?.enabled).toBe(
      false,
    );
    expect((await LarkGroupMessageProcessorStore.open(home)).get(created.id)?.enabled).toBe(false);
    expect(created.audienceAllowRuleGroups).toBeUndefined();
  });

  test("preserves new rules across update and restart without changing legacy absence", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorStore.open(home);
    const created = await store.create(
      {
        ...processorInput,
        audienceAllowRuleGroups: [],
        audienceDenyRuleGroups: [],
        questionAllowlist: [{ id: "q", description: "支付问题" }],
        questionDenylist: [{ id: "d", description: "私人问题" }],
        activeTimeRanges: [
          {
            id: "t",
            weekdays: [1],
            startTime: "09:00",
            endTime: "18:00",
            timezone: "Asia/Shanghai",
          },
        ],
      },
      "2026-12-04T00:00:00Z",
    );
    await store.setEnabled(created.id, false, "2026-12-04T00:01:00Z");
    expect((await LarkGroupMessageProcessorStore.open(home)).get(created.id)).toMatchObject({
      enabled: false,
      audienceAllowRuleGroups: [],
      audienceDenyRuleGroups: [],
      questionAllowlist: [{ id: "q", description: "支付问题" }],
      questionDenylist: [{ id: "d", description: "私人问题" }],
      activeTimeRanges: created.activeTimeRanges,
    });
  });

  test("deduplicates tasks by processor and message across restarts", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorTaskStore.open(home);
    const task = await store.enqueue(
      {
        processorId: "processor-1",
        processorName: "研发群自动答疑",
        botId: "bot-1",
        source: "listener",
        chatId: "oc_research",
        chatName: "研发群",
        messageId: "om_1",
        senderOpenId: "ou_alice",
        senderName: "Alice",
        content: "如何排查失败？",
        scheduledAt: "2026-10-13T00:01:00.000Z",
      },
      "2026-10-13T00:00:00.000Z",
    );

    expect(store.hasMessage("processor-1", "om_1")).toBe(true);
    expect(
      (
        await (
          await LarkGroupMessageProcessorTaskStore.open(home)
        ).enqueue(
          {
            processorId: "processor-1",
            processorName: "研发群自动答疑",
            botId: "bot-1",
            source: "scan",
            chatId: "oc_research",
            chatName: "研发群",
            messageId: "om_1",
            senderOpenId: "ou_alice",
            senderName: "Alice",
            content: "如何排查失败？",
            scheduledAt: null,
          },
          "2026-10-13T00:02:00.000Z",
        )
      ).id,
    ).toBe(task.id);
    expect(
      JSON.parse(
        readFileSync(path.join(home, "channels", "lark-group-processor-tasks.json"), "utf8"),
      ).tasks,
    ).toHaveLength(1);
  });

  test("marks unfinished tasks failed after restart and supports retry", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorTaskStore.open(home);
    const task = await store.enqueue(
      {
        processorId: "processor-1",
        processorName: "研发群自动答疑",
        botId: "bot-1",
        source: "listener",
        chatId: "oc_research",
        chatName: "研发群",
        messageId: "om_1",
        senderOpenId: "ou_alice",
        senderName: "Alice",
        content: "如何排查失败？",
        scheduledAt: null,
      },
      "2026-10-13T00:00:00.000Z",
    );
    await store.markRunning(task.id, "2026-10-13T00:01:00.000Z");

    const restarted = await LarkGroupMessageProcessorTaskStore.open(home);
    expect(restarted.get(task.id)).toMatchObject({
      status: "failed",
      failureStage: "processing",
      error: "Paseo daemon 重启前任务未完成",
    });
    expect(await restarted.resetFailedForRetry([task.id], "2026-10-13T00:02:00.000Z")).toEqual([
      task.id,
    ]);
    expect(restarted.get(task.id)?.status).toBe("pending");
  });

  test("requires one provider for new candidate lists but tolerates legacy mixed lists", async () => {
    const home = createHome();
    const store = await LarkGroupMessageProcessorStore.open(home);
    const mixedModels = [
      { provider: "codex", model: "a", priority: 200 },
      { provider: "claude", model: "b", priority: 100 },
    ];
    await expect(
      store.create(
        { ...processorInput, target: { ...processorInput.target, models: mixedModels } },
        "2026-12-12T00:00:00.000Z",
      ),
    ).rejects.toThrow("同一 Provider");

    const created = await store.create(processorInput, "2026-12-12T00:00:00.000Z");
    const file = path.join(home, "channels", "lark-group-processors.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    payload.processors[0].target.models = mixedModels;
    writeFileSync(file, JSON.stringify(payload));

    const reopened = await LarkGroupMessageProcessorStore.open(home);
    const loaded = reopened.get(created.id)!;
    const updated = await reopened.update(
      created.id,
      { ...loaded, name: "改名后的群处理器" },
      "2026-12-12T01:00:00.000Z",
    );
    expect(updated?.name).toBe("改名后的群处理器");
    expect(updated?.target.models).toHaveLength(2);
  });

  test("records a scan failure as a visible failed task", async () => {
    const store = await LarkGroupMessageProcessorTaskStore.open(createHome());
    const task = await store.recordOperationalFailure(
      {
        processorId: "processor-1",
        processorName: "研发群自动答疑",
        botId: "bot-1",
        source: "scan",
        stage: "scan",
        chatId: "oc_research",
        chatName: "研发群",
        error: "飞书接口读取群消息失败",
      },
      "2026-10-13T00:00:00.000Z",
    );

    expect(task).toMatchObject({
      status: "failed",
      source: "scan",
      failureStage: "scan",
      chatName: "研发群",
      error: "飞书接口读取群消息失败",
    });
  });
});
