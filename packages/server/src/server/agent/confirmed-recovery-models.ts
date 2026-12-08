import type { AgentModelDefinition, AgentProvider } from "./agent-sdk-types.js";
import {
  CLAUDE_DISABLED_THINKING_OPTION_ID,
  resolveClaudeDisabledThinkingForModel,
} from "./providers/claude/model-manifest.js";

export function recoveryModels(
  models: AgentModelDefinition[],
  provider: AgentProvider,
  thinkingOptionId?: string | null,
): AgentModelDefinition[] {
  const counts = new Map<string, number>();
  for (const model of models) counts.set(model.id, (counts.get(model.id) ?? 0) + 1);
  return models
    .filter(
      (model) =>
        model.provider === provider &&
        model.id.trim().length > 0 &&
        model.id === model.id.trim() &&
        model.isSelectable !== false &&
        counts.get(model.id) === 1 &&
        // Ordinary Claude setModel erases unsupported Off policy; recovery must preserve it.
        (provider !== "claude" ||
          thinkingOptionId !== CLAUDE_DISABLED_THINKING_OPTION_ID ||
          resolveClaudeDisabledThinkingForModel(model.id).supported),
    )
    .slice(0, 16);
}
