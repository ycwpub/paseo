import { useEffect } from "react";
import { sendOsNotification } from "@/utils/os-notifications";
import { useSessionStore } from "@/stores/session-store";
import { useRunLivenessBinding } from "./use-run-liveness-binding";

const seenByClient = new WeakMap<object, Map<string, number>>();
export function RunLivenessNotificationConsumer({ serverId }: { serverId: string }) {
  const { binding } = useRunLivenessBinding(serverId);
  useEffect(() => {
    if (!binding) return;
    let mounted = true;
    let seen = seenByClient.get(binding.client);
    if (!seen) {
      seen = new Map();
      seenByClient.set(binding.client, seen);
    }
    const stop = binding.client.onRunLivenessReminder((reminder) => {
      const current = () => {
        const agent = useSessionStore.getState().sessions[serverId]?.agents.get(reminder.agentId);
        const run = agent?.runLiveness;
        return (
          mounted &&
          binding.isCurrent() &&
          run?.stalled === true &&
          agent?.waitState?.reason !== "permission" &&
          agent?.waitState?.reason !== "question" &&
          run.runId === reminder.liveness.runId &&
          run.lastProgressAt === reminder.liveness.lastProgressAt &&
          run.runtimeGeneration === reminder.liveness.runtimeGeneration &&
          run.turnId === reminder.liveness.turnId
        );
      };
      if (!current()) return;
      const now = Date.now();
      for (const [id, expires] of seen!) if (expires <= now) seen!.delete(id);
      if (seen!.has(reminder.id) || seen!.size >= 1024) return;
      // Consume before awaiting permission; ambiguity never grants another presentation.
      seen!.set(reminder.id, now + 86_400_000);
      void sendOsNotification(
        {
          title: "Agent has made no new progress",
          body: `No new progress since ${reminder.liveness.lastProgressAt}${reminder.wait ? ` (${reminder.wait.subtype})` : ""}.`,
          data: {
            serverId,
            agentId: reminder.agentId,
            runId: reminder.liveness.runId,
            notificationId: reminder.id,
          },
        },
        current,
      ).catch(() => {});
    });
    return () => {
      mounted = false;
      stop();
    };
  }, [binding, serverId]);
  return null;
}
