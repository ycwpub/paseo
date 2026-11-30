import { expect, it, vi } from "vitest";
import { createClaudeConfiguredHooks } from "./hooks.js";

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

  await expect(hooks.PreToolUse[0]?.hooks[0]?.({ hook_event_name: "PreToolUse" })).resolves.toEqual(
    {
      continue: false,
      stopReason: "blocked",
    },
  );
  expect(run).toHaveBeenCalledWith("PreToolUse", { hook_event_name: "PreToolUse" });
  expect(onFailures).toHaveBeenCalledWith([{ hookId: "guard", message: "blocked" }]);
});
