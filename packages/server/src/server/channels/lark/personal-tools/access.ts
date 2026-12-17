import type { PaseoToolCatalog } from "../../../agent/tools/types.js";
import { validateAgentLocalIdentityCredential } from "../../../agent/agent-local-identity.js";
import { LarkPersonalToolEntrypoint } from "./entrypoint.js";
import { personalToolManifest, personalToolSchemas } from "./schemas.js";
import { LarkPersonalTools, type PersonalToolHost } from "./service.js";

export class LarkPersonalToolAccess {
  readonly tools: LarkPersonalTools;
  readonly entrypoint: LarkPersonalToolEntrypoint;
  constructor(
    home: string,
    personal: PersonalToolHost,
    host: {
      enabled(): boolean;
      agentExists(agentId: string): boolean;
      catalog(agentId: string): PaseoToolCatalog;
    },
  ) {
    this.tools = new LarkPersonalTools(home, personal, (caller, method) => {
      if (!host.enabled()) throw new Error("Personal tools are disabled by host policy");
      if (caller.startsWith("agent:")) {
        const agentId = caller.slice(6);
        if (!host.agentExists(agentId)) throw new Error("Native Agent no longer available");
        if (method !== "list" && !host.catalog(agentId).tools.has(`lark_personal_${method}`))
          throw new Error("Personal tool disabled by current native Agent policy");
      }
    });
    this.entrypoint = new LarkPersonalToolEntrypoint(home, {
      authenticate: async (agentId, credential) => {
        await validateAgentLocalIdentityCredential({
          paseoHome: home,
          agentId,
          agentIdentityCredential: credential,
        });
        if (!host.agentExists(agentId)) throw new Error("Native Agent no longer available");
        return `agent:${agentId}`;
      },
      call: async (caller, method, params) => {
        if (!host.enabled()) throw new Error("Personal tools are disabled by host policy");
        if (caller.startsWith("agent:")) {
          const agentId = caller.slice(6);
          if (!host.agentExists(agentId)) throw new Error("Native Agent no longer available");
          const catalog = host.catalog(agentId);
          if (method === "list") {
            personalToolSchemas.accounts.parse(params);
            return personalToolManifest.filter((tool) => catalog.tools.has(tool.name));
          }
          return (await catalog.executeTool(`lark_personal_${method}`, params)).structuredContent;
        }
        return this.tools.call(caller, method, params);
      },
    });
  }
  initialize() {
    return this.tools.initialize();
  }
  start() {
    return this.entrypoint.start();
  }
  async close() {
    await Promise.all([this.tools.close(), this.entrypoint.close()]);
  }
}
