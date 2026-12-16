import { expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type {
  AgentPermissionResponse,
  AgentPermissionResult,
  AgentPromptInput,
  AgentStreamEvent,
} from "../../agent/agent-sdk-types.js";
import { respondToLarkPersonalQuestion } from "./lark-personal-question-response.js";

async function* emptyStream(): AsyncGenerator<AgentStreamEvent> {}

class PermissionManager {
  result: AgentPermissionResult | void;
  running = false;
  responses: AgentPermissionResponse[] = [];
  prompts: AgentPromptInput[] = [];
  replacements: AgentPromptInput[] = [];

  async respondToPermission(
    _agentId: string,
    _requestId: string,
    response: AgentPermissionResponse,
  ): Promise<AgentPermissionResult | void> {
    this.responses.push(response);
    return this.result;
  }

  getAgent() {
    return undefined;
  }

  hasInFlightRun() {
    return this.running;
  }

  async tryRunOutOfBand() {
    return false;
  }

  async reloadStalePluginSession() {}

  streamAgent(_agentId: string, prompt: AgentPromptInput) {
    this.prompts.push(prompt);
    return emptyStream();
  }

  async replaceAgentRun(_agentId: string, prompt: AgentPromptInput) {
    this.replacements.push(prompt);
    return emptyStream();
  }
}

test.each([false, true])("回答问题后续跑且不替换现有轮次，运行中=%s", async (running) => {
  const manager = new PermissionManager();
  manager.running = running;
  manager.result = { followUpPrompt: "Answers to your questions: 新建泳道" };
  const response: AgentPermissionResponse = {
    behavior: "allow",
    updatedInput: { answers: { scope: "新建泳道" } },
  };
  await respondToLarkPersonalQuestion({
    agentManager: manager,
    agentId: "agent-1",
    requestId: "question-1",
    response,
    logger: createTestLogger(),
  });
  expect(manager.responses).toEqual([response]);
  expect(manager.prompts).toEqual([manager.result.followUpPrompt]);
  expect(manager.replacements).toEqual([]);
});

test("没有续跑提示时只转发问题应答", async () => {
  const manager = new PermissionManager();
  const response: AgentPermissionResponse = { behavior: "deny", message: "跳过" };
  await respondToLarkPersonalQuestion({
    agentManager: manager,
    agentId: "agent-1",
    requestId: "question-1",
    response,
    logger: createTestLogger(),
  });
  expect(manager.responses).toEqual([response]);
  expect(manager.prompts).toEqual([]);
  expect(manager.replacements).toEqual([]);
});
