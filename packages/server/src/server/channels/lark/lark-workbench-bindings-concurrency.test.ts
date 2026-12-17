import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { bindWorkbenchConversation } from "./lark-workbench-bindings.js";
import { LarkWorkbenchStore } from "./lark-workbench-store.js";
import { LarkChannelService } from "./lark-channel-service.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";

const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "workbench-binding-concurrency-"));
  homes.push(home);
  const modes = await LarkSubstituteModeStore.open(home);
  const input = {
    accountId: "account",
    chatId: "10",
    settings: { substitute: { enabled: true, sendMode: "auto" as const } },
    modes,
    target: { kind: "workspace" as const, provider: "codex", cwd: home, workspaceId: null },
  };
  return { home, modes, input };
}

it("atomically upserts concurrent first bindings for the same account and chat", async () => {
  const { home, modes, input } = await setup();
  const [first, second] = await Promise.all([
    bindWorkbenchConversation(input),
    bindWorkbenchConversation(input),
  ]);
  expect(first.substituteModeId).toBe(second.substituteModeId);
  expect(modes.list()).toHaveLength(1);
  expect(modes.get(first.substituteModeId!)?.enabled).toBe(true);
  await bindWorkbenchConversation({
    ...input,
    settings: { ...second, substitute: { enabled: false } },
  });
  const reopened = await LarkSubstituteModeStore.open(home);
  expect(reopened.list()).toHaveLength(1);
  expect(reopened.list().every((mode) => !mode.enabled)).toBe(true);
});

it("disables every legacy duplicate but preserves other accounts and chats", async () => {
  const { home, modes, input } = await setup();
  const first = await bindWorkbenchConversation(input);
  const original = modes.get(first.substituteModeId!)!;
  const duplicate = await modes.create(original, new Date().toISOString());
  const otherAccount = await bindWorkbenchConversation({ ...input, accountId: "other" });
  const otherChat = await bindWorkbenchConversation({ ...input, chatId: "20" });
  await bindWorkbenchConversation({
    ...input,
    settings: { ...first, substitute: { enabled: false } },
  });
  const reopened = await LarkSubstituteModeStore.open(home);
  expect(reopened.get(original.id)?.enabled).toBe(false);
  expect(reopened.get(duplicate.id)?.enabled).toBe(false);
  expect(reopened.get(otherAccount.substituteModeId!)?.enabled).toBe(true);
  expect(reopened.get(otherChat.substituteModeId!)?.enabled).toBe(true);
});

it("keeps one active canonical binding and leaves ordinary modes independent", async () => {
  const { home, modes, input } = await setup();
  const first = await bindWorkbenchConversation(input);
  const duplicate = await modes.create(
    modes.get(first.substituteModeId!)!,
    new Date().toISOString(),
  );
  const next = await bindWorkbenchConversation({ ...input, settings: first });
  expect(modes.list().filter((mode) => mode.enabled)).toHaveLength(1);
  const active = modes.get(next.substituteModeId!)!;
  const orphan = modes.get(
    next.substituteModeId === duplicate.id ? first.substituteModeId! : duplicate.id,
  )!;
  const store = new LarkWorkbenchStore(home);
  await store.initialize();
  await store.configure({ accountId: input.accountId, enabled: true });
  await store.conversation({
    accountId: input.accountId,
    chatId: input.chatId,
    chatType: "private",
    name: "Private",
    settings: next,
  });
  const service = Object.assign(Object.create(LarkChannelService.prototype), {
    workbench: { store, allowsProcessing: (id: string) => store.config(id).enabled },
  });
  expect(service.workbenchAllowsMode(active)).toBe(true);
  expect(service.workbenchAllowsMode(orphan)).toBe(false);
  await store.configure({ accountId: input.accountId, enabled: false });
  expect(service.workbenchAllowsMode(active)).toBe(false);
  expect(service.workbenchAllowsMode({ ...active, id: "ordinary", name: "Ordinary" })).toBe(true);
});

it.each(["account-disabled", "conversation-disabled", "unbound"] as const)(
  "fences an enabled orphan mode from new-message admission and delivery when %s",
  async (state) => {
    const { home, modes, input } = await setup();
    const first = await bindWorkbenchConversation(input);
    const orphan = await modes.create(
      modes.get(first.substituteModeId!)!,
      new Date().toISOString(),
    );
    const store = new LarkWorkbenchStore(home);
    await store.initialize();
    await store.configure({ accountId: input.accountId, enabled: state !== "account-disabled" });
    if (state !== "unbound")
      await store.conversation({
        accountId: input.accountId,
        chatId: input.chatId,
        chatType: "private",
        name: "Private",
        settings: { ...first, substitute: { enabled: state !== "conversation-disabled" } },
      });
    const capture = vi.fn();
    const service = Object.assign(Object.create(LarkChannelService.prototype), {
      substituteModeStore: modes,
      workbench: { store, allowsProcessing: (id: string) => store.config(id).enabled },
      captureTaskIdentity: capture,
      requireTaskIdentity: vi.fn(),
    });
    expect(service.workbenchAllowsMode(orphan)).toBe(false);
    const event = personalTaskEvent({
      messageId: "new-message",
      chatId: input.chatId,
      chatType: 1,
      type: 2,
      fromId: "2",
      content: "new question",
      rootId: "",
      parentId: "",
      threadId: "",
      createTime: Date.now(),
      position: 1,
      cid: "",
      atUserIds: [],
      atMe: false,
      raw: {},
    });
    expect(await service.admitIdentitySubstitute(orphan, event, "listener")).toBe(false);
    expect(capture).not.toHaveBeenCalled();
    expect(() =>
      service.assertIdentityTaskDelivery("substitute", {
        id: "old-task",
        configurationSnapshot: orphan,
        identity: { read: orphan.readIdentity, reply: orphan.replyIdentity },
      }),
    ).toThrow("工作台");
  },
);
