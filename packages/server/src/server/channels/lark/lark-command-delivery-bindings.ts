import type { LarkInvocationContext } from "./lark-invocation-context.js";

export interface LarkCommandDeliveryObserver {
  started(requestId: string): Promise<void>;
  sending(): void;
  received(messageId: string): Promise<void>;
}

/** Command admission also owns permission and final-output transport authority. */
export class LarkCommandDeliveryBindings {
  private readonly bindings = new Map<string, { messageId: string; active: () => boolean }>();

  bind(agentId: string, messageId: string, active: () => boolean): void {
    this.bindings.set(agentId, { messageId, active });
  }

  canDeliver(context: LarkInvocationContext): boolean | undefined {
    const binding = context.agentId ? this.bindings.get(context.agentId) : undefined;
    return binding ? binding.messageId === context.messageId && binding.active() : undefined;
  }

  release(agentId: string, sourceMessageId?: string): void {
    if (sourceMessageId && this.bindings.get(agentId)?.messageId !== sourceMessageId) return;
    this.bindings.delete(agentId);
  }
}
