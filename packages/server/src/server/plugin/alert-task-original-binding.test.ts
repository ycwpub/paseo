import { expect, it } from "vitest";
import { AlertTroubleshooterTaskSchema } from "@getpaseo/protocol/messages";
import { parseStoredAgentRecord } from "../agent/agent-storage.js";
import { originalAgentTaskBinding } from "./alert-task-original-binding.js";

const task = AlertTroubleshooterTaskSchema.parse({
  id: "task",
  recordId: "record",
  uniqueId: "unique",
  resultId: null,
  tableDate: "20261206",
  messageId: null,
  trigger: "manual",
  status: "pending",
  matchedCount: 1,
  attempts: 1,
  queuedAt: "",
  updatedAt: "",
  agentId: "agent",
  error: null,
  originalResources: { workspaceId: "original-workspace" },
});
const agent = parseStoredAgentRecord({
  id: "agent",
  provider: "codex",
  cwd: "/original",
  workspaceId: "original-workspace",
  createdAt: "",
  updatedAt: "",
  persistence: { provider: "codex", sessionId: "session" },
  labels: { alertQueueItemId: "task", alertRecordId: "record" },
  launchEnv: {
    FEISHU_APP_ID: "app-original",
    FEISHU_APP_SECRET: "not-public",
    BYTEDCLI_PROFILE: "original-profile",
  },
});

it("projects only proven original launch metadata, with unknown Bot and lark-cli Profile", () => {
  const binding = originalAgentTaskBinding(task, agent);
  expect(binding).toMatchObject({
    source: "original_agent_launch",
    appId: "app-original",
    channel: "bot",
    bytedcliProfile: "original-profile",
    botId: null,
    larkCliProfile: null,
    credentialRevision: null,
  });
  expect(JSON.stringify(binding)).not.toContain("not-public");
});

it("rejects any broken task, Agent, persistence or workspace association", () => {
  for (const unrelated of [
    { ...agent, id: "other-agent" },
    { ...agent, persistence: { provider: "claude", sessionId: "session" } },
    { ...agent, persistence: null },
    { ...agent, labels: { ...agent.labels, alertQueueItemId: "other-task" } },
    { ...agent, labels: { ...agent.labels, alertRecordId: "other-record" } },
    { ...agent, workspaceId: "other-workspace" },
  ])
    expect(originalAgentTaskBinding(task, unrelated)).toBeNull();
});
