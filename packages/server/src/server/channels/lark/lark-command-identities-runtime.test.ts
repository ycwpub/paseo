import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { LarkCommandRuntime, type LarkCommandRuntimeOptions } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { effectiveLarkCommandConfig } from "./lark-command-config.js";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
const input: LarkCommandConfigCreateInput = {
  botId: "bot",
  command: "c1",
  name: "Task",
  description: "",
  prompt: "",
  enabled: true,
  targetMode: "inherit",
  target: { kind: "workspace", cwd: "/old", workspaceId: null, projectId: "old" },
};
const event = (id: string): NormalizedLarkMessageEvent => ({
  eventId: id,
  messageId: id,
  chatId: "chat",
  chatType: "p2p",
  rootMessageId: null,
  threadId: null,
  openId: "self",
  unionId: null,
  displayName: "self",
  topicName: "",
  text: "request",
  createTime: Date.now(),
});
test("new inherited admissions use current bot values while queued work and list replies stay frozen", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-runtime-identities-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  let model = "first";
  const resolveConfig = vi.fn(async (config) =>
    effectiveLarkCommandConfig(config, {
      ...config,
      target: { ...config.target, model, cwd: "/current", projectId: "project" },
      replyMode: "direct",
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    }),
  );
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const calls: string[] = [];
  const reply = vi.fn<LarkCommandRuntimeOptions["reply"]>(async () => "sent");
  const runtime = new LarkCommandRuntime({
    store,
    validate: async () => {},
    changed: () => {},
    resolveConfig,
    run: async ({ execution }) => {
      calls.push(execution.configurationSnapshot.target.model!);
      if (calls.length === 1) await waiting;
      return { agentId: "agent", text: "answer" };
    },
    cancel: async () => {},
    reply,
  });
  await runtime.initialize();
  const config = await runtime.create(input);
  const first = runtime.execute(config, event("one"));
  await vi.waitFor(() => expect(calls).toEqual(["first"]));
  model = "second";
  const second = runtime.execute(config, event("two"));
  await vi.waitFor(() => expect(store.listExecutions()).toHaveLength(2));
  model = "third";
  release();
  await Promise.all([first, second]);
  expect(calls).toEqual(["first", "second"]);
  expect(reply.mock.calls[0]?.[0].configurationSnapshot).toMatchObject({
    replyMode: "direct",
    autoDeleteAgent: true,
    autoArchiveDays: 0,
  });
  expect((await runtime.listConfigs())[0]?.target.model).toBe("third");
  expect(
    store
      .listExecutions()
      .map((e) => e.configurationSnapshot.target.model)
      .sort(),
  ).toEqual(["first", "second"]);
});
test("disabled or forged user admissions never create executions or call model/reply", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-runtime-guard-"));
  homes.push(home);
  const store = await LarkCommandStore.open(home);
  const run = vi.fn(async () => ({ agentId: "agent", text: "answer" }));
  const reply = vi.fn(async () => "sent");
  const runtime = new LarkCommandRuntime({
    store,
    validate: async () => {},
    changed: () => {},
    run,
    reply,
    cancel: async () => {},
    captureIdentity: (config) => ({
      read: config.identity!,
      reply: config.identity!,
      configUpdatedAt: config.updatedAt,
      readUserId: "self",
      replyUserId: "self",
      readAccountVersion: 1,
      replyAccountVersion: 1,
      readRegion: "feishu",
      replyRegion: "feishu",
    }),
    verifyIdentity: (execution) => {
      if (execution.senderOpenId !== "self") throw new Error("本人身份不匹配");
    },
  });
  await runtime.initialize();
  const config = await runtime.create({
    ...input,
    botId: undefined,
    identity: { type: "user", accountId: "account" },
    targetMode: "custom",
    enabled: false,
  });
  await runtime.execute(config, event("disabled"));
  await runtime.update(config.id, { enabled: true });
  await runtime.execute({ ...config, enabled: true }, { ...event("forged"), openId: "other" });
  expect(store.listExecutions()).toEqual([]);
  expect(run).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
});
