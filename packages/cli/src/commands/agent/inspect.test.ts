import { Command } from "commander";
import { expect, it, vi } from "vitest";
import { runInspectCommand } from "./inspect.js";
import { runLsCommand } from "./ls.js";
const f = vi.hoisted(() => ({
  agent: {
    id: "a",
    title: "A",
    provider: "codex",
    model: null,
    status: "running",
    cwd: "/tmp",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(1000).toISOString(),
    labels: {},
    waitState: { reason: "provider", subtype: "capacity", since: new Date(1000).toISOString() },
    runLiveness: {
      runId: "r",
      runtimeGeneration: 1,
      turnId: "t",
      lastProgressAt: new Date(1000).toISOString(),
      stalled: true,
    },
  } as Record<string, unknown>,
}));
vi.mock("../../utils/client.js", () => ({
  getDaemonHost: () => "test",
  connectToDaemon: async () => ({
    fetchAgent: async () => ({ agent: f.agent }),
    fetchAgents: async () => ({ entries: [{ agent: f.agent }] }),
    close: async () => {},
  }),
}));
it("R1 CLI inspect and list project truthful optional wait and last-progress JSON, preserving old activity", async () => {
  const inspect = await runInspectCommand("a", {}, new Command());
  expect(inspect.schema.serialize?.(inspect.data[0]!)).toMatchObject({
    Status: "running",
    WaitState: f.agent.waitState,
    LastProgressAt: new Date(1000).toISOString(),
    Stalled: true,
  });
  const list = await runLsCommand({}, new Command());
  expect(list.data[0]).toMatchObject({
    status: "running",
    waitState: f.agent.waitState,
    lastProgressAt: new Date(1000).toISOString(),
    stalled: true,
  });
  delete f.agent.waitState;
  delete f.agent.runLiveness;
  const old = await runInspectCommand("a", {}, new Command());
  expect(old.schema.serialize?.(old.data[0]!)).not.toHaveProperty("LastProgressAt");
  expect((await runLsCommand({}, new Command())).data[0]).not.toHaveProperty("stalled");
});
