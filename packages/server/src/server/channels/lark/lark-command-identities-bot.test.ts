import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { LarkCommandStore } from "./lark-command-store.js";
import { LarkCommandRuntime } from "./lark-command-runtime.js";
import { LarkCommandIdentityTransport } from "./lark-command-identity-transport.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";

test.each([false, true])(
  "bot response records durable delivery and does not resend on timeout=%s",
  async (timeout) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "command-bot-delivery-"));
    try {
      const store = await LarkCommandStore.open(home);
      const bot: StoredLarkChannelConfig = {
        enabled: true,
        appId: "app",
        appSecret: "secret",
        domain: "feishu",
        encryptKey: null,
        verificationToken: null,
        substitute: { enabled: false, openId: null, name: null },
        target: {
          kind: "workspace",
          provider: "claude",
          cwd: home,
          projectId: "project",
          workspaceId: null,
        },
      };
      const botSend = vi.fn(async () => {
        expect(store.listExecutions()[0]?.identityDelivery?.status).toBe("sending");
        if (timeout) throw new Error("timeout");
        return "bot-message";
      });
      const transport = new LarkCommandIdentityTransport({
        store,
        users: {} as never,
        personal: {} as never,
        paseoHome: home,
        logger: pino({ level: "silent" }),
        botConfig: () => bot,
        botSend,
      });
      const runtime = new LarkCommandRuntime({
        store,
        validate: async () => {},
        changed: () => {},
        captureIdentity: (config) => transport.capture(config),
        verifyIdentity: (execution) => transport.verify(execution),
        run: async () => ({ agentId: "command-only", text: "answer" }),
        cancel: async () => {},
        reply: (execution, event, text, admission) =>
          transport.reply(execution, event, text, admission),
      });
      await runtime.initialize();
      const config = await runtime.create({
        botId: "bot",
        command: "c1",
        name: "Task",
        prompt: "",
        description: "",
        enabled: true,
        target: bot.target,
        replyMentionSender: false,
        voiceMessageEnabled: true,
        answerEvaluationEnabled: true,
      });
      await runtime.execute(config, {
        eventId: "e",
        messageId: "m",
        chatId: "chat",
        chatType: "p2p",
        openId: "sender",
        displayName: "Sender",
        topicName: "",
        unionId: null,
        text: "request",
        rootMessageId: null,
        threadId: null,
        createTime: Date.now(),
      });
      expect(botSend).toHaveBeenCalledOnce();
      expect(store.listExecutions()[0]).toMatchObject({
        agentId: "command-only",
        status: timeout ? "failed" : "completed",
        identityDelivery: { status: timeout ? "discarded" : "sent" },
      });
      await runtime.stop();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
