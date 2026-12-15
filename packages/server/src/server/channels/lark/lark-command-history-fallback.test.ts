import { test, expect, vi } from "vitest";
import { prepareLarkCommandHistory } from "./lark-command-history.js";
import type {
  LarkInvocationContextStore,
  LarkInvocationContext,
  LarkInvocationInput,
} from "./lark-invocation-context.js";
import { isLarkHistoryAuthorizationFailure } from "./lark-invocation-history.js";
import { LarkInvocationHistoryReader } from "./lark-invocation-history.js";

test("initial prompt history cursor continues through the CLI selection contract", async () => {
  const context = {
    invocationId: "c6109d28-ecf8-4c55-8a9e-1f54e7efb300",
    messageId: "source",
    chatId: "chat",
    threadId: "topic",
    rootMessageId: null,
    beforeTime: 1000,
    historyBotId: "bot",
    historyScope: "topic",
  };
  const transport = {
    list: vi.fn(async () => ({ items: [], nextToken: "next-page" })),
    get: async () => null,
    resource: async () => {
      throw new Error();
    },
  };
  const prompt = await prepareLarkCommandHistory({
    run: {
      execution: {
        configurationSnapshot: { identity: { type: "bot", botId: "bot" } },
        command: "ai",
        messageId: "source",
        chatId: "chat",
      },
      event: { messageId: "source", chatId: "chat" },
      admission: { wait: async (p: Promise<unknown>) => p, assertActive() {} },
    },
    agentId: "agent",
    prompt: "question",
    contexts: {
      getCurrentLarkInvocationContext: () => context,
      appendPrompt: (text: string) => text,
    },
    identities: { verify: async () => {} },
    botHistory: () => transport,
  } as unknown as Parameters<typeof prepareLarkCommandHistory>[0]);
  const history = JSON.parse(
    prompt.match(/<lark_command_history>\n([^\n]+)\n<\/lark_command_history>/u)![1],
  );
  const reader = new LarkInvocationHistoryReader(context as never, transport, { scope: "topic" });
  await reader.index({ cursor: history.nextCursor });
  expect(transport.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ token: "next-page", beforeTime: 1000 }),
  );
});

test("personal initial history uses native opaque group cursors for CLI continuation", async () => {
  let context!: LarkInvocationContext;
  const transport = {
    list: vi.fn(async () => ({ items: [], nextToken: "opaque-native-page" })),
    get: async () => null,
    resource: async () => {
      throw new Error();
    },
  };
  const prompt = await prepareLarkCommandHistory({
    run: {
      execution: {
        id: "e",
        configurationSnapshot: {
          identity: { type: "user", accountId: "account" },
          target: { cwd: "/tmp" },
        },
        command: "ai",
        messageId: "source",
        chatId: "chat",
      },
      event: { messageId: "source", chatId: "chat" },
      admission: { wait: async (p: Promise<unknown>) => p, assertActive() {} },
    },
    agentId: "agent",
    prompt: "question",
    contexts: {
      getCurrentLarkInvocationContext: () => null,
      create: async (input: LarkInvocationInput) => ({
        ...input,
        invocationId: "c6109d28-ecf8-4c55-8a9e-1f54e7efb300",
        historyScope: "chat",
      }),
      bind: async (input: LarkInvocationContext) => {
        context = input;
        return input;
      },
      appendPrompt: (text: string) => text,
    },
    identities: {
      verify: async () => {},
      personalHistory: async () => ({
        source: { fromId: "owner", messageId: "source", chatId: "chat", createTime: 1000 },
        scope: { threadId: null, rootMessageId: null, parentMessageId: null },
        defaultScope: "group",
        agentTransport: transport,
        transport: {
          list: async () => {
            throw new Error("legacy cursor must not be used");
          },
        },
      }),
    },
    botHistory: () => {
      throw new Error("wrong identity");
    },
  } as unknown as Parameters<typeof prepareLarkCommandHistory>[0]);
  const history = JSON.parse(
    prompt.match(/<lark_command_history>\n([^\n]+)\n<\/lark_command_history>/u)![1],
  );
  await new LarkInvocationHistoryReader(context, transport, { scope: "group" }).index({
    cursor: history.nextCursor,
  });
  expect(transport.list).toHaveBeenLastCalledWith(
    expect.objectContaining({ token: "opaque-native-page", beforeTime: 1000000, scope: "group" }),
  );
});

test.each([
  { code: "LARK_GATEWAY_HTTP", message: "飞书网关请求失败：HTTP 401" },
  { code: "LARK_GATEWAY_HTTP", message: "飞书网关请求失败：HTTP 403" },
  { code: "LARK_TICKET_FAILED", message: "expired" },
  { code: "LARK_GATEWAY_STATUS", message: "business failure" },
])("native authorization failures cannot be treated as missing history: %j", (error) => {
  expect(isLarkHistoryAuthorizationFailure(error)).toBe(true);
});

test("transport timeouts and gateway server errors may use autonomous fallback", () => {
  expect(isLarkHistoryAuthorizationFailure(new Error("timeout"))).toBe(false);
  expect(
    isLarkHistoryAuthorizationFailure({ code: "LARK_GATEWAY_HTTP", message: "HTTP 503" }),
  ).toBe(false);
});

test("initial pre-read failure keeps a bound invocation and permits agent retrieval", async () => {
  const context = {
    messageId: "source",
    chatId: "chat",
    historyBotId: "bot",
    historyScope: "topic",
    rootMessageId: null,
  };
  const verify = vi.fn(async () => {});
  const admission = { wait: async (p: Promise<unknown>) => p, assertActive: vi.fn() };
  const result = await prepareLarkCommandHistory({
    run: {
      execution: {
        configurationSnapshot: { identity: { type: "bot", botId: "bot" } },
        command: "ai",
        messageId: "source",
        chatId: "chat",
      },
      event: { messageId: "source", chatId: "chat" },
      admission,
    },
    agentId: "agent",
    prompt: "question",
    contexts: {
      getCurrentLarkInvocationContext: () => context,
      appendPrompt: (prompt: string) => `${prompt}\n--invocation bound`,
    } as unknown as LarkInvocationContextStore,
    identities: { verify },
    botHistory: () => ({
      list: async () => {
        throw new Error("network timeout with secret");
      },
      get: async () => null,
      resource: async () => {
        throw new Error();
      },
    }),
  } as unknown as Parameters<typeof prepareLarkCommandHistory>[0]);
  expect(result).toContain("history_preload_unavailable");
  expect(result).toContain("--invocation bound");
  expect(result).not.toContain("secret");
  expect(verify).toHaveBeenCalled();
});
