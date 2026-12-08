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
