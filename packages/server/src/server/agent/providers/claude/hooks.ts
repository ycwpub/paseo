import type { ClaudeOptions } from "./query.js";
import type { AgentLaunchContext } from "../../agent-sdk-types.js";

type ClaudeHooks = NonNullable<ClaudeOptions["hooks"]>;

export function createClaudeConfiguredHooks(
  context: AgentLaunchContext["configuredAgentHooks"],
  onFailures: (failures: Array<{ hookId: string; message: string }>) => void,
): ClaudeHooks {
  if (!context) return {};
  return Object.fromEntries(
    context.nativeEvents.map((event) => [
      event,
      [
        {
          hooks: [
            async (input: unknown) => {
              const result = await context.run(event, input);
              if (result.failures.length > 0) onFailures(result.failures);
              return result.allowed
                ? {}
                : {
                    continue: false,
                    stopReason: result.failures.map((failure) => failure.message).join("\n"),
                  };
            },
          ],
        },
      ],
    ]),
  ) as ClaudeHooks;
}

/**
 * Combine Paseo's observation hooks with any the user configured, per event.
 *
 * Neither side wins: Claude Code runs every matcher registered for an event, so appending keeps
 * a user's hooks working while Paseo keeps observing. Assigning either one would silently drop
 * the other, and the failure would be invisible — effort would simply stop appearing.
 */
export function mergeClaudeHooks(own: ClaudeHooks, extra: unknown): ClaudeHooks {
  if (!extra || typeof extra !== "object") return own;
  const merged: ClaudeHooks = { ...own };
  for (const [event, matchers] of Object.entries(extra as Record<string, unknown>)) {
    if (!Array.isArray(matchers)) continue;
    const key = event as keyof ClaudeHooks;
    merged[key] = [...(merged[key] ?? []), ...matchers] as ClaudeHooks[typeof key];
  }
  return merged;
}
