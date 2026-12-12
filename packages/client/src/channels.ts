import type { DaemonClient } from "./daemon-client.js";

/** Authenticated native channels. No credentials leave the daemon in these projections. */
export interface PaseoChannelActions {
  readonly lark: {
    status(
      options?: Parameters<DaemonClient["getLarkChannelStatus"]>[0],
    ): Promise<NonNullable<Awaited<ReturnType<DaemonClient["getLarkChannelStatus"]>>["status"]>>;
    configure: DaemonClient["configureLarkChannel"];
    diagnostics(input?: {
      botId?: string;
    }): Promise<{ records: Record<string, unknown>[]; capabilities: Record<string, boolean> }>;
  };
}

export function createChannelActions(client: DaemonClient): PaseoChannelActions {
  return {
    lark: {
      status: async (options) => {
        const result = await client.getLarkChannelStatus(options);
        if (result.error || !result.status)
          throw new Error(result.error ?? "Lark status unavailable");
        return result.status;
      },
      configure: async (input) => {
        const result = await client.configureLarkChannel(input);
        if (result.error) throw new Error(result.error);
        return result;
      },
      diagnostics: async (input) => {
        const result = await client.getLarkChannelStatus();
        if (result.error || !result.status)
          throw new Error(result.error ?? "Lark status unavailable");
        const diagnostics = result.status.agentDockDiagnostics ?? { records: [], capabilities: {} };
        const records = diagnostics.records.filter(
          (record) =>
            !input?.botId ||
            (record.data &&
              typeof record.data === "object" &&
              ((record.data as { botId?: string }).botId === input.botId ||
                (record.data as { binding?: { botId?: string } }).binding?.botId === input.botId ||
                (record.data as { target?: { botId?: string } }).target?.botId === input.botId)),
        );
        return { ...diagnostics, records };
      },
    },
  };
}
