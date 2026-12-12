import { z } from "zod";
import type { AgentManager } from "../../../agent/agent-manager.js";
import { parseAgentMessages } from "../../../agent/agent-messages/envelope.js";
import type { LarkNativeTurnObserverHost } from "./turn-observer.js";
import type { LarkOutputBinding, LarkOutputHost } from "./output.js";

/** Uses the daemon's accepted turn rows and installed plugin RPC registry, never Agent labels. */
export function createLarkNativeHost(options: {
  manager: Pick<AgentManager, "getTimelineRows">;
  binding(agentId: string): Promise<LarkOutputBinding | null>;
  plugins: { invoke(pluginId: string, method: string, input: unknown): Promise<unknown> };
}): {
  agentDockTurnSource: LarkNativeTurnObserverHost["source"];
  agentDockOutputSubmit: LarkOutputHost["submit"];
} {
  return {
    agentDockTurnSource: async (agentId, turnId) => {
      const rows = (await options.manager.getTimelineRows(agentId)).filter(
        (row) =>
          row.turnId === turnId &&
          row.item.type === "user_message" &&
          !row.rejected &&
          row.providerPromptText !== undefined,
      );
      if (!rows.length) return null;
      const origins = new Set(
        rows.flatMap((row) => {
          const messages = parseAgentMessages(row.providerPromptText!) ?? [{ source: null }];
          return messages.map((message) => {
            if (message.source?.kind === "schedule") return "schedule";
            if (
              message.source?.kind === "agent-message" ||
              message.source?.kind === "agent-notification"
            )
              return "supervision";
            if (message.source?.kind === "change-request-update") return "webhook";
            return "web";
          });
        }),
      );
      if (origins.size !== 1) return null;
      const binding = await options.binding(agentId);
      return binding?.agentId === agentId ? { binding, origin: [...origins][0]! } : null;
    },
    agentDockOutputSubmit: async (binding, spec, response, operatorOpenId) => {
      if (spec.operatorOpenId !== operatorOpenId || binding.operatorOpenId !== operatorOpenId)
        throw new Error("Lark output operator mismatch");
      const result = await options.plugins.invoke(spec.pluginId, "output.submit", {
        instanceId: spec.instanceId,
        agentId: binding.agentId,
        source: "lark",
        binding,
        response,
        operatorOpenId,
      });
      if (!z.object({ accepted: z.literal(true) }).safeParse(result).success)
        throw new Error("Plugin output response was not accepted");
    },
  };
}
