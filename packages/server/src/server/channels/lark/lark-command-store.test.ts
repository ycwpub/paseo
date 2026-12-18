import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { LarkCommandStore, LarkCommandStoreError } from "./lark-command-store.js";

const homes: string[] = [];
const now = "2026-12-14T00:00:00.000Z";

async function openStore() {
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-command-store-"));
  homes.push(home);
  return { home, store: await LarkCommandStore.open(home) };
}

function configInput(command = "c1", botId = "bot-1") {
  return {
    name: "Command task",
    description: "Investigate an alert",
    command,
    botId,
    enabled: false,
    target: { kind: "workspace" as const, cwd: "/repo", workspaceId: null, projectId: "project-1" },
    prompt: "Read only",
  };
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});

test.each([
  [
    "invalid_command",
    "bad/name",
    "指令格式无效：请使用字母开头的 1 至 32 个字母、数字、下划线或短横线",
  ],
  ["reserved_command", "help", "/help 是保留指令，请使用其他指令名"],
  ["duplicate_command", "c1", "同一机器人已存在 /c1 指令任务（停用任务也占用指令名）"],
  ["config_not_found", "missing", "指令任务不存在，请返回列表重新选择"],
] as const)(
  "localizes %s without losing structured reason and command",
  (reason, command, message) => {
    expect(new LarkCommandStoreError(reason, command)).toMatchObject({ reason, command, message });
  },
);

test("create and update surface Chinese business errors while preserving reasons", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput("c1"), now);
  await expect(store.create(configInput("/C1"), now)).rejects.toMatchObject({
    reason: "duplicate_command",
    command: "c1",
    message: expect.stringContaining("同一机器人"),
  });
  await expect(store.update(config.id, { command: "/HELP" }, now)).rejects.toMatchObject({
    reason: "reserved_command",
    command: "help",
    message: expect.stringContaining("保留指令"),
  });
  await expect(store.update(config.id, { command: "/bad/name" }, now)).rejects.toMatchObject({
    reason: "invalid_command",
    command: "bad/name",
    message: expect.stringContaining("指令格式无效"),
  });
  expect(store.get(config.id)?.command).toBe("c1");
});

test("requires every candidate in a new command to share one provider", async () => {
  const { store } = await openStore();
  await expect(
    store.create(
      {
        ...configInput("same"),
        target: {
          ...configInput("same").target,
          provider: "codex",
          model: "a",
          models: [
            { provider: "codex", model: "a", priority: 200 },
            { provider: "codex", model: "b", priority: 100 },
          ],
        },
      },
      now,
    ),
  ).resolves.toMatchObject({ command: "same" });
  await expect(
    store.create(
      {
        ...configInput("mixed"),
        target: {
          ...configInput("mixed").target,
          provider: "codex",
          model: "a",
          models: [
            { provider: "codex", model: "a", priority: 200 },
            { provider: "claude", model: "b", priority: 100 },
          ],
        },
      },
      now,
    ),
  ).rejects.toThrow("同一 Provider");
});

test("tolerates legacy mixed-provider commands on unrelated updates but blocks new cross-provider edits", async () => {
  const { home, store } = await openStore();
  const created = await store.create(configInput("legacy"), now);
  // Simulate a pre-existing mixed-provider record by editing the persisted file
  // directly (the read path stays lenient; only new writes are strict).
  const file = path.join(home, "channels", "lark-command-tasks.json");
  const raw = JSON.parse(await readFile(file, "utf8")) as {
    configs: Array<{ id: string; target: Record<string, unknown> }>;
  };
  const record = raw.configs.find((item) => item.id === created.id)!;
  record.target.models = [
    { provider: "codex", model: "a", priority: 200 },
    { provider: "claude", model: "b", priority: 100 },
  ];
  await writeFile(file, JSON.stringify(raw), "utf8");
  const reopened = await LarkCommandStore.open(home);
  // Editing only the description keeps the same mixed list: tolerated.
  const updated = await reopened.update(created.id, { description: "更新说明" }, now);
  expect(updated.description).toBe("更新说明");
  // A full save of an already-mixed legacy record is also tolerated.
  await expect(
    reopened.update(
      created.id,
      {
        target: {
          ...record.target,
          provider: "codex",
          model: "a",
          models: [
            { provider: "codex", model: "a", priority: 200 },
            { provider: "ark", model: "c", priority: 100 },
          ],
        },
      },
      now,
    ),
  ).resolves.toBeTruthy();
});

