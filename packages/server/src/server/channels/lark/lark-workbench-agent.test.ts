import { expect, it, vi } from "vitest";
import pino from "pino";
import type { AgentStorage } from "../../agent/agent-storage.js";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../../agent/create-agent/create.js";
import type { LarkCommandNativeTarget } from "./lark-command-native-runner.js";
import type { LarkWorkbenchMessage } from "@getpaseo/protocol/channel/lark/workbench-types";
import { workbenchAgentRunner } from "./lark-workbench-agent.js";

it("creates a real Project Agent and applies model changes on a same-scope linked Agent", async () => {
  const scope = JSON.stringify(["account", "chat", "thread", "project"]);
  const create = vi.fn(async () => ({ snapshot: { id: "agent" } }));
  const runAgent = vi.fn(async () => {});
  const setAgentModel = vi.fn(async () => {});
  const manager = {
    getAgent: () => ({
      id: "agent",
      workspaceId: "workspace",
      provider: "claude",
      config: { model: "old" },
      labels: {
        channel: "lark-workbench",
        "lark.userAccountId": "account",
        "lark.chatId": "chat",
        "lark.workbenchScope": scope,
      },
    }),
    runAgent,
    setAgentModel,
  } as unknown as AgentManager;
  const runner = workbenchAgentRunner({
    manager,
    storage: { get: async () => manager.getAgent("agent") } as unknown as AgentStorage,
    logger: pino({ level: "silent" }),
    getWorkspace: async () => ({ projectId: "project" }),
    onError: vi.fn(),
    createAgent: create as unknown as BoundCreateAgentCommand,
    target: async () => ({
      kind: "workspace",
      provider: "claude",
      model: "new",
      cwd: "/project",
      workspaceId: "workspace",
    }),
    resolve: (_target, initialPrompt, labels) =>
      ({
        provider: "claude",
        model: "new",
        cwd: "/project",
        initialPrompt,
        labels,
      }) as LarkCommandNativeTarget,
  });
  const onAgent = vi.fn(async () => {});
  const input = {
    accountId: "account",
    chatId: "chat",
    threadId: "thread",
    projectId: "project",
    messageIds: ["source"],
    kind: "summary" as const,
    prompt: "Summarize",
    messages: [],
    onAgent,
  };
  expect(await runner(input)).toEqual({ agentId: "agent" });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: "mcp",
      projectId: "project",
      labels: expect.objectContaining({ "lark.workbenchScope": scope }),
    }),
  );
  expect(runAgent).toHaveBeenCalledWith("agent", expect.stringContaining("source"));
  await runner({ ...input, agentId: "agent" });
  expect(setAgentModel).toHaveBeenCalledWith("agent", "new", { expectedProvider: "claude" });
});

it("awaits JSON matter summaries from a dedicated summary Agent label", async () => {
  const create = vi.fn(async () => ({ snapshot: { id: "summary-agent" } }));
  const runAgent = vi.fn(async () => ({ finalText: '{"action":"final","summary":"总结"}' }));
  const manager = {
    runAgent,
    appendTimelineItem: vi.fn(async () => ({})),
  } as unknown as AgentManager;
  const runner = workbenchAgentRunner({
    manager,
    storage: { get: async () => null } as unknown as AgentStorage,
    logger: pino({ level: "silent" }),
    getWorkspace: async () => ({ projectId: "project" }),
    onError: vi.fn(),
    createAgent: create as unknown as BoundCreateAgentCommand,
    target: async () => ({
      kind: "workspace",
      provider: "claude",
      cwd: "/project",
      workspaceId: "workspace",
    }),
    resolve: (_target, initialPrompt, labels) =>
      ({
        provider: "claude",
        cwd: "/project",
        initialPrompt,
        labels,
      }) as LarkCommandNativeTarget,
  });
  const result = await runner({
    accountId: "account",
    chatId: "chat",
    threadId: "",
    projectId: "project",
    messageIds: ["source"],
    kind: "matter",
    awaitResult: true,
    prompt: "Return JSON",
    messages: [],
    onAgent: vi.fn(async () => {}),
  });
  expect(result).toEqual({
    agentId: "summary-agent",
    summary: '{"action":"final","summary":"总结"}',
  });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      labels: expect.objectContaining({ "lark.workbenchKind": "matter-summary" }),
      background: false,
      config: expect.objectContaining({
        systemPrompt: expect.stringContaining("Return only the requested JSON"),
      }),
    }),
  );
  await runner({
    accountId: "account",
    chatId: "chat",
    threadId: "",
    projectId: "project",
    messageIds: ["source"],
    kind: "matter",
    background: true,
    awaitResult: true,
    prompt: "Return JSON",
    messages: [],
    onAgent: vi.fn(async () => {}),
  });
  expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ background: true }));
});

