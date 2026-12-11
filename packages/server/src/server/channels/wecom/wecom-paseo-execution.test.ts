import { describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWecomPaseoExecution } from "./wecom-paseo-execution.js";

function fixture(paseoHome = "/tmp/wecom-test-home") {
  const manager = {
    getAgent: vi.fn().mockReturnValue({ id: "agent-1", lifecycle: "idle" }),
    getPendingPermissions: vi.fn().mockReturnValue([]),
    streamAgent: vi.fn().mockImplementation(async function* () {
      yield {
        type: "timeline",
        provider: "codex",
        turnId: "turn-1",
        item: { type: "assistant_message", text: "回答" },
      };
      yield { type: "turn_completed", provider: "codex", turnId: "turn-1" };
    }),
    cancelAgentRun: vi.fn().mockResolvedValue({ status: "settled" }),
    respondToPermission: vi.fn().mockResolvedValue(undefined),
  };
  const validateAgentConfiguration = vi.fn().mockResolvedValue([]);
  const createAgent = vi.fn().mockResolvedValue({ snapshot: { id: "agent-1" } });
  const getStoredAgent = vi.fn().mockResolvedValue(null);
  const getProject = vi.fn().mockResolvedValue(null);
  const ensureLoaded = vi.fn().mockResolvedValue(undefined);
  const execution = createWecomPaseoExecution({
    paseoHome,
    manager,
    validateAgentConfiguration,
    createAgent,
    getStoredAgent,
    getProject,
    ensureLoaded,
  });
  return {
    execution,
    manager,
    validateAgentConfiguration,
    createAgent,
    getStoredAgent,
    getProject,
  };
}