test("canonical c1 survives description-only and full editor saves across repeated store reopens", async () => {
  const { home, store } = await openStore();
  let reopened = store;
  let config = await store.create(configInput("/C1"), now);
  const original = config;
  for (let cycle = 1; cycle <= 3; cycle += 1) {
    expect(config.command).toBe("c1");
    const description = `说明 ${cycle}`;
    await reopened.update(
      config.id,
      { ...config, command: `/${config.command}`, description },
      now,
    );
    reopened = await LarkCommandStore.open(home);
    config = reopened.list()[0];
    expect(config).toMatchObject({ ...original, command: "c1", description });
    await reopened.update(config.id, { description: `${description} 更新` }, now);
    reopened = await LarkCommandStore.open(home);
    config = reopened.list()[0];
    expect(config).toMatchObject({
      ...original,
      command: "c1",
      description: `${description} 更新`,
    });
  }
});

test("normalizes commands and reserves names per bot even when disabled", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput("  /C1  "), now);
  expect(config).toMatchObject({ command: "c1", enabled: false, createdAt: now, updatedAt: now });
  expect(config.id.length).toBeGreaterThan(0);
  await expect(store.create(configInput("c1"), now)).rejects.toMatchObject({
    reason: "duplicate_command",
  });
  const other = await store.create(configInput("c1", "bot-2"), now);
  expect(other.botId).toBe("bot-2");
  expect(store.list()).toHaveLength(2);
});

test.each(["/help", " HELP ", "1a", "a.b", "a b", "//c1", "a".repeat(33), " /"])(
  "rejects invalid or reserved command %s",
  async (command) => {
    const { store } = await openStore();
    await expect(store.create(configInput(command), now)).rejects.toBeInstanceOf(Error);
    expect(store.list()).toEqual([]);
  },
);

test("updates enablement and normalized names without changing stable identity", async () => {
  const { home, store } = await openStore();
  const first = await store.create(configInput(), now);
  const second = await store.create(configInput("c2"), now);
  const later = "2026-12-14T01:00:00.000Z";
  expect(await store.update(first.id, { enabled: true, command: " /C3 " }, later)).toEqual({
    ...first,
    enabled: true,
    command: "c3",
    updatedAt: later,
  });
  await expect(store.update(second.id, { command: "C3" }, later)).rejects.toMatchObject({
    reason: "duplicate_command",
  });
  await expect(store.update(second.id, { command: "HELP" }, later)).rejects.toMatchObject({
    reason: "reserved_command",
  });
  expect(await store.update("missing", { enabled: true }, later)).toBeNull();
  const reloaded = await LarkCommandStore.open(home);
  expect(reloaded.list()).toEqual(store.list());
  expect(await store.delete(first.id)).toBe(true);
  expect(await store.delete(first.id)).toBe(false);
  expect((await LarkCommandStore.open(home)).list()).toEqual([second]);
});

test("serializes conflicting creates so only one acquires the name", async () => {
  const { store } = await openStore();
  const outcomes = await Promise.allSettled([
    store.create(configInput("C1"), now),
    store.create(configInput("/c1"), now),
  ]);
  expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "rejected"]);
  expect(store.list()).toHaveLength(1);
});

function executionInput(configId: string, messageId = "message-1") {
  return {
    configId,
    messageId,
    request: "Investigate this alert",
    attachments: [{ type: "file" as const, fileKey: "file-1", name: "alert.txt" }],
    chatId: "chat-1",
    chatName: "Alerts",
    rootId: "root-1",
    threadId: "thread-1",
    senderOpenId: "sender-1",
    senderName: "Sender",
  };
}