function storedRunner() {
  const record = {
    id: "persisted",
    workspaceId: "workspace",
    provider: "claude",
    config: {},
    background: undefined as boolean | undefined,
    labels: {
      channel: "lark-workbench",
      "lark.userAccountId": "a",
      "lark.chatId": "c",
      "lark.workbenchScope": JSON.stringify(["a", "c", "", "project"]),
    },
  };
  let live: typeof record | undefined;
  const createAgent = vi.fn(async () => ({ snapshot: { id: "replacement" } }));
  const manager = {
    getAgent: () => live,
    getRegisteredProviderIds: () => ["claude"],
    createAgentFromRecord: vi.fn(async () => (live = record)),
    runAgent: vi.fn(async () => {}),
    appendTimelineItem: vi.fn(async () => ({})),
    closeAgent: vi.fn(async () => {}),
  };
  const storage = { get: vi.fn(async () => record as typeof record | null) };
  const runner = workbenchAgentRunner({
    manager: manager as unknown as AgentManager,
    storage: storage as unknown as AgentStorage,
    logger: pino({ level: "silent" }),
    getWorkspace: async (id: string) => ({ projectId: id === "workspace" ? "project" : "other" }),
    createAgent: createAgent as unknown as BoundCreateAgentCommand,
    target: async () => ({
      kind: "workspace",
      provider: "claude",
      cwd: "/project",
      workspaceId: "workspace",
    }),
    resolve: (_target, initialPrompt) =>
      ({ provider: "claude", cwd: "/project", initialPrompt }) as LarkCommandNativeTarget,
    onError: vi.fn(),
  });
  const input = {
    accountId: "a",
    chatId: "c",
    projectId: "project",
    messageIds: [],
    kind: "summary" as const,
    prompt: "Summarize",
    messages: [],
    agentId: "persisted",
    onAgent: vi.fn(async () => {}),
  };
  return { record, manager, storage, runner, input, createAgent };
}

it("loads a persisted same-scope binding after daemon restart", async () => {
  const s = storedRunner();
  expect(await s.runner(s.input)).toEqual({ agentId: "persisted" });
  expect(s.manager.createAgentFromRecord).toHaveBeenCalledWith("persisted");
});

it("rejects labels that match scope but conceal a different actual Project", async () => {
  const s = storedRunner();
  s.record.workspaceId = "other-workspace";
  await s.manager.createAgentFromRecord();
  s.manager.createAgentFromRecord.mockClear();
  await expect(s.runner(s.input)).rejects.toThrow(/Project/);
  expect(s.manager.createAgentFromRecord).not.toHaveBeenCalled();
  expect(s.manager.runAgent).not.toHaveBeenCalled();
});

