import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { nativeLarkConfigSchema, type NativeRecoveryCard } from "@getpaseo/plugin/server";
import {
  NativeLarkRejected,
  NativeWorkbenchLark,
  type NativeWorkbenchLarkDependencies,
} from "./native-notifications.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "native-lark-cases-"));
  homes.push(home);
  const binding = {
    botId: "b",
    appId: "app",
    chatId: "handover",
    agentId: "a",
    operatorOpenId: "ou_owner",
  };
  const bots = [{ id: "b", appId: "app", fingerprint: "v1", enabled: true, owners: ["ou_owner"] }];
  const record: NativeRecoveryCard = {
    id: "r",
    agentId: "a",
    turnId: "t",
    prompt: "Implement",
    interruptedAt: Date.now(),
    attempt: 0,
    status: "pending_confirm",
    reason: null,
  };
  const config = nativeLarkConfigSchema.parse({
    enabled: true,
    appId: "app",
    fallbackReceiveId: "ou_owner",
  });
  const send = vi.fn<NativeWorkbenchLarkDependencies["send"]>(async () => ({
    messageId: "message",
    chatId: "handover",
  }));
  const patch = vi.fn<NativeWorkbenchLarkDependencies["patch"]>(async () => undefined);
  const invoke = vi.fn<NativeWorkbenchLarkDependencies["invoke"]>(async () => ({
    records: [{ ...record, status: "dismissed" }],
  }));
  const dependencies = {
    binding: vi.fn<NativeWorkbenchLarkDependencies["binding"]>(async () => binding),
    bots: () => bots,
    source: vi.fn(async () => ({ source: "web", originalChatId: null as string | null })),
    send,
    patch,
    invoke,
  };
  const file = path.join(home, "receipts.json");
  const host = new NativeWorkbenchLark(file, dependencies);
  const action = () => {
    const card = JSON.parse(JSON.stringify(send.mock.calls[0]![1]));
    return {
      appId: "app",
      chatId: "handover",
      messageId: "message",
      userOpenId: "ou_owner",
      value: card.body.elements.at(-1).columns[0].elements[0].value,
      formValue: {},
    };
  };
  return { host, file, dependencies, bots, record, config, send, patch, invoke, action };
}

it.each([
  "bot",
  "app",
  "chat",
  "message",
  "nonce",
  "operator",
  "binding",
  "credentials",
  "disabled",
])("rejects forged or revoked %s authority before invoking recovery", async (field) => {
  const f = await fixture();
  await f.host.sync(f.config, [f.record]);
  const action = f.action();
  let bot = "b";
  if (field === "bot") bot = "another";
  if (field === "app") action.appId = "another";
  if (field === "chat") action.chatId = "another";
  if (field === "message") action.messageId = "another";
  if (field === "nonce") action.value.nonce = "another";
  if (field === "operator") action.userOpenId = "ou_another";
  if (field === "binding") f.dependencies.binding.mockResolvedValue(null);
  if (field === "credentials") f.bots[0]!.fingerprint = "v2";
  if (field === "disabled") f.bots[0]!.enabled = false;
  expect((await f.host.action(bot, action)).toast.type).toBe("error");
  expect(f.invoke).not.toHaveBeenCalled();
});

it("claims concurrent callbacks once and never reopens resolved buttons from stale snapshots", async () => {
  const f = await fixture();
  await f.host.sync(f.config, [f.record]);
  await Promise.all([f.host.action("b", f.action()), f.host.action("b", f.action())]);
  expect(f.invoke).toHaveBeenCalledTimes(1);
  expect(f.patch).toHaveBeenCalledTimes(1);
  await f.host.sync(f.config, [f.record]);
  expect(f.patch).toHaveBeenCalledTimes(1);
  const restored = new NativeWorkbenchLark(f.file, f.dependencies);
  await restored.sync(f.config, [f.record]);
  expect(f.patch).toHaveBeenCalledTimes(1);
});

it("updates a panel decision once and denies a stale card callback", async () => {
  const f = await fixture();
  await f.host.sync(f.config, [f.record]);
  const resolved = { ...f.record, status: "resumed" as const };
  await f.host.sync(f.config, [resolved]);
  await f.host.sync(f.config, [resolved]);
  expect(f.patch).toHaveBeenCalledTimes(1);
  await f.host.action("b", f.action());
  expect(f.invoke).not.toHaveBeenCalled();
});

it("persists a panel decision even when the external card patch fails", async () => {
  const f = await fixture();
  await f.host.sync(f.config, [f.record]);
  f.patch.mockRejectedValueOnce(new Error("lost patch acknowledgement"));
  await expect(f.host.sync(f.config, [{ ...f.record, status: "dismissed" }])).rejects.toThrow(
    "lost patch acknowledgement",
  );
  const restored = new NativeWorkbenchLark(f.file, f.dependencies);
  await restored.action("b", f.action());
  expect(f.invoke).not.toHaveBeenCalled();
  await restored.sync(f.config, [f.record]);
  expect(JSON.stringify(f.patch.mock.calls.at(-1)![2])).toContain("dismissed");
});

it("uses native application owner fallback without any handover binding", async () => {
  const f = await fixture();
  f.dependencies.binding.mockResolvedValue(null);
  f.bots[0]!.owners = [];
  const appOwner = vi.fn(async () => "ou_owner");
  const host = new NativeWorkbenchLark(f.file, { ...f.dependencies, appOwner });
  await host.sync({ ...f.config, fallbackReceiveId: "" }, [f.record]);
  expect(f.send.mock.calls[0]![0]).toMatchObject({
    route: "fallback",
    receiveId: "ou_owner",
    receiveIdType: "open_id",
  });
  expect((await host.action("b", f.action())).toast.type).toBe("success");
  expect(appOwner).toHaveBeenCalled();
});

