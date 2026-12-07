import type { AlertTaskAuthBinding, AlertTroubleshooterTask } from "@getpaseo/protocol/messages";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import { hasHistoricalLaunchIdentity } from "../agent/agent-launch-identity.js";
import { unknownTaskAuth } from "./alert-task-auth-diagnostics.js";

function associatedOriginalAgent(
  task: AlertTroubleshooterTask,
  agent: StoredAgentRecord | null,
): agent is StoredAgentRecord {
  return Boolean(
    agent &&
    !(
      agent.id !== task.agentId ||
      !agent.persistence?.sessionId ||
      agent.persistence.provider !== agent.provider ||
      agent.labels?.alertQueueItemId !== task.id ||
      agent.labels?.alertRecordId !== task.recordId ||
      (task.originalResources?.workspaceId &&
        task.originalResources.workspaceId !== agent.workspaceId)
    ),
  );
}

/** Only a persisted original Agent associated with this exact task is historical evidence. */
export function originalAgentTaskBinding(
  task: AlertTroubleshooterTask,
  agent: StoredAgentRecord | null,
): AlertTaskAuthBinding | null {
  if (!associatedOriginalAgent(task, agent)) return null;
  const metadata = hasHistoricalLaunchIdentity(agent) ? agent.launchIdentity : undefined;
  const env: Partial<Record<string, string>> | undefined = metadata?.identities ?? agent.launchEnv;
  if (!env) return null;
  const channels = metadata?.channels ?? Object.keys(env).filter((key) => env[key]?.trim());
  const bot = channels.some((key) =>
    [
      "FEISHU_BOT_APP_SECRET",
      "FEISHU_APP_SECRET",
      "LARK_CLI_APP_SECRET",
      "LARKSUITE_CLI_TENANT_ACCESS_TOKEN",
    ].includes(key),
  );
  const user = channels.some((key) =>
    [
      "LARKSUITE_CLI_USER_ACCESS_TOKEN",
      "LARK_CLI_USER_ACCESS_TOKEN",
      "FEISHU_USER_ACCESS_TOKEN",
    ].includes(key),
  );
  const first = (...keys: string[]) => {
    const values = keys.map((key) => env[key]).filter((value): value is string => Boolean(value));
    return values.length && values.every((value) => value === values[0]) ? values[0]! : null;
  };
  let channel: AlertTaskAuthBinding["channel"] = "unknown";
  if (bot && !user) channel = "bot";
  if (user && !bot) channel = "user";
  return {
    ...unknownTaskAuth("original_agent_launch"),
    appId: first("FEISHU_BOT_APP_ID", "FEISHU_APP_ID", "LARK_CLI_APP_ID"),
    botId: first("FEISHU_BOT_ID", "LARK_BOT_ID"),
    channel,
    bytedcliProfile: first("BYTEDCLI_PROFILE", "PASEO_BAMBOO_BYTEDCLI_PROFILE"),
    larkCliProfile: first("LARK_CLI_PROFILE"),
    actorOpenId: user
      ? first("LARKSUITE_CLI_USER_OPEN_ID", "FEISHU_USER_OPEN_ID", "LARK_USER_OPEN_ID")
      : first("FEISHU_BOT_OPEN_ID", "LARK_BOT_OPEN_ID"),
  };
}
