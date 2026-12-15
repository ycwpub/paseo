import { describe, expect, test } from "vitest";

import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { AgentLaunchContext } from "../agent-sdk-types.js";
import { TraeACPAgentClient } from "./trae-acp-agent.js";
import { TraeACPModeFallbackAgentClient } from "./trae-acp-mode-fallback-agent.js";

class TestTraeACPAgentClient extends TraeACPAgentClient {
  getLaunchCommand() {
    return this.resolveLaunchCommand();
  }

  getSessionCommand(launchContext?: AgentLaunchContext) {
    return this.resolveSessionCommand(launchContext);
  }
}

class TestTraeACPModeFallbackAgentClient extends TraeACPModeFallbackAgentClient {
  getDefaultModes() {
    return this.defaultModes;
  }
}

describe("TraeACPAgentClient", () => {
  test("passes reasoning summary config without shell-only quotes", async () => {
    const client = new TestTraeACPAgentClient({
      logger: createTestLogger(),
      command: ["traecli", "acp", "serve"],
      providerId: "traecli",
      label: "TRAE CLI",
    });

    const launchCommand = await client.getLaunchCommand();

    expect(launchCommand).toEqual({
      command: "traecli",
      args: [
        "acp",
        "serve",
        "-c",
        "hide_agent_reasoning=false",
        "-c",
        "model_reasoning_summary=auto",
        "--enable",
        "hooks",
        "-c",
        expect.stringMatching(/PASEO_PROJECT_TOOL_AUDIT_CONTEXT.*ProjectToolAudit/u),
        "--dangerously-bypass-hook-trust",
      ],
    });
    const hookOverride = launchCommand.args.find((arg) => arg.startsWith("hooks.PreToolUse="));
    expect(hookOverride).toContain(
      'hooks.PreToolUse=[{ matcher = ".*", hooks = [{ type = "command"',
    );
    expect(hookOverride).not.toContain('{"matcher"');
  });

  test("injects every configured lifecycle Hook into a managed session", () => {
    const client = new TestTraeACPAgentClient({
      logger: createTestLogger(),
      command: ["traecli", "acp", "serve"],
      providerId: "traecli",
      label: "TRAE CLI",
    });
    const command = client.getSessionCommand({
      configuredAgentHooks: {
        nativeEvents: ["SessionStart", "PreCompact", "PostCompact", "Stop"],
        commandForEvent: (event) => `paseo hooks trae ConfiguredAgentHook:${event}`,
        commandWindowsForEvent: (event) => `paseo.exe hooks trae ConfiguredAgentHook:${event}`,
        timeoutSecForEvent: () => 10,
        run: async () => ({ allowed: true, failures: [] }),
      },
    });

    expect(command.join(" ")).toContain("hooks.SessionStart=");
    expect(command.join(" ")).toContain("hooks.PreCompact=");
    expect(command.join(" ")).toContain("hooks.PostCompact=");
    expect(command.join(" ")).toContain("hooks.Stop=");
    expect(command.filter((arg) => arg === "--dangerously-bypass-hook-trust")).toHaveLength(1);
  });
});

describe("TraeACPModeFallbackAgentClient", () => {
  test("provides Trae permission modes when ACP discovery omits them", () => {
    const client = new TestTraeACPModeFallbackAgentClient({
      logger: createTestLogger(),
      command: ["traecli", "acp", "serve"],
      providerId: "traecli",
      label: "TRAE CLI",
    });

    expect(client.getDefaultModes()).toEqual([
      expect.objectContaining({ id: "default" }),
      expect.objectContaining({ id: "bypass_permissions", isUnattended: true }),
      expect.objectContaining({ id: "plan" }),
    ]);
  });
});
