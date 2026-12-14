import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";

test("duplicate create and rename errors describe the selected personal or bot identity", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-spec-duplicate-"));
  try {
    const store = await LarkCommandStore.open(home);
    const now = new Date().toISOString();
    const input = {
      command: "c1",
      name: "Task",
      description: "",
      prompt: "",
      enabled: false,
      target: { kind: "workspace" as const, cwd: home, projectId: "project", workspaceId: null },
    };
    const user = { ...input, identity: { type: "user" as const, accountId: "personal" } };
    const bot = { ...input, botId: "bot" };
    await store.create(user, now);
    await expect(store.create(user, now)).rejects.toThrow(
      "同一个人账号已存在 /c1 指令任务（停用任务也占用指令名）",
    );
    const other = await store.create({ ...user, command: "c2" }, now);
    await expect(store.update(other.id, { command: "c1" }, now)).rejects.toThrow(
      "同一个人账号已存在 /c1 指令任务（停用任务也占用指令名）",
    );
    await store.create(bot, now);
    await expect(
      store.create({ ...input, identity: { type: "bot", botId: "bot" } }, now),
    ).rejects.toThrow("同一机器人已存在 /c1 指令任务（停用任务也占用指令名）");
    expect(store.list()).toHaveLength(3);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