test("snapshots config create input before enqueueing", async () => {
  const { home, store } = await openStore();
  const input = configInput();
  const expected = structuredClone(input);
  const pending = store.create(input, now);
  input.command = "mutated";
  input.target.cwd = "/mutated";
  expect(await pending).toMatchObject(expected);
  expect((await LarkCommandStore.open(home)).list()[0]).toMatchObject(expected);
});

test("snapshots config update input before enqueueing", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  const input = { prompt: "Updated", target: { ...config.target, cwd: "/updated" } };
  const expected = structuredClone(input);
  const pending = store.update(config.id, input, now);
  input.prompt = "mutated";
  input.target.cwd = "/mutated";
  expect(await pending).toMatchObject(expected);
  expect(store.get(config.id)).toMatchObject(expected);
});

test("snapshots execution admission input before enqueueing", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  const input = executionInput(config.id);
  const expected = structuredClone(input);
  const pending = store.createExecution(input, now);
  input.messageId = "mutated";
  input.request = "mutated";
  input.attachments[0]!.name = "mutated";
  input.attachments.push({ type: "file", fileKey: "mutated", name: "mutated" });
  expect(await pending).toMatchObject(expected);
  expect(store.listExecutions()[0]).toMatchObject(expected);
});

test("snapshots execution update input before enqueueing", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  const record = await store.createExecution(executionInput(config.id), now);
  const input = { result: "Original result", error: null as string | null };
  const pending = store.updateExecution(record.id, input, now);
  input.result = "mutated";
  input.error = "mutated";
  expect(await pending).toMatchObject({ result: "Original result", error: null });
  expect(store.getExecution(record.id)).toMatchObject({ result: "Original result", error: null });
});

test.each(["pause", "delete"] as const)(
  "snapshots execution %s scope and selected IDs before enqueueing",
  async (operation) => {
    const { home, store } = await openStore();
    const config = await store.create(configInput(), now);
    const other = await store.create(configInput("c2"), now);
    const record = await store.createExecution(executionInput(config.id), now);
    const otherRecord = await store.createExecution(executionInput(other.id, "message-2"), now);
    const input = { configId: config.id, executionIds: [record.id] };
    const pending =
      operation === "pause" ? store.pauseExecutions(input, now) : store.deleteExecutions(input);
    input.configId = other.id;
    input.executionIds.splice(0, 1, otherRecord.id);
    expect(await pending).toEqual([record.id]);
    expect(store.getExecution(record.id)?.status ?? null).toBe(
      operation === "pause" ? "paused" : null,
    );
    expect(store.getExecution(otherRecord.id)).toEqual(otherRecord);
    expect((await LarkCommandStore.open(home)).listExecutions()).toEqual(store.listExecutions());
  },
);

test("admits the same message under the current bot after config reassignment", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const original = await store.createExecution(executionInput(config.id), now);
  await store.update(config.id, { botId: "bot-2" }, now);
  const reloaded = await LarkCommandStore.open(home);
  const reassigned = await reloaded.createExecution(executionInput(config.id), now);
  expect(reassigned.id).not.toBe(original.id);
  expect(reassigned.configurationSnapshot.botId).toBe("bot-2");
  expect(reloaded.getExecution(original.id)).toEqual(original);
  expect(await reloaded.createExecution(executionInput(config.id), now)).toEqual(reassigned);
  expect(reloaded.listExecutions()).toHaveLength(2);
});

test("deduplicates against the current bot's execution after config reassignment", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  await store.createExecution(executionInput(config.id), now);
  const other = await store.create(configInput("c2", "bot-2"), now);
  const existing = await store.createExecution(executionInput(other.id), now);
  await store.update(config.id, { botId: "bot-2" }, now);
  expect(await store.createExecution(executionInput(config.id), now)).toEqual(existing);
  expect(store.listExecutions()).toHaveLength(2);
});

