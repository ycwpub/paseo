import { describe, expect, it } from "vitest";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import { LarkGroupMessageProcessorCreateInputSchema } from "./group-processor-types.js";
import {
  LarkGroupMessageProcessorSchema,
  LarkGroupMessageProcessorTaskSchema,
} from "./group-processor-types.js";
import { LarkSubstituteModeSchema } from "./substitute-types.js";
import { LarkSubstituteTaskSchema } from "./substitute-task-types.js";

const target = { kind: "workspace", provider: "codex", cwd: "/tmp", workspaceId: null };
const bot = { type: "bot", botId: "bot-1" };
const user = { type: "user", accountId: "account-1" };
const mode = { name: "替身", enabled: false, botId: "bot-1", target, disclosure: {} };
const processor = { name: "群处理", enabled: false, botId: "bot-1", target };

describe("task identity selection", () => {
  for (const [name, schema, input] of [
    ["substitute", LarkSubstituteModeCreateInputSchema, mode],
    ["processor", LarkGroupMessageProcessorCreateInputSchema, processor],
  ] as const) {
    it(`${name} preserves independent read/reply identity and explicit mappings`, () => {
      const parsed = schema.parse({
        ...input,
        readIdentity: user,
        replyIdentity: bot,
        replyChatBindings: [{ sourceChatId: "42", destinationChatId: "oc_group" }],
        triggerPrefix: "",
        replyMode: "quote",
        sendMode: "review",
      });
      expect(parsed).toMatchObject({
        readIdentity: user,
        replyIdentity: bot,
        replyChatBindings: [{ sourceChatId: "42", destinationChatId: "oc_group" }],
        triggerPrefix: "",
        replyMode: "quote",
        sendMode: "review",
      });
    });
    it(`${name} stores directory bindings separately for personal and bot authorities`, () => {
      const identityBindings = [
        { identity: user, listenChats: ["42"], audienceAllowTree: null },
        { identity: bot, listenChats: ["oc_group"], audienceAllowTree: null },
      ];
      expect(schema.parse({ ...input, identityBindings })).toMatchObject({ identityBindings });
    });
    it(`${name} accepts legacy configuration without requiring identity fields`, () => {
      expect(schema.safeParse(input).success).toBe(true);
    });
    it(`${name} rejects invalid identity branches instead of silently discarding them`, () => {
      expect(
        schema.safeParse({ ...input, readIdentity: { type: "user", accountId: "" } }).success,
      ).toBe(false);
    });
  }
  for (const [name, configSchema, configInput, taskSchema, taskOwner] of [
    [
      "substitute",
      LarkSubstituteModeSchema,
      mode,
      LarkSubstituteTaskSchema,
      { modeId: "cfg", modeName: "替身", source: "group_listener" },
    ],
    [
      "processor",
      LarkGroupMessageProcessorSchema,
      processor,
      LarkGroupMessageProcessorTaskSchema,
      { processorId: "cfg", processorName: "群处理", source: "listener" },
    ],
  ] as const) {
    it(`${name} keeps personal authority on bot-free tasks and removes credential fields from snapshots`, () => {
      const configurationSnapshot = {
        ...configSchema.parse({ ...configInput, id: "cfg", createdAt: "now", updatedAt: "now" }),
        appSecret: "secret",
        accessToken: "secret",
      };
      const identity = {
        read: user,
        reply: user,
        configUpdatedAt: "now",
        readAccountVersion: 1,
        replyAccountVersion: 1,
      };
      const task = taskSchema.parse({
        ...taskOwner,
        id: "task",
        botId: "",
        chatId: "42",
        chatName: null,
        messageId: "100",
        senderOpenId: "43",
        senderName: "用户",
        content: "问题",
        status: "pending",
        scheduledAt: null,
        startedAt: null,
        completedAt: null,
        agentId: null,
        error: null,
        failureStage: null,
        createdAt: "now",
        updatedAt: "now",
        identity,
        configurationSnapshot,
        identityDelivery: { requestId: "request", chatId: "42", body: "回答", status: "unknown" },
      });
      expect(task).toMatchObject({ botId: "", identity, identityDelivery: { status: "unknown" } });
      expect(task.configurationSnapshot).not.toHaveProperty("appSecret");
      expect(task.configurationSnapshot).not.toHaveProperty("accessToken");
    });
  }
});