describe("企业微信 Paseo 执行适配", () => {
  it("validates and forwards mode/thinking without unattended execution", async () => {
    const context = fixture();
    const options = await context.execution.validate({
      cwd: "/tmp",
      provider: "codex",
      modeId: "ask",
      thinkingOptionId: "high",
    });
    expect(context.validateAgentConfiguration).toHaveBeenCalledWith(
      expect.objectContaining({ modeId: "ask", thinkingOptionId: "high" }),
    );
    await context.execution.create(options, {
      botId: "bot",
      userId: "user",
      conversationId: "chat",
      chatType: "single",
    });
    expect(context.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        background: false,
        config: expect.objectContaining({ modeId: "ask", thinkingOptionId: "high" }),
      }),
    );
  });
  it("逻辑 Project 使用主机托管目录，拒绝客户端传入其他目录", async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), "wecom-logical-project-"));
    try {
      const directory = path.join(home, "projects", "project-1");
      await mkdir(directory, { recursive: true });
      const context = fixture(home);
      context.getProject.mockResolvedValue({ rootPath: null, archivedAt: null });
      const options = await context.execution.validate({
        projectId: "project-1",
        provider: "codex",
        cwd: directory,
      });
      expect(options.cwd).toBe(directory);
      expect(context.validateAgentConfiguration).toHaveBeenCalledWith({
        provider: "codex",
        cwd: directory,
      });
      await expect(
        context.execution.validate({ projectId: "project-1", provider: "codex", cwd: home }),
      ).rejects.toThrow("wecom_project_directory_mismatch");
      expect(context.createAgent).not.toHaveBeenCalled();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("先检查 Project 和模型配置，不启动 Agent", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "wecom-execution-"));
    try {
      const context = fixture();
      context.getProject.mockResolvedValue({ rootPath: directory, archivedAt: null });
      const options = await context.execution.validate({
        projectId: "project-1",
        provider: "codex",
      });
      expect(options.cwd).toBe(directory);
      expect(context.validateAgentConfiguration).toHaveBeenCalledWith({
        provider: "codex",
        cwd: directory,
      });
      expect(context.createAgent).not.toHaveBeenCalled();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("Project 缺失、目录冲突和模型不可用时阻止申请", async () => {
    const context = fixture();
    await expect(
      context.execution.validate({ projectId: "absent", provider: "codex" }),
    ).rejects.toThrow("wecom_project_not_found");
    context.getProject.mockResolvedValue({ rootPath: "/tmp", archivedAt: null });
    await expect(
      context.execution.validate({
        projectId: "project-1",
        cwd: "/var",
        provider: "codex",
      }),
    ).rejects.toThrow("wecom_project_directory_mismatch");
    context.validateAgentConfiguration.mockResolvedValue([{ message: "模型不可用" }]);
    await expect(context.execution.validate({ cwd: "/tmp", provider: "codex" })).rejects.toThrow(
      "wecom_execution_configuration_invalid",
    );
    expect(context.createAgent).not.toHaveBeenCalled();
  });

  it("新建 Agent 绑定渠道身份和 Project，并等待用户输入才执行", async () => {
    const context = fixture();
    const id = await context.execution.create(
      { cwd: "/tmp", provider: "codex", model: "model-1", projectId: "p-1" },
      { botId: "bot-1", userId: "user-1", conversationId: "chat-1", chatType: "group" },
    );
    expect(id).toBe("agent-1");
    expect(context.createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "mcp",
        provider: "codex",
        projectId: "p-1",
        cwd: "/tmp",
        config: { model: "model-1" },
        labels: expect.objectContaining({
          "wecom.bot_id": "bot-1",
          "wecom.user_id": "user-1",
          "wecom.conversation_id": "chat-1",
        }),
      }),
    );
    expect(context.manager.streamAgent).not.toHaveBeenCalled();
  });

  it("只回答具体待审批请求，不恢复已完成或未知请求", async () => {
    const context = fixture();
    await expect(context.execution.respond("agent-1", "missing", "allow")).rejects.toThrow("审批");
    context.manager.getPendingPermissions.mockReturnValue([{ id: "permission-1" }]);
    await context.execution.respond("agent-1", "permission-1", "deny");
    expect(context.manager.respondToPermission).toHaveBeenCalledWith(
      "agent-1",
      "permission-1",
      expect.objectContaining({ behavior: "deny" }),
    );
  });

  it("忙碌 Agent 拒绝新输入，取消只作用于本次拥有的 turn", async () => {
    const context = fixture();
    context.manager.getAgent.mockReturnValue({
      id: "agent-1",
      lifecycle: "running",
      activeForegroundTurnId: "someone-else",
    });
    await expect(
      context.execution.run("agent-1", "输入", async () => {}, new AbortController().signal),
    ).rejects.toThrow("执行中");
    expect(context.manager.streamAgent).not.toHaveBeenCalled();
    expect(context.manager.cancelAgentRun).not.toHaveBeenCalled();
  });

  it("返回本轮实际最终回答，不读取其他会话的最后消息", async () => {
    const context = fixture();
    const result = await context.execution.run(
      "agent-1",
      "输入",
      async () => {},
      new AbortController().signal,
    );
    expect(result).toBe("回答");
    expect(context.manager.streamAgent).toHaveBeenCalledOnce();
  });

  it("取消等待流的请求只终止已观察到的本轮 turn", async () => {
    const context = fixture();
    const controller = new AbortController();
    let observed!: () => void;
    const started = new Promise<void>((resolve) => {
      observed = resolve;
    });
    context.manager.streamAgent.mockImplementation(async function* () {
      yield { type: "turn_started", provider: "codex", turnId: "owned-turn" };
      observed();
      await new Promise(() => {});
    });
    const running = context.execution.run("agent-1", "输入", async () => {}, controller.signal);
    await started;
    controller.abort();
    await expect(running).rejects.toThrow("取消");
    expect(context.manager.cancelAgentRun).toHaveBeenCalledWith("agent-1", {
      expectedTurnId: "owned-turn",
    });
    expect(
      context.manager.cancelAgentRun.mock.calls.every(
        (call) => call[1]?.expectedTurnId === "owned-turn",
      ),
    ).toBe(true);
  });

  it("尚未观察到 turn 时取消，不中断其他请求的任务", async () => {
    const context = fixture();
    const controller = new AbortController();
    let observed!: () => void;
    const started = new Promise<void>((resolve) => {
      observed = resolve;
    });
    context.manager.streamAgent.mockImplementation(async function* () {
      yield {
        type: "timeline",
        provider: "codex",
        item: { type: "assistant_message", text: "初始化" },
      };
      observed();
      await new Promise(() => {});
    });
    const running = context.execution.run("agent-1", "输入", async () => {}, controller.signal);
    await started;
    controller.abort();
    await expect(running).rejects.toThrow("取消");
    expect(context.manager.cancelAgentRun).not.toHaveBeenCalled();
  });

  it("待审批事件交给渠道处理，适配器不自行批准", async () => {
    const context = fixture();
    const onPermission = vi.fn(async () => {});
    context.manager.streamAgent.mockImplementation(async function* () {
      yield {
        type: "permission_requested",
        provider: "codex",
        turnId: "turn-one",
        request: { id: "permission-one", description: "写入文件" },
      };
      yield {
        type: "timeline",
        provider: "codex",
        turnId: "turn-one",
        item: { type: "assistant_message", text: "完成" },
      };
      yield { type: "turn_completed", provider: "codex", turnId: "turn-one" };
    });
    expect(
      await context.execution.run("agent-1", "输入", onPermission, new AbortController().signal),
    ).toBe("完成");
    expect(onPermission).toHaveBeenCalledWith({ id: "permission-one", description: "写入文件" });
    expect(context.manager.respondToPermission).not.toHaveBeenCalled();
  });
});
