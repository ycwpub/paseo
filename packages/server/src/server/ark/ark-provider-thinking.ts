import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnections } from "@getpaseo/protocol/ark-model-normalization";
import type { ProviderOverrides } from "@getpaseo/protocol/provider-config";
import { ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";
import { arkThinkingModelFields } from "./ark-thinking-options.js";

/** Fill missing catalog capabilities for existing managed providers on load/reload. */
export function withArkThinkingOptions(
  providers: ProviderOverrides | undefined,
  connections: Record<string, ArkConnection>,
): ProviderOverrides | undefined {
  if (!providers || !Object.keys(connections).length) return providers;
  const normalized = normalizeArkConnections(connections);
  return Object.fromEntries(
    Object.entries(providers).map(([id, provider]) => {
      const owner = provider.env?.[ARK_CONNECTION_MARKER];
      const agent = provider.env?.[ARK_AGENT_MARKER];
      const canonical = owner && normalized.references.connectionIds[owner];
      const connection = canonical ? normalized.connections[canonical] : undefined;
      if (!connection || (agent !== "codex" && agent !== "traecli") || !provider.models)
        return [id, provider];
      return [
        id,
        {
          ...provider,
          models: provider.models.map((model) => {
            if (model.thinkingOptions !== undefined) return model;
            const targetId =
              normalized.references.modelRefs.find(
                (ref) =>
                  ref.connectionId === owner &&
                  ref.modelId === model.id &&
                  (ref.providerId === undefined || ref.providerId === id) &&
                  (ref.agent === undefined || ref.agent === agent),
              )?.targetModelId ?? model.id;
            const target = connection.models[targetId];
            return target?.agents.includes(agent)
              ? { ...model, ...arkThinkingModelFields(agent, target) }
              : model;
          }),
        },
      ];
    }),
  );
}