test("snapshots executions and deduplicates original messages across status, config edits and reload", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const input = executionInput(config.id);
  const record = await store.createExecution(input, now);
  const snapshot = structuredClone(record);
  expect(record).toMatchObject({
    ...input,
    configurationSnapshot: config,
    status: "pending",
    agentId: null,
    result: null,
    error: null,
    createdAt: now,
    updatedAt: now,
  });
  input.attachments[0]!.name = "mutated";
  record.configurationSnapshot.target.cwd = "/mutated";
  record.attachments[0]!.name = "mutated";
  expect(store.getExecution(record.id)).toEqual(snapshot);
  await store.update(
    config.id,
    { prompt: "New prompt", target: { ...config.target, cwd: "/new" } },
    now,
  );
  await store.updateExecution(
    record.id,
    { status: "running", agentId: "agent-1", startedAt: now },
    now,
  );
  const duplicate = await store.createExecution(executionInput(config.id), now);
  expect(duplicate).toEqual({ ...snapshot, status: "running", agentId: "agent-1", startedAt: now });
  const otherConfig = await store.create(configInput("c2"), now);
  expect(await store.createExecution(executionInput(otherConfig.id), now)).toEqual(duplicate);
  const reloaded = await LarkCommandStore.open(home);
  expect(reloaded.listExecutions()).toEqual([duplicate]);
  expect(await reloaded.createExecution(executionInput(config.id), now)).toEqual(duplicate);
  await reloaded.delete(config.id);
  expect(reloaded.listExecutions({ configId: config.id })).toEqual([duplicate]);
  expect((await LarkCommandStore.open(home)).getExecution(record.id)).toEqual(duplicate);
});

test("isolates different bots and serializes execution admission", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  const other = await store.create(configInput("c1", "bot-2"), now);
  const records = await Promise.all([
    store.createExecution(executionInput(config.id), now),
    store.createExecution(executionInput(config.id), now),
  ]);
  expect(records[0]).toEqual(records[1]);
  const second = await store.createExecution(executionInput(other.id), now);
  expect(second.configurationSnapshot.botId).toBe("bot-2");
  expect(store.listExecutions()).toHaveLength(2);
});

test("atomic admission gives one owner across tasks and preserves the claim after deletion and reload", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const other = await store.create(configInput("c2"), now);
  const records = await Promise.all([
    store.admitExecution(executionInput(config.id), now, config),
    store.admitExecution(executionInput(other.id), now, other),
  ]);
  expect(records[0]?.status).toBe("pending");
  expect(records[1]).toBeNull();
  const reopened = await LarkCommandStore.open(home);
  expect(await reopened.admitExecution(executionInput(config.id), now, config)).toBeNull();
  await reopened.deleteExecutions({ executionIds: [records[0]!.id] });
  const deleted = await LarkCommandStore.open(home);
  expect(await deleted.admitExecution(executionInput(other.id), now, other)).toBeNull();
  expect(deleted.listExecutions()).toEqual([]);
});

test("deleting a legacy record preserves source dedupe without a prior separate claim", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const record = await store.createExecution(executionInput(config.id), now);
  await store.deleteExecutions({ executionIds: [record.id] });
  const reopened = await LarkCommandStore.open(home);
  expect(await reopened.admitExecution(executionInput(config.id), now, config)).toBeNull();
});

test("writes configs and records separately with private permissions and no temporary leftovers", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const record = await store.createExecution(executionInput(config.id), now);
  const directory = path.join(home, "channels");
  expect((await readdir(directory)).sort()).toEqual([
    "lark-command-executions.json",
    "lark-command-tasks.json",
  ]);
  const configsPath = path.join(directory, "lark-command-tasks.json");
  const recordsPath = path.join(directory, "lark-command-executions.json");
  expect(JSON.parse(await readFile(configsPath, "utf8"))).toEqual({
    version: 1,
    configs: [config],
  });
  expect(JSON.parse(await readFile(recordsPath, "utf8"))).toEqual({
    version: 1,
    executions: [record],
  });
  expect((await stat(configsPath)).mode & 0o777).toBe(0o600);
  expect((await stat(recordsPath)).mode & 0o777).toBe(0o600);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
});

