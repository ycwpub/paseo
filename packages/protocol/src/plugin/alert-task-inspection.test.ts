import { describe, expect, it } from "vitest";
import * as messages from "../messages.js";

describe("task inspection protocol", () => {
  it("whitelists optional original artifact attempt and accepted stage Agent references", () => {
    const resources = messages.AlertTaskOriginalResourcesSchema.parse({
      originalArtifactAttempt: 1,
      stageAgents: [
        { stage: "investigation", round: 1, agentId: "original-G", env: { TOKEN: "secret" } },
      ],
      secrets: "secret",
    });
    expect(resources).toEqual({
      originalArtifactAttempt: 1,
      stageAgents: [{ stage: "investigation", round: 1, agentId: "original-G" }],
    });
    expect(messages.AlertTaskOriginalResourcesSchema.parse({})).toEqual({});
  });
  it("exports a dotted request and response through messages", () => {
    expect("AlertTroubleshooterTaskInspectRequestSchema" in messages).toBe(true);
    expect("AlertTroubleshooterTaskInspectResponseSchema" in messages).toBe(true);
  });

  it("accepts legacy tasks with no auth metadata and strips nonpublic binding fields", () => {
    const task = messages.AlertTroubleshooterTaskSchema.parse({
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
    });
    expect(task.originalAuth).toBeUndefined();
    const binding = messages.AlertTaskAuthBindingSchema.parse({
      source: "unknown",
      appId: null,
      botId: null,
      botSource: "unknown",
      credentialId: null,
      channel: "unknown",
      bytedcliProfile: null,
      larkCliProfile: null,
      credentialRevision: null,
      actorOpenId: null,
      expiresAt: null,
      env: { TOKEN: "secret" },
      appSecret: "secret",
      config: { secret: "secret" },
    });
    expect(JSON.stringify(binding)).not.toContain("secret");
    expect(
      messages.AlertTroubleshooterTaskInspectRequestSchema.parse({
        type: "plugin.alert_troubleshooter.task.inspect.request",
        requestId: "request",
        pluginId: "plugin",
        appId: "app",
        projectId: "project",
        taskId: "task",
        futureOptionalField: true,
      }),
    ).not.toHaveProperty("futureOptionalField");
  });
});
