import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import { PluginSession, isPluginSessionRequest } from "./plugin-session.js";
import { PluginService } from "./plugin-service.js";
import { McpStore } from "../mcp/mcp-store.js";
import { SkillStore } from "../skill/skill-store.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { requiredPermissionForInbound } from "../authorization/operation-permissions.js";

it("registers inspect as a read-authorized session request and sanitizes error replies", async () => {
  const message: SessionInboundMessage = {
    type: "plugin.alert_troubleshooter.task.inspect.request",
    requestId: "r",
    pluginId: "plugin",
    appId: "app",
    projectId: "project",
    taskId: "task",
  };
  expect(isPluginSessionRequest(message)).toBe(true);
  expect(requiredPermissionForInbound(message.type)).toBe("daemon.read");
  const home = await mkdtemp(path.join(os.tmpdir(), "inspect-session-"));
  try {
    const logger = createTestLogger();
    const mcpStore = new McpStore({ paseoHome: home, logger });
    const skillStore = new SkillStore({ paseoHome: home, logger });
    const service = new PluginService({ paseoHome: home, logger, mcpStore, skillStore });
    const emitted: SessionOutboundMessage[] = [];
    const session = new PluginSession({
      host: {
        emit: (value) => {
          emitted.push(value);
        },
      },
      service,
      mcpStore,
      skillStore,
      logger,
    });
    if (!isPluginSessionRequest(message)) throw new Error("inspect registration missing");
    await session.handleRequest(message);
    expect(emitted).toEqual([
      {
        type: "plugin.alert_troubleshooter.task.inspect.response",
        payload: { requestId: "r", inspection: null, error: "任务授权诊断暂不可用" },
      },
    ]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
