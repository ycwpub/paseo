import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkBotMentionIdentity, NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { formatLarkCommandHelp, routeLarkCommand } from "./lark-command-router.js";
import type { LarkCommandRuntime } from "./lark-command-runtime.js";
import {
  parseLarkCommandReviewOption,
  reviewOptionValidationError,
  type LarkCommandReviewOption,
} from "./lark-command-review-option.js";

async function validateReviewOption(
  resolveConfig: ((config: LarkCommandConfig) => Promise<LarkCommandConfig>) | undefined,
  config: LarkCommandConfig,
  option: LarkCommandReviewOption,
): Promise<string | null> {
  if (!resolveConfig) return reviewOptionValidationError(config, option);
  try {
    return reviewOptionValidationError(await resolveConfig(config), option);
  } catch {
    return reviewOptionValidationError(config, option);
  }
}

function executeRoutedCommand(
  runtime: LarkCommandRuntime,
  config: LarkCommandConfig,
  event: NormalizedLarkMessageEvent,
  option?: LarkCommandReviewOption,
) {
  return option ? runtime.execute(config, event, option) : runtime.execute(config, event);
}

export async function handleLarkCommandIncoming(input: {
  botId: string;
  event: NormalizedLarkMessageEvent;
  runtime: LarkCommandRuntime;
  resolveConfig?: (config: LarkCommandConfig) => Promise<LarkCommandConfig>;
  prepare: () => Promise<{
    event: NormalizedLarkMessageEvent;
    identity: LarkBotMentionIdentity | null;
  } | null>;
  authorize: (event: NormalizedLarkMessageEvent) => Promise<boolean>;
  reply: (event: NormalizedLarkMessageEvent, text: string) => Promise<unknown>;
  release: () => void;
}): Promise<boolean> {
  if (!input.event.text.includes("/")) return false;
  const prepared = await input.prepare();
  if (!prepared) return false;
  const route = routeLarkCommand(
    input.botId,
    prepared.event,
    prepared.identity,
    input.runtime.store.list(),
  );
  if (!route) return false;
  try {
    if (!(await input.authorize(prepared.event))) return true;
    if (route.kind === "help")
      await input.reply(
        prepared.event,
        formatLarkCommandHelp(input.botId, input.runtime.store.list()),
      );
    else {
      const parsed = parseLarkCommandReviewOption(route.request);
      if (parsed.error) await input.reply(prepared.event, parsed.error);
      else if (!parsed.request && !route.event.resources?.length)
        await input.reply(prepared.event, `请在 /${route.config.command} 后填写请求，或附上附件。`);
      else {
        const validation = parsed.option
          ? await validateReviewOption(input.resolveConfig, route.config, parsed.option)
          : null;
        if (validation) await input.reply(prepared.event, validation);
        else
          await executeRoutedCommand(
            input.runtime,
            route.config,
            { ...route.event, text: parsed.request },
            parsed.option,
          );
      }
    }
  } finally {
    input.release();
  }
  return true;
}
