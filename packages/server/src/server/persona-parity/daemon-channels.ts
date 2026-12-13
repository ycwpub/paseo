import { z } from "zod";
import type { ConnectorFactories } from "../connector-runtime/configured-sources.js";
import { createOriginalsConnector } from "../connector-runtime/originals-connector.js";
import type { InboxDeliveryAdapter } from "../personal-inbox/service.js";
import type { LarkChannelService } from "../channels/lark/lark-channel-service.js";
import type { WecomChannelService } from "../channels/wecom/wecom-channel-service.js";
import { ChannelOriginalsAdapter, type ChannelOriginalsBinding } from "./channel-originals.js";

const identifier = z.string().min(1).max(256);
const base = {
  connectorId: identifier,
  account: identifier,
  credentialRef: identifier,
  actorId: identifier,
};
export const DaemonChannelRoutesSchema = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({
        ...base,
        kind: z.literal("lark"),
        botId: identifier,
        chatId: identifier,
        chatType: z.enum(["group", "p2p"]),
      }),
      z.strictObject({ ...base, kind: z.literal("wecom"), conversationId: identifier }),
    ]),
  )
  .max(64);

/** Routes and services come from daemon configuration, never source-settings JSON. */
export function daemonChannelBindings(options: {
  routes: z.input<typeof DaemonChannelRoutesSchema>;
  allows: ChannelOriginalsBinding["allows"];
  resolvePermission: ChannelOriginalsBinding["resolvePermission"];
  lark(): Pick<LarkChannelService, "createOriginalsPort"> | undefined;
  wecom(): Pick<WecomChannelService, "createOriginalsPort"> | undefined;
}): { factories: ConnectorFactories; delivery: InboxDeliveryAdapter } {
  const routes = DaemonChannelRoutesSchema.parse(options.routes);
  if (new Set(routes.map((r) => r.connectorId)).size !== routes.length)
    throw new Error("Duplicate channel binding");
  const adapters = new Map<string, ChannelOriginalsAdapter>();
  const resolve = (route: (typeof routes)[number]) => {
    const previous = adapters.get(route.connectorId);
    if (previous) return previous;
    const binding: ChannelOriginalsBinding = {
      ownerId: "owner",
      scopeId: "personal:owner",
      account: route.account,
      credentialRef: route.credentialRef,
      actorId: route.actorId,
      allows: options.allows,
      resolvePermission: options.resolvePermission,
    };
    const port =
      route.kind === "lark"
        ? options.lark()?.createOriginalsPort({
            binding,
            botId: route.botId,
            chatId: route.chatId,
            chatType: route.chatType,
          })
        : options.wecom()?.createOriginalsPort({ binding, conversationId: route.conversationId });
    if (!port) throw new Error("Original channel service is not ready");
    const adapter = new ChannelOriginalsAdapter({ binding, port });
    adapters.set(route.connectorId, adapter);
    return adapter;
  };
  const factories: ConnectorFactories = {};
  for (const kind of ["lark", "wecom"] as const)
    if (routes.some((r) => r.kind === kind))
      factories[kind] = async (source) => {
        z.strictObject({}).parse(source.settings);
        const route = routes.find(
          (r) =>
            r.connectorId === source.connectorId &&
            r.kind === source.kind &&
            r.account === source.account &&
            r.credentialRef === source.credentialRef,
        );
        if (!route || source.ownerId !== "owner" || source.scopeId !== "personal:owner")
          throw new Error("Original channel source binding denied");
        adapters.delete(route.connectorId);
        return createOriginalsConnector({
          id: source.connectorId,
          kind,
          account: source.account,
          port: resolve(route),
        });
      };
  const locate = async (
    ownerId: string,
    scopeId: string,
    source: { kind: string; account: string; item: string },
  ) => {
    if (ownerId !== "owner" || scopeId !== "personal:owner")
      throw new Error("Original channel owner binding denied");
    const matches: ChannelOriginalsAdapter[] = [];
    for (const route of routes.filter(
      (r) => r.kind === source.kind && r.account === source.account,
    )) {
      const adapter = resolve(route);
      let cursor: string | null = null;
      for (let page = 0; page < 5; page++) {
        const result = await adapter.readOriginals({ cursor, limit: 200 });
        if (result.originals.some((o) => o.id === source.item)) {
          matches.push(adapter);
          break;
        }
        if (!result.hasMore) break;
        cursor = result.cursor;
      }
    }
    if (matches.length !== 1) throw new Error("Original channel route is missing or ambiguous");
    return matches[0]!;
  };
  return {
    factories,
    delivery: {
      async authorize(input) {
        try {
          return await (
            await locate(input.ownerId, input.scopeId, input.item.source)
          ).authorize(input);
        } catch {
          return false;
        }
      },
      async send(input) {
        return (await locate(input.ownerId, input.scopeId, input.item.source)).send(input);
      },
      async reconcile(input) {
        return (
          await locate(input.operation.ownerId, input.operation.scopeId, input.source)
        ).reconcile(input);
      },
    },
  };
}
