import { expect, test } from "vitest";
import { LarkCommandConfigCreateInputSchema, LarkCommandExecutionSchema } from "./command-types.js";

const input = {
  name: "脚本任务",
  description: "",
  botId: "bot",
  command: "report",
  enabled: true,
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
  prompt: "",
};
test("preserves Bash configuration and custom variables over JSON", () => {
  const config = {
    ...input,
    processingType: "bash",
    bashScript: "value={{message_text}}\nprintf '%s' \"$value\"\n",
    promptVariables: [{ name: "order_id", type: "regex", pattern: "order=(\\w+)" }],
  };
  expect(LarkCommandConfigCreateInputSchema.parse(JSON.parse(JSON.stringify(config)))).toEqual(
    config,
  );
});
test("old command configurations remain AI without adding required fields", () => {
  expect(LarkCommandConfigCreateInputSchema.parse(input)).toEqual(input);
});
test("preserves Bash exit code and both output streams in execution snapshots", () => {
  const config = {
    ...input,
    id: "config",
    createdAt: "now",
    updatedAt: "now",
    processingType: "bash",
    bashScript: "exit 7",
  };
  const execution = {
    id: "execution",
    configId: "config",
    messageId: "message",
    request: "report",
    attachments: [],
    chatId: "chat",
    chatName: null,
    rootId: null,
    threadId: null,
    senderOpenId: null,
    senderName: null,
    configurationSnapshot: config,
    status: "failed",
    agentId: null,
    result: null,
    error: "退出码 7",
    startedAt: "now",
    completedAt: "now",
    replyMessageId: null,
    createdAt: "now",
    updatedAt: "now",
    bashResult: { stdout: " output\n", stderr: " error\n", exitCode: 7 },
  };
  expect(LarkCommandExecutionSchema.parse(JSON.parse(JSON.stringify(execution)))).toEqual(
    execution,
  );
});