it("replaces a bound matter summary Agent when background visibility differs", async () => {
  const s = storedRunner();
  Object.assign(s.record.labels, { "lark.workbenchKind": "matter-summary" });
  s.manager.runAgent.mockResolvedValue({ finalText: '{"action":"final","summary":"总结"}' });
  const onAgent = vi.fn(async () => {});
  const result = await s.runner({
    ...s.input,
    kind: "matter",
    background: true,
    awaitResult: true,
    onAgent,
  });
  expect(result).toEqual({
    agentId: "replacement",
    summary: '{"action":"final","summary":"总结"}',
  });
  expect(s.createAgent).toHaveBeenCalledWith(expect.objectContaining({ background: true }));
  expect(onAgent).toHaveBeenCalledWith("replacement");
  expect(s.manager.runAgent).toHaveBeenCalledWith("replacement", expect.stringContaining("source"));
});

it("reuses a bound matter summary Agent when background visibility matches", async () => {
  const s = storedRunner();
  Object.assign(s.record.labels, { "lark.workbenchKind": "matter-summary" });
  s.record.background = true;
  await s.manager.createAgentFromRecord();
  const onAgent = vi.fn(async () => {});
  expect(await s.runner({ ...s.input, kind: "matter", background: true, onAgent })).toEqual({
    agentId: "persisted",
  });
  expect(s.createAgent).not.toHaveBeenCalled();
  expect(onAgent).toHaveBeenCalledWith("persisted");
});

it("invalidates deleted bindings even while an Agent remains in memory", async () => {
  const s = storedRunner();
  await s.manager.createAgentFromRecord();
  await s.runner(s.input);
  s.storage.get.mockResolvedValue(null);
  await expect(s.runner(s.input)).rejects.toThrow(/不可用|删除/);
  expect(s.manager.runAgent).toHaveBeenCalledTimes(1);
});

it("continues a linked matter-handle Agent when sending a reply instruction", async () => {
  const s = storedRunner();
  Object.assign(s.record.labels, { "lark.workbenchKind": "matter-handle" });
  expect(await s.runner({ ...s.input, kind: "reply", prompt: "确认执行" })).toEqual({
    agentId: "persisted",
  });
  expect(s.manager.runAgent).toHaveBeenCalledWith("persisted", expect.stringContaining("确认执行"));
});

it("persists admission failures in the linked Agent timeline", async () => {
  const s = storedRunner();
  await s.manager.createAgentFromRecord();
  s.manager.runAgent.mockRejectedValue(new Error("admission rejected"));
  expect(await s.runner(s.input)).toEqual({ agentId: "persisted" });
  await vi.waitFor(() =>
    expect(s.manager.appendTimelineItem).toHaveBeenCalledWith(
      "persisted",
      expect.objectContaining({
        type: "assistant_message",
        text: expect.stringContaining("admission rejected"),
      }),
    ),
  );
});

it("preserves model scenario routing labels when creating and reusing a workbench Agent", async () => {
  const route = JSON.stringify({
    models: [
      { provider: "codex", model: "primary", priority: 10 },
      { provider: "codex", model: "fallback", priority: 100 },
    ],
    provider: "codex",
    model: "primary",
    cwd: "/project",
  });
  const scope = JSON.stringify(["account", "chat", "", "project"]);
  const create = vi.fn(async () => ({ snapshot: { id: "new-agent" } }));
  const setLabels = vi.fn(async () => {});
  const runAgent = vi.fn(async () => {});
  const record = {
    id: "agent",
    workspaceId: "workspace",
    provider: "codex",
    config: { model: "primary" },
    labels: {
      channel: "lark-workbench",
      "lark.userAccountId": "account",
      "lark.chatId": "chat",
      "lark.workbenchScope": scope,
    },
  };
  const manager = {
    getAgent: () => record,
    runAgent,
    setLabels,
  } as unknown as AgentManager;
  const runner = workbenchAgentRunner({
    manager,
    storage: { get: async () => record } as unknown as AgentStorage,
    logger: pino({ level: "silent" }),
    getWorkspace: async () => ({ projectId: "project" }),
    onError: vi.fn(),
    createAgent: create as unknown as BoundCreateAgentCommand,
    target: async () => ({
      kind: "workspace",
      provider: "codex",
      model: "primary",
      cwd: "/project",
      workspaceId: "workspace",
    }),
    resolve: (_target, initialPrompt, labels) =>
      ({
        provider: "codex",
        model: "primary",
        cwd: "/project",
        initialPrompt,
        labels: { ...labels, "lark.modelRouting": route },
      }) as LarkCommandNativeTarget,
  });
  const input = {
    accountId: "account",
    chatId: "chat",
    threadId: "",
    projectId: "project",
    messageIds: ["source"],
    kind: "reply" as const,
    prompt: "确认执行",
    messages: [],
    onAgent: vi.fn(async () => {}),
  };
  expect(await runner(input)).toEqual({ agentId: "new-agent" });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      labels: expect.objectContaining({
        "lark.workbenchScope": scope,
        "lark.modelRouting": route,
      }),
    }),
  );
  expect(await runner({ ...input, agentId: "agent" })).toEqual({ agentId: "agent" });
  expect(setLabels).toHaveBeenCalledWith(
    "agent",
    expect.objectContaining({
      "lark.workbenchScope": scope,
      "lark.modelRouting": route,
    }),
  );
  expect(runAgent).toHaveBeenCalledTimes(2);
});

