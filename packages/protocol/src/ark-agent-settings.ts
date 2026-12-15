import type { ArkAgent, ArkConnection, ArkModel } from "./ark-models.js";

/** Missing values inherit the old provider configuration without rewriting existing records. */
export function arkAgentSettings(connection: ArkConnection, model: ArkModel, agent: ArkAgent) {
  const settings = model.agentSettings?.[agent];
  return {
    addTerminal: settings?.addTerminal ?? connection.addTerminal,
    proxy: settings?.proxy ?? connection.proxy ?? { mode: "direct" as const },
  };
}

export function projectArkAgentSettings(
  connection: ArkConnection,
  model: ArkModel,
  agent: ArkAgent,
) {
  return { ...connection, ...arkAgentSettings(connection, model, agent) };
}
