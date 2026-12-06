import type { AgentAttentionNotificationPayload } from "@getpaseo/protocol/agent-attention-notification";
import { i18n } from "@/i18n/i18next";

export function localizeAgentAttentionNotification(
  notification: AgentAttentionNotificationPayload,
): AgentAttentionNotificationPayload {
  const titleKeys: Readonly<Record<string, string>> = {
    "Agent finished": "finished",
    "Agent needs attention": "error",
    "Agent needs permission": "permission",
  };
  const bodyKeys: Readonly<Record<string, string>> = {
    "Finished working.": "finished",
    "Encountered an error.": "error",
    "Permission requested.": "permission",
  };
  const titleKey = Object.hasOwn(titleKeys, notification.title)
    ? titleKeys[notification.title]
    : null;
  const bodyKey = Object.hasOwn(bodyKeys, notification.body) ? bodyKeys[notification.body] : null;
  // Translate only built-in wrappers; task previews and custom copy remain verbatim.
  return {
    ...notification,
    title: titleKey
      ? i18n.t(`settings.notifications.agentAttention.${titleKey}.title`)
      : notification.title,
    body: bodyKey
      ? i18n.t(`settings.notifications.agentAttention.${bodyKey}.body`)
      : notification.body,
  };
}

interface AgentAttentionRoutingInput {
  reason: "finished" | "error" | "permission";
  shouldNotify: boolean;
}

interface DesktopAgentAttentionInput {
  reason: "finished" | "error" | "permission";
  agentId: string;
  focusedAgentId: string | null;
  isAppActivelyVisible: boolean;
}

export function getAgentAttentionRouting(input: AgentAttentionRoutingInput): {
  shouldSignalDesktop: boolean;
  shouldProcessNotification: boolean;
} {
  return {
    // Desktop attention is local and focus-aware, so it must not be suppressed by the
    // server's cross-client notification deduplication flag.
    shouldSignalDesktop: input.reason === "finished",
    // The island is local too. System notification deduplication is applied only
    // after the local task state has been updated.
    shouldProcessNotification: true,
  };
}

export function getDesktopAgentAttentionDecision(input: DesktopAgentAttentionInput): {
  shouldSignal: boolean;
  allowWhenFocused: boolean;
} {
  const isViewingCompletedAgent =
    input.isAppActivelyVisible && input.focusedAgentId === input.agentId;
  return {
    shouldSignal: input.reason === "finished" && !isViewingCompletedAgent,
    allowWhenFocused: input.isAppActivelyVisible,
  };
}