it("tags the personal assistant agent and appends related untrusted context", async () => {
  const create = vi.fn(async () => ({ snapshot: { id: "assistant-agent" } }));
  const runAgent = vi.fn(async () => ({ finalText: "ok" }));
  const manager = {
    runAgent,
    appendTimelineItem: vi.fn(async () => ({})),
  } as unknown as AgentManager;
  let targetAssistantId: string | undefined;
  const runner = workbenchAgentRunner({
    manager,
    storage: { get: async () => null } as unknown as AgentStorage,
    logger: pino({ level: "silent" }),
    getWorkspace: async () => ({ projectId: "project" }),
    onError: vi.fn(),
    createAgent: create as unknown as BoundCreateAgentCommand,
    target: async (input) => {
      targetAssistantId = input.assistantId;
      return {
        kind: "assistant",
        assistantId: "assistant-1",
        provider: "claude",
        model: "model",
        cwd: "/project",
        workspaceId: "workspace",
      };
    },
    resolve: (_target, initialPrompt, labels) =>
      ({
        provider: "claude",
        model: "model",
        cwd: "/project",
        initialPrompt,
        labels,
      }) as LarkCommandNativeTarget,
  });
  const result = await runner({
    accountId: "account",
    chatId: "assistant:account",
    projectId: "project",
    messageIds: ["m1"],
    kind: "assistant",
    assistantId: "assistant-1",
    assistantName: "飞书助理",
    awaitResult: true,
    prompt: "Return JSON",
    messages: [
      {
        messageId: "m1",
        chatId: "chat",
        senderId: "user-1",
        content: "source message",
        createTime: 1,
        deleted: false,
      } as LarkWorkbenchMessage,
    ],
    contextMessages: [
      {
        messageId: "m2",
        chatId: "chat-2",
        senderId: "user-2",
        content: "关联背景",
        createTime: 2,
        deleted: false,
      } as LarkWorkbenchMessage,
    ],
    onAgent: vi.fn(async () => {}),
  });
  expect(targetAssistantId).toBe("assistant-1");
  expect(result).toEqual({ agentId: "assistant-agent", summary: "ok" });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      labels: expect.objectContaining({
        assistantId: "assistant-1",
        assistantName: "飞书助理",
        "lark.workbenchKind": "assistant",
      }),
      config: expect.objectContaining({
        systemPrompt: expect.stringContaining("read-only personal Lark workbench assistant"),
      }),
    }),
  );
  const prompt = runAgent.mock.calls[0]![1] as string;
  expect(prompt).toContain("Related context messages");
  expect(prompt).toContain("关联背景");
});
