import type { WecomApplicationOptions } from "@getpaseo/protocol/messages";

export interface WecomExecutionIdentity {
  botId: string;
  userId: string;
  conversationId: string;
  chatType: "single" | "group";
}

/** Host-owned AgentManager adapter. Setup validation must not start an Agent turn. */
export interface WecomExecutionPort {
  validate(options: WecomApplicationOptions): Promise<WecomApplicationOptions>;
  create(options: WecomApplicationOptions, identity: WecomExecutionIdentity): Promise<string>;
  exists(agentId: string): Promise<boolean>;
  run(
    agentId: string,
    text: string,
    onPermission: (request: { id: string; description: string }) => Promise<void>,
    signal: AbortSignal,
  ): Promise<string>;
  respond(agentId: string, requestId: string, decision: "allow" | "deny"): Promise<void>;
}
