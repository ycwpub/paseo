import { expect, test, vi } from "vitest";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import { handleLarkUserCommandIncoming } from "./lark-user-command-ingress.js";

const config: LarkCommandConfig = {
  id: "command",
  identity: { type: "user", accountId: "account" },
  command: "c1",
  name: "Task",
  description: "Read",
  prompt: "",
  enabled: true,
  createdAt: "now",
  updatedAt: "now",
  target: { kind: "workspace", cwd: "/tmp", workspaceId: null, projectId: "project" },
};
const message = (content: string, fromId = "self", chatType = 1): LarkIncomingMessage => ({
  messageId: "message",
  chatId: "chat",
  type: 2,
  fromId,
  chatType,
  content,
  rootId: "root",
  parentId: "",
  threadId: "thread",
  position: 1,
  createTime: Date.now(),
  cid: "",
  atUserIds: [],
  atMe: false,
  raw: { fromType: 1 },
});
test.each([1, 2, 3])(
  "self command is exclusive in chat type %s, strips exact token and retains source",
  async (chatType) => {
    const execute = vi.fn(async () => {});
    const reply = vi.fn(async () => {});
    expect(
      await handleLarkUserCommandIncoming({
        accountId: "account",
        userId: "self",
        message: message(" /C1 request", "self", chatType),
        configs: [config],
        execute,
        reply,
      }),
    ).toBe(true);
    expect(execute).toHaveBeenCalledWith(
      config,
      expect.objectContaining({
        text: "request",
        openId: "self",
        chatId: "chat",
        threadId: "thread",
        rootMessageId: "root",
      }),
    );
    expect(reply).not.toHaveBeenCalled();
  },
);
test.each(["other", "", "same-name", "second-account"])(
  "slash from %s is silently consumed, including help and attachments",
  async (fromId) => {
    const execute = vi.fn(async () => {});
    const reply = vi.fn(async () => {});
    for (const content of ["/c1 request", "/help", "/c1", "/c1 I am self @self"]) {
      expect(
        await handleLarkUserCommandIncoming({
          accountId: "account",
          userId: "self",
          message: { ...message(content, fromId), raw: { fromType: 1, image: { key: "image" } } },
          configs: [config],
          execute,
          reply,
        }),
      ).toBe(true);
    }
    expect(execute).not.toHaveBeenCalled();
    expect(reply).not.toHaveBeenCalled();
  },
);
test("own help and empty body avoid model; unknown, disabled, deleted and cross-account commands consume", async () => {
  const execute = vi.fn(async () => {});
  const reply = vi.fn(async () => {});
  const handle = (
    content: string,
    configs = [config],
    raw: Record<string, unknown> = { fromType: 1 },
  ) =>
    handleLarkUserCommandIncoming({
      accountId: "account",
      userId: "self",
      message: { ...message(content), raw },
      configs,
      execute,
      reply,
    });
  await handle("/help");
  expect(reply).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("/c1"));
  await handle("/c1");
  expect(reply).toHaveBeenLastCalledWith(expect.anything(), expect.stringContaining("附件"));
  expect(execute).not.toHaveBeenCalled();
  for (const configs of [
    [config],
    [{ ...config, enabled: false }],
    [],
    [{ ...config, identity: { type: "user" as const, accountId: "else" } }],
  ])
    expect(await handle("/c10 request", configs)).toBe(true);
  await handle("/c1", [{ ...config, enabled: false }]);
  await handle("/c1", []);
  expect(execute).not.toHaveBeenCalled();
  expect(reply).toHaveBeenCalledTimes(2);
  expect(await handle("ordinary")).toBe(false);
  await handle("/c1 request", [config], { fromType: 2 });
  await handle("/help", [config], { status: 2 });
  await handle("/c1 request", [config], { cardStreaming: true });
  expect(execute).not.toHaveBeenCalled();
  expect(reply).toHaveBeenCalledTimes(2);
});
test("parses -review mode, strips the flag and forwards the review option", async () => {
  const execute = vi.fn(async () => {});
  const reply = vi.fn(async () => {});
  await handleLarkUserCommandIncoming({
    accountId: "account",
    userId: "self",
    message: message("/c1 -review 0 check logs"),
    configs: [config],
    execute,
    reply,
  });
  expect(execute).toHaveBeenCalledWith(config, expect.objectContaining({ text: "check logs" }), {
    kind: "mode",
    mode: 0,
  });
  expect(reply).not.toHaveBeenCalled();
});

test("bare -review uses mode 0 without consuming the request", async () => {
  const execute = vi.fn(async () => {});
  const reply = vi.fn(async () => {});
  await handleLarkUserCommandIncoming({
    accountId: "account",
    userId: "self",
    message: message("/c1 -review check logs"),
    configs: [config],
    execute,
    reply,
  });
  expect(execute).toHaveBeenCalledWith(config, expect.objectContaining({ text: "check logs" }), {
    kind: "mode",
    mode: 0,
  });
  expect(reply).not.toHaveBeenCalled();
});

test("-review 1/2 requires a configured reviewer model while -review off always works", async () => {
  const execute = vi.fn(async () => {});
  const reply = vi.fn(async () => {});
  const handle = (content: string, configs = [config]) =>
    handleLarkUserCommandIncoming({
      accountId: "account",
      userId: "self",
      message: message(content),
      configs,
      execute,
      reply,
    });
  await handle("/c1 -review 1 check");
  expect(execute).not.toHaveBeenCalled();
  expect(reply).toHaveBeenLastCalledWith(
    expect.anything(),
    expect.stringContaining("需要先为任务配置审核模型"),
  );
  const configured: LarkCommandConfig = {
    ...config,
    target: {
      ...config.target,
      review: { enabled: true, mode: 1, provider: "openai", model: "gpt-5" },
    },
  };
  await handle("/c1 -review 1 check", [configured]);
  expect(execute).toHaveBeenLastCalledWith(configured, expect.objectContaining({ text: "check" }), {
    kind: "mode",
    mode: 1,
  });
  await handle("/c1 -review off check", [configured]);
  expect(execute).toHaveBeenLastCalledWith(configured, expect.objectContaining({ text: "check" }), {
    kind: "disable",
  });
});

test("attachment-only self command is admitted without bot lookup", async () => {
  const execute = vi.fn(async () => {});
  const reply = vi.fn(async () => {});
  await handleLarkUserCommandIncoming({
    accountId: "account",
    userId: "self",
    message: {
      ...message("/c1"),
      raw: { fromType: 1, resources: [{ type: "file", key: "12345", name: "a.txt" }] },
    },
    configs: [config],
    execute,
    reply,
  });
  expect(execute).toHaveBeenCalledWith(
    config,
    expect.objectContaining({ text: "", resources: [expect.objectContaining({ key: "12345" })] }),
  );
  expect(reply).not.toHaveBeenCalled();
});
