import type { LarkBotMentionIdentity, NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { formatLarkCommandHelp, routeLarkCommand } from "./lark-command-router.js";
import type { LarkCommandRuntime } from "./lark-command-runtime.js";

export async function handleLarkCommandIncoming(input: {
  botId: string;
  event: NormalizedLarkMessageEvent;
  runtime: LarkCommandRuntime;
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
    else if (!route.request && !route.event.resources?.length)
      await input.reply(prepared.event, `请在 /${route.config.command} 后填写请求，或附上附件。`);
    else await input.runtime.execute(route.config, route.event);
  } finally {
    input.release();
  }
  return true;
}