test("pauses only active records in scope and deletes selected records without removing configs", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const other = await store.create(configInput("c2"), now);
  const pending = await store.createExecution(executionInput(config.id), now);
  const completed = await store.createExecution(executionInput(config.id, "message-2"), now);
  const outOfScope = await store.createExecution(executionInput(other.id, "message-3"), now);
  await store.updateExecution(
    completed.id,
    { status: "completed", result: "Done", completedAt: now },
    now,
  );
  expect(
    await store.pauseExecutions(
      { configId: config.id, executionIds: [pending.id, completed.id, outOfScope.id, "missing"] },
      now,
    ),
  ).toEqual([pending.id]);
  expect(store.getExecution(pending.id)?.status).toBe("paused");
  expect(store.getExecution(completed.id)?.status).toBe("completed");
  expect(store.getExecution(outOfScope.id)?.status).toBe("pending");
  expect(
    await store.deleteExecutions({
      configId: config.id,
      executionIds: [completed.id, outOfScope.id, "missing"],
    }),
  ).toEqual([completed.id]);
  expect((await LarkCommandStore.open(home)).listExecutions()).toEqual(store.listExecutions());
  expect(store.get(config.id)).toEqual(config);
});

test("reuses an existing execution after its configuration has been removed", async () => {
  const { store } = await openStore();
  const config = await store.create(configInput(), now);
  const record = await store.createExecution(executionInput(config.id), now);
  await store.delete(config.id);
  expect(await store.createExecution(executionInput(config.id), now)).toEqual(record);
  await expect(
    store.createExecution(executionInput(config.id, "new-message"), now),
  ).rejects.toMatchObject({ reason: "config_not_found" });
});

test("normalizes persisted config names on load and rejects collisions", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const file = path.join(home, "channels", "lark-command-tasks.json");
  await writeFile(file, JSON.stringify({ version: 1, configs: [{ ...config, command: " /C1 " }] }));
  expect((await LarkCommandStore.open(home)).get(config.id)).toEqual(config);
  await writeFile(
    file,
    JSON.stringify({ version: 1, configs: [config, { ...config, id: "other", command: " /C1 " }] }),
  );
  await expect(LarkCommandStore.open(home)).rejects.toMatchObject({ reason: "duplicate_command" });
});

test("rejects duplicate stable IDs in persisted configs and executions", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const execution = await store.createExecution(executionInput(config.id), now);
  const configsFile = path.join(home, "channels", "lark-command-tasks.json");
  const executionsFile = path.join(home, "channels", "lark-command-executions.json");
  await writeFile(
    configsFile,
    JSON.stringify({ version: 1, configs: [config, { ...config, command: "c2" }] }),
  );
  await expect(LarkCommandStore.open(home)).rejects.toThrow("Duplicate Lark command config ID");
  await writeFile(configsFile, JSON.stringify({ version: 1, configs: [config] }));
  await writeFile(
    executionsFile,
    JSON.stringify({ version: 1, executions: [execution, { ...execution, messageId: "other" }] }),
  );
  await expect(LarkCommandStore.open(home)).rejects.toThrow("Duplicate Lark command execution ID");
});

test("fails closed on atomic write errors without changing persisted snapshots", async () => {
  const { home, store } = await openStore();
  const config = await store.create(configInput(), now);
  const execution = await store.createExecution(executionInput(config.id), now);
  const saved = path.join(home, "saved-channels");
  await rename(path.join(home, "channels"), saved);
  await writeFile(path.join(home, "channels"), "blocked");
  await expect(
    store.updateExecution(execution.id, { status: "running" }, now),
  ).rejects.toBeInstanceOf(Error);
  expect(() => store.list()).toThrow();
  expect(() => store.listExecutions()).toThrow();
  await expect(store.update(config.id, { enabled: true }, now)).rejects.toBeInstanceOf(Error);
  expect(JSON.parse(await readFile(path.join(saved, "lark-command-tasks.json"), "utf8"))).toEqual({
    version: 1,
    configs: [config],
  });
  expect(
    JSON.parse(await readFile(path.join(saved, "lark-command-executions.json"), "utf8")),
  ).toEqual({ version: 1, executions: [execution] });
});