it("supports an explicit fallback chat with native application-owner callback authority", async () => {
  const f = await fixture();
  f.dependencies.binding.mockResolvedValue(null);
  f.bots[0]!.owners = [];
  const host = new NativeWorkbenchLark(f.file, {
    ...f.dependencies,
    appOwner: async () => "ou_owner",
  });
  await host.sync({ ...f.config, mode: "chat", fallbackReceiveId: "fallback-chat" }, [f.record]);
  expect(f.send.mock.calls[0]![0]).toMatchObject({
    route: "fallback",
    receiveId: "fallback-chat",
    receiveIdType: "chat_id",
    operatorOpenId: "ou_owner",
  });
  expect((await host.action("b", f.action())).toast.type).toBe("success");
});

it("falls back only after explicit native rejection, persisting the successful target", async () => {
  const f = await fixture();
  f.send.mockRejectedValueOnce(new NativeLarkRejected("no permission"));
  await f.host.sync(f.config, [f.record]);
  expect(f.send).toHaveBeenCalledTimes(2);
  expect(f.send.mock.calls[1]![0]).toMatchObject({
    receiveId: "ou_owner",
    receiveIdType: "open_id",
  });
  await new NativeWorkbenchLark(f.file, f.dependencies).sync(f.config, [f.record]);
  expect(f.send).toHaveBeenCalledTimes(2);
});

it("does not repeat rejected targets when retrying card sync after all targets failed", async () => {
  const f = await fixture();
  f.send.mockRejectedValue(new NativeLarkRejected("no permission"));
  await f.host.sync(f.config, [f.record]);
  await new NativeWorkbenchLark(f.file, f.dependencies).sync(f.config, [f.record]);
  expect(f.send).toHaveBeenCalledTimes(2);
});

it("never falls back or replays an uncertain native send even after rehydration", async () => {
  const f = await fixture();
  f.send.mockRejectedValue(new Error("lost acknowledgement"));
  await f.host.sync(f.config, [f.record]);
  await new NativeWorkbenchLark(f.file, f.dependencies).sync(f.config, [f.record]);
  expect(f.send).toHaveBeenCalledTimes(1);
});

it("suppresses the original Lark chat but preserves the fallback and source badge", async () => {
  const f = await fixture();
  f.dependencies.source.mockResolvedValue({ source: "lark", originalChatId: "handover" });
  await f.host.notify(f.config, {
    id: "notification",
    agentId: "a",
    title: "Complete",
    text: "Summary",
    kind: "completed",
    origin: "normal",
    ask: false,
    urgent: false,
    batchCount: 2,
  });
  expect(f.send.mock.calls[0]![0]).toMatchObject({
    receiveId: "ou_owner",
    receiveIdType: "open_id",
  });
  expect(JSON.stringify(f.send.mock.calls[0]![1])).toContain("text_tag");
  expect(JSON.stringify(f.send.mock.calls[0]![1])).toContain("ou_owner");
});

it("uses native handover, persists cards, authenticates callbacks and updates once", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "native-lark-"));
  try {
    const binding = {
      botId: "b",
      appId: "app",
      chatId: "handover",
      agentId: "a",
      operatorOpenId: "ou_owner",
    };
    const send = vi.fn(async (_target: unknown, _card: Record<string, unknown>, _uuid: string) => ({
      messageId: "message",
      chatId: "handover",
    }));
    const patch = vi.fn(async () => undefined);
    const invoke = vi.fn(async () => ({ records: [{ ...record, status: "dismissed" }] }));
    const config = nativeLarkConfigSchema.parse({ enabled: true, appId: "app" });
    const record = {
      id: "r",
      agentId: "a",
      turnId: "t",
      prompt: "Implement",
      interruptedAt: Date.now(),
      attempt: 0,
      status: "pending_confirm" as const,
      reason: null,
    };
    const dependencies = {
      binding: async () => binding,
      bots: () => [
        { id: "b", appId: "app", fingerprint: "v1", enabled: true, owners: ["ou_owner"] },
      ],
      source: async () => ({ source: "web", originalChatId: null }),
      send,
      patch,
      invoke,
    };
    const file = path.join(home, "lark-native.json");
    const host = new NativeWorkbenchLark(file, dependencies);
    await host.sync(config, [record]);
    await host.sync(config, [record]);
    expect(send).toHaveBeenCalledTimes(1);
    const card = send.mock.calls[0]![1];
    expect(JSON.stringify(card)).toContain("ou_owner");
    const value = JSON.parse(JSON.stringify(card)).body.elements.at(-1).columns[0].elements[0]
      .value;
    const action = {
      appId: "app",
      chatId: "handover",
      messageId: "message",
      userOpenId: "ou_intruder",
      value,
      formValue: {},
    };
    expect((await host.action("b", action)).toast.type).toBe("error");
    expect(invoke).not.toHaveBeenCalled();
    const restored = new NativeWorkbenchLark(file, dependencies);
    expect((await restored.action("b", { ...action, userOpenId: "ou_owner" })).toast.type).toBe(
      "success",
    );
    expect(invoke).toHaveBeenCalledWith("agent-dock-workbench", "recovery.decide", {
      id: "r",
      action: "resume",
    });
    await restored.action("b", { ...action, userOpenId: "ou_owner" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(patch).toHaveBeenCalledTimes(1);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
