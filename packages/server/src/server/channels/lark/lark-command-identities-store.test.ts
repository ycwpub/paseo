import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";

const homes: string[] = [];
const now = "2026-12-14T00:00:00.000Z";
const input: LarkCommandConfigCreateInput = {
  name: "Task",
  description: "",
  enabled: false,
  command: "/C1",
  prompt: "",
  identity: { type: "user", accountId: "one" },
  target: { kind: "workspace", cwd: "/repo", workspaceId: null, projectId: "project" },
};
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-identities-"));
  homes.push(home);
  return { home, store: await LarkCommandStore.open(home) };
}
test("same command is unique per identity, including disabled users and legacy bots, across reload", async () => {
  const { home, store } = await fixture();
  await store.create(input, now);
  await store.create({ ...input, identity: { type: "user", accountId: "two" } }, now);
  await store.create({ ...input, identity: undefined, botId: "bot" }, now);
  const reopened = await LarkCommandStore.open(home);
  expect(reopened.list()).toHaveLength(3);
  expect(reopened.list().map((c) => c.command)).toEqual(["c1", "c1", "c1"]);
  await expect(reopened.create({ ...input, command: "c1" }, now)).rejects.toMatchObject({
    reason: "duplicate_command",
  });
  await expect(
    reopened.create({ ...input, identity: { type: "bot", botId: "bot" } }, now),
  ).rejects.toMatchObject({ reason: "duplicate_command" });
});
test.each([
  { ...input, botId: "bot" },
  { ...input, botId: "bot", identity: { type: "bot" as const, botId: "other" } },
  { ...input, identity: undefined },
])("rejects absent and contradictory identities", async (value) => {
  const { store } = await fixture();
  await expect(store.create(value, now)).rejects.toThrow(/身份/u);
});
test("identity execution filters and dedup use identity/config/message and retain snapshots", async () => {
  const { home, store } = await fixture();
  const first = await store.create(input, now);
  const second = await store.create({ ...input, command: "c2" }, now);
  const source = {
    messageId: "message",
    request: "body",
    attachments: [],
    chatId: "123",
    chatName: null,
    rootId: null,
    threadId: null,
    senderOpenId: "42",
    senderName: null,
  };
  await store.admitExecution({ ...source, configId: first.id }, now, first);
  await store.admitExecution({ ...source, configId: second.id }, now, second);
  expect(store.listExecutions({ identity: input.identity })).toHaveLength(2);
  expect(store.listExecutions({ identity: { type: "user", accountId: "two" } })).toEqual([]);
  await store.update(first.id, { target: { ...first.target, model: "changed" } }, now);
  await store.delete(second.id);
  const reopened = await LarkCommandStore.open(home);
  expect(reopened.listExecutions()).toHaveLength(2);
  expect(reopened.listExecutions()[0]?.configurationSnapshot.target.model).toBeUndefined();
  expect(await reopened.admitExecution({ ...source, configId: first.id }, now, first)).toBeNull();
});
