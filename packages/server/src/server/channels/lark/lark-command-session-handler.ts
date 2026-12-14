import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { LarkCommandRuntime } from "./lark-command-runtime.js";
import { commandIdentityKey } from "./lark-command-config.js";
import { larkTaskIdentityKey } from "@getpaseo/protocol/channel/lark/task-identity";

export type LarkCommandSessionRequest = Extract<
  SessionInboundMessage,
  { type: `channel.lark.command.${string}.request` }
>;
const requests = new Set(
  [
    "list",
    "create",
    "update",
    "delete",
    "execution.list",
    "execution.pause",
    "execution.delete",
  ].map((name) => `channel.lark.command.${name}.request`),
);
export function isLarkCommandSessionRequest(
  message: SessionInboundMessage,
): message is LarkCommandSessionRequest {
  return requests.has(message.type);
}
export async function handleLarkCommandSessionRequest(
  message: LarkCommandSessionRequest,
  runtime: LarkCommandRuntime | null,
  emit: (message: SessionOutboundMessage) => void,
): Promise<void> {
  let error: string | null = null;
  let config: LarkCommandConfig | null = null;
  let deleted = false;
  let ids: string[] = [];
  try {
    if (!runtime) throw new Error("飞书指令任务不可用");
    switch (message.type) {
      case "channel.lark.command.create.request":
        config = await runtime.create(message.config);
        break;
      case "channel.lark.command.update.request":
        config = await runtime.update(message.id, message.config);
        if (!config) throw new Error("指令任务不存在");
        break;
      case "channel.lark.command.delete.request":
        deleted = await runtime.delete(message.id);
        break;
      case "channel.lark.command.execution.pause.request":
      case "channel.lark.command.execution.delete.request":
        ids = await runtime.mutateExecutions(
          message.type === "channel.lark.command.execution.pause.request" ? "pause" : "delete",
          { configId: message.configId, executionIds: message.executionIds },
        );
        break;
    }
  } catch (cause) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  const { configs, executions } = await authoritativeLists(message, runtime);
  const base = { requestId: message.requestId, error };
  switch (message.type) {
    case "channel.lark.command.list.request":
      emit({ type: "channel.lark.command.list.response", payload: { ...base, configs } });
      break;
    case "channel.lark.command.create.request":
      emit({ type: "channel.lark.command.create.response", payload: { ...base, configs, config } });
      break;
    case "channel.lark.command.update.request":
      emit({ type: "channel.lark.command.update.response", payload: { ...base, configs, config } });
      break;
    case "channel.lark.command.delete.request":
      emit({
        type: "channel.lark.command.delete.response",
        payload: { ...base, configs, deleted },
      });
      break;
    case "channel.lark.command.execution.list.request":
      emit({
        type: "channel.lark.command.execution.list.response",
        payload: { ...base, executions },
      });
      break;
    case "channel.lark.command.execution.pause.request":
      emit({
        type: "channel.lark.command.execution.pause.response",
        payload: { ...base, executions, pausedExecutionIds: ids },
      });
      break;
    case "channel.lark.command.execution.delete.request":
      emit({
        type: "channel.lark.command.execution.delete.response",
        payload: { ...base, executions, deletedExecutionIds: ids },
      });
      break;
  }
}

async function authoritativeLists(
  message: LarkCommandSessionRequest,
  runtime: LarkCommandRuntime | null,
) {
  const configs = ((await runtime?.listConfigs()) ?? []).filter(
    (entry) =>
      message.type !== "channel.lark.command.list.request" ||
      ((!message.botId || commandIdentityKey(entry) === `bot:${message.botId}`) &&
        (!message.identity || commandIdentityKey(entry) === larkTaskIdentityKey(message.identity))),
  );
  const executions =
    runtime?.store.listExecutions({
      configId: "configId" in message ? message.configId : undefined,
      botId: "botId" in message ? message.botId : undefined,
      identity: "identity" in message ? message.identity : undefined,
    }) ?? [];
  return { configs, executions };
}
