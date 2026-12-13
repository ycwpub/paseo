import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import {
  handleLarkCommandSessionRequest,
  isLarkCommandSessionRequest,
} from "./lark-command-session-handler.js";

const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "command-session-"));
  homes.push(home);
  const changed = vi.fn();
  const runtime = new LarkCommandRuntime({
    store: await LarkCommandStore.open(home),
    validate: async () => {},
    changed,
    run: async () => {
      throw new Error("unexpected");
    },
    cancel: async () => {},
    reply: async () => null,
  });
  const config = {
    name: "Task",
    description: "",
    command: "c1",
    enabled: true,
    botId: "bot",
    prompt: "",
    target: {
      kind: "workspace" as const,
      provider: "claude",
      model: "model",
      cwd: "/repo",
      workspaceId: null,
      projectId: "project",
    },
  };
  const messages: SessionOutboundMessage[] = [];
  const emit = (message: SessionOutboundMessage) => {
    messages.push(message);
  };
  return { runtime, changed, config, messages, emit };
}
test("RPC CRUD returns authoritative lists and errors without optimistic mutation", async () => {
  const h = await fixture();
  await handleLarkCommandSessionRequest(
    { type: "channel.lark.command.create.request", requestId: "create", config: h.config },
    h.runtime,
    h.emit,
  );
  const saved = h.runtime.store.list()[0]!;
  expect(h.messages.at(-1)).toMatchObject({
    type: "channel.lark.command.create.response",
    payload: { requestId: "create", configs: [saved], config: saved, error: null },
  });
  await handleLarkCommandSessionRequest(
    { type: "channel.lark.command.create.request", requestId: "duplicate", config: h.config },
    h.runtime,
    h.emit,
  );
  expect(h.messages.at(-1)).toMatchObject({
    payload: { configs: [saved], config: null, error: expect.any(String) },
  });
  await handleLarkCommandSessionRequest(
    {
      type: "channel.lark.command.update.request",
      requestId: "update",
      id: saved.id,
      config: { enabled: false },
    },
    h.runtime,
    h.emit,
  );
  expect(h.messages.at(-1)).toMatchObject({
    payload: { configs: [expect.objectContaining({ enabled: false })], error: null },
  });
  await handleLarkCommandSessionRequest(
    { type: "channel.lark.command.delete.request", requestId: "delete", id: saved.id },
    h.runtime,
    h.emit,
  );
  expect(h.messages.at(-1)).toMatchObject({ payload: { configs: [], deleted: true, error: null } });
  expect(h.changed).toHaveBeenCalledTimes(3);
});
test("RPC pause/delete use owned cancellation and return authoritative filtered history", async () => {
  const h = await fixture();
  const config = await h.runtime.create(h.config);
  const execution = await h.runtime.store.createExecution(
    {
      configId: config.id,
      messageId: "m",
      request: "q",
      attachments: [],
      chatId: "chat",
      chatName: null,
      rootId: null,
      threadId: null,
      senderOpenId: "user",
      senderName: null,
    },
    new Date().toISOString(),
  );
  const mutate = vi.spyOn(h.runtime, "mutateExecutions");
  await handleLarkCommandSessionRequest(
    {
      type: "channel.lark.command.execution.pause.request",
      requestId: "pause",
      configId: config.id,
      executionIds: [execution.id],
    },
    h.runtime,
    h.emit,
  );
  expect(mutate).toHaveBeenCalledWith("pause", {
    configId: config.id,
    executionIds: [execution.id],
  });
  expect(h.messages.at(-1)).toMatchObject({
    payload: {
      pausedExecutionIds: [execution.id],
      executions: [expect.objectContaining({ status: "paused" })],
      error: null,
    },
  });
  await handleLarkCommandSessionRequest(
    {
      type: "channel.lark.command.execution.delete.request",
      requestId: "delete",
      executionIds: [execution.id],
    },
    h.runtime,
    h.emit,
  );
  expect(h.messages.at(-1)).toMatchObject({
    payload: { deletedExecutionIds: [execution.id], executions: [], error: null },
  });
});
test("missing runtime responds explicitly and routes only registered command requests", async () => {
  const h = await fixture();
  expect(
    isLarkCommandSessionRequest({ type: "channel.lark.command.list.request", requestId: "list" }),
  ).toBe(true);
  expect(
    isLarkCommandSessionRequest({ type: "channel.lark.get_status.request", requestId: "status" }),
  ).toBe(false);
  await handleLarkCommandSessionRequest(
    {
      type: "channel.lark.command.execution.pause.request",
      requestId: "missing",
      executionIds: ["one"],
    },
    null,
    h.emit,
  );
  expect(h.messages.at(-1)).toMatchObject({
    payload: {
      requestId: "missing",
      executions: [],
      pausedExecutionIds: [],
      error: expect.any(String),
    },
  });
});
