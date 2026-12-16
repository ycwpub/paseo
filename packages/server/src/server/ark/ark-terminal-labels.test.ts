import { expect, test } from "vitest";
import { ARK_AGENTS, ArkConnectionSchema, type ArkAgent } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { arkConfigPatch } from "./ark-manager-config.js";
import { ARK_AGENT_LABELS } from "./ark-native-config.js";

const current = MutableDaemonConfigSchema.parse({
  relay: { enabled: false },
  mcp: { injectIntoAgents: false },
  providers: {},
  metadataGeneration: { providers: [] },
  autoArchiveAfterMerge: false,
  enableTerminalAgentHooks: false,
  appendSystemPrompt: "",
});

function connection(agent: ArkAgent, secondTerminal = false) {
  return normalizeArkConnection(
    ArkConnectionSchema.parse({
      id: "ark-labels",
      providerName: "Example API",
      endpoint: "ep-deepseek",
      api_key: "EXAMPLE_API_KEY",
      agents: [agent],
      addTerminal: true,
      models: {
        a: {
          endpoint: "ep-deepseek",
          name: "deepseek-v4",
          agents: [agent],
          agentSettings: { [agent]: { addTerminal: true } },
        },
        b: {
          endpoint: "ep-second",
          agents: [agent],
          agentSettings: { [agent]: { addTerminal: secondTerminal } },
        },
      },
    }),
  );
}

test.each(ARK_AGENTS)(
  "%s single enabled terminal shows Agent and provider without its model",
  (agent) => {
    const configured = connection(agent);
    const patch = arkConfigPatch("/tmp/paseo-terminal-labels", current, {
      [configured.id]: configured,
    });
    const terminals = patch.terminalProfiles!.filter(
      (entry) => entry.arkConnectionId === configured.id,
    );
    expect(terminals).toHaveLength(1);
    expect(terminals[0]).toMatchObject({
      id: `${configured.id}-${agent}-a-terminal`,
      name: `${ARK_AGENT_LABELS[agent]} · Example API`,
      icon: agent,
      arkConnectionId: configured.id,
    });
    expect(terminals[0]!.args!.slice(-2)).toEqual(["--model", "a"]);
  },
);

test.each(ARK_AGENTS)(
  "%s terminal labels omit model names and endpoints regardless of model count",
  (agent) => {
    const configured = connection(agent, true);
    const patch = arkConfigPatch("/tmp/paseo-terminal-labels", current, {
      [configured.id]: configured,
    });
    const terminals = patch.terminalProfiles!.filter(
      (entry) => entry.arkConnectionId === configured.id,
    );
    expect(terminals.map((entry) => entry.name)).toEqual([
      `${ARK_AGENT_LABELS[agent]} · Example API`,
      `${ARK_AGENT_LABELS[agent]} · Example API`,
    ]);
    expect(terminals.map((entry) => entry.args!.slice(-2))).toEqual([
      ["--model", "a"],
      ["--model", "b"],
    ]);
  },
);

test.each(ARK_AGENTS)(
  "%s terminals from different providers are distinguished by provider names",
  (agent) => {
    const first = connection(agent);
    const second = normalizeArkConnection({
      ...connection(agent),
      id: "ark-other",
      providerName: "Other API",
      legacyAliases: undefined,
    });
    const patch = arkConfigPatch("/tmp/paseo-terminal-labels", current, {
      [first.id]: first,
      [second.id]: second,
    });
    const terminals = patch.terminalProfiles!.filter(
      (entry) => entry.arkConnectionId !== undefined,
    );
    expect(terminals.map((entry) => entry.name)).toEqual([
      `${ARK_AGENT_LABELS[agent]} · Example API`,
      `${ARK_AGENT_LABELS[agent]} · Other API`,
    ]);
    expect(terminals.map((entry) => entry.arkConnectionId)).toEqual([first.id, second.id]);
    expect(terminals.map((entry) => entry.icon)).toEqual([agent, agent]);
    expect(terminals.map((entry) => entry.args!.slice(-2))).toEqual([
      ["--model", "a"],
      ["--model", "a"],
    ]);
  },
);

test.each([true, false])(
  "single terminal naming respects provider addTerminal=%s inheritance",
  (addTerminal) => {
    const configured = connection("claude");
    configured.addTerminal = addTerminal;
    if (addTerminal) delete configured.models.a!.agentSettings;
    const patch = arkConfigPatch("/tmp/paseo-terminal-labels", current, {
      [configured.id]: configured,
    });
    const terminals = patch.terminalProfiles!.filter(
      (entry) => entry.arkConnectionId === configured.id,
    );
    expect(terminals.map((entry) => entry.name)).toEqual(["Claude Code · Example API"]);
  },
);

test("regenerating existing profiles removes historical model suffixes", () => {
  const configured = connection("claude", true);
  const previous = arkConfigPatch("/tmp/paseo-terminal-labels", current, {
    [configured.id]: configured,
  });
  const persisted = MutableDaemonConfigSchema.parse({ ...current, ...previous });
  const before = persisted.terminalProfiles!.find((entry) =>
    entry.id.endsWith("-claude-a-terminal"),
  )!;
  before.name = "Claude Code · Example API · deepseek-v4";
  configured.models.b!.agentSettings!.claude!.addTerminal = false;
  const patch = arkConfigPatch("/tmp/paseo-terminal-labels", persisted, {
    [configured.id]: configured,
  });
  const terminals = patch.terminalProfiles!.filter(
    (entry) => entry.arkConnectionId === configured.id,
  );
  expect(terminals).toEqual([{ ...before, name: "Claude Code · Example API" }]);
});
