import type {
  DaemonClient,
  CreateAgentShareOptions,
  DeleteAgentShareOptions,
} from "./daemon-client.js";
import type { AgentShareDescriptor } from "@getpaseo/protocol/agent-share-rpc-schemas";

export interface PaseoShareActions {
  create(input: CreateAgentShareOptions): Promise<AgentShareDescriptor>;
  delete(input: DeleteAgentShareOptions): Promise<boolean>;
}
export function createShareActions(client: DaemonClient): PaseoShareActions {
  return {
    create: async (input) => {
      const result = await client.createAgentShare(input);
      if (result.error || !result.share) throw new Error(result.error ?? "分享创建失败");
      return result.share;
    },
    delete: async (input) => {
      const result = await client.deleteAgentShare(input);
      if (result.error) throw new Error(result.error);
      return result.deleted;
    },
  };
}
