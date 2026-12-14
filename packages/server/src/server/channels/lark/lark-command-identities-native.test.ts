import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import {
  larkCommandNativeRunner,
  type LarkCommandNativeHost,
} from "./lark-command-native-runner.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkChannelStore } from "./lark-channel-store.js";

test("native user task accepts optional model, uses provider defaults and preserves assistant and retention", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "command-native-default-"));
  try {
    const bots = await LarkChannelStore.open({
      paseoHome: home,
      logger: pino({ level: "silent" }),
    });
    const configuredBot = await bots.configure({ appId: "test-app", appSecret: "test-secret" });
    const commandBot = { ...(await bots.setEnabled(configuredBot.id, true)), id: "bot" };
    const createAgent = vi.fn(async () => ({
      snapshot: { id: "agent" },
      initialPromptError: null,
    }));
    const host: LarkCommandNativeHost = {
      paseoHome: home,
      getBot: (id) => (id === commandBot.id ? commandBot : null),
      createAgent: createAgent as never,
      manager: {
        getAgent: () => null,
        runAgent: vi.fn(async () => ({ finalText: "answer", canceled: false })) as never,
      },
      getStoredAgent: async () => null,
      ensureLoaded: async () => {},
      getProject: vi.fn(async () => ({ rootPath: home, archivedAt: null })) as never,
      validateAgentConfiguration: async () => [],
      getProvider: vi.fn(async () => ({
        enabled: true,
        status: "ready",
        defaultModeId: "plan",
        models: [{ id: "default-model", isDefault: true, defaultThinkingOptionId: "high" }],
      })) as never,
      resolve: (config, prompt, labels) => ({
        provider: "claude",
        model: config.target.model ?? null,
        modeId: null,
        thinkingOptionId: null,
        cwd: home,
        projectId: "project",
        workspaceId: null,
        initialPrompt: prompt,
        labels: { ...labels, assistantId: "assistant" },
      }),
      attachments: async (input) => ({
        event: input.event,
        attachments: [],
        images: [],
        statuses: [],
        uploadedImages: [],
      }),
    };
    const runner = larkCommandNativeRunner(host);
    const runtime = new LarkCommandRuntime({
      store: new LarkCommandStore(home),
      validate: runner.validate,
      changed: () => {},
      run: runner.run,
      cancel: async () => {},
      reply: async () => "sent",
    });
    await runtime.initialize();
    const config = await runtime.create({
      botId: "bot",
      name: "Task",
      command: "c1",
      description: "",
      prompt: "",
      enabled: true,
      autoArchiveAgent: true,
      autoArchiveDays: 3,
      target: {
        kind: "assistant",
        assistantId: "assistant",
        cwd: home,
        projectId: "project",
        workspaceId: null,
      },
    });
    await runtime.execute(config, {
      eventId: "event",
      messageId: "message",
      chatId: "chat",
      openId: "self",
      displayName: "Self",
      topicName: "",
      unionId: null,
      text: "request",
      rootMessageId: null,
      threadId: null,
      createTime: Date.now(),
    });
    expect(runtime.store.listExecutions()[0]?.status).toBe("completed");
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project",
        labels: expect.objectContaining({
          assistantId: "assistant",
          "lark.commandConfigId": config.id,
          "lark.commandRetention": expect.stringContaining('"autoArchiveDays":3'),
        }),
        config: expect.objectContaining({
          model: "default-model",
          modeId: "plan",
          thinkingOptionId: "high",
        }),
      }),
    );
    await runtime.stop();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
test.each(["missing", "archived", "directory", "workspace"])(
  "native validation rejects invalid Project %s before Agent creation",
  async (invalid) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "command-native-validation-"));
    try {
      const createAgent = vi.fn(async () => ({
        snapshot: { id: "agent" },
        initialPromptError: null,
      }));
      const host: LarkCommandNativeHost = {
        paseoHome: home,
        createAgent: createAgent as never,
        manager: { getAgent: () => null, runAgent: vi.fn() },
        getStoredAgent: async () => null,
        ensureLoaded: async () => {},
        getProject: async () =>
          invalid === "missing"
            ? null
            : ({
                rootPath: invalid === "directory" ? path.join(home, "other") : home,
                archivedAt: invalid === "archived" ? "now" : null,
              } as never),
        getWorkspace: async () => null,
        validateAgentConfiguration: async () => [],
        resolve: (config, prompt, labels) => ({
          provider: "claude",
          model: null,
          modeId: null,
          thinkingOptionId: null,
          cwd: home,
          projectId: "project",
          workspaceId: config.target.workspaceId,
          initialPrompt: prompt,
          labels,
        }),
        attachments: vi.fn(),
      };
      await expect(
        larkCommandNativeRunner(host).validate({
          botId: "bot",
          command: "c1",
          name: "Task",
          description: "",
          prompt: "",
          enabled: true,
          target: {
            kind: "workspace",
            cwd: home,
            projectId: "project",
            workspaceId: invalid === "workspace" ? "workspace" : null,
          },
        }),
      ).rejects.toThrow(/Project/u);
      expect(createAgent).not.toHaveBeenCalled();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
