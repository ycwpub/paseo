import {
  ArkConnectionInputSchema,
  type ArkAgent,
  type ArkConnection,
} from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { arkAgentSettings } from "@getpaseo/protocol/ark-agent-settings";
import { createArkFormStore } from "./ark-form-store";
import { initialProxyValues, parseProxy } from "./ark-provider-form";

export function createArkAgentForm(connection: ArkConnection, modelId: string, agent?: ArkAgent) {
  const snapshot = normalizeArkConnection(structuredClone(connection));
  const model = snapshot.models[modelId];
  const selected =
    agent ??
    (["codex", "claude", "traecli", "opencode"] as const).find(
      (value) => !model.agents.includes(value),
    ) ??
    "codex";
  const settings = agent
    ? arkAgentSettings(snapshot, model, agent)
    : { addTerminal: false, proxy: { mode: "direct" as const } };
  return createArkFormStore(
    { agent: selected, addTerminal: settings.addTerminal, ...initialProxyValues(settings.proxy) },
    (values) => {
      if (!agent && model.agents.includes(values.agent))
        return { success: false, issues: [{ path: ["agent"] }] };
      const proxy = parseProxy(values);
      if (proxy.issue) return { success: false, issues: [proxy.issue] };
      const edited = {
        ...model,
        agents: Array.from(new Set([...model.agents, values.agent])),
        agentSettings: {
          ...model.agentSettings,
          [values.agent]: { addTerminal: values.addTerminal, proxy: proxy.proxy },
        },
      };
      const models = { ...snapshot.models, [modelId]: edited };
      const parsed = ArkConnectionInputSchema.safeParse({
        ...snapshot,
        models,
        agents: Array.from(new Set(Object.values(models).flatMap((entry) => entry.agents))),
      });
      return parsed.success
        ? { success: true, data: parsed.data }
        : { success: false, issues: parsed.error.issues };
    },
    snapshot,
  );
}
