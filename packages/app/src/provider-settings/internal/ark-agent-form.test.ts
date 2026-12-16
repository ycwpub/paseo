import { expect, it } from "vitest";
import { ArkConnectionSchema } from "@getpaseo/protocol/ark-models";
import { createArkAgentForm } from "./ark-agent-form";

const provider = ArkConnectionSchema.parse({
  id: "ark-test",
  api_key: "KEY",
  agents: ["codex"],
  addTerminal: true,
  proxy: { mode: "local" },
  models: {
    a: { endpoint: "ep-a", agents: ["codex"] },
    b: { endpoint: "ep-b", agents: ["codex"] },
  },
});
it("seeds existing Agent settings from legacy values and isolates an edit", async () => {
  const form = createArkAgentForm(provider, "a", "codex");
  expect(form.getState().values.proxyMode).toBe("local");
  expect(form.getState().values.addTerminal).toBe(true);
  form.change("proxyMode", "direct");
  form.change("addTerminal", false);
  await form.run(
    "save",
    async (_, input) => {
      expect(input.models!.a.agentSettings?.codex).toEqual({
        addTerminal: false,
        proxy: { mode: "direct" },
      });
      expect(input.models!.b).toMatchObject(provider.models!.b);
      expect(input.proxy).toEqual(provider.proxy);
      return { connections: {}, providerIds: [], saved: false };
    },
    () => {},
    (key) => key,
    () => "failed",
  );
});
it("new Agent chooses an unbound CLI and starts with terminal disabled", () => {
  const form = createArkAgentForm(provider, "a");
  expect(form.getState().values.agent).toBe("claude");
  expect(form.getState().values.addTerminal).toBe(false);
  expect(form.getState().values.proxyMode).toBe("direct");
});
it("generates a launcher from the current Agent draft and clears stale output when edited", async () => {
  const form = createArkAgentForm(provider, "b", "codex");
  form.change("proxyMode", "external");
  form.change("proxyUrl", "https://gateway.example/v1");
  form.change("proxyKey", "GATEWAY_KEY");
  await form.run(
    "profile",
    async (action, input) => {
      expect(action).toBe("profile");
      expect(input.models!.b.agentSettings!.codex!.proxy!.base_url).toBe(
        "https://gateway.example/v1",
      );
      expect(input.models!.a).toMatchObject(provider.models!.a);
      return {
        connections: {},
        providerIds: [],
        saved: false,
        profilePath: "/independent/b/codex/start.command",
      };
    },
    () => {
      throw new Error("profile does not save Paseo configuration");
    },
    (key) => key,
    () => "failed",
  );
  expect(form.getState().profilePath).toBe("/independent/b/codex/start.command");
  form.change("proxyUrl", "https://another.example/v1");
  expect(form.getState().profilePath).toBeNull();
});
