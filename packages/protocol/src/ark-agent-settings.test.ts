import { expect, it } from "vitest";
import { ArkConnectionSchema } from "./ark-models.js";
import { normalizeArkConnection } from "./ark-model-normalization.js";

it("retains independent Agent routing and terminal settings through wire parsing", () => {
  const connection = ArkConnectionSchema.parse({
    id: "ark-test",
    api_key: "MODEL_KEY",
    agents: ["codex", "claude"],
    models: {
      model: {
        endpoint: "model",
        agents: ["codex", "claude"],
        agentSettings: {
          codex: { addTerminal: false, proxy: { mode: "direct" } },
          claude: {
            addTerminal: true,
            proxy: { mode: "external", base_url: "http://localhost:4000/v1", api_key: "PROXY_KEY" },
          },
        },
      },
    },
  });
  expect(normalizeArkConnection(connection).models.model.agentSettings?.claude?.proxy?.mode).toBe(
    "external",
  );
  expect(normalizeArkConnection(connection).models.model.agentSettings?.codex?.addTerminal).toBe(
    false,
  );
});
