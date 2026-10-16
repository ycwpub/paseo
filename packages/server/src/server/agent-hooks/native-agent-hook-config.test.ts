import { describe, expect, it } from "vitest";
import {
  appendConfiguredHooksToNativeConfig,
  buildTraeConfiguredHookArgs,
} from "./native-agent-hook-config.js";

const context = {
  nativeEvents: ["SessionStart", "PreToolUse", "Stop"] as const,
  commandForEvent: (event: string) => `paseo hooks codex ConfiguredAgentHook:${event}`,
  commandWindowsForEvent: (event: string) => `paseo.exe hooks codex ConfiguredAgentHook:${event}`,
  timeoutSecForEvent: () => 12,
};

describe("native Agent Hook config", () => {
  it("appends configured hooks without replacing existing hooks", () => {
    const config = appendConfiguredHooksToNativeConfig(
      {
        hooks: {
          PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: "existing" }] }],
        },
      },
      context,
    );
    expect(config).toMatchObject({
      features: { hooks: true },
      hooks: {
        SessionStart: [{ hooks: [{ command: expect.stringContaining("SessionStart") }] }],
        PreToolUse: [
          { hooks: [{ command: "existing" }] },
          { hooks: [{ command: expect.stringContaining("ConfiguredAgentHook:PreToolUse") }] },
        ],
        Stop: [
          { hooks: [{ commandWindows: expect.stringContaining("ConfiguredAgentHook:Stop") }] },
        ],
      },
    });
  });

  it("builds Trae overrides for every configured event", () => {
    const args = buildTraeConfiguredHookArgs(context);
    expect(args).toEqual([
      "--enable",
      "hooks",
      "-c",
      expect.stringContaining("hooks.SessionStart="),
      "-c",
      expect.stringContaining("hooks.PreToolUse="),
      "-c",
      expect.stringContaining("hooks.Stop="),
      "--dangerously-bypass-hook-trust",
    ]);
    expect(args.join(" ")).not.toContain('{"matcher"');
  });
});
