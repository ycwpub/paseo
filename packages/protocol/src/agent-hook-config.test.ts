import { describe, expect, it } from "vitest";
import {
  AGENT_HOOK_EVENTS,
  ConfiguredAgentHooksSchema,
  MutableDaemonConfigPatchSchema,
  MutableDaemonConfigSchema,
} from "./messages.js";

describe("configured Agent hooks", () => {
  it("defines the complete cross-provider event set", () => {
    expect(AGENT_HOOK_EVENTS).toEqual([
      "SessionStart",
      "UserPromptSubmit",
      "PreToolUse",
      "PermissionRequest",
      "PostToolUse",
      "PreCompact",
      "PostCompact",
      "SubagentStart",
      "SubagentStop",
      "Stop",
    ]);
  });

  it("parses global Hook configuration and patches", () => {
    const agentHooks = {
      enabled: true,
      hooks: [
        {
          id: "guard-shell",
          event: "PreToolUse",
          enabled: true,
          command: "/usr/local/bin/review-tool",
          args: ["--strict"],
          env: { POLICY: "strict" },
          timeoutMs: 12_000,
          failureMode: "block",
        },
      ],
    };
    expect(
      MutableDaemonConfigSchema.parse({
        mcp: { enabled: true, injectIntoAgents: true },
        browserTools: { enabled: false },
        externalProxy: { enabled: false, rules: [] },
        toolAudit: { enabled: false, rules: [] },
        relay: {
          endpoints: [],
          pairingBaseUrls: [],
          local: { enabled: false, listen: "0.0.0.0:6769" },
        },
        clientAccess: { requireApproval: false },
        projectIndexing: { updateIntervalMinutes: 1440 },
        providers: {},
        metadataGeneration: { providers: [] },
        autoArchiveAfterMerge: false,
        enableTerminalAgentHooks: false,
        appendSystemPrompt: "",
        agentHooks,
      }).agentHooks,
    ).toEqual(agentHooks);
    expect(MutableDaemonConfigPatchSchema.parse({ agentHooks })).toEqual({ agentHooks });
  });

  it("rejects unsupported events and empty commands", () => {
    expect(
      ConfiguredAgentHooksSchema.safeParse({
        enabled: true,
        hooks: [{ id: "bad", event: "Unknown", command: "echo" }],
      }).success,
    ).toBe(false);
    expect(
      ConfiguredAgentHooksSchema.safeParse({
        enabled: true,
        hooks: [{ id: "bad", event: "Stop", command: " " }],
      }).success,
    ).toBe(false);
  });
});
