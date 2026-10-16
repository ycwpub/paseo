import { describe, expect, it, vi } from "vitest";

import { createClaudeConfiguredHooks, mergeClaudeHooks } from "./hooks.js";

describe("mergeClaudeHooks", () => {
  const own = { PreToolUse: [{ hooks: [vi.fn()] }] } as never;

  it("keeps Paseo's hooks when the user configured none", () => {
    expect(mergeClaudeHooks(own, undefined)).toEqual(own);
    expect(mergeClaudeHooks(own, null)).toEqual(own);
  });

  it("appends user hooks for the same event instead of replacing them", () => {
    const userHook = vi.fn();
    const merged = mergeClaudeHooks(own, { PreToolUse: [{ hooks: [userHook] }] }) as {
      PreToolUse: unknown[];
    };
    // Both must survive: dropping Paseo's would silently stop effort being observed, and
    // dropping the user's would break their configuration.
    expect(merged.PreToolUse).toHaveLength(2);
  });

  it("carries through events Paseo does not register", () => {
    const merged = mergeClaudeHooks(own, { SessionStart: [{ hooks: [vi.fn()] }] }) as Record<
      string,
      unknown[]
    >;
    expect(merged.SessionStart).toHaveLength(1);
    expect(merged.PreToolUse).toHaveLength(1);
  });

  it("ignores malformed entries rather than throwing", () => {
    expect(mergeClaudeHooks(own, { PreToolUse: "not-an-array" })).toEqual(own);
    expect(mergeClaudeHooks(own, "nonsense")).toEqual(own);
  });

  it("adapts configured hooks to Claude callbacks and preserves blocking results", async () => {
    const run = vi.fn().mockResolvedValue({
      allowed: false,
      failures: [{ hookId: "guard", message: "blocked" }],
    });
    const onFailures = vi.fn();
    const hooks = createClaudeConfiguredHooks(
      {
        nativeEvents: ["PreToolUse"],
        commandForEvent: vi.fn(),
        commandWindowsForEvent: vi.fn(),
        timeoutSecForEvent: () => 10,
        run,
      },
      onFailures,
    ) as { PreToolUse: Array<{ hooks: Array<(input: unknown) => Promise<unknown>> }> };

    await expect(
      hooks.PreToolUse[0]?.hooks[0]?.({ hook_event_name: "PreToolUse" }),
    ).resolves.toEqual({
      continue: false,
      stopReason: "blocked",
    });
    expect(run).toHaveBeenCalledWith("PreToolUse", { hook_event_name: "PreToolUse" });
    expect(onFailures).toHaveBeenCalledWith([{ hookId: "guard", message: "blocked" }]);
  });
});
