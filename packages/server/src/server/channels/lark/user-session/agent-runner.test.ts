import { expect, it, vi } from "vitest";
import type { AgentManager } from "../../../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../../../agent/create-agent/create.js";
import { personalAgentRunner } from "./agent-runner.js";
import type { PersonalAgentInput } from "./runtime.js";

it("titles a personal substitute session from the original Lark message", async () => {
  const create = vi.fn(async () => ({ snapshot: { id: "agent-1" } }));
  const runAgent = vi.fn(async () => ({ finalText: "回答", canceled: false }));
  const runner = personalAgentRunner({
    createAgent: create as unknown as BoundCreateAgentCommand,
    manager: {
      getAgent: () => null,
      runAgent,
    } as unknown as AgentManager,
    resolve: (_mode, initialPrompt, labels) => ({
      provider: "claude",
      cwd: "/repo",
      workspaceId: null,
      model: null,
      modeId: null,
      thinkingOptionId: null,
      initialPrompt,
      labels,
    }),
  });

  await runner({
    mode: { id: "mode-1", name: "个人替身", triggerPrefix: "/ai", target: {} },
    task: {
      accountId: "account-1",
      message: {
        messageId: "m1",
        chatId: "c1",
        senderId: "u1",
        chatType: "private",
        content: "/ai 帮我查一下账单。谢谢",
        chatName: "张三",
        senderName: "李四",
        createTime: 1,
        position: 1,
        rootId: "",
        threadId: "",
        raw: {},
      },
      agentId: null,
    },
    prompt: "prompt",
    agentId: null,
  } as unknown as PersonalAgentInput);

  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "帮我查一下账单",
      workspaceTitle: "帮我查一下账单",
      config: expect.objectContaining({ title: "帮我查一下账单" }),
    }),
  );
});
