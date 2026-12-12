import { nativeRequestSchema } from "@getpaseo/plugin/server";
import type { LarkChannelClientAdapter } from "../lark-client-adapter.js";
import type { LarkChannelStore } from "../lark-channel-store.js";
import type { NativeWorkbenchRecovery } from "./native-recovery.js";
import type { NativeWorkbenchLark } from "./native-notifications.js";
import type { NativeWorkbenchDrafts } from "./native-drafts.js";

export function createNativeWorkbenchHost(
  recovery: NativeWorkbenchRecovery,
  notifications: NativeWorkbenchLark,
  drafts?: NativeWorkbenchDrafts,
) {
  return async (pluginId: string, input: unknown): Promise<unknown> => {
    if (pluginId !== "agent-dock-workbench")
      throw new Error("Native workbench operations are not authorized for this plugin");
    const request = nativeRequestSchema.parse(input);
    switch (request.method) {
      case "lark.draft":
        if (!drafts) throw new Error("Native Lark drafts are unavailable");
        return drafts.send(request.input);
      case "recovery.candidates":
        return recovery.candidates();
      case "recovery.guard":
        return recovery.guard(request.candidate);
      case "recovery.cards":
        await notifications.sync(request.config, request.records);
        return null;
      case "lark.notify":
        return notifications.notify(request.config, request.event);
    }
  };
}

/** Decorate only the official event boundary; existing ingress and event handlers remain intact. */
export function withNativeRecoveryCallbacks(
  adapter: LarkChannelClientAdapter,
  store: LarkChannelStore,
  notifications: NativeWorkbenchLark,
): LarkChannelClientAdapter {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      if (property === "startEvents")
        return ((config, handler, callbacks) =>
          target.startEvents(config, handler, {
            onCardAction: async (action) => {
              if (action.value.kind !== "agent_dock_recovery")
                return (
                  callbacks?.onCardAction(action) ?? {
                    toast: { type: "error", content: "Card action unavailable" },
                  }
                );
              const bot = store
                .getBots()
                .find(
                  (entry) =>
                    config.appId === action.appId &&
                    entry.config.appId === action.appId &&
                    entry.config.credentialRevision === config.credentialRevision,
                );
              return bot
                ? notifications.action(bot.id, action)
                : { toast: { type: "error", content: "Bot binding changed" } };
            },
            ...(callbacks?.onMessageDeleted
              ? { onMessageDeleted: callbacks.onMessageDeleted }
              : {}),
            ...(callbacks?.onReaction ? { onReaction: callbacks.onReaction } : {}),
          })) satisfies LarkChannelClientAdapter["startEvents"];
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
